import { test } from 'node:test'
import assert from 'node:assert/strict'
import { owner } from '../src/auth.ts'
import { call, ServiceError } from '../src/service.ts'
import { routes } from '../src/routes.ts'
import { key } from '../src/service/ids.ts'
import type { Actor, CardFields, LabReadOutput, TechAdoption, TechRecord, TechRevision, TechVisit, TechWriteInput, WriteOutput } from '../src/service/types.ts'
import { BUCKETS } from '../src/service/types.ts'
import { NOW, PROOF, proofInput } from './service-fixture.ts'
import { ADOPT, CARD, PASS, pool, rid, type Pool, type PoolInput } from './pool-fixture.ts'
import { measured, project } from './tech-sample.ts'

function must<T>(row: T | undefined, what: string): T {
  assert.ok(row, `缺 ${what}`)
  return row
}
const revision = (p: Pool, id: string, op: string) => must(p.db.read(tx => tx.get<TechRevision>(BUCKETS.techRevisions, key(id, op))), `修订 ${id}/${op}`)
const revisions = (p: Pool, id: string) => p.db.read(tx => tx.list<TechRevision>(BUCKETS.techRevisions).filter(r => r.id === id).sort((a, b) => a.rev - b.rev))
const record = (p: Pool, id: string) => must(p.db.read(tx => tx.get<TechRecord>(BUCKETS.techRecords, key(id))), `记录 ${id}`)
const adoption = (p: Pool, id: string) => must(p.db.read(tx => tx.get<TechAdoption>(BUCKETS.techAdoptions, key(id))), `采用 ${id}`)
/** 项目的技术卡：登记项目后写一张卡，可带 techRefs、路径和证据。 */
function projectCard(p: Pool, fields: Record<string, unknown> = {}, extra: Partial<Parameters<Pool['projectWrite']>[1]> = {}) {
  const { projectId, roundId, card } = project(p.db)
  const out = p.projectWrite(p.agent, { type: 'card', requestId: rid('pc'), projectId, roundId, fields: { ...card, ...fields }, ...extra })
  return { projectId, roundId, card: out }
}
const mark = (p: Pool, projectId: string, restricted: boolean) =>
  routes(p.db, (db, actor, tool, input) => call(db, actor, tool, input, p.options))('mark', { projectId, restricted })
/** 一次写入的落点：成了就是 accepted，被拒就是错误代码加来源痕迹的种类。 */
function outcome(write: () => unknown): string {
  try {
    write()
    return 'accepted'
  } catch (err) {
    if (err instanceof ServiceError) return `${err.code}/${(err.details as { kind?: string } | undefined)?.kind ?? ''}`
    throw err
  }
}
const entry: PoolInput = { type: 'card', requestId: 'enter', fields: CARD }

test('pool entry: an unmatured subject writes no card and the same request id works once it matures', (t) => {
  const p = pool(t)
  const two = measured(p.db, 'two', 2)
  const refused = p.fails(p.agent, { ...entry, subject: two })
  assert.equal(refused.code, 'NEEDS_INPUT')
  assert.equal(refused.retryable, true)
  assert.equal(refused.details?.status, '验证中')
  assert.equal(refused.details?.count, 2)
  assert.equal(refused.details?.required, 3)
  assert.equal(p.cards(), 0)

  measured(p.db, 'two', 3)
  const done = p.tech(p.agent, { ...entry, subject: two })
  assert.equal(done.created, true)
  assert.equal(p.cards(), 1)
})

test('pool entry: a missing or unreadable subject, or a lab-less credential, cannot enter a card', (t) => {
  const p = pool(t)
  assert.equal(p.fails(p.agent, { ...entry, requestId: 'ghost', subject: 'S-09' }).code, 'NOT_FOUND')

  const subject = p.subject()
  call(p.db, owner, 'labWrite', { type: 'subject', requestId: 'level', id: subject, baseRev: 1, level: '受限', reason: '收紧', fields: {} }, p.options)
  // 范围受限的宿主读不到受限级别的题。
  assert.equal(p.fails(p.host('只管别的项目', ['P02']), { ...entry, requestId: 'hidden', subject }).code, 'FORBIDDEN')
  // 只有技术池的凭据连普通的题也不能拿来入池。
  const denied = p.fails(p.host('只管技术池', []), { ...entry, requestId: 'solo', subject: p.subject('open') })
  assert.equal(denied.code, 'FORBIDDEN')
  assert.match(denied.message, /技术储备池/)
  assert.equal(p.cards(), 0)
})

test('pool cards: ten fields are required, applies and excludes cannot share a clause, credentials and local paths are refused', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const missing = p.fails(p.agent, { type: 'card', requestId: 'm', subject, fields: { ...CARD, metrics: '' } })
  assert.equal(missing.code, 'NEEDS_INPUT')
  assert.deepEqual(missing.fields, ['fields.metrics'])

  const clash = p.fails(p.agent, { type: 'card', requestId: 'c', subject, fields: { ...CARD, applies: CARD.applies + '。无限事件流', excludes: '无限事件流。' } })
  assert.deepEqual(clash.fields?.sort(), ['fields.applies', 'fields.excludes'])

  const leaks: [string, string, string][] = [
    ['title', 'foxos_' + 'x'.repeat(20), 'credential'],
    ['problem', '日志在 C:\\Users\\someone\\app 下', 'path'],
    ['principle', '见 /home/someone/run.sh 的输出', 'path'],
  ]
  for (const [name, value, leak] of leaks) {
    const err = p.fails(p.agent, { type: 'card', requestId: rid('leak'), subject, fields: { ...CARD, [name]: value } })
    assert.equal(err.code, 'NEEDS_INPUT')
    assert.equal(err.details?.kind, leak, name)
    assert.deepEqual(err.fields, [`fields.${name}`])
  }
  const stray = p.fails(p.agent, { type: 'card', requestId: 'stray', subject, fields: { ...CARD, status: 'verified' } })
  assert.equal(stray.code, 'FORBIDDEN_FIELD')
  assert.equal(p.cards(), 0)
})

test('pool entry: the counted rounds and the maturity at entry are pinned; one subject yields one card', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.enter()
  assert.match(out.id, /^T-[0-9a-f]{8}$/)
  assert.deepEqual({ type: out.type, rev: out.rev, prevRev: out.prevRev, created: out.created, pending: out.pending, projectId: out.projectId, location: out.location }, {
    type: 'card',
    rev: 1,
    prevRev: null,
    created: true,
    pending: 0,
    projectId: null,
    location: { id: out.id, rev: 1 },
  })
  const card = p.card(out.id)!
  assert.deepEqual({ id: card.id, rev: card.rev, title: card.title, pending: card.pending, createdBy: card.createdBy }, {
    id: out.id,
    rev: 1,
    title: CARD.title,
    pending: [],
    createdBy: { id: p.agent.id, name: p.agent.name, role: 'agent' },
  })
  const first = revision(p, out.id, card.head)!
  assert.equal(first.parent, null)
  assert.equal(first.reason, null)
  assert.equal(first.op, card.head)
  assert.deepEqual(first.fields, CARD)
  assert.deepEqual(first.origin, { lab: [1, 2, 3].map(round => ({ id: subject, round, rev: 1 })), project: null, note: null })
  assert.deepEqual(first.basis, { subject, subjectRev: 1, count: 3, projectCount: 0, rounds: [1, 2, 3] })
  assert.deepEqual(first.resolves, [])

  const again = p.enter()
  assert.equal(again.created, false)
  assert.equal(again.id, out.id)
  assert.match(again.hint!, /已收录/)
  assert.equal(p.cards(), 1)
})

