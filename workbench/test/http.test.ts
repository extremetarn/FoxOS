import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store, home } from '../src/store.ts'
import { listen } from '../src/http.ts'
import { authenticate } from '../src/auth.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { routes } from '../src/routes.ts'
import { call } from '../src/service.ts'

test('local edition uses its own data directory and advertises it to MCP', (t) => {
  const custom = process.env.FOXOS_HOME
  t.after(() => {
    if (custom === undefined) delete process.env.FOXOS_HOME
    else process.env.FOXOS_HOME = custom
  })
  delete process.env.FOXOS_HOME
  const expected = join(homedir(), '.foxos', 'local')
  assert.equal(home(), expected)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const api = routes(db, call)
  assert.deepEqual((api('config', {}) as { env: object }).env, { FOXOS_HOME: expected })
  process.env.FOXOS_HOME = join(expected, 'isolated')
  assert.deepEqual((api('config', {}) as { env: object }).env, { FOXOS_HOME: process.env.FOXOS_HOME })
})

test('browser requires its own session and loopback origin, host tokens are revocable', async (t) => {
  const db = new Store(':memory:')
  const { url, server } = await listen(db, (route, input) => (route === 'check' ? input : undefined))
  t.after(() => {
    server.close()
    server.closeAllConnections()
    db.close()
  })
  const [base, token] = url.split('#session=')
  assert.match(base, /^http:\/\/127\.0\.0\.1:/)
  const post = (path: string, body = {}, auth = token, origin = base.slice(0, -1)) =>
    fetch(base + 'api/' + path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth, Origin: origin },
    })
  assert.equal((await fetch(base)).status, 200)
  assert.equal((await fetch(base + 'src/auth.ts')).status, 404)
  assert.equal((await post('hosts', {}, '')).status, 401)
  assert.equal((await post('hosts', {}, token, 'https://example.invalid')).status, 403)
  assert.equal((await post('hosts', { actor: 'owner' }, 'guess')).status, 401)
  const grant = await (await post('issue', { name: '测试', projectIds: ['P01'] })).json()
  assert.equal(authenticate(db, grant.token)?.id, grant.host.id)
  assert.equal((await post('hosts', {}, grant.token)).status, 401)
  assert.equal((await post('hosts')).headers.get('cache-control'), 'no-store')
  assert.deepEqual(await (await post('check', { ok: true })).json(), { ok: true })
  assert.deepEqual(await (await post('revoke', { id: grant.host.id })).json(), { revoked: true })
  assert.equal(authenticate(db, grant.token), undefined)
})
