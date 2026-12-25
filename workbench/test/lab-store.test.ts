import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authenticate, issue, type Actor } from '../src/auth.ts'
import { call } from '../src/service.ts'
import { LAB_SCOPE, type ContextOutput, type LabWriteInput, type ReadOutput, type RegisterOutput } from '../src/service/types.ts'
import { Store } from '../src/store.ts'
import { NOW, proofInput } from './service-fixture.ts'
import { MEASURED, SUBJECT, labTools } from './lab-fixture.ts'

test('lab data lives outside every project and survives reopening the store', (t) => {
  // 独立的临时库，路径里带空格和中文；不碰正式库。凭据是现签的合成凭据。
  const dir = mkdtempSync(join(tmpdir(), 'foxos lab 实验 '))
  const options = { now: () => NOW }
  let db = new Store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = authenticate(db, issue(db, '测试宿主', '*').token) as Actor
  const tools = () => labTools({ db, options })
  const project = call(db, agent, 'register', { type: 'project', requestId: 'p', key: 'demo', title: '示例项目' }, options) as RegisterOutput
  const projectId = project.projectId
  const counts = () => (call(db, agent, 'context', { projectId }, options) as ContextOutput).projects[0].counts
  const events = () => (call(db, agent, 'read', { projectId, type: 'event' }, options) as ReadOutput).total

  tools().pose({ requestId: 's' })
  const proof = tools().labAttach(agent, proofInput({ requestId: 'proof', lab: true }))
  const round: LabWriteInput = { type: 'round', requestId: 'lab-r', id: 'S-01', fields: MEASURED, evidence: [proof.attachmentId] }
  const first = tools().lab(agent, round)
  const digest = createHash('sha256').update('foxos').digest('hex')

  // 实验室不进项目的事件台，不计入项目的记录数，证据字节也不落在项目的范围里。
  const before = [counts(), events()]
  assert.deepEqual(before, [{ nodes: 0, cards: 0, ideas: 0, reports: 0, results: 0, attachments: 0 }, 1])
  assert.equal(JSON.stringify(call(db, agent, 'context', {}, options)).includes('S-01'), false)
  assert.equal(db.read((tx) => tx.getBlob(projectId, digest)), undefined)

  // 关掉重开：题、轮次、证据字节和幂等账本都在，项目的样子没有变。
  db.close()
  db = new Store(dir)
  const seen = tools().labRead(agent, { id: 'S-01' })
  assert.deepEqual(
    [seen.subject?.title, seen.subject?.lastRound, seen.rounds?.length, seen.rounds?.[0].tier, seen.rounds?.[0].fields.measurement?.steps, seen.evidence.map((e) => [e.name, e.size])],
    [SUBJECT.title, 1, 1, '实测', MEASURED.measurement.steps, [['note.txt', 5]]],
  )
  assert.equal(Buffer.from(db.read((tx) => tx.getBlob(LAB_SCOPE, digest)) ?? []).toString(), 'foxos')
  const replay = tools().lab(agent, round)
  assert.deepEqual([replay.replayed, replay.code, replay.round, replay.rev], [true, first.code, 1, 1])
  const next = tools().lab(agent, { type: 'round', requestId: 'lab-next', id: 'S-01', fields: MEASURED, evidence: [proof.sha256] })
  assert.deepEqual([next.round, next.code === first.code, tools().labRead(agent).items[0].rounds.length], [2, false, 2])
  assert.deepEqual([counts(), events()], before)
})