test("pool entry: the origin project is a controlled reference taken from the subject's own source, even when the entering host cannot see that project", (t) => {
  const p = pool(t)
  const { projectId, roundId, card } = project(p.db)
  const mine = p.host('甲', [projectId])
  const mineCard = p.projectWrite(mine, { type: 'card', requestId: 'c', projectId, roundId, fields: card })
  const proof = p.attach(mine, { requestId: 'att', projectId, name: 'qa.json', contentBase64: PROOF })
  p.projectWrite(mine, { type: 'result', requestId: 'res', projectId, fields: { cardId: mineCard.id, cardRev: 1, caseKey: 'qa', outcome: 'pass' }, evidence: [proof.attachmentId] })
  const proposed = call(p.db, mine, 'labPropose', { requestId: 'propose', projectId, cardId: mineCard.id, cardRev: 1, fields: { title: '有序去重', scenario: '给定一批重复的字符串', goal: '保留首次出现的位置' } }, p.options)
  const subject = measured(p.db, undefined, 3, proposed.id)

  // 读不到来源项目的宿主先入池：来源照样按题记下，它只是受控引用，读的时候再按权限给。
  const out = p.tech(p.host('乙', ['P02']), { type: 'card', requestId: 'enter', subject, fields: CARD })
  const first = revision(p, out.id, p.card(out.id)!.head)!
  assert.deepEqual(first.origin.project, { projectId, cardId: mineCard.id, cardRev: 1 })
  assert.deepEqual(first.basis, { subject, subjectRev: 1, count: 4, projectCount: 1, rounds: [1, 2, 3] })

  // 读得到的宿主再入池同一道题：复用原卡，不改写入池时记下的来源。
  const again = p.tech(mine, { type: 'card', requestId: 'enter', subject, fields: CARD })
  assert.equal(again.created, false)
  assert.equal(again.id, out.id)
  assert.deepEqual(revision(p, out.id, p.card(out.id)!.head)!.origin.project, { projectId, cardId: mineCard.id, cardRev: 1 })
  // 修订沿用入池时记下的来源：来源项目和来源轮次都原样带到新版本。
  p.tech(mine, { type: 'card', requestId: rid('rev'), id: out.id, baseRev: 1, reason: '补充说明', fields: {} })
  assert.deepEqual(revisions(p, out.id)[1]!.origin, first.origin)
})

test('pool entry: a visible origin project is recorded and its scenario counted', (t) => {
  const p = pool(t)
  const { projectId, roundId, card } = project(p.db)
  const mineCard = p.projectWrite(p.agent, { type: 'card', requestId: 'c', projectId, roundId, fields: card })
  const proof = p.attach(p.agent, { requestId: 'att', projectId, name: 'qa.json', contentBase64: PROOF })
  p.projectWrite(p.agent, { type: 'result', requestId: 'res', projectId, fields: { cardId: mineCard.id, cardRev: 1, caseKey: 'qa', outcome: 'pass' }, evidence: [proof.attachmentId] })
  const proposed = call(p.db, p.agent, 'labPropose', { requestId: 'propose', projectId, cardId: mineCard.id, cardRev: 1, fields: { title: '有序去重', scenario: '给定一批重复的字符串', goal: '保留首次出现的位置' } }, p.options)
  const subject = measured(p.db, undefined, 3, proposed.id)
  const out = p.tech(p.agent, { type: 'card', requestId: 'enter', subject, fields: CARD })
  const first = revision(p, out.id, p.card(out.id)!.head)!
  assert.deepEqual(first.origin.project, { projectId, cardId: mineCard.id, cardRev: 1 })
  assert.deepEqual(first.basis, { subject, subjectRev: 1, count: 4, projectCount: 1, rounds: [1, 2, 3] })
})

test('pool writes: a retry replays the receipt without another card or version; other content needs a new request id', (t) => {
  const p = pool(t)
  const input = { ...entry, subject: p.subject() }
  const first = p.tech(p.agent, input)
  const again = p.tech(p.agent, input)
  assert.equal(again.replayed, true)
  assert.equal(again.id, first.id)
  assert.equal(p.cards(), 1)
  assert.equal(revisions(p, first.id).length, 1)
  assert.equal(p.fails(p.agent, { ...input, fields: { ...CARD, title: '另一个标题' } }).code, 'REQUEST_ID_REUSED')
  assert.equal(p.cards(), 1)
})

test('pool writes: the request id takes letters, digits, dot, underscore, hyphen and colon only', (t) => {
  const p = pool(t)
  const subject = p.subject()
  for (const requestId of ['C:\\work\\req', 'foxos_' + 'x'.repeat(20), 'a b', ' ']) {
    const err = p.fails(p.agent, { type: 'card', requestId, subject, fields: CARD })
    assert.equal(err.code, 'NEEDS_INPUT', requestId)
    assert.deepEqual(err.fields, ['requestId'])
  }
  assert.equal(p.tech(p.agent, { type: 'card', requestId: 'a.b_c-d:e', subject, fields: CARD }).created, true)
})

test('pool cards: revising builds on the current version, inherits untouched fields, keeps old versions and refuses a stale base', (t) => {
  const p = pool(t)
  const out = p.enter()
  const first = p.card(out.id)!.head
  const base: PoolInput = { type: 'card', requestId: rid('rev'), id: out.id, baseRev: 1, reason: '补充并发下的限制', fields: { title: '按首次出现顺序去重（修订）' } }
  const second = p.tech(p.agent, base)
  assert.deepEqual({ type: second.type, rev: second.rev, prevRev: second.prevRev, created: second.created, pending: second.pending, paused: second.paused }, {
    type: 'card',
    rev: 2,
    prevRev: 1,
    created: false,
    pending: 0,
    paused: undefined,
  })
  const card = p.card(out.id)!
  assert.equal(card.rev, 2)
  assert.equal(card.title, '按首次出现顺序去重（修订）')
  assert.notEqual(card.head, first)
  const history = revisions(p, out.id)
  assert.equal(history.length, 2)
  assert.equal(history[1].parent, first)
  assert.equal(history[1].reason, '补充并发下的限制')
  assert.deepEqual({ ...history[1].fields, title: CARD.title }, CARD)
  assert.deepEqual(history[1].origin, history[0].origin)
  assert.equal(history[1].basis, undefined)

  const stale = p.fails(p.agent, { ...base, requestId: 'stale', reason: '基于旧版', fields: {} })
  assert.equal(stale.code, 'STALE_BASE')
  assert.equal(stale.retryable, false)
  assert.deepEqual(stale.details, { id: out.id, currentRev: 2 })
  // 记了账的拒绝：同号同内容重发得到同样的拒绝；同号不同内容按复用请求编号处理。
  assert.equal(p.fails(p.agent, { ...base, requestId: 'stale', reason: '基于旧版', fields: {} }).code, 'STALE_BASE')
  assert.equal(p.fails(p.agent, { ...base, requestId: 'stale', baseRev: 2, fields: {} }).code, 'REQUEST_ID_REUSED')
  // 入参不对不入账：修正后沿用原编号。
  const x = rid('x')
  assert.equal(p.fails(p.agent, { type: 'card', requestId: x, id: out.id, baseRev: 2, fields: {} }).code, 'NEEDS_INPUT')
  assert.equal(p.tech(p.agent, { type: 'card', requestId: x, id: out.id, baseRev: 2, reason: '缺理由后补上', fields: {} }).rev, 3)
  assert.equal(p.fails(p.agent, { type: 'card', requestId: rid('y'), id: out.id, reason: '缺基准', fields: {} }).code, 'NEEDS_INPUT')
  assert.equal(p.fails(p.agent, { ...base, requestId: rid('z'), baseRev: 2, subject: 'S-01' }).code, 'NEEDS_INPUT')

  // 换一位宿主再修订：卡头仍记最初入池的人和最初的时间，更新时间取主线上最晚的一版。
  const latest = p.tech(p.host('另一位'), { type: 'card', requestId: rid('rev'), id: out.id, baseRev: 3, reason: '另一位修订', fields: { title: '第三位的标题' } })
  assert.equal(latest.rev, 4)
  const head = p.card(out.id)!
  assert.deepEqual({ rev: head.rev, createdBy: head.createdBy, createdAt: head.createdAt, updatedAt: head.updatedAt, title: head.title }, {
    rev: 4,
    createdBy: { id: p.agent.id, name: p.agent.name, role: 'agent' },
    createdAt: NOW,
    updatedAt: NOW,
    title: '第三位的标题',
  })
})

test('pool cards: a revision may only absorb versions that are pending on this card', (t) => {
  const p = pool(t)
  const out = p.enter()
  const err = p.fails(p.agent, { type: 'card', requestId: 'absorb', id: out.id, baseRev: 1, reason: '收拢', resolves: ['0'.repeat(16)], fields: {} })
  assert.equal(err.code, 'NEEDS_INPUT')
  assert.deepEqual(err.details, { pending: [] })
})

