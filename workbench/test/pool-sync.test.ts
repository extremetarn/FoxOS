import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { owner } from '../src/auth.ts'
import { call, ServiceError } from '../src/service.ts'
import { key } from '../src/service/ids.ts'
import { isRemote } from '../src/service/pool-core.ts'
import { techPaused } from '../src/service/pool.ts'
import { adoptionRow, recordRow, techExport, techImport, visitRow } from '../src/service/pool-sync.ts'
import { Store } from '../src/store.ts'
import { BUCKETS, type TechAdoption, type TechCard, type TechImportReport, type TechPack, type TechRecord, type TechRevision, type TechWriteOutput } from '../src/service/types.ts'
import { ADOPT, CARD, rid, type PoolInput } from './pool-fixture.ts'
import { measured, project } from './tech-sample.ts'

type Endpoint = ReturnType<typeof endpoint>
const buckets = [BUCKETS.techRevisions, BUCKETS.techRecords, BUCKETS.techAdoptions, BUCKETS.techVisits]
const zeros = { revisions: 0, records: 0, adoptions: 0, visits: 0 }

/** 一端：导出、导入与几张表的取值。 */
function endpoint(db: Store) {
  return {
    db,
    out: (): TechPack => db.read(tx => techExport(tx)),
    in: (pack: unknown): TechImportReport => db.transact(tx => techImport(tx, pack)),
    count: () => db.read(tx => buckets.reduce((n, bucket) => n + tx.list<unknown>(bucket).length, 0)),
    cards: () => db.read(tx => tx.list<TechCard>(BUCKETS.techCards).sort((a, b) => a.id.localeCompare(b.id))),
    card: (id: string) => db.read(tx => tx.get<TechCard>(BUCKETS.techCards, key(id))),
    revisions: (id: string) => db.read(tx => tx.list<TechRevision>(BUCKETS.techRevisions).filter(r => r.id === id).sort((a, b) => a.rev - b.rev || a.at.localeCompare(b.at))),
    record: (id: string) => db.read(tx => tx.get<TechRecord>(BUCKETS.techRecords, key(id))),
    adoption: (id: string) => db.read(tx => tx.get<TechAdoption>(BUCKETS.techAdoptions, key(id))),
    remote: (op: string) => db.read(tx => isRemote(tx, op)),
    paused: (id: string) => db.read(tx => techPaused(tx, id)),
  }
}

/** 两台各自成库的工作台。每次写入时钟走一毫秒。 */
function pair(t: TestContext) {
  const a = new Store(':memory:')
  const b = new Store(':memory:')
  t.after(() => {
    a.close()
    b.close()
  })
  let tick = 0
  const clock = () => new Date(Date.UTC(2026, 11, 25, 6, 0, 0, tick++)).toISOString()
  const run = (db: Store, input: PoolInput) => call(db, owner, 'techWrite', input, { now: clock }) as TechWriteOutput
  const refuses = (db: Store, input: PoolInput): ServiceError => {
    try {
      run(db, input)
    } catch (err) {
      if (err instanceof ServiceError) return err
      throw err
    }
    throw new Error('techWrite 没有被拒绝')
  }
  const enter = (db: Store, name: string) => run(db, { type: 'card', requestId: 'enter', subject: measured(db, name), fields: CARD })
  return { a, b, A: endpoint(a), B: endpoint(b), run, refuses, enter, open: endpoint }
}

/** 两端都改过同一张卡的第 1 版，并且已经互换过包：各有三份版本，当前版是自己改的那一份。 */
function diverged(t: TestContext) {
  const p = pair(t)
  const { id } = p.enter(p.a, 'demo')
  p.B.in(p.A.out())
  p.run(p.a, { type: 'card', requestId: 'rev', id, baseRev: 1, reason: '甲端的修改', fields: { title: '甲端的标题' } })
  p.run(p.b, { type: 'card', requestId: 'rev', id, baseRev: 1, reason: '乙端的修改', fields: { title: '乙端的标题' } })
  const opA = p.A.revisions(id).find(r => r.rev === 2)!.op
  const opB = p.B.revisions(id).find(r => r.rev === 2)!.op
  p.A.in(p.B.out())
  p.B.in(p.A.out())
  return { ...p, id, opA, opB }
}

