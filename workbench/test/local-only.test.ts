import assert from 'node:assert/strict'
import { test } from 'node:test'
import { routes } from '../src/routes.ts'
import { call } from '../src/service.ts'
import { BUCKETS } from '../src/service/types.ts'
import { pool } from './pool-fixture.ts'

test('local workbench: removed operations have no route and cannot change the library', (t) => {
  const p = pool(t)
  const { id } = p.enter()
  const api = routes(p.db, call)
  const version = p.db.version()
  for (const route of ['poolStatus', 'poolImport', 'poolExport', 'poolSync', 'handoff', 'lanStatus']) {
    assert.equal(api(route, { id }), undefined, route)
  }
  assert.equal(p.db.version(), version)
  assert.equal(p.cards(), 1)
})

test('local workbench: historical imported cards remain searchable without linking to local subjects', (t) => {
  const p = pool(t)
  const { id } = p.enter()
  const api = routes(p.db, call)
  const card = () => api('poolCard', { id }) as { localOrigin: boolean }
  assert.equal(card().localOrigin, true)
  const op = p.card(id)!.head
  p.db.transact(tx => tx.put(BUCKETS.exchange, 'remote:' + op, true))
  assert.equal(card().localOrigin, false)
  const found = api('techSearch', { category: '校验与去重', query: '去重' }) as { items: { id: string }[] }
  assert.deepEqual(found.items.map(item => item.id), [id])
})
