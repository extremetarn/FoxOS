// Run the zipped WinForms application in a completely isolated profile.
// The ephemeral WebView2 testing endpoint is set only on the child launched here.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'
import { chromium } from 'playwright-core'

const archive = join(
  process.env.FOXOS_DESKTOP_OUTPUT || fileURLToPath(new URL('../../output/desktop/', import.meta.url)),
  'FoxOS-Windows-x64.zip',
)
const name = 'FoxOS.exe'
const temp = mkdtempSync(join(tmpdir(), 'FoxOS 桌面测试-'))
const root = join(temp, 'FoxOS')
const exe = join(root, name)
const home = join(temp, '隔离档案')
const env = {
  ...process.env,
  FOXOS_HOME: home,
  FOXOS_DESKTOP_PROFILE: join(temp, 'settings'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1',
}
// Start restored on every screen so that the initial button state is predictable.
const settingsKey = createHash('sha256')
  .update(process.env.USERNAME + '|' + resolve(home).toUpperCase())
  .digest('hex')
  .slice(0, 24)
  .toUpperCase()
  .match(/../g)
  .join('-')
mkdirSync(join(env.FOXOS_DESKTOP_PROFILE, settingsKey), { recursive: true })
const positionFile = join(env.FOXOS_DESKTOP_PROFILE, settingsKey, 'window.txt')
const savedPosition = () => readFileSync(positionFile, 'utf8').split(',').map(Number)
writeFileSync(positionFile, '0,0,1200,820,0')
let native,
  browser,
  page,
  generation = 0
const errors = []
const ps = (cmd) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 12000,
  }).trim()
function launch() {
  return spawn(exe, [], { cwd: temp, env, windowsHide: true, stdio: 'ignore' })
}
async function start() {
  env.WEBVIEW2_USER_DATA_FOLDER = join(temp, 'profile')
  const portFile = join(env.WEBVIEW2_USER_DATA_FOLDER, 'EBWebView', 'DevToolsActivePort')
  if (generation++) rmSync(portFile, { force: true })
  native = launch()
  for (let i = 0; i < 160; i++) {
    if (native.exitCode !== null) throw Error('Native host exited before startup: ' + native.exitCode)
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0])
      if (port > 0) {
        try {
          browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 2500 })
          break
        } catch {}
      }
    }
    await delay(100)
  }
  assert.ok(browser, 'No WebView2 test endpoint')
  for (let i = 0; i < 100; i++) {
    page = browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().startsWith('https://foxos.invalid/index.html'))
    if (page) break
    await delay(100)
  }
  assert.ok(page, 'Desktop UI did not load')
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.locator('#root header').waitFor()
  assert.ok(await page.evaluate(() => !!window.chrome?.webview))
  assert.ok(!page.url().includes('#session='))
}
async function stop(useControl = false) {
  if (!native || native.exitCode !== null) return
  const exited = once(native, 'exit')
  const id = native.pid
  const child = ps(
    "(Get-CimInstance Win32_Process -Filter 'ParentProcessId=" +
      id +
      "' | Where-Object Name -eq 'node.exe').ProcessId",
  )
  try {
    if (useControl) {
      await page.getByRole('button', { name: '关闭窗口', exact: true }).evaluate((button) => button.click())
    } else
      ps(`
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class TestFoxWindow {
 public delegate bool Callback(IntPtr h,IntPtr arg);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr arg);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int max);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
 public static void Close(int target){
  EnumWindows((h,arg)=>{
   int p; GetWindowThreadProcessId(h,out p);
   if(p==target){
    var name=new StringBuilder(80);
    GetWindowText(h,name,80);
    if(name.ToString().StartsWith("FoxOS")) PostMessage(h,0x10,IntPtr.Zero,IntPtr.Zero);
   }
   return true;
  },IntPtr.Zero);
 }
}
'@
    [TestFoxWindow]::Close(${id})`)
    for (let i = 0; i < 80 && native.exitCode === null; i++) await delay(100)
    assert.equal(native.exitCode, 0, 'Desktop did not exit cleanly')
    if (/^\d+$/.test(child))
      assert.equal(ps('if(Get-Process -Id ' + child + ' -ErrorAction SilentlyContinue){"still running"}'), '')
  } finally {
    await browser?.close().catch(() => {})
    browser = null
    if (native.exitCode === null) {
      native.kill()
      await exited
    }
    native = null
  }
}
const button = (name) => page.getByRole('button', { name, exact: true }).first().click()
// WebView2's CSS alone cannot tell us whether the containing WinForms window actually moved.
// Send mouse input to this test page only and measure its native parent in physical pixels.
const nativeRect = () =>
  JSON.parse(
    ps(`
    Add-Type -MemberDefinition @'
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool Callback(IntPtr h, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr param);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder text, int max);
    public static int[] Measure(int target) {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      // MainWindowHandle can be zero on a hidden restart. Match this test process only.
      IntPtr h = IntPtr.Zero;
      EnumWindows((window,arg) => {
        int pid;
        GetWindowThreadProcessId(window, out pid);
        if(pid != target) return true;
        var title = new System.Text.StringBuilder(80);
        GetWindowText(window, title, 80);
        if(title.ToString() == "FoxOS · 桌面工作台") h = window;
        return h == IntPtr.Zero;
      }, IntPtr.Zero);
      Rect r;
      if(!GetWindowRect(h, out r)) throw new InvalidOperationException();
      return new int[] {r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, IsZoomed(h) ? 1 : 0};
    }
'@ -Name Frame -Namespace FoxTest
    ConvertTo-Json -Compress -InputObject ([FoxTest.Frame]::Measure(${native.pid}))`),
  )