test('exchange: cards entered on both endpoints reach each other, a returning own operation is not marked remote, and both exports are byte-identical with no request ids or host names', (t) => {
  const { a, b, A, B, enter } = pair(t)
  const left = enter(a, 'left')
  const right = enter(b, 'right')
  const leftOp = A.revisions(left.id)[0]!.op
  const report = B.in(A.out())
  assert.deepEqual(report, { format: 1, added: { revisions: 1, records: 0, adoptions: 0, visits: 0 }, known: zeros, heads: [{ id: left.id, from: 0, to: 1 }], pending: [] })
  assert.equal(A.remote(leftOp), false)
  assert.equal(B.remote(leftOp), true)
  // 卡头随包过来：编号、当前版和标题一致，建档人只留角色。
  const { createdBy: _a, ...mine } = A.card(left.id)!
  const { createdBy: _b, ...theirs } = B.card(left.id)!
  assert.deepEqual(theirs, mine)
  assert.deepEqual(B.card(left.id)!.createdBy, { id: '', name: '', role: 'owner' })
  assert.equal(B.cards().length, 2)

  const back = A.in(B.out())
  assert.deepEqual(back, { format: 1, added: { revisions: 1, records: 0, adoptions: 0, visits: 0 }, known: { revisions: 1, records: 0, adoptions: 0, visits: 0 }, heads: [{ id: right.id, from: 0, to: 1 }], pending: [] })
  assert.equal(A.remote(leftOp), false)
  assert.equal(JSON.stringify(A.out()), JSON.stringify(B.out()))
  assert.doesNotMatch(JSON.stringify(A.out()), /"requestId"|"code"|"name"|"负责人"/)
  assert.match(JSON.stringify(A.out()), /"role":"owner"/)

  // 本机已有同一操作编号挂在另一张卡上：拒整包。
  const stolen = structuredClone(A.out())
  const leftRevision = stolen.revisions.find(r => r.id === left.id)!
  leftRevision.op = stolen.revisions.find(r => r.id === right.id)!.op
  assert.throws(() => B.in({ ...stolen, revisions: [leftRevision] }), /另一张储备卡/)
})

test('exchange: importing the same pack again adds nothing and changes no head', (t) => {
  const { A, B, enter } = pair(t)
  enter(A.db, 'demo')
  const pack = A.out()
  B.in(pack)
  assert.deepEqual(B.in(pack), { format: 1, added: zeros, known: { revisions: 1, records: 0, adoptions: 0, visits: 0 }, heads: [], pending: [] })
  assert.equal(B.cards().length, 1)
  assert.equal(B.count(), 1)
  assert.equal(JSON.stringify(B.out()), JSON.stringify(pack))
})

test('exchange: two endpoints revising the same base keep both versions side by side; each keeps its own head and lists the other as pending', (t) => {
  const { id, opA, opB, A, B } = diverged(t)
  assert.equal(A.revisions(id).length, 3)
  assert.equal(B.revisions(id).length, 3)
  assert.deepEqual(A.revisions(id).map(r => r.op).sort(), B.revisions(id).map(r => r.op).sort())
  for (const [side, own, other, title] of [
    [A, opA, opB, '甲端的标题'],
    [B, opB, opA, '乙端的标题'],
  ] as const) {
    const card = side.card(id)!
    assert.equal(card.rev, 2)
    assert.equal(card.head, own)
    assert.equal(card.title, title)
    assert.deepEqual(card.pending, [other])
    assert.equal(side.paused(id).paused, false)
  }
  // 再换一轮包也不变：同号并存不会被后到的一方覆盖。
  for (const side of [A, B]) assert.deepEqual(side.in(side === A ? B.out() : A.out()), { format: 1, added: zeros, known: { revisions: 3, records: 0, adoptions: 0, visits: 0 }, heads: [], pending: [] })
  assert.deepEqual(A.card(id)!.pending, [opB])
  assert.deepEqual(B.card(id)!.pending, [opA])
  assert.equal(A.card(id)!.head, opA)
  assert.equal(B.card(id)!.head, opB)
  assert.deepEqual(A.paused(id), { paused: false, open: [] })
})

test('exchange: a record is bound to the exact version it was written against, not to the version number', (t) => {
  const { a, b, id, opA, opB, A, B, run, refuses, open } = diverged(t)
  const fields = { kind: 'impl', text: '乙端的实现说明' }
  const rec = run(b, { type: 'record', requestId: 'rec', id, cardRev: 2, fields })
  // 只多了一条记录：卡头没变，就不报成变了；并存的那一份照实列在待裁决里。
  const got = A.in(B.out())
  assert.deepEqual({ added: got.added, heads: got.heads, pending: got.pending }, { added: { revisions: 0, records: 1, adoptions: 0, visits: 0 }, heads: [], pending: [{ id, rev: 2, ops: [opB] }] })
  const row = A.record(rec.id)!
  assert.deepEqual({ cardId: row.cardId, cardRev: row.cardRev, revOp: row.revOp, text: row.text, requestId: row.requestId, actor: row.actor }, {
    cardId: id,
    cardRev: 2,
    revOp: opB,
    text: fields.text,
    requestId: '',
    actor: { id: '', name: '', role: 'owner' },
  })
  assert.equal(A.remote(rec.id), true)

  // 甲端自己的当前版也是第 2 版：不指明就记在自己这一版上，指明并存的那一份就记在那一版上。
  const own = run(a, { type: 'record', requestId: 'own', id, cardRev: 2, fields: { ...fields, text: '甲端的实现说明' } })
  assert.equal(A.record(own.id)!.revOp, opA)
  const picked = run(a, { type: 'record', requestId: 'picked', id, cardRev: 2, op: opB, fields })
  assert.equal(A.record(picked.id)!.revOp, opB)
  assert.equal(A.remote(picked.id), false)
  const mixed = refuses(a, { type: 'record', requestId: 'x', id, cardRev: 1, op: opB, fields })
  assert.equal(mixed.code, 'NEEDS_INPUT')
  assert.equal(refuses(a, { type: 'record', requestId: 'y', id, cardRev: 2, op: 'c'.repeat(16), fields }).code, 'NOT_FOUND')

  // 第三端整包导入：第 1 版后面挂着两份第 2 版，当前版停在第 1 版。不指明是哪一份就不猜。
  const third = new Store(':memory:')
  t.after(() => third.close())
  const C = open(third)
  C.in(A.out())
  assert.equal(C.card(id)!.rev, 1)
  assert.deepEqual([...C.card(id)!.pending].sort(), [opA, opB].sort())
  const blind = refuses(third, { type: 'record', requestId: 'r', id, cardRev: 2, fields })
  assert.equal(blind.code, 'NEEDS_INPUT')
  assert.deepEqual((blind.details?.versions as { op: string }[]).map(v => v.op).sort(), [opA, opB].sort())
  const first = run(third, { type: 'record', requestId: 'r', id, cardRev: 1, fields })
  assert.equal(C.record(first.id)!.revOp, C.revisions(id)[0]!.op)
  const named = run(third, { type: 'record', requestId: 'n', id, cardRev: 2, op: opA, fields })
  assert.equal(C.record(named.id)!.revOp, opA)
})

