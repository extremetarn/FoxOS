import { spawn } from 'node:child_process'
import { Store } from './store.ts'
import { listen } from './http.ts'
import { routes } from './routes.ts'
import { call } from './service.ts'

const db = new Store()
const { url, server } = await listen(db, routes(db, call))
const shutdown = () => {
  server.close(() => db.close())
  server.closeAllConnections()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
console.log('FoxOS 已在本机启动，关闭此窗口即可停止。请勿转发本机登录链接。')
if (process.argv.includes('--open')) {
  const win = process.platform === 'win32'
  const browser = win
    ? spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath ([Console]::ReadLine())'],
        { windowsHide: true },
      )
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url])
  if (win) browser.stdin.end(url + '\n')
  browser.on('error', () => console.log(url))
  browser.on('exit', (code) => {
    if (code) console.log(url)
  })
} else console.log(url)