test('pool cards: neither the fields nor the reason may copy a visible project title or a path from a project card', (t) => {
  const p = pool(t)
  projectCard(p, { paths: ['/srv/only-on-this-host/jobs/'] })
  const subject = p.subject()
  const copied = p.fails(p.agent, { type: 'card', requestId: 'enter', subject, fields: { ...CARD, problem: '给不公开的项目名称做的批处理' } })
  assert.equal(copied.details?.kind, 'project')
  const out = p.tech(p.agent, { type: 'card', requestId: 'enter', subject, fields: CARD })
  const reason = p.fails(p.agent, { type: 'card', requestId: rid('r'), id: out.id, baseRev: 1, reason: '照不公开的项目名称的做法改', fields: {} })
  assert.equal(reason.details?.kind, 'project')
  assert.deepEqual(reason.fields, ['reason'])
  const path = p.fails(p.agent, { type: 'card', requestId: rid('r'), id: out.id, baseRev: 1, reason: '补路径', fields: { principle: CARD.principle + ' 脚本在 /srv/only-on-this-host/jobs/ 下。' } })
  assert.equal(path.details?.kind, 'path')
})

test('pool records: an implementation note carries no criterion; verify and failure records need scenario, criterion and verdict', (t) => {
  const p = pool(t)
  const out = p.enter()
  const impl = p.tech(p.agent, { type: 'record', requestId: rid('rec'), id: out.id, cardRev: 1, fields: { kind: 'impl', text: '用 Set 实现，另加一个数组保存顺序。' } })
  assert.match(impl.id, /^[0-9a-f]{16}$/)
  assert.deepEqual({ type: impl.type, rev: impl.rev, prevRev: impl.prevRev, created: impl.created, projectId: impl.projectId, location: impl.location }, {
    type: 'record',
    rev: 1,
    prevRev: null,
    created: true,
    projectId: null,
    location: { id: impl.id, rev: 1 },
  })
  assert.deepEqual(record(p, impl.id), {
    id: impl.id,
    cardId: out.id,
    cardRev: 1,
    revOp: p.card(out.id)!.head,
    kind: 'impl',
    scenario: null,
    criterion: null,
    verdict: null,
    text: '用 Set 实现，另加一个数组保存顺序。',
    evidence: [],
    resolves: [],
    at: impl.at,
    eventTime: impl.at,
    timeSource: 'server',
    actor: { id: p.agent.id, name: p.agent.name, role: 'agent' },
    endpoint: 'workbench',
    requestId: impl.requestId,
    code: impl.code,
  })
  const base: PoolInput = { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1 }
  const cases: [Record<string, unknown>, string[]][] = [
    [{ kind: 'impl', text: 'x', verdict: 'pass' }, ['fields.scenario', 'fields.criterion', 'fields.verdict']],
    [{ kind: 'verify', scenario: '并发', verdict: 'pass', text: 'x' }, ['fields.scenario', 'fields.criterion', 'fields.verdict']],
    [{ kind: 'failure', scenario: '并发', criterion: '一致', verdict: 'pass', text: 'x' }, ['fields.verdict']],
    [{ kind: 'check', text: 'x' }, ['fields.kind']],
  ]
  for (const [fields, names] of cases) {
    const err = p.fails(p.agent, { ...base, fields })
    assert.equal(err.code, 'NEEDS_INPUT')
    assert.deepEqual(err.fields?.filter(f => names.includes(f)).sort(), [...names].sort())
  }
  assert.equal(p.fails(p.agent, { ...base, cardRev: 3, fields: { kind: 'impl', text: 'x' } }).code, 'NOT_FOUND')
})

test('pool records: a passing verification needs lab evidence; evidence must be own or already used on an origin round', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.enter()
  const used = p.proof(subject, 2)
  const base: PoolInput = { type: 'record', requestId: 'pass', id: out.id, cardRev: 1, fields: PASS }
  const bare = p.fails(p.agent, base)
  assert.equal(bare.code, 'NEEDS_INPUT')
  assert.deepEqual(bare.fields, ['evidence'])
  assert.equal(bare.retryable, true)

  const foreign = p.attach(p.host('别人'), { requestId: 'lab', lab: true, name: 'other.json', contentBase64: Buffer.from('other').toString('base64') })
  assert.equal(p.fails(p.agent, { ...base, evidence: [foreign.attachmentId] }).code, 'FORBIDDEN')
  const missing = p.fails(p.agent, { ...base, requestId: 'miss', evidence: ['a-0123456789abcdef'] })
  assert.equal(missing.code, 'MISSING_EVIDENCE')
  assert.equal(missing.retryable, false)

  // 修正后沿用原请求编号。附件编号与内容摘要都认，存下来的是内容摘要。
  const done = p.tech(p.agent, { ...base, evidence: [used.id] })
  assert.deepEqual(record(p, done.id).evidence, [used.sha256])
  const again = p.tech(p.agent, { ...base, requestId: rid('again'), evidence: [used.sha256.toUpperCase()] })
  assert.deepEqual(record(p, again.id).evidence, [used.sha256])
})

test('pool records: a lab-less credential may revise cards and write implementation notes but never cite lab evidence', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.enter()
  const solo = p.host('只管技术池', [])
  assert.equal(p.tech(solo, { type: 'record', requestId: 'impl', id: out.id, cardRev: 1, fields: { kind: 'impl', text: '换一种写法' } }).created, true)
  assert.equal(p.fails(solo, { type: 'record', requestId: 'cite', id: out.id, cardRev: 1, evidence: [p.proof(subject).id], fields: PASS }).code, 'FORBIDDEN')
  assert.equal(p.fails(solo, { type: 'record', requestId: 'bare', id: out.id, cardRev: 1, fields: PASS }).code, 'NEEDS_INPUT')
  assert.equal(p.tech(solo, { type: 'card', requestId: 'rev', id: out.id, baseRev: 1, reason: '改标题', fields: { title: '池独立宿主改的标题' } }).rev, 2)
})

test('pool records: record text may not carry a visible project title; credentials and paths are checked for everyone', (t) => {
  const p = pool(t)
  project(p.db)
  const out = p.enter()
  const err = p.fails(p.agent, { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1, fields: { kind: 'impl', text: '不公开的项目名称 里跑通了' } })
  assert.equal(err.details?.kind, 'project')
  // 看不到这个项目的宿主不受这条限制，凭据和路径照查。
  const solo = p.host('只管技术池', [])
  assert.equal(p.tech(solo, { type: 'record', requestId: 'solo', id: out.id, cardRev: 1, fields: { kind: 'impl', text: '不公开的项目名称 里跑通了' } }).created, true)
  assert.equal(p.fails(solo, { type: 'record', requestId: 'path', id: out.id, cardRev: 1, fields: { kind: 'impl', text: '见 C:\\work\\x' } }).details?.kind, 'path')
})

test('pool pause: a failure pauses recommendation; a new title, new text or a nameless pass does not restore it; a named pass does', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.enter()
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })

  const bad = p.fail(p.agent, out.id)
  assert.equal(bad.paused, true)
  const state = p.paused(out.id)
  assert.equal(state.paused, true)
  assert.deepEqual(state.open.map(o => ({ id: o.id, kind: o.kind, rev: o.rev, scenario: o.scenario })), [{ id: bad.id, kind: 'failure', rev: 1, scenario: '并发写入' }])

  const titled = p.tech(p.agent, { type: 'card', requestId: 'title', id: out.id, baseRev: 1, reason: '只改标题', fields: { title: '改个标题' } })
  assert.equal(titled.paused, true)
  assert.equal(p.paused(out.id).paused, true)
  assert.equal(p.paused(out.id, 2)!.open[0].id, bad.id)

  const pass: PoolInput = { type: 'record', requestId: rid('v'), id: out.id, cardRev: 2, evidence: [p.proof(subject).id], fields: PASS }
  const nameless = p.tech(p.agent, pass)
  assert.equal(nameless.paused, true)
  const stray = p.fails(p.agent, { ...pass, requestId: 'stray', resolves: [nameless.id] })
  assert.equal(stray.code, 'NEEDS_INPUT')
  assert.deepEqual(stray.details, { open: [bad.id] })
  assert.equal(p.fails(p.agent, { ...pass, requestId: 'wrong', resolves: [bad.id], fields: { ...PASS, verdict: 'fail' } }).code, 'NEEDS_INPUT')

  const closed = p.tech(p.agent, { ...pass, requestId: 'close', resolves: [bad.id] })
  assert.equal(closed.paused, undefined)
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })
  const again = p.fails(p.agent, { ...pass, requestId: 'again', resolves: [bad.id] })
  assert.equal(again.code, 'NEEDS_INPUT')
  assert.deepEqual(again.details, { open: [] })

  // 按较早的版次回看：第 1 版当时是暂停的，第 2 版复核之后恢复。
  assert.equal(p.paused(out.id, 1)!.paused, true)
  assert.equal(p.paused(out.id, 2)!.paused, false)
})