test('exchange: after one side absorbs the other, both walk to the merged version; a blank store or one holding only version 1 gets there from a full pack', (t) => {
  const { id, opB, A, B, run, open } = diverged(t)
  const merge = run(A.db, { type: 'card', requestId: 'merge', id, baseRev: 2, reason: '合并两端的修改', resolves: [opB], fields: { title: '合并后的标题' } })
  assert.deepEqual({ rev: merge.rev, pending: merge.pending }, { rev: 3, pending: 0 })
  assert.equal(A.card(id)!.head, A.revisions(id).find(r => r.rev === 3)!.op)
  assert.deepEqual(A.card(id)!.pending, [])

  const toB = B.in(A.out())
  assert.deepEqual(toB.heads, [{ id, from: 2, to: 3 }])
  assert.deepEqual(toB.pending, [])
  assert.equal(B.card(id)!.rev, 3)
  assert.equal(B.card(id)!.title, '合并后的标题')
  assert.equal(B.paused(id).paused, false)

  const full = A.out()
  const blankDb = new Store(':memory:')
  const earlyDb = new Store(':memory:')
  t.after(() => {
    blankDb.close()
    earlyDb.close()
  })
  const blank = open(blankDb)
  const early = open(earlyDb)
  assert.deepEqual(blank.in(full), { format: 1, added: { revisions: 4, records: 0, adoptions: 0, visits: 0 }, known: zeros, heads: [{ id, from: 0, to: 3 }], pending: [] })
  assert.equal(blank.card(id)!.rev, 3)
  assert.equal(blank.remote(A.revisions(id)[0]!.op), true)
  assert.equal(blank.paused(id).paused, false)

  early.in({ ...full, revisions: full.revisions.filter(r => r.rev === 1) })
  assert.equal(early.card(id)!.rev, 1)
  assert.deepEqual(early.in(full), { format: 1, added: { revisions: 3, records: 0, adoptions: 0, visits: 0 }, known: { revisions: 1, records: 0, adoptions: 0, visits: 0 }, heads: [{ id, from: 1, to: 3 }], pending: [] })
  assert.equal(early.card(id)!.rev, 3)
  for (const side of [A, B, blank, early]) {
    assert.equal(side.card(id)!.rev, 3)
    assert.deepEqual(side.card(id)!.pending, [])
    assert.equal(JSON.stringify(side.out()), JSON.stringify(full))
  }
})

/** 在一端造一份内容齐全的包：两张版本、两条记录（一条带证据）、一条采用和一条回访。 */
function richPack(t: TestContext) {
  const p = pair(t)
  const { a, A, run, enter } = p
  const subject = measured(a, 'demo')
  const { id } = run(a, { type: 'card', requestId: 'enter', subject, fields: CARD })
  run(a, { type: 'card', requestId: 'rev', id, baseRev: 1, reason: '补充并发下的限制', fields: { title: '按首次出现顺序去重（修订）' } })
  const head = A.revisions(id).find(r => r.rev === 2)!.op
  run(a, { type: 'record', requestId: 'impl', id, cardRev: 2, fields: { kind: 'impl', text: '用 Set 实现。' } })
  const evidence = (call(a, owner, 'labRead', { id: subject, round: 1 }) as { evidence: { id: string }[] }).evidence[0]!.id
  run(a, { type: 'record', requestId: 'verify', id, cardRev: 2, evidence: [evidence], fields: { kind: 'verify', scenario: '并发写入', criterion: '输出一致', verdict: 'pass', text: '加锁后一致。' } })
  const { projectId, roundId, card } = project(a)
  call(a, owner, 'write', { type: 'card', requestId: 'c', projectId, roundId, fields: { ...card, techRefs: [{ id, rev: 2, op: head }] } })
  const adoption = run(a, { type: 'adopt', requestId: 'adopt', id, cardRev: 2, projectId, fields: ADOPT })
  run(a, { type: 'visit', requestId: 'visit', adoptionId: adoption.id, fields: { outcome: 'confirmed', actual: '次序正确' } })
  return { ...p, id, head, adoptionId: adoption.id, pack: A.out() }
}

