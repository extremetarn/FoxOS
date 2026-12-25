import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Store, type Tx, MAX_BLOB } from '../src/store.ts'
import { issue, authenticate, hosts, revoke } from '../src/auth.ts'

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('SQLite persists revisions, events and binary evidence across connections and restarts', (t) => {
  const dir = scratch(t)
  const one = new Store(dir),
    two = new Store(dir)
  const data = new Uint8Array([0, 255, 0, 1])
  const hash = one.transact((tx) => {
    tx.put('items', 'id', { name: '算法选型' })
    tx.put('events', 'id', { at: null })
    const a = tx.putBlob('p', data)
    assert.equal(a, tx.putBlob('p', data))
    return a
  })
  assert.deepEqual(
    two.read((tx) => tx.list('items')),
    [{ name: '算法选型' }],
  )
  one.close()
  two.close()
  const three = new Store(dir)
  three.read((tx) => {
    assert.deepEqual(tx.get('events', 'id'), { at: null })
    assert.deepEqual(tx.getBlob('p', hash), data)
    assert.equal(tx.getBlob('q', hash), undefined)
  })
  three.close()
})
test('partial transaction, oversized evidence and escaped transaction are rejected', () => {
  const db = new Store(':memory:')
  let ref: Tx | undefined
  assert.throws(
    () =>
      db.transact((tx) => {
        ref = tx
        tx.put('revisions', 'x', 'r2')
        tx.putBlob('x', new Uint8Array(MAX_BLOB + 1))
      }),
    /8 MiB/,
  )
  assert.throws(() => ref!.put('revisions', 'y', 1), /结束/)
  assert.throws(() => db.transact(async (tx) => tx.put('revisions', 'z', 1)), /同步/)
  assert.deepEqual(
    db.read((tx) => tx.list('revisions')),
    [],
  )
  db.close()
})
test('process exits inside write, SQLite rolls back only the unfinished operation', (t) => {
  const dir = scratch(t)
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
   import {Store} from './src/store.ts'
   const db=new Store(process.env.FOXOS_HOME)
   db.transact(tx=>tx.put('events','1','durable'))
   db.transact(tx=>{ tx.put('events','2','unfinished'); process.exit(44) })
 `,
    ],
    { cwd: new URL('../', import.meta.url), env: { ...process.env, FOXOS_HOME: dir } },
  )
  assert.equal(result.status, 44, result.stderr.toString())
  const db = new Store(dir)
  assert.deepEqual(
    db.read((tx) => tx.list('events')),
    ['durable'],
  )
  db.close()
})
test('individual grants survive a restart, never expose a token in lists and can be revoked', (t) => {
  const dir = scratch(t),
    a = new Store(dir)
  const grant = issue(a, '测试宿主', ['A'])
  const other = issue(a, '测试宿主', '*')
  a.close()
  const b = new Store(dir)
  assert.deepEqual(authenticate(b, grant.token)?.projectIds, ['A'])
  assert.equal(authenticate(b, other.token)?.role, 'agent')
  assert(!JSON.stringify(hosts(b)).includes(grant.token))
  revoke(b, grant.host.id)
  assert.equal(authenticate(b, grant.token), undefined)
  assert.equal(authenticate(b, other.token)?.id, other.host.id)
  b.close()
})

test('savepoint rolls back partial records and bytes, then commits only the rejection', () => {
  const db = new Store(':memory:')
  let digest = ''
  db.transact((tx) => {
    tx.put('events', 'another', { projectId: 'other' })
    assert.throws(
      () =>
        tx.savepoint(() => {
          tx.put('events', 'partial', { projectId: 'p' })
          digest = tx.putBlob('p', Buffer.from('partial'))
          throw Error('rejected')
        }),
      /rejected/,
    )
    tx.put('requests', 'refusal', { projectId: 'p', status: 'rejected' })
  })
  db.read((tx) => {
    assert.equal(tx.getBlob('p', digest), undefined)
    assert.deepEqual(tx.listInProject('events', 'p'), [])
    assert.deepEqual(tx.listInProject('requests', 'p'), [{ projectId: 'p', status: 'rejected' }])
    assert.equal(tx.list('events').length, 1)
  })
  db.close()
})