test('pool pause: once applies or excludes change, a review of the old boundary no longer counts; title and precondition edits keep it', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.enter()
  const bad = p.fail(p.agent, out.id)
  const pass = (requestId: string, cardRev: number, round: number) =>
    p.tech(p.agent, { type: 'record', requestId, id: out.id, cardRev, evidence: [p.proof(subject, round).id], resolves: [bad.id], fields: PASS })
  pass('first', 1, 1)
  assert.equal(p.paused(out.id)!.paused, false)

  const widened = p.tech(p.agent, { type: 'card', requestId: 'widen', id: out.id, baseRev: 1, reason: '放宽适用范围', fields: { applies: CARD.applies + '，也适用于多进程共享。' } })
  assert.equal(widened.paused, true)
  assert.equal(p.paused(out.id, 1)!.paused, false)

  pass('second', 2, 2)
  assert.equal(p.paused(out.id)!.paused, false)
  const titled = p.tech(p.agent, { type: 'card', requestId: 'title', id: out.id, baseRev: 2, reason: '改标题', fields: { title: '新标题', preconditions: CARD.preconditions + '，标识不含空字符。' } })
  assert.equal(titled.paused, undefined)
  assert.equal(p.paused(out.id)!.paused, false)

  const narrowed = p.tech(p.agent, { type: 'card', requestId: 'narrow', id: out.id, baseRev: 3, reason: '收紧禁用情景', fields: { excludes: CARD.excludes + '不适用于多写入者。' } })
  assert.equal(narrowed.paused, true)
  assert.deepEqual(p.paused(out.id)!.open.map(o => o.id), [bad.id])
})

test('pool adoption: the project card must reference this exact version, be adopted, and one card yields one adoption', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, roundId, card } = project(p.db)
  const base: PoolInput = { type: 'adopt', requestId: 'adopt', id: out.id, cardRev: 1, projectId, fields: ADOPT }
  const none = p.fails(p.agent, base)
  assert.equal(none.code, 'NEEDS_INPUT')
  assert.match(none.next!, /techRefs/)

  const candidate = p.projectWrite(p.agent, { type: 'card', requestId: 'c', projectId, roundId, fields: { ...card, decision: 'candidate', techRefs: [{ id: out.id, rev: 1 }] } })
  const notYet = p.fails(p.agent, base)
  assert.equal(notYet.code, 'NEEDS_INPUT')
  assert.match(notYet.message, /candidate/)
  p.projectWrite(p.agent, { type: 'card', requestId: 'c2', projectId, id: candidate.id, baseRev: 1, reason: '定了', fields: { decision: 'adopted' } })

  const done = p.tech(p.agent, base)
  assert.match(done.id, /^U-[0-9a-f]{8}$/)
  assert.deepEqual({ type: done.type, projectId: done.projectId, rev: done.rev, prevRev: done.prevRev, created: done.created, location: done.location }, {
    type: 'adopt',
    projectId,
    rev: 1,
    prevRev: null,
    created: true,
    location: { id: done.id, rev: 1 },
  })
  const row = adoption(p, done.id)!
  assert.deepEqual({ cardId: row.cardId, cardRev: row.cardRev, revOp: row.revOp, status: row.status, project: row.project, fields: row.fields }, {
    cardId: out.id,
    cardRev: 1,
    revOp: p.card(out.id)!.head,
    status: 'pending',
    project: { projectId, cardId: candidate.id, cardRev: 2 },
    fields: ADOPT,
  })
  assert.match(row.op, /^[0-9a-f]{16}$/)

  const dup = p.tech(p.agent, { ...base, requestId: 'dup' })
  assert.equal(dup.created, false)
  assert.equal(dup.id, done.id)
  assert.equal(dup.replayed, undefined)
  assert.match(dup.hint!, /没有重复登记/)
  assert.equal(p.fails(p.agent, { ...base, requestId: 'rev', cardRev: 2 }).code, 'NOT_FOUND')
  assert.equal(p.fails(p.agent, { ...base, requestId: 'foreign', projectId: 'P02' }).code, 'NOT_FOUND')
  assert.equal(p.fails(p.host('只管技术池', []), { ...base, requestId: 'solo' }).code, 'FORBIDDEN')
})

test('pool adoption: with two referencing cards nothing is guessed; a named card must be current and must reference this version', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, roundId, card } = project(p.db)
  const one = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs: [{ id: out.id, rev: 1 }] } })
  const base: Omit<PoolInput, 'requestId'> = { type: 'adopt', id: out.id, cardRev: 1, projectId, fields: ADOPT }
  const attempt = (extra: Partial<PoolInput> = {}): PoolInput => ({ ...base, requestId: rid('a'), ...extra })
  const single = p.tech(p.agent, attempt())
  assert.equal(adoption(p, single.id)!.project.cardId, one.id)

  const two = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: {
    ...card,
    purpose: '如何按出现次序收集同批任务中发生重复的标识？',
    decide: '将第二次出现的标识写入 Set，后续重复不会改变告警顺序。',
    cases: [{ key: 'alerts', name: '多次重复的标识只告警一次，按首次重复次序输出' }],
    techRefs: [{ id: out.id, rev: 1 }],
  } })
  const guess = p.fails(p.agent, attempt())
  assert.equal(guess.code, 'NEEDS_INPUT')
  assert.deepEqual(guess.fields, ['projectCard'])
  assert.deepEqual(guess.details?.candidates, [
    { id: one.id, rev: 1, title: card.title },
    { id: two.id, rev: 1, title: card.title },
  ])
  const second = p.tech(p.agent, attempt({ projectCard: { id: two.id, rev: 1 } }))
  assert.equal(second.created, true)
  assert.notEqual(second.id, single.id)

  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, id: two.id, baseRev: 1, reason: '补说明', fields: { decide: 'Set 按首次插入顺序迭代，可合并同一标识的多次告警。' } })
  const stale = p.fails(p.agent, attempt({ projectCard: { id: two.id, rev: 1 } }))
  assert.equal(stale.code, 'NEEDS_INPUT')
  assert.deepEqual(stale.fields, ['projectCard.rev'])
  assert.equal(stale.details?.currentRev, 2)
  // 指明的那张卡决定还是 candidate 时也不登记。
  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, id: two.id, baseRev: 2, reason: '退回候选', fields: { decision: 'candidate' } })
  const back = p.fails(p.agent, attempt({ projectCard: { id: two.id, rev: 3 } }))
  assert.equal(back.code, 'NEEDS_INPUT')
  assert.match(back.message, /candidate/)

  const elsewhere = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: {
    ...card,
    purpose: '如何统计合并前后的任务数量差异？',
    decide: 'Set 的 size 给出不同标识数，与任务总数相减即可得到剔除数量。',
    cases: [{ key: 'count', name: '全部任务标识相同时只保留一项，剔除总数减一项' }],
  } })
  const stray = p.fails(p.agent, attempt({ projectCard: { id: elsewhere.id, rev: 1 } }))
  assert.equal(stray.code, 'NEEDS_INPUT')
  assert.deepEqual(stray.fields, ['projectCard'])
  assert.equal(p.fails(p.agent, attempt({ projectCard: { id: two.id, rev: 'x' as unknown as number } })).code, 'NEEDS_INPUT')
  // projectCard 本身不是对象：按整个入参报，不去读它里面的字段。
  assert.deepEqual(p.fails(p.agent, attempt({ projectCard: 'C-1' as unknown as { id: string; rev: number } })).fields, ['projectCard'])
})