async function headerPoint(firstVisible = 0) {
  return page.locator('header').evaluate((bar, start) => {
    const y = Math.floor(bar.clientHeight / 2)
    let len = 0,
      longest = 0,
      best
    for (let x = start; x < bar.clientWidth; x++) {
      len = document.elementFromPoint(x, y) === bar ? len + 1 : 0
      if (len > longest) {
        best = { x: Math.round(x - len / 2), y }
        longest = len
      }
    }
    if (longest < 6) throw Error('No usable blank space in title bar')
    return { ...best, width: longest }
  }, firstVisible)
}

async function testHeader(label) {
  const before = nativeRect()
  const { x, y } = await headerPoint()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 48, y + 32)
  await page.mouse.up()
  await page.mouse.move(x + 92, y + 64)
  await delay(180)
  const moved = nativeRect()
  const pt = await headerPoint()
  await page.mouse.dblclick(pt.x, pt.y)
  await delay(250)
  const zoomed = nativeRect()
  console.log(label, { before, moved, zoomed })
  assert.ok(moved[0] > before[0] && moved[1] > before[1], 'Dragging the header must move the native window')
  const scale = await page.evaluate(() => devicePixelRatio)
  assert.ok(Math.abs(moved[0] - before[0] - 48 * scale) <= 2)
  assert.ok(Math.abs(moved[1] - before[1] - 32 * scale) <= 2)
  assert.deepEqual(moved.slice(2), before.slice(2))
  assert.equal(zoomed[4], 1, 'Double-clicking the header must maximize the native window')
  const maxPoint = await headerPoint()
  await page.mouse.dblclick(maxPoint.x, maxPoint.y)
  await delay(250)
  assert.deepEqual(nativeRect(), moved, 'Double-click again must restore the moved window')
}
async function testMaximizedDrag() {
  const normal = nativeRect()
  await button('最大化窗口')
  await page.getByLabel('还原窗口').waitFor()
  const { x, y } = await headerPoint()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 60)
  await page.mouse.up()
  await page.getByLabel('最大化窗口').waitFor()
  const dragged = nativeRect()
  assert.deepEqual(dragged.slice(2), normal.slice(2))
  assert.ok(dragged[1] > 0)
  await page.locator('header .search').click()
  await page.locator('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(nativeRect(), dragged, 'Search must not move or maximize the window')
  console.log('OK: drag down from maximized, preserve normal size, search remains clickable', dragged)
}
async function testHeaderRecovery() {
  const { x, y } = await headerPoint()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(-4000, -4000)
  await page.mouse.up()
  const edge = nativeRect()
  const [scale, left, controlsWidth, viewportWidth] = await page.evaluate(() => [
    devicePixelRatio,
    screen.availLeft,
    document.querySelector('header .windowControls').getBoundingClientRect().width,
    innerWidth,
  ])
  const visible = (edge[0] + edge[2]) / scale - left
  console.log('Left edge', { edge, visible, controlsWidth })
  assert.ok(edge[0] < left * scale, 'Expected a partial overhang')
  assert.ok(visible > controlsWidth, 'Must expose usable header beyond the window buttons')
  // The native resize border on each side lies outside the web viewport.
  const inset = (edge[2] / scale - viewportWidth) / 2
  const grip = await headerPoint(Math.max(0, Math.ceil(left - edge[0] / scale - inset)))
  console.log('Visible blank header width in CSS pixels', grip.width)
  assert.ok(grip.width >= 35, 'Keep a 36px grip next to the controls, allowing for DPI rounding')
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + Math.ceil(left - edge[0] / scale) + 12, grip.y + 12)
  await page.mouse.up()
  const returned = nativeRect()
  assert.ok(returned[0] >= left * scale)
  assert.deepEqual(returned.slice(2), edge.slice(2))
  console.log('OK: dragged back by the exposed blank header', returned)
}
async function testWelcomeScroll() {
  const [x, y, w, h] = nativeRect()
  const resize = (width, height) =>
    ps(`
    Add-Type -MemberDefinition @'
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int height, bool paint);
'@ -Name Resize -Namespace FoxTest
    [void][FoxTest.Resize]::SetThreadDpiAwarenessContext([IntPtr](-4))
    if (![FoxTest.Resize]::MoveWindow((Get-Process -Id ${native.pid}).MainWindowHandle,${x},${y},${width},${height},$true)) {throw 'Test window unavailable'}`)
  try {
    resize(900, 640)
    await page.waitForFunction(() => innerWidth * devicePixelRatio <= 902)
    const state = await page.locator('.welcome').evaluate((welcome) => {
      const body = welcome.querySelector('section')
      const bar = welcome.querySelector('header')
      const controls = bar.querySelector('.windowControls')
      const gap = innerWidth - controls.getBoundingClientRect().right
      // A tall body also exercises scrolling when this test runs at 100% DPI.
      body.firstElementChild.style.minHeight = '120vh'
      body.scrollTop = 100
      welcome.scrollTop = 100
      const result = { gap, bodyScroll: body.scrollTop, headerTop: bar.getBoundingClientRect().top }
      body.firstElementChild.style.removeProperty('min-height')
      return result
    })
    console.log('Scrolled welcome screen at 900 x 640', state)
    assert.ok(Math.abs(state.gap) <= 1 && state.bodyScroll > 0 && state.headerTop === 0)
    await testHeaderRecovery()
  } finally {
    resize(w, h)
  }
}
const fill = (field, text) => page.locator('dialog [name=' + field + ']').fill(text)
const save = async () => {
  await button('保存到本机')
  await page.locator('dialog').waitFor({ state: 'hidden' })
}
try {
  const bytes = readFileSync(archive)
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    readFileSync(archive + '.sha256', 'utf8').split(' ')[0],
  )
  for (const [file, data] of Object.entries(unzipSync(bytes))) {
    const path = resolve(temp, file)
    assert.ok(path.startsWith(root + sep) && !/\.(sqlite|env|log|pdb)\b/.test(file))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  await start()
  console.log('OK: isolated desktop from ZIP, bundled runtime, no session URL')
  const controls = () => page.getByRole('group', { name: '窗口操作' })
  const screenState = () =>
    page.evaluate(() => [innerWidth, innerHeight, screen.availWidth, screen.availHeight])
  await controls().waitFor()
  assert.equal(await controls().getByRole('button').count(), 3)
  if (await controls().getByLabel('还原窗口').count()) await button('还原窗口')
  await controls().getByLabel('最大化窗口').waitFor()
  const restored = await screenState()
  await button('最大化窗口')
  await controls().getByLabel('还原窗口').waitFor()
  await delay(250)
  const full = await screenState()
  console.log('Window sizes (client, available)', restored, full)
  assert.ok(Math.abs(full[0] - full[2]) <= 2 && Math.abs(full[1] - full[3]) <= 2, 'Must respect work area')
  await button('还原窗口')
  await controls().getByLabel('最大化窗口').waitFor()
  await delay(200)
  assert.deepEqual(await screenState(), restored)
  // Inspect the isolated HWND only. No global mouse events or changes to the user's desktop.
  const edges = ps(`
    Add-Type -MemberDefinition @'
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int index);
    [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point p);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    struct Rect { public int Left, Top, Right, Bottom; }
    struct Point { public int X, Y; }
    public static string Inspect(IntPtr h) {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      int style = GetWindowLongW(h, -16);
      if ((style & 0xc00000) != 0 || (style & 0x40000) == 0) return "Unexpected style " + style.ToString("X");
      Rect r;
      GetClientRect(h, out r);
      string result = "";
      foreach(int y in new int[]{ 1, r.Bottom/2, r.Bottom-2 })
        foreach(int x in new int[]{ 1, r.Right/2, r.Right-2 }) {
          if (x==r.Right/2 && y==r.Bottom/2) continue;
          var p = new Point { X=x, Y=y };
          ClientToScreen(h, ref p);
          result += SendMessageW(h, 0x84, IntPtr.Zero, new IntPtr((p.Y << 16) | (p.X & 65535))) + " ";
        }
      return result;
    }
'@ -Name Sizing -Namespace FoxTest
    [FoxTest.Sizing]::Inspect((Get-Process -Id ${native.pid}).MainWindowHandle)`)
  assert.equal(edges, '13 12 14 10 11 16 15 17', 'Expected a captionless window with eight resizing zones')
  console.log('OK: no system caption, all eight resizing zones')
  const oversized = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const channel = window.chrome.webview
        const id = crypto.randomUUID()
        const timer = setTimeout(() => reject(Error('The native bridge did not respond')), 10000)
        function receive({ data }) {
          if (data.id !== id) return
          clearTimeout(timer)
          channel.removeEventListener('message', receive)
          resolve(data.status)
        }
        channel.addEventListener('message', receive)
        channel.postMessage(
          JSON.stringify({ id, route: 'snapshot', body: { pad: 'x'.repeat(12 * 1024 * 1024) } }),
        )
      }),
  )
  assert.equal(oversized, 413)
  await button('最小化窗口')
  const minimized = () =>
    ps(`
    Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);' -Name WindowState -Namespace FoxTest
    [FoxTest.WindowState]::IsIconic((Get-Process -Id ${native.pid}).MainWindowHandle)`)
  assert.equal(minimized(), 'True')
  const again = launch()
  const [code] = await Promise.race([
    once(again, 'exit'),
    delay(8000, null, { ref: false }).then(() => {
      again.kill()
      throw Error('Second instance did not forward activation')
    }),
  ])
  assert.equal(code, 0)
  assert.equal(native.exitCode, null)
  assert.equal(minimized(), 'False')
  console.log('OK: custom controls, maximize, restore, minimize and reactivate')
  await testHeader('Welcome header')
  await testWelcomeScroll()
  await button('技术储备池')
  await page.locator('.poolEmpty h1').waitFor()
  await testHeader('Pool header')
  await page.locator('header').getByRole('button',{name:'收录技术'}).click()
  await page.locator('dialog').getByLabel('最大化窗口').waitFor()
  await button('取消')
  await button('返回')
  await button('思维实验室')
  await page.getByText('从一个情景开始').waitFor()
  await page.locator('.labMain').getByRole('button', { name: '新建命题' }).click()
  await fill('title', '桌面隔离命题')
  await fill('scenario', '同一条记录多次出现')
  await fill('goal', '保留首次出现顺序')
  await button('保存命题')
  await page.getByText('去做 S-01 思维实验').waitFor()
  await page.getByRole('meter', {name:'已验证情景'}).waitFor()
  assert.equal(await page.getByRole('meter').getAttribute('aria-valuenow'), '0')
  await testHeader('Lab header')
  await button('返回工作台')
  console.log('OK: desktop lab before the first project, subject saved, maturity at zero and native header usable')
  await button('新建项目')
  await fill('name', '桌面端试验')
  await page.locator('dialog').getByLabel('最大化窗口').click()
  await page.locator('dialog').getByLabel('还原窗口').click()
  await page.locator('dialog').getByLabel('最大化窗口').waitFor()
  assert.equal(await page.locator('dialog [name=name]').inputValue(), '桌面端试验')
  await save()
  await page.locator('main .heading .write').click()
  await fill('body', '关闭桌面端后还能回到这一条吗？')
  await save()
  await page.getByText('原始想法').first().waitFor()
  const beforeNavigation = nativeRect()
  const currentIdea = page.url()
  const navigation = () => page.getByRole('navigation', { name: '快捷导航' })
  for (const [name, back] of [['思维实验室', '返回工作台'], ['技术储备池', '返回']]) {
    await button('FoxOS 导航')
    await navigation().getByRole('button', { name }).click()
    await button(back)
    await page.getByText('原始想法').first().waitFor()
    assert.equal(page.url(), currentIdea)
  }
  await button('FoxOS 导航')
  await navigation().getByRole('button', { name: '项目设置' }).click()
  await page.locator('dialog .windowControls').waitFor()
  await button('关闭')
  assert.deepEqual(nativeRect(), beforeNavigation)
  console.log('OK: desktop navigation returns to the same idea and preserves window bounds')
  await button('FoxOS 导航')
  await navigation().waitFor()
  await testHeader('Project header')
  await navigation().waitFor({ state: 'hidden' })
  await testMaximizedDrag()
  await testHeaderRecovery()
  const last = page.url()
  assert.match(last, /#P01\/ideas\/I-01/)
  // Dragging back from the edge can leave us on another monitor with a different work area.
  const restoredAtEdge = await screenState()
  const normalRect = nativeRect()
  const viewport = restoredAtEdge.slice(0, 2)
  await stop(true)
  const normalPosition = savedPosition()
  assert.equal(normalPosition[4], 0)
  await start()
  await page.getByText('原始想法').first().waitFor()
  assert.deepEqual(await screenState(), restoredAtEdge)
  assert.deepEqual(nativeRect(), normalRect)
  assert.equal(page.url(), last)
  // Save the pre-maximize bounds separately from the state and restore both across processes.
  await button('最大化窗口')
  await controls().getByLabel('还原窗口').waitFor()
  await delay(250)
  const maximizedAtEdge = await screenState()
  const maxRect = nativeRect()
  assert.deepEqual(maximizedAtEdge.slice(2), restoredAtEdge.slice(2))
  assert.ok(maximizedAtEdge.slice(0, 2).every((n, i) => Math.abs(n - maximizedAtEdge[i + 2]) <= 2))
  assert.equal(maxRect[4], 1)
  await stop(true)
  assert.deepEqual(savedPosition(), [...normalPosition.slice(0, 4), 1])
  await start()
  await controls().getByLabel('还原窗口').waitFor()
  await page.getByText('原始想法').first().waitFor()
  assert.deepEqual(await screenState(), maximizedAtEdge)
  assert.deepEqual(nativeRect(), maxRect)
  assert.equal(page.url(), last)
  await button('还原窗口')
  await controls().getByLabel('最大化窗口').waitFor()
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, viewport)
  assert.deepEqual(await screenState(), restoredAtEdge)
  assert.deepEqual(nativeRect(), normalRect)
  console.log('OK: maximized close, restart, same active view and restored dimensions', viewport)
  await page.locator('main .linkRow', { hasText: '桌面端试验' }).click()
  await page.locator('.project').click()
  await button('查看 FoxOS 规划示例')
  await button('建立回放项目')
  await page.locator('main .entry').first().waitFor()
  assert.equal(await page.locator('main .entry').count(), 4)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  const device = await page.context().newCDPSession(page)
  try {
    for (const width of [498, 600, 621, 847, 1151, 1271, 1440]) {
      await device.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 840,
        deviceScaleFactor: 1,
        mobile: false,
      })
      const result = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
        const group = rect('header .windowControls')
        return [innerWidth, Math.round(group.right), rect('header .archiveButton').right <= group.left, group.top]
      })
      assert.deepEqual(result, [width, width, true, 0])
      await button('FoxOS 导航')
      await navigation().waitFor()
      const bounds = await navigation().boundingBox()
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 840)
      await navigation().getByRole('button', { name: '项目设置' }).click({ trial: true })
      await page.keyboard.press('Escape')
      await navigation().waitFor({ state: 'hidden' })
    }
  } finally {
    await device.send('Emulation.clearDeviceMetricsOverride')
    await device.detach()
  }
  console.log('OK: controls and navigation aligned at seven desktop widths, modal retained on restore')
  if (process.env.FOXOS_QA_OUTPUT) {
    await page.mouse.move(0, 0)
    await page.screenshot({
      path: join(process.env.FOXOS_QA_OUTPUT, 'foxos-desktop.png'),
      animations: 'disabled',
      scale: 'css',
    })
  }
  const cdp = await browser.newBrowserCDPSession()
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' })
  await button('项目档案')
  await button('导出项目档案')
  const saved = join(temp, '工作台 导出.zip')
  const saveDialog = ps(`
  $ErrorActionPreference='Stop'
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TestFoxSave {
 private delegate bool Callback(IntPtr h,IntPtr param);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback action,IntPtr param);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int n);
 public static bool TrySave(int target,string path) {
   bool done=false;
   EnumWindows((h,p)=>{
     int pid; GetWindowThreadProcessId(h,out pid);
     if(pid!=target)return true;
     var title=new StringBuilder(128);
     GetWindowText(h,title,128);
     if(title.ToString()=="FoxOS · 另存为")done=EnterFilename(h,path);
     return !done;
   }, IntPtr.Zero);
   return done;
 }
 [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent,Callback action,IntPtr param);
 [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h,int id);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h,int msg,int n,StringBuilder result);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h,int msg,int n,string text);
 public static bool EnterFilename(IntPtr dialog, string path) {
   bool done=false;
   EnumChildWindows(dialog, (h,p) => {
     var type=new StringBuilder(100);
     GetClassName(h,type,100);
     if(type.ToString()!="Edit")return true;
     var text=new StringBuilder(512);
     SendMessage(h,13,512,text);
     if(GetDlgCtrlID(h)!=1001 || !text.ToString().StartsWith("FoxOS-P02"))return true;
     SendMessage(h,12,0,path);
     SendMessage(h,13,512,text);
     done=text.ToString()==path;
     return false;
   }, IntPtr.Zero);
   return done && PostMessage(dialog,0x111,new IntPtr(1),GetDlgItem(dialog,1));
 }
}
'@
  $path='${saved.replaceAll("'", "''")}'
  for($i=0;$i -lt 60;$i++){
    Start-Sleep -Milliseconds 125
    if([TestFoxSave]::TrySave(${native.pid},$path)){'saved';exit}
  }
  'missing native save dialog'`)
  assert.equal(saveDialog, 'saved')
  for (let i = 0; i < 60 && !existsSync(saved); i++) await delay(100)
  assert.ok(existsSync(saved))
  const project = unzipSync(readFileSync(saved))
  assert.equal(JSON.parse(Buffer.from(project['manifest.json']).toString()).key, 'P02')
  console.log('OK: native Save As dialog, verified extracted project')
  assert.deepEqual(errors, [])
  await stop()
  console.log(
    'OK: single instance, persisted project and active view, planning replay, storage child shutdown',
  )
} catch (e) {
  if (page && !page.isClosed())
    console.error('Current window:', (await page.locator('body').innerText()).slice(0, 350))
  if (native?.pid && native.exitCode === null)
    console.error('Host PID:', native.pid, ps('(Get-Process -Id ' + native.pid + ').MainWindowTitle'))
  throw e
} finally {
  if (native) await stop().catch(() => {})
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