test('exchange: the pack is validated as a whole; one bad row refuses the whole pack and leaves the store untouched', (t) => {
  const { pack, B } = richPack(t)
  const before = B.count()
  const v1 = (p: TechPack) => p.revisions.find(r => r.rev === 1)!
  const v2 = (p: TechPack) => p.revisions.find(r => r.rev === 2)!
  const record = (p: TechPack) => p.records[0]!
  const impl = (p: TechPack) => p.records.find(r => r.kind === 'impl')!
  const review = (p: TechPack) => p.records.find(r => r.kind === 'verify')!
  const loose = (v: unknown) => v as Record<string, unknown>
  const cases: [string, (p: TechPack) => void][] = [
    ['格式版本不是 1', p => void (loose(p).format = 2)],
    ['包里多一个键', p => void (loose(p).extra = [])],
    ['修订多一个键', p => void (loose(v2(p)).extra = '原始内容')],
    ['修订带请求编号', p => void (loose(v2(p)).requestId = 'req')],
    ['经手人带名称', p => void (loose(v2(p)).actor = { role: 'owner', name: '负责人' })],
    ['字段多一个键', p => void (loose(v1(p).fields).note = 'x')],
    ['少一项字段', p => void delete loose(v2(p).fields).metrics],
    ['字段为空', p => void (v2(p).fields.metrics = '')],
    ['卡号不合法', p => void (v2(p).id = 'T-ZZ')],
    ['操作编号不合法', p => void (loose(v2(p)).op = 'nothex')],
    ['上一版指不到', p => void (loose(v2(p)).parent = 'f'.repeat(16))],
    ['第 1 版带着上一版', p => void (loose(v1(p)).parent = 'f'.repeat(16))],
    ['版次与上一版对不上', p => void (loose(v2(p)).prevRev = 5)],
    ['字段含控制字符', p => void (v2(p).fields.metrics = '指标\u0000')],
    ['变更理由含控制字符', p => void (loose(v2(p)).reason = '补充说明\u0000')],
    ['时间不是 ISO 格式', p => void (loose(v2(p)).at = 'Dec 25, 2026')],
    ['来源端不是工作台', p => void (loose(v2(p)).endpoint = 'unknown')],
    ['时间来源不合法', p => void (loose(v2(p)).timeSource = 'guess')],
    ['经手人角色不合法', p => void (loose(v2(p)).actor = { role: 'bot' })],
    ['来源说明含凭据', p => void (v1(p).origin.note = 'foxos_' + 'x'.repeat(20))],
    ['第 1 版带变更理由', p => void (loose(v1(p)).reason = '入池时多写的说明')],
    ['第 2 版不带变更理由', p => void (loose(v2(p)).reason = null)],
    ['收拢自己的上一版', p => void (v2(p).resolves.push(v2(p).parent!))],
    // 入池依据里的几个数要互相勾稽，所以把一处改坏时其余各处也改成自洽，才查得出是这一条在拦。
    ['入池依据不足三个情景', p => { Object.assign(v1(p).basis!, { count: 2, rounds: [1, 2] }); v1(p).origin.lab = v1(p).origin.lab.slice(0, 2) }],
    ['计了一个以上的项目情景', p => {
      Object.assign(v1(p).basis!, { projectCount: 2, rounds: [1] })
      v1(p).origin = { ...v1(p).origin, lab: v1(p).origin.lab.slice(0, 1), project: { projectId: 'P09', cardId: 'C09', cardRev: 1 } }
    }],
    ['情景数与轮次对不上', p => void (v1(p).basis!.count = 5)],
    ['来源轮次与依据对不上', p => void (v1(p).origin.lab[0]!.round = 9)],
    ['来源题号与依据对不上', p => void (v1(p).origin.lab = v1(p).origin.lab.map(x => ({ ...x, id: 'S-09' })))],
    ['计了项目情景却没有来源项目', p => {
      Object.assign(v1(p).basis!, { projectCount: 1, rounds: [1, 2] })
      v1(p).origin.lab = v1(p).origin.lab.slice(0, 2)
    }],
    ['第 2 版带入池依据', p => void (loose(v2(p)).basis = v1(p).basis)],
    ['第 1 版缺入池依据', p => void delete loose(v1(p)).basis],
    ['字段含凭据', p => void (v2(p).fields.principle = 'foxos_' + 'x'.repeat(20))],
    ['修订理由含本机路径', p => void (v2(p).reason = '见 C:\\Users\\x')],
    ['适用与禁用同一句', p => void (v2(p).fields.excludes = v2(p).fields.applies)],
    ['记录指向别的版次', p => void (record(p).cardRev = 1)],
    ['记录的 revOp 指不到', p => void (loose(record(p)).revOp = 'f'.repeat(16))],
    ['记录多一个键', p => void (loose(record(p)).contentBase64 = 'Zm94b3M=')],
    ['证据不是内容摘要', p => void (record(p).evidence = ['仅实验室可见.json'])],
    ['证据清单有重复项', p => void (review(p).evidence.push(review(p).evidence[0]!))],
    ['记录内容含凭据', p => void (record(p).text = 'foxos_' + 'x'.repeat(20))],
    ['回访内容含本机路径', p => void (p.visits[0]!.actual = '见 C:\\Users\\x')],
    ['采用概略含凭据', p => void (p.adoptions[0]!.fields.env = 'foxos_' + 'x'.repeat(20))],
    ['复核通过却没有证据', p => void (review(p).evidence = [])],
    ['实现记录带 resolves', p => void (impl(p).resolves.push(review(p).id))],
    ['复核点名了指不到的记录', p => void (review(p).resolves.push('f'.repeat(16)))],
    ['回访指不到采用', p => void (p.visits[0]!.adoptionId = 'U-00000000')],
    ['采用的状态不合法', p => void (loose(p.adoptions[0]).status = 'done')],
    ['采用的字段多一个键', p => void (loose(p.adoptions[0]!.fields).note = '原始内容')],
    ['回访的反例没有缺陷', p => void (p.visits[0]!.outcome = 'counterexample')],
    ['包里同一操作出现两次且内容不同', p => void p.revisions.push({ ...v2(p), fields: { ...v2(p).fields, title: '改过' } })],
  ]
  for (const [name, breakIt] of cases) {
    const broken = structuredClone(pack)
    breakIt(broken)
    assert.throws(
      () => B.in(broken),
      (err: unknown) => err instanceof ServiceError && err.code === 'NEEDS_INPUT' && /整包没有导入/.test(err.message) && typeof err.details?.where === 'string',
      name,
    )
    assert.equal(B.count(), before, name)
  }
  const ok = B.in(pack)
  assert.deepEqual(ok, { format: 1, added: { revisions: 2, records: 2, adoptions: 1, visits: 1 }, known: zeros, heads: [{ id: v1(pack).id, from: 0, to: 2 }], pending: [] })
  assert.equal(JSON.stringify(B.out()), JSON.stringify(pack))
})