test('pool adoption: a restricted project is refused and the outline may not carry the project title, a path or an attachment name', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId } = project(p.db)
  const proof = p.attach(p.agent, proofInput({ requestId: 'att', projectId, name: '客户清单.xlsx' }))
  // 另两份内容不同的证据：一份按内容摘要引用，一份名字很泛、不当作痕迹。
  const minutes = p.attach(p.agent, proofInput({ requestId: 'att-2', projectId, name: '会议纪要.pdf', contentBase64: Buffer.from('会议纪要').toString('base64') }))
  const jots = p.attach(p.agent, proofInput({ requestId: 'att-3', projectId, name: '笔记', contentBase64: Buffer.from('随手记').toString('base64') }))
  projectCard(p, { paths: ['D:/work/demo/jobs/'], techRefs: [{ id: out.id, rev: 1 }] }, { evidence: [proof.attachmentId, minutes.sha256, jots.attachmentId] })
  const base: PoolInput = { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId }
  const leaks: [Record<string, string>, string][] = [
    [{ summary: '给不公开的项目名称用的批处理' }, 'project'],
    [{ env: '部署在 D:\\work\\demo\\jobs\\ 下' }, 'path'],
    [{ why: '见 客户清单.xlsx' }, 'attachment'],
    [{ why: '见 会议纪要.pdf' }, 'attachment'],
  ]
  for (const [patch, leak] of leaks) {
    const err = p.fails(p.agent, { ...base, fields: { ...ADOPT, ...patch } })
    assert.equal(err.code, 'NEEDS_INPUT')
    assert.equal(err.details?.kind, leak)
  }
  // 名字太泛的证据不拦：正文里出现「笔记」多半只是巧合。
  assert.equal(p.tech(p.agent, { ...base, requestId: rid('a'), fields: { ...ADOPT, why: '参考了笔记和会上讨论的做法' } }).created, true)
  mark(p, projectId, true)
  assert.equal(p.fails(p.agent, { ...base, fields: ADOPT }).code, 'FORBIDDEN')
})

test('pool visits: the adoption status follows the latest visit, a counterexample needs a defect and pauses the card, and only hosts of that project may write', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, card } = projectCard(p, { techRefs: [{ id: out.id, rev: 1 }] })
  const adoptionId = p.tech(p.agent, { type: 'adopt', requestId: 'a', id: out.id, cardRev: 1, projectId, fields: ADOPT }).id
  assert.equal(adoption(p, adoptionId)!.project.cardId, card.id)
  const status = () => adoption(p, adoptionId)!.status
  // 内容不同的回访各用新编号。
  const visit = (input: Omit<PoolInput, 'type' | 'requestId'>): PoolInput => ({ type: 'visit', requestId: rid('v'), adoptionId, ...input })
  const base: PoolInput = { type: 'visit', requestId: 'v', adoptionId }

  const ok = p.tech(p.agent, { ...base, fields: { outcome: 'confirmed', actual: '每批 12 个任务合并后次序正确' } })
  assert.deepEqual({ type: ok.type, rev: ok.rev, prevRev: ok.prevRev, projectId: ok.projectId, created: ok.created, paused: ok.paused, location: ok.location }, {
    type: 'visit',
    rev: null,
    prevRev: null,
    projectId,
    created: true,
    paused: undefined,
    location: { id: ok.id, rev: null },
  })
  assert.equal(status(), 'confirmed')
  assert.equal(p.paused(out.id)!.paused, false)

  assert.deepEqual(p.fails(p.agent, visit({ fields: { outcome: 'counterexample', actual: '次序错乱' } })).fields, ['fields.defect'])
  assert.deepEqual(p.fails(p.agent, visit({ fields: { outcome: 'partial', actual: '大体正确' } })).fields, ['fields.difference'])
  assert.equal(p.fails(p.agent, visit({ fields: { outcome: 'looks-fine', actual: '好' } })).code, 'NEEDS_INPUT')

  const bad = p.tech(p.agent, visit({ fields: { outcome: 'counterexample', actual: '次序错乱', defect: '并发写入时 Set 的插入顺序不可靠' } }))
  assert.equal(bad.paused, true)
  assert.equal(status(), 'counterexample')
  assert.deepEqual(p.paused(out.id)!.open.map(o => ({ id: o.id, kind: o.kind, rev: o.rev })), [{ id: bad.id, kind: 'visit', rev: 1 }])

  const partial = p.tech(p.agent, visit({ fields: { outcome: 'partial', actual: '大体正确', difference: '批量超过一百万时慢三倍' } }))
  assert.equal(partial.paused, true)
  assert.equal(status(), 'partial')
  assert.equal(p.fails(p.host('外人', ['P02']), visit({ fields: { outcome: 'confirmed', actual: '好' } })).code, 'FORBIDDEN')
  assert.equal(p.fails(p.agent, visit({ adoptionId: 'U-00000000', fields: { outcome: 'confirmed', actual: '好' } })).code, 'NOT_FOUND')
})

test("pool visits: a restricted project may no longer be revisited and an adoption from another endpoint is not this endpoint's to revisit", (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId } = projectCard(p, { techRefs: [{ id: out.id, rev: 1 }] })
  const adoptionId = p.tech(p.agent, { type: 'adopt', requestId: 'a', id: out.id, cardRev: 1, projectId, fields: ADOPT }).id
  const base: PoolInput = { type: 'visit', requestId: rid('v'), adoptionId, fields: { outcome: 'confirmed', actual: '好' } }
  mark(p, projectId, true)
  assert.equal(p.fails(owner, base).code, 'FORBIDDEN')
  mark(p, projectId, false)
  assert.equal(p.tech(p.agent, base).created, true)

  // 把这条采用标成外端来的：本机同号的项目与它无关。
  const op = adoption(p, adoptionId)!.op
  p.db.transact(tx => tx.put(BUCKETS.exchange, 'remote:' + op, true))
  const remote = p.fails(owner, { ...base, requestId: rid('v') })
  assert.equal(remote.code, 'FORBIDDEN')
  assert.match(remote.message, /旧版从其他设备导入/)
  // 外端的采用不参与同号复用：再登记是一条新的采用。
  const fresh = p.tech(p.agent, { type: 'adopt', requestId: 'again', id: out.id, cardRev: 1, projectId, fields: ADOPT })
  assert.equal(fresh.created, true)
  assert.notEqual(fresh.id, adoptionId)
})

test('project cards: a techRef must name an exact version and reads back as id, rev, op and title only', (t) => {
  const p = pool(t)
  const out = p.enter()
  const head = p.card(out.id)!.head
  const { projectId, roundId, card } = project(p.db)
  const withRefs = (techRefs: unknown): WriteOutput => p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs } })
  const refuse = (techRefs: unknown) => p.projectFails(p.agent, 'write', { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs } })

  const ghost = refuse([{ id: 'T-00000000', rev: 1 }])
  assert.equal(ghost.code, 'BAD_REFERENCE')
  assert.equal(ghost.retryable, false)
  const future = refuse([{ id: out.id, rev: 5 }])
  assert.equal(future.code, 'BAD_REFERENCE')
  assert.deepEqual(future.details, { id: out.id, currentRev: 1 })
  assert.equal(refuse([{ id: out.id, rev: 1, op: '0'.repeat(16) }]).code, 'BAD_REFERENCE')
  assert.equal(refuse([{ id: 'DB-01', rev: 1 }]).code, 'NEEDS_INPUT')
  assert.equal(refuse([{ id: out.id, rev: 1 }, { id: out.id, rev: 1 }]).code, 'NEEDS_INPUT')

  const mine = withRefs([{ id: out.id, rev: 1 }])
  const read = () => p.read(p.agent, { projectId, id: mine.id })
  assert.deepEqual((read().revision!.fields as CardFields).techRefs, [{ id: out.id, rev: 1, op: head }])
  assert.deepEqual(read().linked?.tech, [{ id: out.id, rev: 1, op: head, title: CARD.title }])

  p.fail(p.agent, out.id)
  assert.deepEqual(read().linked?.tech, [{ id: out.id, rev: 1, op: head, title: CARD.title, paused: true }])

  // 修订时去掉引用：当前版不再带，旧版保留。
  const dropped = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, id: mine.id, baseRev: mine.rev, reason: '换方案', fields: { techRefs: [] } })
  assert.equal(dropped.rev, 2)
  assert.equal('tech' in (p.read(p.agent, { projectId, id: mine.id }).linked ?? {}), false)
  assert.deepEqual((p.read(p.agent, { projectId, id: mine.id, rev: 1 }).revision!.fields as CardFields).techRefs, [{ id: out.id, rev: 1, op: head }])
})

