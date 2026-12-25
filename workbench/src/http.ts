import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Store } from './store.ts'
import { dispatchOwner, Invalid, sizeLimit, type Api } from './owner.ts'

async function json(req: IncomingMessage): Promise<Record<string, unknown>> {
  let length = 0
  const chunks = []
  for await (const chunk of req) {
    length += chunk.length
    if (length > sizeLimit) throw new Invalid('请求过大，单附件上限 8 MiB')
    chunks.push(chunk)
  }
  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Invalid('需要 JSON 对象')
  return data
}

// The owner session lives only for this local process. No agent token grants browser access.
export async function listen(store: Store, api: Api, port = 0) {
  const secret = randomBytes(32).toString('base64url')
  const expected = Buffer.from('Bearer ' + secret)
  const files = new Map<string, { type: string; data: Buffer }>()
  for (const [path, type] of Object.entries({
    '/': 'text/html',
    '/app.js': 'text/javascript',
    '/app.css': 'text/css',
    '/storage.png': 'image/png',
  })) {
    files.set(path, {
      type,
      data: readFileSync(
        new URL('../dist/' + (path === '/' ? 'index.html' : path.slice(1)), import.meta.url),
      ),
    })
  }
  let host = ''
  const server = createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
    const reply = (status: number, data: unknown) => {
      const body = JSON.stringify(data)
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(body)
    }
    try {
      const url = req.url || ''
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
        return reply(403, { error: '仅限本机工作台' })
      const file = files.get(url)
      if (req.method === 'GET' && url === '/favicon.ico') {
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'GET' && file) {
        res.writeHead(200, { 'Content-Type': file.type })
        res.end(file.data)
        return
      }
      if (req.method !== 'POST' || !url.startsWith('/api/')) return reply(404, { error: '接口不存在' })
      const auth = Buffer.from(req.headers.authorization || '')
      if (auth.length !== expected.length || !timingSafeEqual(auth, expected))
        return reply(401, { error: '会话已失效，请用启动器重新打开工作台' })
      if (req.headers['content-type']?.split(';')[0] !== 'application/json')
        return reply(415, { error: '需要 JSON' })
      const arg = await json(req)
      const route = url.slice(5)
      const result = dispatchOwner(store, api, route, arg)
      if (result === undefined) return reply(404, { error: '找不到记录或操作' })
      reply(200, result)
    } catch (err) {
      if (err instanceof Invalid) reply(400, { error: err.message })
      else reply(500, { error: '本机操作未能确认，请检查存储状态并回查结果。' })
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('无法启动本机服务')
  host = '127.0.0.1:' + address.port
  return { url: 'http://' + host + '/#session=' + secret, server }
}
