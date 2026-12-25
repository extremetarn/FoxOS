// 桌面窗口的桥接通道实测：把包复制到带空格和中文的隔离临时目录，隐藏启动 FoxOS.exe，
// 经真实的 WebView2 桥接送一个 8 MiB 附件并原路取回，再用窗口签发的配置拉起 MCP 交叉核对。
// 临时调试端口只对这里启动的子进程生效。只用临时目录和合成凭据，不读取也不打印凭据，不动打包产物。
// 用法：node test/desktop-bridge.mjs。包不在默认位置时用 FOXOS_DESKTOP_DIR 指定。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const MIB = 1024 * 1024
const source = resolve(process.env.FOXOS_DESKTOP_DIR ?? join(
  process.env.FOXOS_DESKTOP_OUTPUT || fileURLToPath(new URL('../../output/desktop/', import.meta.url)), 'FoxOS',
))
assert.ok(existsSync(join(source, 'FoxOS.exe')), '找不到桌面包，请先打包或用 FOXOS_DESKTOP_DIR 指定：' + source)

const { Store } = await import(new URL('../src/store.ts', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'FoxOS 桥接复核 '))
const pkg = join(root, 'FoxOS 桌面版')
const home = join(root, '档案')
const settings = join(root, '窗口设置')
cpSync(source, pkg, { recursive: true })

// 宿主按「用户名加数据目录」的摘要建设置目录。预先放一份正常的窗口位置，它就不会在加载时
// 按屏幕尺寸把窗口最大化，以隐藏方式启动的窗口才不会出现在屏幕上。
const key = createHash('sha256').update(process.env.USERNAME + '|' + resolve(home).toUpperCase()).digest('hex').slice(0, 24).toUpperCase().match(/../g).join('-')
mkdirSync(join(settings, key), { recursive: true })
writeFileSync(join(settings, key, 'window.txt'), '0,0,900,640,0')