test('project cards: a diverged version must be named by op before a project card may reference it', (t) => {
  const p = pool(t)
  const out = p.enter()
  const v1 = revision(p, out.id, p.card(out.id)!.head)!
  const fork = { ...v1, rev: 2, prevRev: 1, parent: v1.op, op: 'a'.repeat(16), reason: '另一端的修改', fields: { ...CARD, title: '另一端改的标题' } }
  p.db.transact(tx => {
    tx.put(BUCKETS.techRevisions, key(out.id, fork.op), fork)
    tx.put(BUCKETS.techRevisions, key(out.id, 'b'.repeat(16)), { ...fork, op: 'b'.repeat(16), fields: { ...CARD, title: '第三种改法' } })
  })
  const { projectId, roundId, card } = project(p.db)
  const refuse = (techRefs: unknown) => p.projectFails(p.agent, 'write', { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs } })
  const err = refuse([{ id: out.id, rev: 2 }])
  assert.equal(err.code, 'BAD_REFERENCE')
  assert.deepEqual((err.details?.versions as { op: string }[]).map(v => v.op).sort(), ['a'.repeat(16), 'b'.repeat(16)])
  const named = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs: [{ id: out.id, rev: 2, op: 'b'.repeat(16) }] } })
  assert.deepEqual((p.read(p.agent, { projectId, id: named.id }).revision!.fields as CardFields).techRefs, [{ id: out.id, rev: 2, op: 'b'.repeat(16) }])
  assert.deepEqual(p.read(p.agent, { projectId, id: named.id }).linked?.tech?.map(v => v.title), ['第三种改法'])
})

test('pool visits: under one clock the receipt times of one adoption stay monotonic so the latest visit decides; a caller event time is kept as given', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId } = projectCard(p, { techRefs: [{ id: out.id, rev: 1 }] })
  const adoptionId = p.tech(p.agent, { type: 'adopt', requestId: 'a', id: out.id, cardRev: 1, projectId, fields: ADOPT }).id
  const visit = (fields: Record<string, unknown>, extra: Partial<TechWriteInput> = {}) => p.tech(p.agent, { type: 'visit', requestId: rid('v'), adoptionId, fields, ...extra })
  const row = (id: string) => p.db.read(tx => tx.get<TechVisit>(BUCKETS.techVisits, key(adoptionId, id)))!
  const status = () => adoption(p, adoptionId)!.status

  const first = visit({ outcome: 'counterexample', actual: '次序错乱', defect: '并发时顺序不可靠' })
  const second = visit({ outcome: 'partial', actual: '大体正确', difference: '大批量时慢三倍' })
  // 时钟没有走：后一条的接收时间比前一条晚一毫秒，状态取后一条。
  assert.equal(first.at, NOW)
  assert.equal(second.at, '2026-12-24T08:00:00.001Z')
  assert.equal(row(first.id).at, NOW)
  assert.equal(row(second.id).at, '2026-12-24T08:00:00.001Z')
  assert.equal(status(), 'partial')

  const third = visit({ outcome: 'confirmed', actual: '换锁以后正确' }, { eventTime: '2026-12-20T10:00:00+08:00' })
  assert.equal(row(third.id).at, '2026-12-24T08:00:00.002Z')
  assert.equal(row(third.id).eventTime, '2026-12-20T02:00:00.000Z')
  assert.equal(row(third.id).timeSource, 'caller')
  assert.equal(status(), 'confirmed')
  assert.equal(row(first.id).timeSource, 'server')
  assert.equal(row(first.id).eventTime, NOW)
})

test('pool pause: a failed verification pauses the card like a failure record and closes the same way', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.tech(p.agent, { ...entry, subject })
  const bad = p.tech(p.agent, { type: 'record', requestId: 'v', id: out.id, cardRev: 1, fields: { kind: 'verify', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'fail', text: '并发时输出错乱' } })
  assert.equal(bad.paused, true)
  assert.deepEqual(p.paused(out.id).open.map(o => ({ id: o.id, kind: o.kind })), [{ id: bad.id, kind: 'verify' }])
  const closed = p.tech(p.agent, { type: 'record', requestId: 'c', id: out.id, cardRev: 1, evidence: [p.proof(subject).id], resolves: [bad.id], fields: PASS })
  assert.equal(closed.paused, undefined)
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })
})

test('pool pause: a passing review pinned to a version older than the issue does not close it', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.tech(p.agent, { ...entry, subject })
  p.tech(p.agent, { type: 'card', requestId: 'rev', id: out.id, baseRev: 1, reason: '改标题', fields: { title: '改个标题' } })
  const bad = p.fail(p.agent, out.id, 2)
  assert.equal(p.paused(out.id)!.paused, true)
  // 模拟旧版库中针对不同版次的复核，只能关闭原版对应的暂停项。
  const first = revisions(p, out.id)[0]!
  const review = { id: 'e'.repeat(16), cardId: out.id, cardRev: 1, revOp: first.op, kind: 'verify', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'pass', text: '声称已经复核', evidence: ['e'.repeat(64)], resolves: [bad.id], at: NOW, eventTime: NOW, timeSource: 'server', actor: { role: 'agent' }, endpoint: 'workbench' }
  p.db.transact(tx => tx.put(BUCKETS.techRecords, key(review.id), review))
  assert.deepEqual(p.paused(out.id).open.map(o => o.id), [bad.id])
  // 在暂停项所在的版次上补一条点名并通过的复核才恢复。
  const closed = p.tech(p.agent, { type: 'record', requestId: 'close', id: out.id, cardRev: 2, evidence: [p.proof(subject, 3).id], resolves: [bad.id], fields: PASS })
  assert.equal(closed.paused, undefined)
})

test('pool records: a project title is a source mark for every host whose scope holds that project, restricted or not, and for nobody else; paths and credentials are checked for everyone', (t) => {
  const p = pool(t)
  const { projectId } = project(p.db)
  const out = p.enter()
  const scoped = p.host('只管这个项目', [projectId])
  const outsider = p.host('别的项目', ['P-other'])
  const note = (actor: Actor, text: string) => outcome(() => p.tech(actor, { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1, fields: { kind: 'impl', text } }))
  for (const restricted of [false, true]) {
    mark(p, projectId, restricted)
    // 读得到这个项目的宿主都可能把名称抄进池里，池内文字对所有获准宿主可见。标记受限只会让项目更不该外流，不会让这项核对放松。
    assert.equal(note(scoped, '不公开的项目名称 里跑通了'), 'NEEDS_INPUT/project', `restricted=${restricted}`)
    assert.equal(note(p.agent, '不公开的项目名称 里跑通了'), 'NEEDS_INPUT/project', `restricted=${restricted}`)
    // 读不到这个项目的宿主本来不知道这个名称，撞上只是巧合，不拦。
    assert.equal(note(outsider, '不公开的项目名称 里跑通了'), 'accepted', `restricted=${restricted}`)
    // 路径和凭据对谁都查。
    assert.equal(note(outsider, '见 C:\\work\\x'), 'NEEDS_INPUT/path')
    assert.equal(note(scoped, 'foxos_' + 'x'.repeat(20)), 'NEEDS_INPUT/credential')
  }
})

test('pool cards: a revision may not copy a path registered on a project card the host can read, even in a form that does not look like a local path; a host outside that project is not held to it', (t) => {
  const p = pool(t)
  const out = p.enter()
  const serverPath = '/srv/demo/队列.ts'
  const { projectId } = projectCard(p, { paths: [serverPath] })
  const outsider = p.host('别的项目', ['P-other'])
  assert.equal(outsider.projectIds.includes(projectId), false)
  const revise = (actor: Actor) => outcome(() => p.tech(actor, { type: 'card', requestId: rid('c'), id: out.id, baseRev: 1, reason: '补充环境', fields: { env: `在 ${serverPath} 上验证过` } }))
  assert.equal(revise(p.agent), 'NEEDS_INPUT/path')
  assert.equal(revise(outsider), 'accepted')
  assert.equal(revisions(p, out.id).length, 2)
  // 记录不挂在项目下，同样不抄项目卡上登记的路径。
  const note = (actor: Actor) => outcome(() => p.tech(actor, { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1, fields: { kind: 'impl', text: `实现在 ${serverPath}` } }))
  assert.equal(note(p.agent), 'NEEDS_INPUT/path')
  assert.equal(note(outsider), 'accepted')
})