test('exchange: a review in a pack must carry evidence and may name only a pause item of the same card: a failed record or a counterexample visit', (t) => {
  const { a, A, B, run, open } = pair(t)
  const subject = measured(a, 'demo')
  const { id } = run(a, { type: 'card', requestId: 'enter', subject, fields: CARD })
  const { projectId, roundId, card } = project(a)
  call(a, owner, 'write', { type: 'card', requestId: 'c', projectId, roundId, fields: { ...card, techRefs: [{ id, rev: 1 }] } })
  const adoption = run(a, { type: 'adopt', requestId: 'adopt', id, cardRev: 1, projectId, fields: ADOPT })
  const counter = run(a, { type: 'visit', requestId: 'visit', adoptionId: adoption.id, fields: { outcome: 'counterexample', actual: '次序错乱', defect: '并发时顺序不可靠' } })
  assert.equal(counter.paused, true)
  // 带证据、点名反例回访的复核：本端写得出来，整包也导得进，卡在另一端同样恢复推荐。
  const evidence = (call(a, owner, 'labRead', { id: subject, round: 1 }) as { evidence: { id: string }[] }).evidence[0]!.id
  const closed = run(a, { type: 'record', requestId: 'review', id, cardRev: 1, evidence: [evidence], resolves: [counter.id], fields: { kind: 'verify', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'pass', text: '加锁后一致。' } })
  assert.equal(closed.paused, undefined)
  assert.deepEqual(B.in(A.out()).added, { revisions: 1, records: 1, adoptions: 1, visits: 1 })
  assert.equal(B.paused(id).paused, false)

  // 点名的不是这张卡上的暂停项：另一张卡上的失败记录、一条实现记录、一次确认的回访。都拒整包。
  const blankDb = new Store(':memory:')
  t.after(() => blankDb.close())
  const blank = open(blankDb)
  const other = run(a, { type: 'card', requestId: 'enter-other', subject: measured(a, 'other'), fields: CARD })
  const foreign = run(a, { type: 'record', requestId: 'fail', id: other.id, cardRev: 1, fields: { kind: 'failure', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'fail', text: '并发写入时输出错乱' } })
  // 另一张储备卡自己的采用和反例回访：它是另一张卡的暂停项。
  call(a, owner, 'write', { type: 'card', requestId: 'c-other', projectId, roundId, fields: { ...card, title: '另一张技术卡', techRefs: [{ id: other.id, rev: 1 }] } })
  const otherAdoption = run(a, { type: 'adopt', requestId: 'adopt-other', id: other.id, cardRev: 1, projectId, fields: ADOPT })
  const otherCounter = run(a, { type: 'visit', requestId: 'visit-other', adoptionId: otherAdoption.id, fields: { outcome: 'counterexample', actual: '次序错乱', defect: '并发时顺序不可靠' } })
  const note = run(a, { type: 'record', requestId: 'impl', id, cardRev: 1, fields: { kind: 'impl', text: '用 Set 实现。' } })
  const sure = run(a, { type: 'visit', requestId: 'sure', adoptionId: adoption.id, fields: { outcome: 'confirmed', actual: '次序正确' } })
  for (const [name, target] of [
    ['另一张卡上的失败记录', foreign.id],
    ['另一张卡上的反例回访', otherCounter.id],
    ['实现记录', note.id],
    ['确认的回访', sure.id],
  ] as const) {
    const tampered = structuredClone(A.out())
    tampered.records.find(r => r.id === closed.id)!.resolves = [target]
    assert.throws(() => blank.in(tampered), /暂停项/, name)
  }
  assert.equal(blank.count(), 0)
  // 实现记录点名同一张卡上开着的失败记录：点得再准，记录类型不对也拒。
  const wrongKind = structuredClone(A.out())
  const failure = wrongKind.records.find(r => r.cardId === other.id && r.kind === 'failure')!
  wrongKind.records.push({ ...failure, id: 'f'.repeat(16), kind: 'impl', scenario: null, criterion: null, verdict: null, text: '远端的实现说明', evidence: [], resolves: [failure.id] })
  assert.throws(() => blank.in(wrongKind), /resolves/)
  assert.equal(blank.count(), 0)
  // 不带证据的复核即便点的是对的暂停项，也进不来：关闭暂停项只有带证据一种办法。
  const bare = structuredClone(A.out())
  bare.records.find(r => r.id === closed.id)!.evidence = []
  assert.throws(() => blank.in(bare), /证据/)
  assert.equal(blank.count(), 0)
  assert.deepEqual(blank.in(A.out()).added, { revisions: 2, records: 3, adoptions: 2, visits: 3 })
  assert.equal(blank.paused(id).paused, false)
  assert.equal(blank.paused(other.id).paused, true)
})

