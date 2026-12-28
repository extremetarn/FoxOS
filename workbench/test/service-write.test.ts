import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authenticate, issue, owner } from '../src/auth.ts'
import { call } from '../src/service.ts'
import { computeValidation } from '../src/service/validation.ts'
import { Store } from '../src/store.ts'
import type { Actor, Attachment, CardFields, ContextOutput, EventRow, IdeaFields, Level, ReportFields, WriteOutput } from '../src/service/types.ts'
import { NOW, append, atLevel, card, fixture, idea, proofInput, receiptFields, report, resultInput, seed } from './service-fixture.ts'

test('a request id belongs to one piece of content: retries replay it, other content is refused, refusals stay on record', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-ledger-'))
  const f = fixture(t, '*', dir)
  seed(f)
  const input = card()
  const first = f.write(f.agent, input)
  const again = f.write(f.agent, input)
  assert.equal(again.replayed, true)
  assert.deepEqual({ ...again, replayed: undefined }, { ...first, replayed: undefined })

  const reused = f.fails(f.agent, 'write', card({ fields: receiptFields }))
  assert.equal(reused.code, 'REQUEST_ID_REUSED')
  assert.equal(reused.details?.code, first.code)
  assert.equal(reused.toJSON().state, '未写入')

  // 入参不对不入账：修正后沿用原编号，取号也不留空洞。
  const number = Number(first.code.slice(2))
  for (const title of ['', '存储模块']) {
    const broken = f.fails(f.agent, 'write', card({ requestId: 'broken', fields: { ...receiptFields, title } }))
    assert.equal(broken.code, 'NEEDS_INPUT')
    assert.ok(broken.fields?.includes('title'))
    assert.equal(broken.retryable, true)
  }
  const fixed = f.write(f.agent, card({ requestId: 'broken', fields: receiptFields }))
  assert.equal(fixed.code, `W-${String(number + 1).padStart(2, '0')}`)
  assert.equal(fixed.id, 'DB-02')

  // 换一个连接重开，账本还在，重发仍得到原回执。
  const reopened = new Store(dir)
  t.after(() => {
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const actor = authenticate(reopened, f.grant.token) as Actor
  const persisted = call(reopened, actor, 'write', input, { now: () => NOW }) as WriteOutput
  assert.equal(persisted.replayed, true)
  assert.equal(persisted.id, first.id)
  assert.equal(persisted.code, first.code)
  assert.equal(f.read(f.agent, { id: first.id, history: true }).history?.length, 1)
  const written = f.read(f.agent, { type: 'event' }).items.filter((e): e is EventRow => 'text' in e && String(e.text).includes('SQLite'))
  assert.equal(written.length, 2)
})

test('an outdated base revision is refused with the current one, nothing is written, and the refusal can be looked up', (t) => {
  const f = fixture(t)
  seed(f)
  const c = f.write(f.agent, card())
  const second = f.write(f.agent, append(c.id, 1, 'c2', { decide: '无须单独部署数据库' }))
  assert.deepEqual([second.rev, second.prevRev], [2, 1])

  const stale = f.fails(f.agent, 'write', append(c.id, 1, 'c3', { decide: '基于旧版的改动' }))
  assert.equal(stale.code, 'STALE_BASE')
  assert.deepEqual(stale.details, { id: c.id, currentRev: 2 })
  assert.equal(stale.toJSON().state, '未写入')
  assert.equal(stale.retryable, false)
  const looked = f.result(f.agent, 'c3')
  assert.equal(looked.status, 'rejected')
  assert.equal((looked.error as { code: string }).code, 'STALE_BASE')
  assert.equal(looked.retryable, false)
  assert.equal(f.fails(f.agent, 'write', append(c.id, 1, 'c3', { decide: '基于旧版的改动' })).code, 'STALE_BASE')
  assert.equal(f.fails(f.agent, 'write', append(c.id, 1, 'c3', { decide: '换了内容' })).code, 'REQUEST_ID_REUSED')

  // 基准和理由缺一不可；缺了不入账，补上后沿用原编号。
  assert.deepEqual(f.fails(f.agent, 'write', { type: 'card', id: c.id, requestId: 'c4', reason: '有了进展', fields: { impl: '已实现' } }).fields, ['baseRev'])
  assert.deepEqual(f.fails(f.agent, 'write', { type: 'card', id: c.id, requestId: 'c4', baseRev: 2, fields: { impl: '已实现' } }).fields, ['reason'])
  assert.equal(f.write(f.agent, { type: 'card', id: c.id, requestId: 'c4', baseRev: 2, reason: '补实现状态', fields: { impl: '已实现' } }).rev, 3)
  assert.equal(f.result(f.agent, 'c4').status, 'done')
  assert.deepEqual(
    f.read(f.agent, { id: c.id, history: true }).history?.map((h) => h.rev),
    [1, 2, 3],
  )
})

test('evidence must exist before a revision that cites it is published; either the id or the full digest finds it', (t) => {
  const f = fixture(t)
  seed(f)
  const missing = f.fails(f.agent, 'write', card({ requestId: 'cited', evidence: ['A-0000000000000000'] }))
  assert.equal(missing.code, 'MISSING_EVIDENCE')
  assert.deepEqual(missing.details, { missing: ['A-0000000000000000'] })
  assert.equal(missing.toJSON().state, '待补充')
  assert.equal(f.read(f.agent, { type: 'card' }).total, 0)

  const proof = f.attach(f.agent, proofInput())
  const byId = f.write(f.agent, card({ requestId: 'by-id', evidence: [proof.attachmentId] }))
  const byDigest = f.write(f.agent, card({ requestId: 'by-digest', fields: receiptFields, evidence: [proof.sha256.toUpperCase()] }))
  assert.deepEqual([byId.id, byDigest.id], ['DB-01', 'DB-02'])
  assert.deepEqual(
    f.read(f.agent, { id: byDigest.id }).linked?.evidence.map((e) => e.id),
    [proof.attachmentId],
  )

  const byAttachment = f.read(f.agent, { id: proof.attachmentId })
  assert.equal(byAttachment.items.length, 1)
  assert.equal((byAttachment.items[0] as Attachment).sha256, proof.sha256)
  assert.equal(f.read(f.agent, { id: proof.sha256 }).linked?.evidence[0]?.id, proof.attachmentId)
  assert.equal(f.result(f.agent, 'cited').status, 'rejected')
})

test('decisions reserved for the owner are reported as pending, and the decider is recorded apart from the writer', (t) => {
  const f = fixture(t)
  seed(f)
  const first = f.write(f.agent, idea('能不能只用文件？', { requestId: 'raise', fields: { needsOwnerDecision: true } }))
  assert.equal(first.id, 'I-01')
  const step = (requestId: string, baseRev: number, fields: Record<string, unknown>) => ({ type: 'idea' as const, id: first.id, baseRev, requestId, reason: '有了进展', fields })
  const refuse = (requestId: string, baseRev: number, fields: Record<string, unknown>) => f.fails(f.agent, 'write', step(requestId, baseRev, fields))
  const pending = refuse('decide', 1, { status: '已采纳' })
  assert.equal(pending.code, 'NEEDS_OWNER')
  assert.deepEqual([pending.toJSON().state, pending.toJSON().retryable], ['待确认', false])
  assert.equal(refuse('clear', 1, { needsOwnerDecision: false }).code, 'NEEDS_OWNER')
  assert.equal(f.read(f.agent, { id: first.id }).record?.rev, 1)
  assert.equal(f.result(f.agent, 'decide').status, 'rejected')

  assert.equal(f.write(owner, step('owner-1', 1, { status: '已采纳', needsOwnerDecision: false })).rev, 2)
  const decision = f.read(f.agent, { id: first.id }).revision
  assert.deepEqual([(decision?.fields as IdeaFields).status, decision?.actor.role, decision?.decidedBy?.role], ['已采纳', 'owner', 'owner'])

  // 表过态之后，助手按结论登记落实；经手人和决定人都是助手，界面上分得清。
  assert.equal(f.write(f.agent, step('carry', 2, { status: '已落实', note: '已改为文件存储' })).rev, 3)
  assert.equal(f.read(f.agent, { id: first.id }).revision?.decidedBy?.id, f.agent.id)

  // 原话不能改写，补充写进说明。
  assert.deepEqual(refuse('rewrite', 3, { text: '改写后的原话' }).fields, ['text'])
  assert.equal(f.write(f.agent, step('reopen', 3, { step: '重开' })).rev, 4)
  assert.equal((f.read(f.agent, { id: first.id }).revision?.fields as IdeaFields).status, '待答')

  // 把节点置为已完成同样要负责人。
  const finish = { type: 'node' as const, id: 'N01', baseRev: 1, reason: '验收', fields: { status: 'done' } }
  assert.equal(f.fails(f.agent, 'write', { ...finish, requestId: 'done' }).code, 'NEEDS_OWNER')
  assert.equal(f.write(owner, { ...finish, requestId: 'owner-done' }).rev, 2)
})

test('the owner’s level correction holds, and an agent may only raise a level', (t) => {
  const f = fixture(t)
  seed(f)
  const c = f.write(f.agent, card({ level: '内部' }))
  assert.equal(f.read(f.agent, { id: c.id }).record?.level, '内部')
  assert.equal(f.fails(f.agent, 'write', atLevel(c.id, 1, 'down', '普通')).code, 'LEVEL_LOCKED')
  assert.equal(f.write(f.agent, atLevel(c.id, 1, 'up', '受限')).rev, 2)
  assert.equal(f.write(owner, atLevel(c.id, 2, 'owner', '普通')).rev, 3)
  const corrected = f.read(f.agent, { id: c.id }).record
  assert.deepEqual([corrected?.level, corrected?.levelBy?.role], ['普通', 'owner'])
  assert.equal(f.fails(f.agent, 'write', atLevel(c.id, 3, 'locked', '内部')).code, 'LEVEL_LOCKED')
  assert.equal(f.write(f.agent, append(c.id, 3, 'after', { impl: '已实现' })).rev, 4)
  assert.deepEqual(f.fails(f.agent, 'write', card({ requestId: 'odd', level: '机密' as Level })).fields, ['level'])
})

test('the validation summary follows the latest result of every case and cannot be written by hand', (t) => {
  const f = fixture(t)
  seed(f)
  const c = f.write(f.agent, card())
  assert.deepEqual([c.validation?.status, c.validation?.untested, c.validation?.total], ['待验证', 2, 2])

  const proof = f.attach(f.agent, proofInput())
  const pass = (requestId: string, caseKey: string) => resultInput(c.id, caseKey, 'pass', { requestId, evidence: [proof.attachmentId] })
  // 通过要带证据，失败和证据不足要写明现象。
  assert.deepEqual(f.fails(f.agent, 'write', resultInput(c.id, 'offline', 'pass', { requestId: 'bare' })).fields, ['evidence'])
  const first = f.write(f.agent, pass('pass-offline', 'offline'))
  assert.deepEqual([first.validation?.status, first.validation?.passed, first.validation?.untested], ['待验证', 1, 1])
  const failed = f.write(f.agent, resultInput(c.id, 'restart', 'fail', { fields: { note: '重启后索引丢失' } }))
  assert.deepEqual([failed.validation?.status, failed.validation?.failed], ['验证不通过', 1])
  assert.equal(f.write(f.agent, pass('pass-restart', 'restart')).validation?.status, '验证通过')
  assert.deepEqual(
    f.read(f.agent, { id: c.id }).linked?.results.map((r) => r.head.id),
    ['V-01', 'V-02', 'V-03'],
  )
  assert.deepEqual(f.fails(f.agent, 'write', resultInput(c.id, 'offline', 'insufficient', { requestId: 'thin' })).fields, ['note'])
  assert.deepEqual(f.fails(f.agent, 'write', resultInput(c.id, 'restart', 'fail', { requestId: 'silent' })).fields, ['evidence'])

  // 结果指向已存在的场景和版本，旧结果不改。
  assert.deepEqual(f.fails(f.agent, 'write', resultInput(c.id, 'nope', 'untested', { requestId: 'case' })).fields, ['caseKey'])
  assert.deepEqual(f.fails(f.agent, 'write', resultInput(c.id, 'offline', 'untested', { requestId: 'rev', fields: { cardRev: 2 } })).fields, ['cardRev'])
  assert.deepEqual(f.fails(f.agent, 'write', { type: 'result', id: 'V-01', baseRev: 1, requestId: 'edit', reason: '改结论', fields: { note: '改成通过' } }).fields, ['id'])
  // 汇总不能手填。
  assert.deepEqual(f.fails(f.agent, 'write', card({ requestId: 'hand', fields: { validation: '验证通过' } })).fields, ['validation'])

  // 卡改了之后旧结果不算数，要复核；旧版本的结论保持原样。
  const revised = f.write(f.agent, append(c.id, 1, 'revise', { decide: '换一种日志方式' }))
  assert.deepEqual([revised.validation?.status, revised.validation?.stale], ['待验证', true])
  assert.equal(f.read(f.agent, { id: c.id, rev: 1 }).validation?.status, '验证通过')

  assert.deepEqual(computeValidation([], [], false), { status: '未测', stale: false, passed: 0, failed: 0, untested: 0, insufficient: 0, total: 0, cases: [] })
  const untested = { cardId: c.id, cardRev: 1, caseKey: 'offline', outcome: 'untested' as const, env: null, note: null }
  assert.equal(computeValidation([{ key: 'offline', name: '离线可用' }], [{ fields: untested, at: NOW, evidence: [] }], false).untested, 1)
})

test('a record joins the round of what it relates to, and every revision keeps the node it was attached to', (t) => {
  const f = fixture(t)
  const s = seed(f)
  const next = f.register(f.agent, { type: 'round', requestId: 'r2', key: 'harden', title: '第 2 轮' })
  const ship = f.register(f.agent, { type: 'node', requestId: 'n3', key: 'ship', title: '加固', done: '断电不丢数据', roundId: next.id })
  const roundOf = (id: string) => f.read(f.agent, { id }).record?.roundId

  const follows = f.write(f.agent, card({ requestId: 'follows', fields: { nodeId: ship.id } }))
  assert.equal(roundOf(follows.id), next.id)
  assert.deepEqual(f.fails(f.agent, 'write', card({ requestId: 'clash', roundId: s.r.id, fields: { ...receiptFields, nodeId: ship.id } })).fields, ['roundId'])
  const explicit = f.write(f.agent, card({ requestId: 'explicit', roundId: s.r.id }))
  assert.equal(roundOf(explicit.id), s.r.id)
  const check = f.register(f.agent, { type: 'node', requestId: 'n4', key: 'check', title: '复核选型', done: '确认恢复策略' })
  assert.equal(roundOf(check.id), next.id)
  const latest = f.write(f.agent, card({ requestId: 'latest', fields: { ...receiptFields, nodeId: check.id } }))
  assert.equal(roundOf(latest.id), next.id)

  const asked = f.write(f.agent, idea('断电后还能读吗？', { requestId: 'asked', fields: { link: { type: 'card', id: explicit.id } } }))
  assert.equal(roundOf(asked.id), s.r.id)
  const proof = f.attach(f.agent, proofInput())
  f.write(f.agent, resultInput(explicit.id, 'offline', 'pass', { evidence: [proof.attachmentId] }))
  assert.equal(roundOf('V-01'), s.r.id)
  // 追加修订不挪动所属轮次。
  assert.deepEqual(f.fails(f.agent, 'write', append(explicit.id, 1, 'move', {}, { roundId: next.id })).fields, ['roundId'])

  // 既不能跨轮次改挂，也不能将卡片从节点解绑。两次拒绝都不改变关联和版本。
  for (const nodeId of [s.choose.id, null]) {
    const error = f.fails(f.agent, 'write', append(follows.id, 1, 'move-' + nodeId, { nodeId }))
    assert.equal(error.code, 'NEEDS_INPUT')
    assert.ok(error.fields?.includes('nodeId'))
  }
  assert.deepEqual(f.read(f.agent, { id: ship.id }).linked?.cards?.map((x) => x.head.id), [follows.id])
  assert.deepEqual(f.read(f.agent, { id: s.choose.id }).linked?.cards?.map((x) => x.head.id), [explicit.id])

  // 允许纠正本轮关联。旧版本仍指向当时的节点。
  assert.equal(f.write(f.agent, append(follows.id, 1, 'correct', { nodeId: check.id })).rev, 2)
  const now = f.read(f.agent, { id: follows.id })
  assert.deepEqual([(now.revision?.fields as CardFields).nodeId, now.record?.nodeId, now.record?.roundId], [check.id, check.id, next.id])
  assert.equal((f.read(f.agent, { id: follows.id, rev: 1 }).revision?.fields as CardFields).nodeId, ship.id)
  assert.deepEqual(f.read(f.agent, { id: ship.id }).linked?.cards, [])
  assert.deepEqual(
    f.read(f.agent, { id: check.id }).linked?.cards?.map((x) => x.head.id),
    [follows.id, latest.id],
  )
})

test('event time is the caller’s only when it carries a timezone; an unknown time stays empty', (t) => {
  const f = fixture(t)
  seed(f)
  const node = (requestId: string, eventTime?: string | null) =>
    f.register(f.agent, { type: 'node', requestId, key: requestId, title: requestId, done: '可回读', eventTime }).id
  const time = (id: string) => {
    const r = f.read(f.agent, { id }).revision
    return [r?.eventTime, r?.timeSource]
  }
  assert.deepEqual(time(node('now')), [NOW, 'server'])
  assert.deepEqual(time(node('past', null)), [null, 'unknown'])
  assert.deepEqual(time(node('dated', '2026-12-24T10:32:00+08:00')), ['2026-12-24T02:32:00.000Z', 'caller'])
  assert.deepEqual(
    f.fails(f.agent, 'register', { type: 'node', requestId: 'zoneless', key: 'zoneless', title: 'zoneless', done: '可回读', eventTime: '2026-12-24 10:32' }).fields,
    ['eventTime'],
  )
})

test('a report keeps the revisions it cited, even after the cited records move on', (t) => {
  const f = fixture(t)
  seed(f)
  const c = f.write(f.agent, card())
  const cited = f.write(f.agent, idea('要不要换成文件？', { requestId: 'cited' }))
  const first = f.write(f.agent, report([{ id: c.id }, { id: cited.id, rev: 1 }]))
  assert.equal(first.id, 'RP-01')
  f.write(f.agent, append(c.id, 1, 'revise', { decide: '补充对照' }))
  f.write(f.agent, { type: 'idea', id: cited.id, baseRev: 1, requestId: 'answer', reason: '答复', fields: { step: '分析', note: '文件在断电时更稳' } })
  assert.equal(f.write(f.agent, { type: 'report', id: first.id, baseRev: 1, requestId: 'rp2', reason: '补一句结论', fields: { result: '存储方案可用，断电场景待测' } }).rev, 2)

  const refsOf = (rev: number) => (f.read(f.agent, { id: first.id, rev }).revision?.fields as ReportFields).refs
  assert.deepEqual(refsOf(1), [
    { id: c.id, rev: 1 },
    { id: cited.id, rev: 1 },
  ])
  assert.deepEqual(refsOf(2), refsOf(1))

  const unknown = f.fails(f.agent, 'write', report([{ id: 'DB-09' }], { requestId: 'ghost' }))
  assert.deepEqual([unknown.code, unknown.toJSON().state], ['BAD_REFERENCE', '待补充'])
  assert.deepEqual(f.fails(f.agent, 'write', report([{ id: c.id, rev: 9 }], { requestId: 'future' })).details, { id: c.id, currentRev: 2 })
  assert.equal(f.read(f.agent, { type: 'report' }).total, 1)
  assert.deepEqual(f.fails(f.agent, 'write', report([{ id: c.id }], { requestId: 'extra', fields: { summary: '手写汇总' } })).fields, ['summary'])
})

test('identity and scope come from the credential, never from the request body', (t) => {
  const f = fixture(t)
  seed(f)
  f.register(f.agent, { type: 'project', requestId: 'p2', key: 'other', title: '另一个项目' })
  const narrow = authenticate(f.db, issue(f.db, '只管一个项目', ['P01']).token) as Actor

  assert.equal(f.fails(narrow, 'read', { projectId: 'P02' }).code, 'FORBIDDEN')
  assert.equal(f.fails(narrow, 'write', card({ projectId: 'P02' })).code, 'FORBIDDEN')
  assert.equal(f.fails(narrow, 'register', { type: 'project', requestId: 'new', key: 'third', title: '第三个' }).code, 'FORBIDDEN')
  assert.equal(f.read(narrow, { type: 'node' }).items.length, 2)
  const ctx = call(f.db, narrow, 'context', {}, f.options) as ContextOutput
  assert.deepEqual([ctx.projects.map((p) => p.id), ctx.bound?.projectId, ctx.canCreateProject], [['P01'], 'P01', false])

  const spoof = f.fails(f.agent, 'write', { type: 'card', requestId: 'spoof', actor: { role: 'owner' }, fields: { title: '冒名' } })
  assert.deepEqual([spoof.code, spoof.fields], ['FORBIDDEN_FIELD', ['actor']])
  assert.throws(() => call(f.db, { id: '', name: '冒名', role: 'owner', projectIds: '*' }, 'context', {}, f.options), { code: 'UNAUTHENTICATED' })
  assert.equal(f.fails(f.agent, 'grant', {}).code, 'UNKNOWN_TOOL')
  assert.equal(f.fails(f.agent, 'write', '不是对象').code, 'NEEDS_INPUT')
  assert.equal(f.fails(f.agent, 'write', card({ requestId: '' })).code, 'NEEDS_INPUT')

  // 可写项目不唯一时停下，列出可选范围。
  const ambiguous = f.fails(f.agent, 'write', card({ requestId: 'ambiguous' }))
  assert.equal(ambiguous.code, 'AMBIGUOUS_PROJECT')
  assert.deepEqual(ambiguous.details?.candidates, [
    { projectId: 'P01', title: '示例项目' },
    { projectId: 'P02', title: '另一个项目' },
  ])
  const both = call(f.db, f.agent, 'context', {}, f.options) as ContextOutput
  assert.equal(both.bound, null)
  assert.equal(both.canCreateProject, true)

  // 账本按操作者分开。
  assert.equal(f.result(narrow, 'p').status, 'not_written')
  assert.equal(f.result(f.agent, 'p').status, 'done')
})

test('registration reuses stable keys, never merges by title, and keeps reserved prefixes free', (t) => {
  const f = fixture(t)
  const s = seed(f)
  const again = f.register(f.agent, { type: 'project', requestId: 'again', key: 'demo', title: '换一个标题' })
  assert.deepEqual([again.created, again.id, again.rev], [false, s.p.id, null])
  const round = f.register(f.agent, { type: 'round', requestId: 'round', key: 'sprint', title: '第 1 轮' })
  assert.deepEqual([round.created, round.id, round.number], [false, s.r.id, 1])
  assert.deepEqual([f.register(f.agent, { type: 'node', requestId: 'node', key: 'choose', title: '选型' }).created, f.register(f.agent, { type: 'node', requestId: 'twin', key: 'twin', title: '选型', done: '同名的另一个节点' }).created], [false, true])
  assert.equal(f.register(f.agent, { type: 'module', requestId: 'module', key: 'storage', code: 'DB', title: '存储' }).created, false)
  assert.deepEqual(f.fails(f.agent, 'register', { type: 'module', requestId: 'clash', key: 'logs', code: 'db', title: '日志' }).fields, ['code'])
  assert.deepEqual(f.fails(f.agent, 'register', { type: 'module', requestId: 'reserved', key: 'reports', code: 'RP', title: '报告' }).fields, ['code'])
  assert.equal(f.read(f.agent, { type: 'module' }).total, 1)

  // 前置关系不能成环；被拒的请求留痕，同号重发得到同样的拒绝。
  const loop = { type: 'node', id: s.choose.id, baseRev: 1, reason: '补前置', requestId: 'loop', fields: { deps: [s.build.id] } }
  const cycle = f.fails(f.agent, 'write', loop)
  assert.deepEqual([cycle.code, cycle.toJSON().state], ['CYCLE', '待补充'])
  assert.equal(f.read(f.agent, { id: s.choose.id, history: true }).history?.length, 1)
  assert.equal(f.result(f.agent, 'loop').status, 'rejected')
  assert.equal(f.fails(f.agent, 'write', loop).message, cycle.message)
  assert.equal(f.fails(f.agent, 'write', { ...loop, reason: '换个理由' }).code, 'REQUEST_ID_REUSED')
  assert.equal(f.fails(f.agent, 'write', { type: 'node', requestId: 'ghost-dep', key: 'ghost', fields: { title: '依赖不存在', done: '可回读', deps: ['N99'] } }).code, 'NOT_FOUND')

  // 标题相同不是合并依据：同名的另一个项目照常新建。
  const other = f.register(f.agent, { type: 'project', requestId: 'other', key: 'second', title: '示例项目' })
  assert.deepEqual([other.created, other.id], [true, 'P02'])
})