test('pool adoption and visits: text written for one project may not carry the name or a registered path of another project the host can read', (t) => {
  const p = pool(t)
  const out = p.enter()
  const quiet = project(p.db)
  const serverPath = '/srv/only-on-the-quiet-host/jobs/'
  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId: quiet.projectId, roundId: quiet.roundId, fields: { ...quiet.card, paths: [serverPath] } })
  const beta = p.register(p.agent, { type: 'project', requestId: rid('p'), key: 'beta', title: '乙项目' })
  const round = p.register(p.agent, { type: 'round', projectId: beta.id, requestId: rid('r'), key: 'one', title: '第一轮' })
  const mod = p.register(p.agent, { type: 'module', projectId: beta.id, requestId: rid('m'), key: 'mod', title: '调度', code: 'JOB' })
  const node = p.register(p.agent, { type: 'node', projectId: beta.id, roundId: round.id, requestId: rid('n'), key: 'dedup', title: '调度前去重', done: '同一标识只调度一次' })
  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId: beta.id, roundId: round.id, fields: { ...quiet.card, moduleId: mod.id, nodeId: node.id, techRefs: [{ id: out.id, rev: 1 }] } })
  const attempt = (input: PoolInput) => outcome(() => p.tech(p.agent, input))
  const adopt: PoolInput = { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId: beta.id, fields: ADOPT }
  assert.equal(attempt({ ...adopt, fields: { ...ADOPT, summary: '沿用不公开的项目名称的做法' } }), 'NEEDS_INPUT/project')
  assert.equal(attempt({ ...adopt, fields: { ...ADOPT, scenario: `跑在 ${serverPath} 下` } }), 'NEEDS_INPUT/path')
  const clean = p.tech(p.agent, adopt)
  const visit = (fields: Record<string, unknown>) => attempt({ type: 'visit', requestId: rid('v'), adoptionId: clean.id, fields })
  assert.equal(visit({ outcome: 'confirmed', actual: '不公开的项目名称里次序正确' }), 'NEEDS_INPUT/project')
  assert.equal(visit({ outcome: 'confirmed', actual: `按 ${serverPath} 复现，次序正确` }), 'NEEDS_INPUT/path')
  assert.equal(visit({ outcome: 'confirmed', actual: '次序正确' }), 'accepted')
})

test('pool adoption: a reference to the other divergent version does not make the project card a candidate', (t) => {
  const p = pool(t)
  const out = p.enter()
  const v1 = revision(p, out.id, p.card(out.id)!.head)!
  const fork = { ...v1, rev: 2, prevRev: 1, parent: v1.op, op: 'a'.repeat(16), reason: '另一端的修改', fields: { ...CARD, title: '另一端改的标题' } }
  p.db.transact(tx => {
    tx.put(BUCKETS.techRevisions, key(out.id, fork.op), fork)
    tx.put(BUCKETS.techRevisions, key(out.id, 'b'.repeat(16)), { ...fork, op: 'b'.repeat(16), fields: { ...CARD, title: '第三种改法' } })
  })
  const { projectId, roundId, card } = project(p.db)
  const ref = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs: [{ id: out.id, rev: 2, op: 'b'.repeat(16) }] } })
  const attempt = (extra: Partial<TechWriteInput> = {}): PoolInput => ({ type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 2, projectId, fields: ADOPT, ...extra })
  // 第 2 版有两份并存：不带 op 时先要 op，不猜是哪一份。
  assert.match(p.fails(p.agent, attempt()).message, /并存的版本/)
  // 指到项目卡没有引用的那一份：不是候选。
  assert.match(p.fails(p.agent, attempt({ op: 'a'.repeat(16) })).message, /没有技术卡在当前版引用/)
  const done = p.tech(p.agent, attempt({ op: 'b'.repeat(16) }))
  assert.equal(adoption(p, done.id)!.revOp, 'b'.repeat(16))
  assert.equal(adoption(p, done.id)!.project.cardId, ref.id)
})

test('pool pause: a passing review closes only the pause items it names', (t) => {
  const p = pool(t)
  const subject = p.subject()
  const out = p.tech(p.agent, { ...entry, subject })
  const older = p.fail(p.agent, out.id)
  const newer = p.fail(p.agent, out.id)
  assert.deepEqual(p.paused(out.id).open.map(o => o.id).sort(), [older.id, newer.id].sort())
  // 同一边界上的复核只点名后一条：前一条还开着，卡仍然暂停。
  const review = (requestId: string, resolves: string[]) => p.tech(p.agent, { type: 'record', requestId, id: out.id, cardRev: 1, evidence: [p.proof(subject).id], resolves, fields: PASS })
  const partial = review('close-one', [newer.id])
  assert.equal(partial.paused, true)
  assert.deepEqual(p.paused(out.id).open.map(o => o.id), [older.id])
  const all = review('close-both', [older.id])
  assert.equal(all.paused, undefined)
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })
})

test('pool text: source marks are compared after folding case, whitespace and full-width forms, so a re-cased, split or full-width copy is still caught', (t) => {
  const p = pool(t)
  const out = p.enter()
  p.register(p.agent, { type: 'project', requestId: rid('p'), key: 'fox', title: 'Fox Demo API' })
  const note = (text: string) => outcome(() => p.tech(p.agent, { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1, fields: { kind: 'impl', text } }))
  assert.equal(note('fox   demo  api 里跑通了'), 'NEEDS_INPUT/project')
  assert.equal(note('ＦＯＸ ＤＥＭＯ ＡＰＩ 里跑通了'), 'NEEDS_INPUT/project')
  // 凭据和本机路径写成全角也认得出来。
  assert.equal(note('ｆｏｘｏｓ＿ａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔ'), 'NEEDS_INPUT/credential')
  assert.equal(note('见Ｃ：＼ｗｏｒｋ'), 'NEEDS_INPUT/path')
  // 只有一个字的项目名称太短，撞上多半是巧合，不当来源痕迹。
  p.register(p.agent, { type: 'project', requestId: rid('p'), key: 'one', title: '甲' })
  assert.equal(note('甲方案里跑通了'), 'accepted')
})

test('pool cards: a path registered with backslashes is still a mark when it is written with forward slashes', (t) => {
  const p = pool(t)
  const out = p.enter()
  projectCard(p, { paths: ['src\\service\\queue.ts'] })
  const err = p.fails(p.agent, { type: 'card', requestId: rid('c'), id: out.id, baseRev: 1, reason: '补充实现位置', fields: { env: '实现在 src/service/queue.ts' } })
  assert.equal(err.details?.kind, 'path')
  assert.deepEqual(err.fields, ['fields.env'])
})

test('pool visits: a path registered on the project card revision an adoption was pinned to stays a mark for visits on it after the card drops the path', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, card } = projectCard(p, { paths: ['src\\service\\queue.ts'], techRefs: [{ id: out.id, rev: 1 }] })
  const adoptionId = p.tech(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId, fields: ADOPT }).id
  assert.equal(adoption(p, adoptionId)!.project.cardRev, card.rev)
  const cleaned = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, id: card.id, baseRev: card.rev, reason: '整理关联文件', fields: { paths: [] } })
  assert.equal(cleaned.rev, card.rev + 1)
  const visit = (actual: string) => outcome(() => p.tech(p.agent, { type: 'visit', requestId: rid('v'), adoptionId, fields: { outcome: 'confirmed', actual } }))
  assert.equal(visit('按 src/service/queue.ts 复现，次序正确'), 'NEEDS_INPUT/path')
  assert.equal(visit('次序正确'), 'accepted')
})