test('exchange: a revision must hang on the previous version of the same card', (t) => {
  const { a, A, B, run, enter } = pair(t)
  const one = enter(a, 'one')
  const two = run(a, { type: 'card', requestId: 'enter-two', subject: measured(a, 'two'), fields: CARD })
  run(a, { type: 'card', requestId: rid('rev'), id: two.id, baseRev: 1, reason: '补充指标', fields: { metrics: '补充后的指标' } })
  run(a, { type: 'card', requestId: rid('rev'), id: two.id, baseRev: 2, reason: '补充对比', fields: { comparison: '补充后的对比' } })
  const pack = A.out()
  const version = (p: TechPack, id: string, rev: number) => p.revisions.find(r => r.id === id && r.rev === rev)!
  // 第 2 版挂到另一张卡的第 1 版上：编号在本包里找得到，也不是环，但不是同一条线。
  const crossed = structuredClone(pack)
  crossed.revisions = crossed.revisions.map(r => (r.id === two.id && r.rev === 2 ? { ...r, parent: version(pack, one.id, 1).op } : r))
  assert.throws(() => B.in(crossed), /上一版/)
  // 第 3 版跳过第 2 版，直接挂到第 1 版。
  const skipped = structuredClone(pack)
  skipped.revisions = skipped.revisions.map(r => (r.id === two.id && r.rev === 3 ? { ...r, parent: version(pack, two.id, 1).op } : r))
  assert.throws(() => B.in(skipped), /上一版/)
  // 收拢点了另一张卡上的版本：编号在本包里，但不是这张卡的并存版本。
  const stray = structuredClone(pack)
  stray.revisions = stray.revisions.map(r => (r.id === two.id && r.rev === 3 ? { ...r, resolves: [version(pack, one.id, 1).op] } : r))
  assert.throws(() => B.in(stray), /收拢/)
  assert.equal(B.count(), 0)
  // 原包照常整包落入。
  assert.deepEqual(B.in(pack).added, { revisions: 4, records: 0, adoptions: 0, visits: 0 })
})

test('exchange: the head keeps the maker and time of the first version and the latest time on the main line, even when another endpoint writes with a clock behind', (t) => {
  const { a, b, A, B, enter } = pair(t)
  const { id } = enter(a, 'demo')
  // 两端的钟不一致：甲端的钟在前面，乙端的钟在后面。各写各的，乙端基于甲端的第 2 版续写。
  let fast = Date.UTC(2026, 11, 25, 10, 0, 0, 0)
  let slow = Date.UTC(2026, 11, 25, 8, 0, 0, 0)
  const onFast = () => new Date(fast++).toISOString()
  const onSlow = () => new Date(slow++).toISOString()
  const rev = (db: Store, input: PoolInput, now: () => string) => call(db, owner, 'techWrite', input, { now }) as TechWriteOutput
  const v1 = A.revisions(id)[0]!
  const v2 = rev(a, { type: 'card', requestId: 'fast', id, baseRev: 1, reason: '甲端的修改', fields: { title: '甲端的标题' } }, onFast)
  B.in(A.out())
  const v3 = rev(b, { type: 'card', requestId: 'slow', id, baseRev: 2, reason: '乙端接着改', fields: { title: '乙端的标题' } }, onSlow)
  A.in(B.out())
  assert.equal(v3.rev, 3)
  assert.equal(v3.at < v2.at, true)
  const headOp = A.revisions(id).find(r => r.rev === 3)!.op
  for (const side of [A, B]) {
    const head = side.card(id)!
    assert.deepEqual({ rev: head.rev, head: head.head, title: head.title, createdAt: head.createdAt, updatedAt: head.updatedAt }, {
      rev: 3,
      head: headOp,
      title: '乙端的标题',
      createdAt: v1.at,
      updatedAt: v2.at,
    })
  }
  assert.equal(JSON.stringify(A.out()), JSON.stringify(B.out()))
})

