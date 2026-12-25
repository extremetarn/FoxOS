using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("FoxOS")]
[assembly: AssemblyDescription("FoxOS 桌面工作台")]
[assembly: AssemblyProduct("FoxOS")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

namespace FoxOS
{
    internal static class Program
    {
        [STAThread]
        private static int Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                var home = Environment.GetEnvironmentVariable("FOXOS_HOME");
                if (String.IsNullOrWhiteSpace(home))
                    home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".foxos", "local");
                home = Path.GetFullPath(home);
                if (home != Path.GetPathRoot(home)) home = home.TrimEnd(Path.DirectorySeparatorChar);
                string key;
                using (var sha = SHA256.Create())
                    key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Environment.UserName + "|" + home.ToUpperInvariant())), 0, 12);
                bool created;
                using (var activation = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\FoxOS-" + key, out created))
                {
                    if (!created)
                    {
                        activation.Set();
                        return 0;
                    }
                    var baseDir = Environment.GetEnvironmentVariable("FOXOS_DESKTOP_PROFILE");
                    if (String.IsNullOrWhiteSpace(baseDir))
                        baseDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FoxOS");
                    var settings = Path.Combine(Path.GetFullPath(baseDir), key);
                    Directory.CreateDirectory(settings);
                    using (var window = new Workspace(home, settings, activation))
                    {
                        Application.Run(window);
                        return window.Failed ? 1 : 0;
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法打开 FoxOS。请确认已完整解压并且本机目录可写。\n" + ex.Message, "FoxOS", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }

    // Single writer and single reader keep large attachment transfers off the UI thread.
    internal sealed class Worker : IDisposable
    {
        private readonly Process child;
        private readonly BlockingCollection<string> outgoing = new BlockingCollection<string>(64);
        private int queuedChars;
        private volatile bool stopping;

        public Worker(string root, string home, Action<string> receive, Action onExit)
        {
            var start = new ProcessStartInfo
            {
                FileName = Path.Combine(root, "runtime", "node.exe"),
                WorkingDirectory = root,
                Arguments = "app/desktop.mjs",
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                RedirectStandardInput = true,
                RedirectStandardOutput = true
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("FOXOS_TOKEN");
            start.EnvironmentVariables["FOXOS_HOME"] = home;
            child = Process.Start(start);
            Task.Run(() =>
            {
                try
                {
                    using (var writer = new StreamWriter(child.StandardInput.BaseStream, new UTF8Encoding(false), 65536))
                    {
                        writer.AutoFlush = true;
                        foreach (var line in outgoing.GetConsumingEnumerable())
                        {
                            try { writer.WriteLine(line); }
                            finally { Interlocked.Add(ref queuedChars, -line.Length); }
                        }
                    }
                }
                catch (IOException) { if (!stopping) onExit(); }
                catch (ObjectDisposedException) { if (!stopping) onExit(); }
            });
            Task.Run(() =>
            {
                try
                {
                    string line;
                    while ((line = child.StandardOutput.ReadLine()) != null)
                        if (!stopping) receive(line);
                }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
                finally { if (!stopping) onExit(); }
            });
        }

        public bool Send(string text)
        {
            // Each bridge message must be exactly one JSON frame.
            if (stopping || text == null || text.Length > 12 * 1024 * 1024 ||
                text.IndexOf('\n') != -1 || text.IndexOf('\r') != -1) return false;
            if (Interlocked.Add(ref queuedChars, text.Length) <= 24 * 1024 * 1024 && outgoing.TryAdd(text))
                return true;
            Interlocked.Add(ref queuedChars, -text.Length);
            return false;
        }

        public void Dispose()
        {
            if (stopping) return;
            stopping = true;
            outgoing.CompleteAdding();
            try
            {
                if (!child.WaitForExit(3500)) child.Kill();
            }
            catch (InvalidOperationException) { }
            child.Dispose();
        }
    }

    internal sealed class Workspace : Form
    {
        private const string Host = "foxos.invalid";
        private const string Page = "https://" + Host + "/index.html";
        private readonly WebView2 view = new WebView2();
        private readonly string home;
        private readonly string profile;
        private readonly EventWaitHandle activation;
        private RegisteredWaitHandle subscription;
        private Worker worker;
        private volatile bool closing;
        private bool maximized;
        private bool restored;
        private bool nativeFrameReady;
        private bool pageReady;
        private bool? sentZoom;
        private Point? dragOrigin;
        private double dragScale;
        private int dragButtonsWidth;
        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr window);
        public bool Failed { get; private set; }
        private string PositionFile { get { return Path.Combine(profile, "window.txt"); } }

        public Workspace(string home, string settings, EventWaitHandle activation)
        {
            this.home = home;
            this.profile = settings;
            this.activation = activation;
            Text = "FoxOS · 桌面工作台";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            FormBorderStyle = FormBorderStyle.None;
            BackColor = Color.White;
            MinimumSize = new Size(760, 560);
            StartPosition = FormStartPosition.CenterScreen;
            RestoreWindow();
            view.Dock = DockStyle.Fill;
            view.AllowExternalDrop = false;
            Controls.Add(view);
            Shown += Initialize;
        }

        private void RestoreWindow()
        {
            try
            {
                if (!File.Exists(PositionFile)) return;
                var parts = File.ReadAllText(PositionFile).Split(',');
                if (parts.Length != 5) return;
                var values = Array.ConvertAll(parts, Int32.Parse);
                var old = new Rectangle(values[0], values[1], values[2], values[3]);
                var screen = Screen.FromRectangle(old).WorkingArea;
                if (old.Width < 760 || old.Height < 560 || !screen.Contains(old)) return;
                StartPosition = FormStartPosition.Manual;
                Bounds = old;
                maximized = values[4] == 1;
                restored = true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (FormatException) { }
            catch (OverflowException) { }
        }

        protected override void OnLoad(EventArgs e)
        {
            if (!restored)
            {
                var area = Screen.FromHandle(Handle).WorkingArea;
                var scale = Math.Max(1.0, GetDpiForWindow(Handle) / 96.0);
                var width = Math.Min((int)(1456 * scale), area.Width - 32);
                var height = Math.Min((int)(948 * scale), area.Height - 32);
                Bounds = new Rectangle(area.Left + (area.Width - width) / 2,
                    area.Top + (area.Height - height) / 2, width, height);
                maximized = area.Width < 1340 * scale || area.Height < 820 * scale;
            }
            base.OnLoad(e);
        }

        // Keep the Windows sizing and taskbar behaviours without a system caption.
        private const int WS_CAPTION = 0xc00000, WS_THICKFRAME = 0x40000, GWL_STYLE = -16;
        protected override CreateParams CreateParams
        {
            get
            {
                const int WS_SYSMENU = 0x80000,
                    WS_MINIMIZEBOX = 0x20000, WS_MAXIMIZEBOX = 0x10000;
                var cp = base.CreateParams;
                // Windows uses the initial caption style to honour the launcher's show/hide request.
                // WM_NCCALCSIZE keeps that area client-drawn throughout startup.
                if (!nativeFrameReady) cp.Style |= WS_CAPTION;
                cp.Style |= WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
                return cp;
            }
        }

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
        private static extern int SetWindowLong(IntPtr window, int index, int value);

        [StructLayout(LayoutKind.Sequential)]
        private struct MinMaxInfo
        {
            public Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
        }

        protected override void WndProc(ref Message m)
        {
            const int WM_GETMINMAXINFO = 0x24, WM_STYLECHANGING = 0x7c, WM_NCCALCSIZE = 0x83, WM_NCHITTEST = 0x84;
            if (nativeFrameReady && m.Msg == WM_STYLECHANGING && m.WParam.ToInt64() == GWL_STYLE)
            {
                // WinForms re-applies the borderless style on state changes. Retain sizing in styleNew.
                base.WndProc(ref m);
                Marshal.WriteInt32(m.LParam, 4, Marshal.ReadInt32(m.LParam, 4) | WS_THICKFRAME);
                return;
            }
            if (m.Msg == WM_GETMINMAXINFO)
            {
                base.WndProc(ref m);
                var screen = Screen.FromHandle(m.HWnd);
                var area = screen.WorkingArea;
                var info = (MinMaxInfo)Marshal.PtrToStructure(m.LParam, typeof(MinMaxInfo));
                info.MaxPosition = new Point(area.Left - screen.Bounds.Left, area.Top - screen.Bounds.Top);
                info.MaxSize = new Point(area.Width, area.Height);
                Marshal.StructureToPtr(info, m.LParam, false);
                return;
            }
            if (m.Msg == WM_NCCALCSIZE)
            {
                m.Result = IntPtr.Zero;
                return;
            }
            if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal)
            {
                var p = PointToClient(new Point(unchecked((int)m.LParam.ToInt64())));
                var edge = Padding.Left;
                var x = p.X < edge ? -1 : p.X >= ClientSize.Width - edge ? 1 : 0;
                var y = p.Y < edge ? -1 : p.Y >= ClientSize.Height - edge ? 1 : 0;
                if (x != 0 || y != 0)
                {
                    // HTTOPLEFT, HTTOP, HTTOPRIGHT / HTLEFT, HTRIGHT / HTBOTTOMLEFT, HTBOTTOM, HTBOTTOMRIGHT
                    int[,] hit = { { 13, 12, 14 }, { 10, 1, 11 }, { 16, 15, 17 } };
                    m.Result = new IntPtr(hit[y + 1, x + 1]);
                    return;
                }
            }
            base.WndProc(ref m);
        }

        private void UpdateFrame()
        {
            if (!IsHandleCreated || closing || WindowState == FormWindowState.Minimized) return;
            var zoomed = WindowState == FormWindowState.Maximized;
            // The narrow hit area belongs to the parent, outside the WebView child window.
            Padding = new Padding(zoomed ? 0 : (int)Math.Ceiling(4 * GetDpiForWindow(Handle) / 96.0));
            if (!pageReady || sentZoom == zoomed || !IsPage(view.CoreWebView2.Source)) return;
            view.CoreWebView2.PostWebMessageAsJson("{\"windowState\":\"" +
                (zoomed ? "maximized" : "normal") + "\"}");
            sentZoom = zoomed;
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (nativeFrameReady && Visible && WindowState != FormWindowState.Minimized)
                maximized = WindowState == FormWindowState.Maximized;
            UpdateFrame();
        }

        private void MoveByHeader(string message)
        {
            if (WindowState == FormWindowState.Minimized) return;
            var grab = Regex.Match(message, @"\Awindow:grab:([0-9]{1,5}):([0-9]{1,5})\z");
            if (grab.Success)
            {
                int across = Int32.Parse(grab.Groups[1].Value);
                int buttons = Int32.Parse(grab.Groups[2].Value);
                if (across > 10000 || buttons > Width) return;
                dragButtonsWidth = buttons;
                var start = Bounds;
                dragScale = GetDpiForWindow(Handle) / 96.0;
                // A maximized drag restores the window under the same fraction of the title bar.
                if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
                dragOrigin = new Point(start.Left + (int)Math.Round((start.Width - Width) * across / 10000.0),
                    start.Top);
                return;
            }
            if (!dragOrigin.HasValue || WindowState != FormWindowState.Normal) return;
            var move = Regex.Match(message, @"\Awindow:move:(-?[0-9]{1,5}):(-?[0-9]{1,5})\z");
            if (!move.Success) return;
            var target = dragOrigin.Value;
            target.Offset((int)Math.Round(Int32.Parse(move.Groups[1].Value) * dragScale),
                (int)Math.Round(Int32.Parse(move.Groups[2].Value) * dragScale));
            var area = Screen.FromRectangle(new Rectangle(target, Size)).WorkingArea;
            // On the left edge the exposed end of the window contains the caption buttons.
            // Keep an additional grip beyond those buttons and the native sizing margin.
            int strip = (int)Math.Ceiling(36 * dragScale);
            int keepRight = Math.Min(Width, dragButtonsWidth + Padding.Right + strip);
            Location = new Point(Math.Max(area.Left - Width + keepRight, Math.Min(area.Right - strip, target.X)),
                Math.Max(area.Top, Math.Min(area.Bottom - strip, target.Y)));
        }

        private void WindowAction(string message)
        {
            switch (message)
            {
                case "window:release":
                    dragOrigin = null;
                    break;
                case "window:minimize":
                    dragOrigin = null;
                    WindowState = FormWindowState.Minimized;
                    break;
                case "window:toggle":
                    dragOrigin = null;
                    WindowState = WindowState == FormWindowState.Maximized
                        ? FormWindowState.Normal : FormWindowState.Maximized;
                    break;
                case "window:close":
                    Close();
                    break;
                default:
                    MoveByHeader(message);
                    break;
            }
        }

        private void Later(Action callback)
        {
            if (closing || IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke((Action)(() => { if (!closing) callback(); })); }
            catch (InvalidOperationException) { }
        }

        private void ActivateWindow()
        {
            if (WindowState == FormWindowState.Minimized)
                WindowState = maximized ? FormWindowState.Maximized : FormWindowState.Normal;
            Show();
            Activate();
            view.Focus();
        }

        private void Fail(string message)
        {
            if (closing || Failed) return;
            Failed = true;
            MessageBox.Show(this, message, "FoxOS", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }

        private static bool IsPage(string url)
        {
            return url == Page || url.StartsWith(Page + "#", StringComparison.Ordinal);
        }

        private async void Initialize(object sender, EventArgs e)
        {
            try
            {
                // Shown runs after the launcher's visibility request. Apply the final frame
                // before maximizing so Windows calculates the same work area as a button click.
                int style = GetWindowLong(Handle, GWL_STYLE);
                SetWindowLong(Handle, GWL_STYLE, (style & ~WS_CAPTION) | WS_THICKFRAME);
                nativeFrameReady = true;
                if (maximized) WindowState = FormWindowState.Maximized;
                subscription = ThreadPool.RegisterWaitForSingleObject(activation,
                    (state, timedOut) => Later(ActivateWindow), null, Timeout.Infinite, false);
                var root = AppDomain.CurrentDomain.BaseDirectory;
                var ui = Path.Combine(root, "ui");
                if (!File.Exists(Path.Combine(ui, "index.html")) || !File.Exists(Path.Combine(root, "app", "desktop.mjs")))
                    throw new FileNotFoundException("请保留解压目录中的 ui、runtime、app 和 DLL 文件。");
                var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(profile, "WebView"));
                if (closing) return;
                await view.EnsureCoreWebView2Async(environment);
                if (closing) return;
                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
                core.Settings.IsPasswordAutosaveEnabled = false;
                core.Settings.IsWebMessageEnabled = true;
                core.SetVirtualHostNameToFolderMapping(Host, ui, CoreWebView2HostResourceAccessKind.Deny);
                core.NavigationStarting += (s, args) => { args.Cancel = !IsPage(args.Uri); };
                core.NewWindowRequested += (s, args) => { args.Handled = true; };
                core.PermissionRequested += (s, args) => { args.State = CoreWebView2PermissionState.Deny; };
                core.ProcessFailed += (s, args) =>
                {
                    if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                        args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                        Later(() => Fail("界面进程已退出，请重开 FoxOS 并核对最近的操作。"));
                };
                core.DownloadStarting += SaveDownload;
                core.NavigationCompleted += (s, args) =>
                {
                    if (args.IsSuccess)
                    {
                        pageReady = true;
                        sentZoom = null;
                        UpdateFrame();
                        view.Focus();
                    }
                    else if (args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                        Later(() => Fail("界面加载失败。请检查解压目录中的 ui 文件夹。"));
                };
                worker = new Worker(root, home,
                    line => Later(() => { if (IsPage(core.Source)) core.PostWebMessageAsJson(line); }),
                    () => Later(() => Fail("本机存储进程已停止。请检查数据目录是否可写，重新打开后核对最近的操作。")));
                core.WebMessageReceived += (s, args) =>
                {
                    if (!IsPage(args.Source) || !IsPage(core.Source)) return;
                    try
                    {
                        var text = args.TryGetWebMessageAsString();
                        if (text != null && text.StartsWith("window:", StringComparison.Ordinal))
                        {
                            if (pageReady && text.Length < 32) Later(() => WindowAction(text));
                            return;
                        }
                        if (worker.Send(text)) return;
                        // The web client sends the correlation ID first. Never echo the rest of a rejected frame.
                        var match = Regex.Match(text ?? "", @"^\{""id"":""([a-zA-Z0-9_-]{1,80})""");
                        if (!match.Success) return;
                        var reason = text.Length > 12 * 1024 * 1024
                            ? "413,\"data\":{\"error\":\"请求过大，单附件上限 8 MiB。\"}"
                            : "429,\"data\":{\"error\":\"本机正在处理其他操作，本次未写入，请稍后重试。\"}";
                        core.PostWebMessageAsJson("{\"id\":\"" + match.Groups[1].Value + "\",\"status\":" + reason + "}");
                    }
                    catch (ArgumentException) { }
                };
                core.Navigate(Page);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Fail("未找到 Microsoft Edge WebView2 运行时。请安装 Windows x64 版 WebView2 Runtime 后再打开 FoxOS。");
            }
            catch (Exception ex)
            {
                Fail("桌面工作台启动失败。请确认已完整解压，且数据目录可写。\n" + ex.Message);
            }
        }

        private void SaveDownload(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            if (closing || !e.DownloadOperation.Uri.StartsWith("blob:https://" + Host + "/", StringComparison.Ordinal))
            {
                e.Cancel = true;
                return;
            }
            e.Handled = true;
            var wait = e.GetDeferral();
            // Native modal dialogs must run outside the WebView2 callback.
            BeginInvoke((Action)(() =>
            {
                try
                {
                    using (var dialog = new SaveFileDialog())
                    {
                        dialog.Title = "FoxOS · 另存为";
                        dialog.FileName = Path.GetFileName(e.ResultFilePath);
                        dialog.OverwritePrompt = true;
                        dialog.RestoreDirectory = true;
                        dialog.Filter = "所有文件 (*.*)|*.*";
                        if (!closing && dialog.ShowDialog(this) == DialogResult.OK)
                            e.ResultFilePath = dialog.FileName;
                        else e.Cancel = true;
                    }
                }
                catch (Exception ex)
                {
                    e.Cancel = true;
                    MessageBox.Show(this, ex.Message, "FoxOS");
                }
                finally { wait.Complete(); }
            }));
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            closing = true;
            if (subscription != null) subscription.Unregister(null);
            var rect = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            try
            {
                File.WriteAllText(PositionFile, String.Join(",", new int[] {
                    rect.Left, rect.Top, rect.Width, rect.Height, maximized ? 1 : 0
                }));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            view.Dispose();
            if (worker != null) worker.Dispose();
            base.OnFormClosed(e);
        }
    }
}
