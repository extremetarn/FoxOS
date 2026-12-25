import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { dispatchOwner, Invalid, sizeLimit } from './owner.ts'
import { Store } from './store.ts'
import { routes } from './routes.ts'
import { call } from './service.ts'

// Only the native window owns these pipes. No listener, URL token or file-based request queue.
const db = new Store()
const api = routes(
  db,
  call,
  new URL(import.meta.url.endsWith('.ts') ? './mcp.ts' : './mcp.mjs', import.meta.url),
)
function handle(line: string) {
  let id = ''
  try {
    const msg = JSON.parse(line)
    if (typeof msg?.id !== 'string' || !/^[\w-]{1,80}$/.test(msg.id)) throw new Invalid('请求编号无效')
    id = msg.id
    if (Buffer.byteLength(line) > sizeLimit) throw new Invalid('请求过大，单附件上限 8 MiB')
    if (typeof msg.route !== 'string' || !msg.body || typeof msg.body !== 'object' || Array.isArray(msg.body))
      throw new Invalid('需要操作名称和对象参数')
    const data = dispatchOwner(db, api, msg.route, msg.body)
    if (data === undefined) return { id, status: 404, data: { error: '找不到记录或操作' } }
    return { id, status: 200, data }
  } catch (err) {
    if (err instanceof Invalid || err instanceof SyntaxError)
      return { id, status: 400, data: { error: err instanceof Invalid ? err.message : '请求格式错误' } }
    return { id, status: 500, data: { error: '本机操作未能确认，请检查存储状态并回查结果。' } }
  }
}

try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!process.stdout.write(JSON.stringify(handle(line)) + '\n')) await once(process.stdout, 'drain')
  }
} finally {
  db.close()
}