test('exchange: an operation lands once; the same operation with different content refuses the whole pack', (t) => {
  const { pack, B, id, adoptionId } = richPack(t)
  const first = B.in(pack)
  B.in(pack)
  assert.equal(B.count(), first.added.revisions + first.added.records + first.added.adoptions + first.added.visits)
  const tampered = structuredClone(pack)
  tampered.revisions[0]!.fields.title = '被改过的标题'
  assert.throws(() => B.in(tampered), /内容不一致/)
  const swapped = structuredClone(pack)
  swapped.visits[0]!.actual = '被改过的回访'
  assert.throws(() => B.in(swapped), /内容不一致/)
  // 采用的状态不参与比较：它按回访重算。
  const restated = structuredClone(pack)
  restated.adoptions[0]!.status = 'pending'
  assert.equal(B.in(restated).known.adoptions, 1)
  assert.equal(B.adoption(adoptionId)!.status, 'confirmed')
  assert.equal(B.card(id)!.rev, 2)
})

test("exchange: an adoption from another endpoint is not this endpoint's; a same-numbered project here registers its own adoption and statuses follow all visits", (t) => {
  const { a, b, A, B, run, refuses, enter } = pair(t)
  const { id } = enter(a, 'demo')
  const left = project(a)
  call(a, owner, 'write', { type: 'card', requestId: 'c', projectId: left.projectId, roundId: left.roundId, fields: { ...left.card, techRefs: [{ id, rev: 1 }] } })
  const mine = run(a, { type: 'adopt', requestId: 'adopt', id, cardRev: 1, projectId: left.projectId, fields: ADOPT })
  const first = run(a, { type: 'visit', requestId: 'visit', adoptionId: mine.id, fields: { outcome: 'confirmed', actual: '次序正确' } })
  B.in(A.out())
  assert.equal(B.remote(B.adoption(mine.id)!.op), true)

  // 外端的采用不能凭本机同号的项目回访。
  const denied = refuses(b, { type: 'visit', requestId: 'visit', adoptionId: mine.id, fields: { outcome: 'confirmed', actual: '好' } })
  assert.equal(denied.code, 'FORBIDDEN')
  // 本机恰好同号的项目自己登记采用：是一条新的采用，不复用外端那条。
  const right = project(b)
  call(b, owner, 'write', { type: 'card', requestId: 'c', projectId: right.projectId, roundId: right.roundId, fields: { ...right.card, techRefs: [{ id, rev: 1 }] } })
  const own = run(b, { type: 'adopt', requestId: 'adopt', id, cardRev: 1, projectId: right.projectId, fields: { ...ADOPT, summary: '乙端的批处理' } })
  assert.equal(own.created, true)
  assert.notEqual(own.id, mine.id)
  const counter = run(b, { type: 'visit', requestId: 'visit', adoptionId: own.id, fields: { outcome: 'counterexample', actual: '次序错乱', defect: '并发时顺序不可靠' } })
  assert.equal(counter.paused, true)

  A.in(B.out())
  assert.equal(A.adoption(mine.id)!.status, 'confirmed')
  assert.equal(A.adoption(own.id)!.status, 'counterexample')
  assert.equal(A.paused(id).open.map(o => o.id)[0], counter.id)
  assert.equal(A.paused(id).paused, true)

  // 各自再回访，换包之后两端每条采用的状态一致。
  run(a, { type: 'visit', requestId: 'again', adoptionId: mine.id, fields: { outcome: 'partial', actual: '大体正确', difference: '大批量时慢' } })
  run(b, { type: 'visit', requestId: 'again', adoptionId: own.id, fields: { outcome: 'dropped', actual: '换回原方案' } })
  B.in(A.out())
  A.in(B.out())
  for (const aid of [mine.id, own.id]) {
    assert.equal(A.adoption(aid)!.status, B.adoption(aid)!.status)
    assert.equal(A.paused(id).paused, true)
    assert.equal(B.paused(id).paused, true)
  }
  assert.equal(A.adoption(mine.id)!.status, 'partial')
  assert.equal(A.adoption(own.id)!.status, 'dropped')
  assert.equal(JSON.stringify(A.out()), JSON.stringify(B.out()))
  assert.equal(B.record(first.id), undefined)
})

