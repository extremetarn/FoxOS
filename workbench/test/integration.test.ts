import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { Store, MAX_BLOB } from '../src/store.ts'
import { owner, issue } from '../src/auth.ts'
import { routes } from '../src/routes.ts'
import { call } from '../src/service.ts'

function concurrentUpdate(dir: string, token: string, id: string) {
  return new Promise<string>((resolve, reject) => {
    const script = `
      import {Store} from './src/store.ts'
      import {authenticate} from './src/auth.ts'
      import {call} from './src/service.ts'
      const store=new Store()
      try{
        const actor=authenticate(store,process.env.FOXOS_TOKEN)
        call(store,actor,'write',{projectId:'P01',type:'node',id:'N01',baseRev:1,requestId:process.env.CHANGE_ID,reason:'并行更新',fields:{work:actor.name}})
        console.log('saved')
      }catch(e){console.log(e.code||e.name)}
      finally{store.close()}
    `
    const cp = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('../', import.meta.url),
      windowsHide: true,
      env: { ...process.env, FOXOS_HOME: dir, FOXOS_TOKEN: token, CHANGE_ID: id },
    })
    let output = ''
    cp.stdout.on('data', (chunk) => {
      output += chunk
    })
    cp.once('error', reject)
    cp.once('close', (code) => (code ? reject(Error('child failed')) : resolve(output.trim())))
  })
}

test('independent host processes update a shared project without lost updates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-parallel-'))
  const db = new Store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ui = routes(db, call)
  const reg = (type: string, key: string, extra: object = {}) =>
    ui('register', { type, key, title: key, requestId: key, ...extra })
  reg('project', 'parallel')
  reg('round', 'iteration', { projectId: 'P01' })
  reg('node', 'first-node', {
    projectId: 'P01',
    roundId: 'R01',
    goal: '测试并发',
    done: '旧版可读',
    eventTime: null,
  })
  const a = issue(db, 'A', ['P01']),
    b = issue(db, 'B', ['P01'])
  const before = ui('version', {})
  const outcomes = await Promise.all([
    concurrentUpdate(dir, a.token, 'opA'),
    concurrentUpdate(dir, b.token, 'opB'),
  ])
  assert.deepEqual(outcomes.sort(), ['STALE_BASE', 'saved'])
  assert.notEqual(ui('version', {}), before)
  const snapshot = ui('snapshot', { projectId: 'P01' }) as {
    revisions: { id: string; rev: number; eventTime: string | null }[]
  }
  const versions = snapshot.revisions.filter((r) => r.id === 'N01')
  assert.deepEqual(
    versions.map((v) => v.rev),
    [1, 2],
  )
  assert.equal(versions[0].eventTime, null)
})

test('binary evidence at the limit is retrievable and larger files do not create records', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const { projectId } = call(store, owner, 'register', {
    type: 'project',
    key: 'attachment-limit',
    requestId: 'create',
    title: '附件上限',
  })
  const content = Buffer.alloc(MAX_BLOB, 51)
  const original = call(store, owner, 'attach', {
    projectId,
    name: 'proof.bin',
    contentBase64: content.toString('base64'),
    requestId: 'boundary',
  })
  assert.equal(original.size, MAX_BLOB)
  const blob = store.read((tx) => tx.getBlob(projectId, original.sha256))
  assert(blob && content.equals(blob))
  assert.throws(
    () =>
      call(store, owner, 'attach', {
        projectId,
        name: 'large.bin',
        contentBase64: Buffer.alloc(MAX_BLOB + 1).toString('base64'),
        requestId: 'oversize',
      }),
    { code: 'ATTACHMENT_TOO_LARGE' },
  )
  assert.equal(
    store.read((tx) => tx.list('attachments').length),
    1,
  )
})