test('pool pause: a failure record or a counterexample against a version off the main line does not pause the current version', (t) => {
  const p = pool(t)
  const out = p.enter()
  const v1 = revision(p, out.id, p.card(out.id)!.head)!
  // 第 1 版后面挂着两份并存的第 2 版，当前版停在第 1 版。
  const fork = { ...v1, rev: 2, prevRev: 1, parent: v1.op, op: 'a'.repeat(16), reason: '另一端的修改', fields: { ...CARD, title: '另一端改的标题' } }
  p.db.transact(tx => {
    tx.put(BUCKETS.techRevisions, key(out.id, fork.op), fork)
    tx.put(BUCKETS.techRevisions, key(out.id, 'b'.repeat(16)), { ...fork, op: 'b'.repeat(16), fields: { ...CARD, title: '第三种改法' } })
  })
  assert.equal(revisions(p, out.id).length, 3)
  const off = p.tech(p.agent, { type: 'record', requestId: rid('fail'), id: out.id, cardRev: 2, op: fork.op, fields: { kind: 'failure', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'fail', text: '并发写入时输出错乱' } })
  // 针对的那一份并存版本自己是暂停的，当前版不受影响。
  assert.equal(off.paused, true)
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })

  const { projectId, roundId, card } = project(p.db)
  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs: [{ id: out.id, rev: 2, op: fork.op }] } })
  const adoptionId = p.tech(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 2, op: fork.op, projectId, fields: ADOPT }).id
  const counter = p.tech(p.agent, { type: 'visit', requestId: rid('v'), adoptionId, fields: { outcome: 'counterexample', actual: '次序错乱', defect: '并发时顺序不可靠' } })
  assert.equal(counter.paused, undefined)
  assert.deepEqual(p.paused(out.id), { paused: false, open: [] })
})

test('pool adoption: the same project card adopts another version of the card as a separate adoption', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, roundId, card } = project(p.db)
  const ref = p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, roundId, fields: { ...card, techRefs: [{ id: out.id, rev: 1 }] } })
  const first = p.tech(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId, fields: ADOPT })
  const next = p.tech(p.agent, { type: 'card', requestId: rid('rev'), id: out.id, baseRev: 1, reason: '换一种实现', fields: { principle: '改成按内容哈希去重' } })
  assert.equal(next.rev, 2)
  // 项目卡的当前版引用的仍是第 1 版：第 2 版没人引用，不登记。
  assert.equal(p.fails(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 2, projectId, fields: ADOPT }).code, 'NEEDS_INPUT')
  // 项目卡改为引用第 2 版之后，登记的是另一条采用，不并入第 1 版那条。
  p.projectWrite(p.agent, { type: 'card', requestId: rid('c'), projectId, id: ref.id, baseRev: ref.rev, reason: '跟进新版本', fields: { techRefs: [{ id: out.id, rev: 2 }] } })
  const second = p.tech(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 2, projectId, fields: ADOPT })
  assert.equal(second.created, true)
  assert.notEqual(second.id, first.id)
  assert.deepEqual([adoption(p, first.id)!.revOp, adoption(p, second.id)!.revOp], [revisions(p, out.id)[0]!.op, revisions(p, out.id)[1]!.op])
})

test('pool entry: parameters of other write types are refused and the title has a length limit', (t) => {
  const p = pool(t)
  const subject = p.subject()
  for (const extra of [{ baseRev: 1 }, { reason: '说明' }, { resolves: [] }, { cardRev: 1 }, { op: 'a'.repeat(16) }, { projectId: 'P01' }, { projectCard: { id: 'C-1', rev: 1 } }, { adoptionId: 'U-00000000' }, { evidence: [] }]) {
    const err = p.fails(p.agent, { ...entry, subject, requestId: rid('e'), ...extra })
    assert.equal(err.code, 'NEEDS_INPUT', JSON.stringify(extra))
    assert.match(err.message, /这类写入不带/, JSON.stringify(extra))
  }
  assert.equal(p.cards(), 0)
  const tooLong = p.fails(p.agent, { ...entry, subject, requestId: rid('e'), fields: { ...CARD, title: '长'.repeat(201) } })
  assert.deepEqual(tooLong.fields, ['fields.title'])
  assert.equal(p.tech(p.agent, { ...entry, subject, requestId: rid('e'), fields: { ...CARD, title: '长'.repeat(200) } }).created, true)
})

test('pool cards: a revision may replace the origin note and otherwise keeps it; the note may not carry a project title', (t) => {
  const p = pool(t)
  project(p.db)
  const out = p.enter()
  assert.equal(revisions(p, out.id)[0]!.origin.note, null)
  const copied = p.fails(p.agent, { type: 'card', requestId: rid('c'), id: out.id, baseRev: 1, reason: '补充来源说明', fields: { note: '给不公开的项目名称做的' } })
  assert.equal(copied.details?.kind, 'project')
  assert.deepEqual(copied.fields, ['fields.note'])
  const noted = p.tech(p.agent, { type: 'card', requestId: rid('c'), id: out.id, baseRev: 1, reason: '补充来源说明', fields: { note: '从实验室题提炼，另见讨论记录。' } })
  assert.equal(noted.rev, 2)
  assert.equal(revisions(p, out.id)[1]!.origin.note, '从实验室题提炼，另见讨论记录。')
  p.tech(p.agent, { type: 'card', requestId: rid('c'), id: out.id, baseRev: 2, reason: '只改标题', fields: { title: '改个标题' } })
  assert.equal(revisions(p, out.id)[2]!.origin.note, '从实验室题提炼，另见讨论记录。')
})

test('pool adoption, visits and records: every required field is named when missing, and parameters of other write types are refused', (t) => {
  const p = pool(t)
  const out = p.enter()
  const { projectId, roundId, card } = projectCard(p, { techRefs: [{ id: out.id, rev: 1 }] })
  for (const name of Object.keys(ADOPT)) {
    const rest = Object.fromEntries(Object.entries(ADOPT).filter(([key]) => key !== name))
    const err = p.fails(p.agent, { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId, fields: rest })
    assert.equal(err.code, 'NEEDS_INPUT', name)
    assert.deepEqual(err.fields, [`fields.${name}`], name)
  }
  const adopt: PoolInput = { type: 'adopt', requestId: rid('a'), id: out.id, cardRev: 1, projectId, fields: ADOPT }
  for (const extra of [{ subject: 'S-01' }, { baseRev: 1 }, { reason: '说明' }, { resolves: [] }, { adoptionId: 'U-00000000' }, { evidence: [] }])
    assert.equal(p.fails(p.agent, { ...adopt, ...extra }).code, 'NEEDS_INPUT', JSON.stringify(extra))
  const done = p.tech(p.agent, adopt)

  const visit: PoolInput = { type: 'visit', requestId: rid('v'), adoptionId: done.id, fields: { outcome: 'confirmed', actual: '次序正确' } }
  assert.deepEqual(p.fails(p.agent, { ...visit, fields: { outcome: 'confirmed' } }).fields, ['fields.actual'])
  for (const extra of [{ id: out.id }, { subject: 'S-01' }, { baseRev: 1 }, { reason: '说明' }, { cardRev: 1 }, { op: 'a'.repeat(16) }, { projectId }, { projectCard: { id: card.id, rev: card.rev } }, { resolves: [] }, { evidence: [] }])
    assert.equal(p.fails(p.agent, { ...visit, ...extra }).code, 'NEEDS_INPUT', JSON.stringify(extra))
  assert.equal(p.tech(p.agent, visit).created, true)

  const note: PoolInput = { type: 'record', requestId: rid('r'), id: out.id, cardRev: 1, fields: { kind: 'impl', text: '实现说明' } }
  for (const extra of [{ subject: 'S-01' }, { baseRev: 1 }, { reason: '说明' }, { projectId }, { projectCard: { id: card.id, rev: card.rev } }, { adoptionId: done.id }])
    assert.equal(p.fails(p.agent, { ...note, ...extra }).code, 'NEEDS_INPUT', JSON.stringify(extra))
  assert.equal(p.tech(p.agent, note).created, true)
})

test('pool entry: the origin rounds are pinned to the revision current at entry', (t) => {
  const p = pool(t)
  const subject = p.subject()
  // 第 1 轮在入池之前改过一版，其余两轮没动。
  const before = call(p.db, owner, 'labRead', { id: subject, round: 1 }, p.options) as LabReadOutput
  call(p.db, owner, 'labWrite', { type: 'round', id: subject, round: 1, baseRev: 1, requestId: 'edit-round', reason: '补充结论', fields: { ...before.round!.fields, conclusion: before.round!.fields.conclusion + ' 复核过。' } }, p.options)
  const out = p.tech(p.agent, { ...entry, subject })
  const first = revision(p, out.id, p.card(out.id)!.head)!
  assert.deepEqual(first.origin.lab, [
    { id: subject, round: 1, rev: 2 },
    { id: subject, round: 2, rev: 1 },
    { id: subject, round: 3, rev: 1 },
  ])
  assert.deepEqual(first.basis!.rounds, [1, 2, 3])
})