test("exchange: a card entered on another endpoint does not absorb this endpoint's same-numbered subject", (t) => {
  const { enter, A, B, run } = pair(t)
  const left = enter(A.db, 'demo')
  B.in(A.out())
  assert.equal(B.card(left.id)!.rev, 1)
  // 本机的题号恰好也是 S-01，但它是另一道题：入池是一张新卡，不并入外端那张。
  const mine = run(B.db, { type: 'card', requestId: 'enter', subject: measured(B.db, 'demo'), fields: CARD })
  assert.equal(mine.created, true)
  assert.notEqual(mine.id, left.id)
  assert.equal(A.revisions(left.id)[0]!.basis!.subject, B.revisions(mine.id)[0]!.basis!.subject)
  assert.equal(B.cards().length, 2)
})

test('exchange: the export lists records, adoptions and visits in id order whatever order they were written in', (t) => {
  const { a, A, enter } = pair(t)
  const { id } = enter(a, 'demo')
  const head = A.revisions(id)[0]!.op
  const at = '2026-12-25T06:00:00.000Z'
  const meta = { at, eventTime: at, timeSource: 'server', actor: { id: '', name: '', role: 'owner' }, endpoint: 'workbench', requestId: '', code: '' } as const
  const stamps = ['ffffffffffffffff', '5555555555555555', '0000000000000000']
  const adoptions = stamps.map(op => 'U-' + op.slice(0, 8))
  // 同形状的几行按编号从大到小直接放进表里。
  a.transact((tx) => {
    for (const [i, op] of stamps.entries()) {
      tx.put(BUCKETS.techRecords, key(op), recordRow({ id: op, cardId: id, cardRev: 1, revOp: head, kind: 'impl', scenario: null, criterion: null, verdict: null, text: '说明 ' + i, evidence: [], resolves: [], ...meta }))
      tx.put(BUCKETS.techAdoptions, key(adoptions[i]!), adoptionRow({ id: adoptions[i]!, op, cardId: id, cardRev: 1, revOp: head, project: { projectId: 'P01', cardId: 'DB-01', cardRev: 1 }, fields: ADOPT, status: 'pending', ...meta }))
      tx.put(BUCKETS.techVisits, key(adoptions[i]!, op), visitRow({ id: op, adoptionId: adoptions[i]!, outcome: 'confirmed', actual: '次序正确', difference: null, defect: null, reproduce: null, ...meta }))
    }
  })
  const pack = A.out()
  const ascending = (xs: string[]) => [...xs].sort()
  assert.notDeepEqual(stamps, ascending(stamps))
  assert.deepEqual(pack.records.map(r => r.id), ascending(stamps))
  assert.deepEqual(pack.adoptions.map(x => x.id), ascending(adoptions))
  assert.deepEqual(pack.visits.map(v => v.adoptionId + '/' + v.id), ascending(stamps.map((op, i) => adoptions[i]! + '/' + op)))
})

test('exchange: an origin note travels in the pack and reads back the same on the other endpoint', (t) => {
  const { a, b, A, B, run } = pair(t)
  const note = '从实验室题第一轮的讨论里提炼。'
  const { id } = run(a, { type: 'card', requestId: 'enter', subject: measured(a, 'demo'), fields: { ...CARD, note } })
  const pack = A.out()
  assert.equal(pack.revisions[0]!.origin.note, note)
  assert.equal(B.in(pack).added.revisions, 1)
  assert.equal(B.revisions(id)[0]!.origin.note, note)
  assert.equal(JSON.stringify(B.out()), JSON.stringify(pack))
})

test('exchange: a file-backed store keeps the pool and the ledger across a restart, and the export does not change', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-技术池 重启-'))
  let db = new Store(dir)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const subject = measured(db, 'demo')
  const input: PoolInput = { type: 'card', requestId: 'enter', subject, fields: CARD }
  const first = call(db, owner, 'techWrite', input) as TechWriteOutput
  const pack = endpoint(db).out()
  db.close()
  db = new Store(dir)
  const again = call(db, owner, 'techWrite', input) as TechWriteOutput
  assert.equal(again.replayed, true)
  assert.equal(again.id, first.id)
  assert.equal(endpoint(db).revisions(first.id).length, 1)
  assert.equal(JSON.stringify(endpoint(db).out()), JSON.stringify(pack))
})

test('exchange: a large pool exports and imports quickly without scanning tables per card', (t) => {
  const { a, A, B, run } = pair(t)
  const long = '逐项核对输出与串行结果是否一致。'.repeat(300)
  for (let i = 0; i < 100; i++) {
    const { id } = run(a, { type: 'card', requestId: rid('enter'), subject: measured(a, 'bulk-' + i), fields: { ...CARD, principle: long + '#' + i } })
    run(a, { type: 'card', requestId: rid('rev'), id, baseRev: 1, reason: '补充说明', fields: { metrics: long + '#' + i } })
  }
  const started = performance.now()
  const pack = A.out()
  const exported = performance.now()
  const report = B.in(pack)
  const imported = performance.now()
  t.diagnostic(`100 张卡 200 版：导出 ${(exported - started).toFixed(0)} ms，导入 ${(imported - exported).toFixed(0)} ms，${(JSON.stringify(pack).length / 1024).toFixed(0)} KiB`)
  assert.equal(report.added.revisions, 200)
  assert.equal(B.cards().length, 100)
  assert.equal(JSON.stringify(B.out()), JSON.stringify(pack))
  assert.ok(imported - exported < 5000)
})