const ps = (command) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim()
const native = spawn(join(pkg, 'FoxOS.exe'), [], {
  cwd: root,
  env: {
    ...process.env,
    FOXOS_HOME: home,
    FOXOS_DESKTOP_PROFILE: settings,
    WEBVIEW2_USER_DATA_FOLDER: join(settings, 'WebView'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1',
  },
  windowsHide: true,
  stdio: 'ignore',
})
let browser
let mcp
let repo
try {
  const portFile = join(settings, 'WebView', 'EBWebView', 'DevToolsActivePort')
  for (let i = 0; i < 200 && !browser; i++) {
    if (native.exitCode !== null) throw Error('FoxOS.exe 启动后即退出，退出码 ' + native.exitCode)
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0])
      if (port > 0) browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 2500 }).catch(() => undefined)
    }
    if (!browser) await delay(100)
  }
  assert.ok(browser, '没有拿到 WebView2 的临时调试端口')
  let page
  for (let i = 0; i < 100 && !page; i++) {
    page = browser.contexts()[0]?.pages().find((p) => p.url().startsWith('https://foxos.invalid/index.html'))
    if (!page) await delay(100)
  }
  assert.ok(page, '桌面界面没有加载')
  await page.locator('#root header').waitFor()
  // 以隐藏方式启动：主窗口不应出现在屏幕和任务栏上。万一露出来，先代为隐藏再报错。
  const shown = ps(`
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class FoxBridgeHide {
 [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
 public static void Hide(IntPtr h) { ShowWindow(h, 0); }
}
'@
    $h=(Get-Process -Id ${native.pid}).MainWindowHandle
    if($h -ne 0){[FoxBridgeHide]::Hide($h);'visible'}else{'hidden'}`)
  assert.equal(shown, 'hidden', '窗口没有保持隐藏，已代为隐藏')
  await page.evaluate(() => {
    window.__foxProbe = (route, body) =>
      new Promise((ok, fail) => {
        const id = crypto.randomUUID()
        const timer = setTimeout(() => {
          window.chrome.webview.removeEventListener('message', listen)
          fail(Error('桥接 90 秒内没有应答：' + route))
        }, 90000)
        const listen = ({ data }) => {
          if (data?.id !== id) return
          clearTimeout(timer)
          window.chrome.webview.removeEventListener('message', listen)
          ok(data)
        }
        window.chrome.webview.addEventListener('message', listen)
        window.chrome.webview.postMessage(JSON.stringify({ id, route, body }))
      })
  })
  const bridge = (route, body = {}) => page.evaluate(([route, body]) => window.__foxProbe(route, body), [route, body])
  const started = Date.now()
  const config = (await bridge('config')).data
  assert.equal(resolve(config.command), resolve(pkg, 'runtime', 'node.exe'), '窗口给出的应是副本包内的 node.exe')
  assert.equal(resolve(config.args[0]), resolve(pkg, 'app', 'mcp.mjs'), '窗口给出的应是副本包内的 mcp.mjs')
  assert.equal(config.env.FOXOS_HOME, resolve(home))
  assert.deepEqual((await bridge('hosts')).data, [])
  const projectId = (await bridge('register', { requestId: 'window-p', type: 'project', key: 'window-bridge', title: '窗口桥接复核' })).data.id
  assert.equal(projectId, 'P01')
  await bridge('register', { projectId, requestId: 'window-r', type: 'round', key: 'sprint', title: '第 1 轮' })

  // 8 MiB 附件：网页 → 宿主 → 存储，再原路取回，在页面里核对摘要。
  const bytes = Buffer.alloc(8 * MIB)
  for (let offset = 0; offset < bytes.length; offset += 4096) bytes.writeUInt32LE(offset, offset)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const uploadStarted = Date.now()
  const sent = await bridge('attach', { projectId, requestId: 'window-big', name: '窗口上传.bin', contentBase64: bytes.toString('base64') })
  const uploadMs = Date.now() - uploadStarted
  assert.deepEqual([sent.status, sent.data.size, sent.data.sha256], [200, bytes.length, digest])
  const downloadStarted = Date.now()
  const back = await page.evaluate(
    async ([projectId, sha256]) => {
      const answer = await window.__foxProbe('evidence', { projectId, sha256 })
      const binary = atob(answer.data.base64)
      const buffer = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i)
      const hash = await crypto.subtle.digest('SHA-256', buffer)
      return { status: answer.status, size: buffer.length, sha256: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('') }
    },
    [projectId, digest],
  )
  const downloadMs = Date.now() - downloadStarted
  assert.deepEqual(back, { status: 200, size: bytes.length, sha256: digest })

  // 中文经过宿主的两条管道后原样往返。
  const text = '断电后还能读吗？附件名、说明和正文都含中文与符号「」【】→。'
  const note = (await bridge('attach', { projectId, requestId: 'window-text', name: '说明（中文）.txt', note: text, contentBase64: Buffer.from(text).toString('base64') })).data
  assert.equal(note.name, '说明（中文）.txt')
  assert.equal(Buffer.from((await bridge('evidence', { projectId, sha256: note.sha256 })).data.base64, 'base64').toString('utf8'), text)

  // 窗口签发的配置与凭据能拉起 MCP，两边互相读得到。
  const grant = (await bridge('issue', { name: '窗口桥接宿主', projectIds: [projectId] })).data
  mcp = new Client({ name: 'foxos-desktop-bridge', version: '1.0' })
  await mcp.connect(new StdioClientTransport({ command: config.command, args: config.args, env: { ...config.env, FOXOS_TOKEN: grant.token } }))
  const invoke = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: args })
    assert.ok(!result.isError, result.structuredContent?.error?.message || 'MCP 调用失败：' + name)
    return result.structuredContent
  }
  assert.equal((await invoke('read', { projectId, id: note.attachmentId })).items[0].name, '说明（中文）.txt')
  const idea = await invoke('write', { projectId, requestId: 'mcp-idea', type: 'idea', fields: { text: '窗口上传的附件在 MCP 这边也能引用吗？', link: { type: 'project', id: projectId } } })
  const seen = await bridge('read', { projectId, id: idea.id })
  assert.deepEqual((await bridge('poolIndex', {})).data.items, [])
  const poolQuery = await mcp.callTool({name:'techSearch', arguments:{query:'去重'}})
  assert.equal(JSON.parse(poolQuery.content[0].text).total, 0)
  assert.equal((await bridge('poolStatus', {})).data.pending, 0)
  assert.deepEqual([seen.status, seen.data.revision.fields.text, seen.data.revision.actor.id], [200, '窗口上传的附件在 MCP 这边也能引用吗？', grant.host.id])

  // 关闭窗口：存储进程随之退出，数据留在盘上。
  const child = ps(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${native.pid}" | Where-Object Name -eq 'node.exe').ProcessId`)
  assert.match(child, /^\d+$/, '应有一个存储子进程在运行')
  ps(`
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FoxBridgeClose {
 public delegate bool Callback(IntPtr h, IntPtr arg);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr arg);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
 [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int max);
 [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
 public static void Close(int target) {
  EnumWindows((h, arg) => {
   int p; GetWindowThreadProcessId(h, out p);
   if (p == target) {
    var name = new StringBuilder(80);
    GetWindowText(h, name, 80);
    if (name.ToString().StartsWith("FoxOS")) PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
   }
   return true;
  }, IntPtr.Zero);
 }
}
'@
    [FoxBridgeClose]::Close(${native.pid})`)
  let giveUp
  const [code] = await Promise.race([once(native, 'exit'), new Promise((done) => (giveUp = setTimeout(() => done([null]), 15000)))])
  clearTimeout(giveUp)
  assert.equal(code, 0, '关闭窗口后应正常退出')
  assert.equal(ps(`if(Get-Process -Id ${child} -ErrorAction SilentlyContinue){'running'}`), '', '存储子进程应已退出')
  await browser.close().catch(() => {})
  browser = undefined
  repo = new Store(home)
  const kept = repo.read((tx) => ({
    attachments: tx.list('attachments').map((a) => a.sha256),
    ideas: tx.list('records').filter((r) => r.type === 'idea').map((r) => r.id),
  }))
  assert.deepEqual(kept, { attachments: [digest, note.sha256], ideas: [idea.id] })
  console.log(`OK: hidden desktop window — 8 MiB through the WebView2 bridge (upload ${uploadMs} ms, download ${downloadMs} ms), Chinese round trip, MCP from the window's own config (${shown}, total ${Date.now() - started} ms)`)
} finally {
  await mcp?.close()
  repo?.close()
  await browser?.close().catch(() => {})
  if (native.exitCode === null && native.signalCode === null) {
    native.kill()
    await once(native, 'exit')
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
