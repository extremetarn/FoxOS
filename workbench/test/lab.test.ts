import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { owner, type Actor } from '../src/auth.ts'
import { BUCKETS, LAB_SCOPE, type CardFields, type LabWriteOutput } from '../src/service/types.ts'
import { NOW, card, fixture, proofInput, receiptFields, seed } from './service-fixture.ts'
import { IDEA, MEASURED, SOURCED, SUBJECT, host, labTools } from './lab-fixture.ts'

test('only the owner poses subjects, and every version of the statement stays readable', (t) => {
  const f = fixture(t)
  const { pose, labRead, fails: labFails } = labTools(f)

  // 助手不能出题。这是入账的拒绝：同号重发得到同样的拒绝，改正后要换编号。
  const refused = f.fails(f.agent, 'labWrite', { type: 'subject', requestId: 'pose', fields: SUBJECT })
  assert.deepEqual([refused.code, refused.retryable, refused.toJSON().state], ['NEEDS_OWNER', false, '待确认'])
  assert.deepEqual([f.result(f.agent, 'pose').status, labFails(f.agent, { type: 'subject', requestId: 'pose', fields: SUBJECT }).code], ['rejected', 'NEEDS_OWNER'])

  const first = pose({ requestId: 's1', key: 'dedup', eventTime: null })
  assert.deepEqual(
    [first.id, first.type, first.round, first.rev, first.prevRev, first.created, first.projectId, first.at, first.tier, first.location],
    ['S-01', 'subject', null, 1, null, true, null, NOW, undefined, { id: 'S-01', round: null, rev: 1 }],
  )
  // 与项目写入共用账本和回执，归属记为不属于任何项目。
  const receipt = f.result(owner, 's1')
  assert.deepEqual([receipt.status, receipt.tool, receipt.projectId, (receipt.receipt as LabWriteOutput).code], ['done', 'labWrite', undefined, first.code])
  assert.equal(f.db.read((tx) => tx.get<{ projectId: unknown }>(BUCKETS.requests, JSON.stringify(['owner', 's1']))?.projectId), null)

  // 同号同内容重放得到同一份回执，同号不同内容拒绝。
  const again = pose({ requestId: 's1', key: 'dedup', eventTime: null })
  assert.deepEqual([again.replayed, again.code, again.created], [true, first.code, true])
  assert.equal(f.fails(owner, 'labWrite', { type: 'subject', requestId: 's1', key: 'dedup', eventTime: null, fields: { ...SUBJECT, title: '改了标题' } }).code, 'REQUEST_ID_REUSED')

  // 同一个稳定标识只出一道题；没有标识的再出一道，题号顺延。
  const reused = pose({ requestId: 's2', key: 'dedup' })
  assert.deepEqual([reused.id, reused.created, reused.replayed, reused.rev], ['S-01', false, undefined, 1])
  assert.equal(pose({ requestId: 's3' }).id, 'S-02')

  // 目录只列读得到的题，每一轮只给摘要。
  const list = labRead(f.agent)
  assert.deepEqual([list.total, list.evidence, list.items.map((s) => [s.id, s.title, s.rev, s.level, s.rounds])], [2, [], [['S-01', SUBJECT.title, 1, '普通', []], ['S-02', SUBJECT.title, 1, '普通', []]]])
  assert.deepEqual([labRead(f.agent, { q: '去重' }).total, labRead(f.agent, { q: '连接' }).total, labRead(f.agent, { limit: 1 }).items.length], [2, 0, 1])
  const one = labRead(f.agent, { id: 'S-01' })
  assert.deepEqual([one.subject?.id, one.subject?.rev, one.subject?.key, one.subject?.scenario, one.subject?.lastRound, one.rounds, one.evidence], ['S-01', 1, 'dedup', SUBJECT.scenario, 0, [], []])
  for (const id of ['S-09', 'P01', 's-01']) assert.equal(f.fails(f.agent, 'labRead', { id }).code, 'NOT_FOUND')

  // 改题面要带 baseRev 和 reason。少 reason 不入账，补上后沿用原请求编号；旧版保留。
  assert.deepEqual(f.fails(owner, 'labWrite', { type: 'subject', requestId: 'edit', id: 'S-01', baseRev: 1, fields: { title: '海量日志去重（单机）' } }).fields, ['reason'])
  const revised = pose({ requestId: 'edit', id: 'S-01', baseRev: 1, reason: '标题说清楚适用范围', fields: { title: '海量日志去重（单机）' } })
  assert.deepEqual([revised.rev, revised.prevRev, revised.created, revised.round, revised.location], [2, 1, false, null, { id: 'S-01', round: null, rev: 2 }])
  const stale = f.fails(owner, 'labWrite', { type: 'subject', requestId: 'stale', id: 'S-01', baseRev: 1, reason: '基于旧版', fields: { goal: '改目标' } })
  assert.deepEqual([stale.code, stale.details, stale.retryable], ['STALE_BASE', { id: 'S-01', currentRev: 2 }, false])
  assert.equal(f.result(owner, 'stale').status, 'rejected')

  // 题面各版都带正文；按原版本号可以单独读回。
  const viewed = labRead(f.agent, { id: 'S-01', history: true })
  assert.deepEqual(
    viewed.history?.map((h) => [h.rev, 'fields' in h ? h.fields.title : null, h.reason]),
    [[1, SUBJECT.title, null], [2, '海量日志去重（单机）', '标题说清楚适用范围']],
  )
  assert.deepEqual([viewed.subject?.title, viewed.subject?.scenario, viewed.subject?.goal], ['海量日志去重（单机）', SUBJECT.scenario, SUBJECT.goal])
  const old = labRead(f.agent, { id: 'S-01', rev: 1 })
  assert.deepEqual([old.subject?.rev, old.subject?.title, old.current], [1, SUBJECT.title, { rev: 2 }])
  assert.equal(f.fails(f.agent, 'labRead', { id: 'S-01', rev: 5 }).code, 'NOT_FOUND')

  // 级别：出题时可以给；改题面不带 level 就沿用，不会把受限题降回普通。
  assert.equal(pose({ requestId: 's4', key: 'secret', level: '受限', fields: { ...SUBJECT, title: '受限题' } }).id, 'S-03')
  const head = () => labRead(f.agent, { id: 'S-03' }).subject
  assert.deepEqual([head()?.level, head()?.levelBy?.role], ['受限', 'owner'])
  pose({ requestId: 's4-edit', id: 'S-03', baseRev: 1, reason: '改标题', fields: { title: '受限题的新标题' } })
  assert.deepEqual([head()?.rev, head()?.level, head()?.title], [2, '受限', '受限题的新标题'])
  pose({ requestId: 's4-level', id: 'S-03', baseRev: 2, reason: '放宽一级', level: '内部' })
  assert.deepEqual([head()?.rev, head()?.level], [3, '内部'])

  // 用错位置的字段和不该写的字段。
  assert.deepEqual([f.fails(owner, 'labWrite', { type: 'subject', requestId: 'tier', fields: { ...SUBJECT, tier: '实测' } }).code, f.result(owner, 'tier').status], ['FORBIDDEN_FIELD', 'rejected'])
  assert.deepEqual(f.fails(owner, 'labWrite', { type: 'subject', requestId: 'shape' }).fields, ['fields'])
  assert.deepEqual(f.fails(owner, 'labWrite', { type: 'experiment', requestId: 'shape', fields: SUBJECT }).fields, ['type'])
  for (const [input, field] of [
    [{ type: 'subject', requestId: 'm', id: 'S-01', baseRev: 2, reason: 'x', key: 'again', fields: {} }, 'key'],
    [{ type: 'subject', requestId: 'm', id: 'S-01', baseRev: 2, reason: 'x', round: 1, fields: {} }, 'round'],
    [{ type: 'subject', requestId: 'm', id: 'S-01', baseRev: 2, reason: 'x', evidence: [], fields: {} }, 'evidence'],
    [{ type: 'subject', requestId: 'm', id: 'S-01', baseRev: 2, reason: 'x', level: '公开', fields: {} }, 'level'],
  ])
    assert.deepEqual(f.fails(owner, 'labWrite', input).fields, [field])
  assert.equal(f.result(owner, 'm').status, 'not_written')
})

test('a new round is numbered in turn, and its tier is computed from the content', (t) => {
  const f = fixture(t)
  const { pose, lab, labRead, labAttach } = labTools(f)
  pose({ requestId: 's', key: 'dedup' })
  pose({ requestId: 's2', key: 'join', fields: { ...SUBJECT, title: '两表连接' } })

  // 只有推演的轮次必须写缺口。这类拒绝不入账，补上后沿用原请求编号。
  const bare = f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'r1', id: 'S-01', fields: IDEA })
  assert.deepEqual([bare.code, bare.fields, bare.retryable], ['NEEDS_INPUT', ['gaps'], true])
  const deduced = lab(f.agent, { type: 'round', requestId: 'r1', id: 'S-01', eventTime: '2026-12-25T10:00:00+08:00', fields: { ...IDEA, gaps: '没有对照主流实现，也没有实测' } })
  assert.deepEqual(
    [deduced.id, deduced.type, deduced.round, deduced.rev, deduced.prevRev, deduced.created, deduced.tier, deduced.projectId, deduced.at, deduced.location],
    ['S-01', 'round', 1, 1, null, true, '推演', null, NOW, { id: 'S-01', round: 1, rev: 1 }],
  )
  const view = labRead(f.agent, { id: 'S-01' })
  assert.deepEqual([view.subject?.lastRound, view.rounds?.[0].subjectRev, view.rounds?.[0].eventTime, view.rounds?.[0].at, view.rounds?.[0].fields.measurement, view.rounds?.[0].fields.baselines, view.rounds?.[0].evidence, view.evidence], [1, 1, '2026-12-25T02:00:00.000Z', NOW, null, [], [], []])
  assert.equal(f.result(f.agent, 'r1').status, 'done')

  // 文献档：文献要齐全，主流方案要都有出处。
  assert.equal(lab(f.agent, { type: 'round', requestId: 'r2', id: 'S-01', fields: { ...IDEA, ...SOURCED, gaps: '未实测' } }).tier, '文献')
  assert.equal(lab(f.agent, { type: 'round', requestId: 'r3', id: 'S-01', fields: { ...IDEA, literature: SOURCED.literature, baselines: [{ name: '哈希表', summary: '精确去重' }], gaps: '出处待补' } }).tier, '推演')
  assert.deepEqual(f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'lit', id: 'S-01', fields: { ...IDEA, gaps: 'g', literature: [{ citation: 'Bloom, 1970' }] } }).fields, ['claim'])
  assert.deepEqual(f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'half', id: 'S-01', fields: { ...IDEA, gaps: 'g', measurement: { env: 'Node 24', steps: [], data: '见附件', result: '未跑' } } }).fields, ['measurement'])
  assert.equal(f.result(f.agent, 'half').status, 'not_written')

  // 实测档：主流基线、同条件的指标对比、完整的实测依据和已登记的证据，缺一不可；不要求先有文献。
  const proof = labAttach(f.agent, proofInput({ requestId: 'proof', lab: true }))
  assert.equal(lab(f.agent, { type: 'round', requestId: 'r4', id: 'S-01', fields: MEASURED, evidence: [proof.attachmentId] }).tier, '实测')
  const noLiterature = { ...IDEA, baselines: MEASURED.baselines, metrics: MEASURED.metrics, measurement: MEASURED.measurement }
  assert.equal(lab(f.agent, { type: 'round', requestId: 's2-r1', id: 'S-02', fields: noLiterature, evidence: [proof.sha256] }).tier, '实测')
  // 单边指标不算对比，没有实测依据也不算：档位落回文献，就要写缺口。
  for (const fields of [{ ...MEASURED, metrics: [{ name: '内存', ours: '1.2 GB' }] }, { ...MEASURED, measurement: null }]) {
    const fallen = f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'fallen', id: 'S-01', fields, evidence: [proof.attachmentId] })
    assert.deepEqual([fallen.code, fallen.fields, fallen.retryable], ['NEEDS_INPUT', ['gaps'], true])
  }
  const unknown = 'A-' + '0'.repeat(16)
  const unregistered = f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'unregistered', id: 'S-01', fields: MEASURED, evidence: [unknown] })
  assert.deepEqual([unregistered.code, unregistered.details, unregistered.retryable], ['MISSING_EVIDENCE', { missing: [unknown] }, false])
  assert.equal(f.result(f.agent, 'unregistered').status, 'rejected')

  // 用错位置的字段不入账；写了不该写的字段入账。
  for (const [input, field] of [
    [{ type: 'round', requestId: 'm', id: 'S-01', baseRev: 1, fields: { ...IDEA, gaps: 'g' } }, 'round'],
    [{ type: 'round', requestId: 'm', id: 'S-01', reason: '新开一轮不该有理由', fields: { ...IDEA, gaps: 'g' } }, 'reason'],
    [{ type: 'round', requestId: 'm', id: 'S-01', level: '内部', fields: { ...IDEA, gaps: 'g' } }, 'level'],
    [{ type: 'round', requestId: 'm', id: 'S-01', key: 'dedup', fields: { ...IDEA, gaps: 'g' } }, 'key'],
  ])
    assert.deepEqual(f.fails(f.agent, 'labWrite', input).fields, [field])
  assert.equal(f.result(f.agent, 'm').status, 'not_written')
  for (const [extra, requestId] of [[{ tier: '实测' }, 'tier'], [{ subjectRev: 2 }, 'subject-rev']] as const) {
    const err = f.fails(f.agent, 'labWrite', { type: 'round', requestId, id: 'S-01', fields: { ...IDEA, gaps: 'g', ...extra } })
    assert.deepEqual([err.code, err.fields, err.retryable, f.result(f.agent, requestId).status], ['FORBIDDEN_FIELD', [Object.keys(extra)[0]], false, 'rejected'])
  }

  assert.deepEqual(labRead(f.agent).items.map((s) => [s.id, s.rounds.map((r) => [r.round, r.rev, r.tier, r.actor.name])]), [
    ['S-01', [[1, 1, '推演', '测试宿主'], [2, 1, '文献', '测试宿主'], [3, 1, '推演', '测试宿主'], [4, 1, '实测', '测试宿主']]],
    ['S-02', [[1, 1, '实测', '测试宿主']]],
  ])
})

test('a round is revised on top of its latest version and keeps the statement it answered', (t) => {
  const f = fixture(t)
  const { pose, lab, labRead, labAttach } = labTools(f)
  pose({ requestId: 's', key: 'dedup' })
  pose({ requestId: 's2', key: 'join' })
  lab(f.agent, { type: 'round', requestId: 'r1', id: 'S-01', fields: { ...IDEA, gaps: '没有对照' } })
  const proof = labAttach(f.agent, proofInput({ requestId: 'proof', lab: true }))
  lab(f.agent, { type: 'round', requestId: 'r2', id: 'S-01', fields: MEASURED, evidence: [proof.attachmentId] })

  // 修订一轮要带 baseRev 和 reason。没给的键沿用，数组整体替换；不给 evidence 沿用上一版的证据。
  assert.deepEqual(f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'fix', id: 'S-01', round: 2, baseRev: 1, fields: {} }).fields, ['reason'])
  const fixed = lab(f.agent, {
    type: 'round',
    requestId: 'fix',
    id: 'S-01',
    round: 2,
    baseRev: 1,
    reason: '改一处错字',
    fields: { conclusion: '内存约为哈希表的三分之一，耗时多百分之八', metrics: [{ name: '一亿行时的内存', mainstream: '3.6 GB', ours: '1.2 GB', note: '三遍取中位数' }] },
  })
  assert.deepEqual([fixed.rev, fixed.prevRev, fixed.created, fixed.tier, fixed.location], [2, 1, false, '实测', { id: 'S-01', round: 2, rev: 2 }])
  const round = labRead(f.agent, { id: 'S-01', round: 2 })
  assert.deepEqual(
    [round.subject?.id, round.current, round.round?.rev, round.round?.reason, round.round?.subjectRev, round.round?.fields.conclusion, round.round?.fields.proposal, round.round?.fields.metrics.length, round.round?.fields.metrics[0].note, round.round?.evidence],
    ['S-01', { rev: 2 }, 2, '改一处错字', 1, '内存约为哈希表的三分之一，耗时多百分之八', IDEA.proposal, 1, '三遍取中位数', [proof.sha256]],
  )
  assert.deepEqual(round.evidence.map((e) => [e.id, e.name, e.size, e.actor.name, 'projectId' in e]), [[proof.attachmentId, 'note.txt', 5, '测试宿主', false]])
  const before = labRead(f.agent, { id: 'S-01', round: 2, rev: 1, history: true })
  assert.deepEqual([before.round?.rev, before.current, before.round?.fields.conclusion, before.history?.map((h) => [h.rev, 'tier' in h ? h.tier : null, 'fields' in h])], [1, { rev: 2 }, IDEA.conclusion, [[1, '实测', false], [2, '实测', false]]])

  // 给 [] 才清空证据；证据没了档位就落回去，要写缺口。
  const cleared = lab(f.agent, { type: 'round', requestId: 'clear', id: 'S-01', round: 2, baseRev: 2, reason: '证据重新整理', evidence: [], fields: { gaps: '证据重新登记中' } })
  const after = labRead(f.agent, { id: 'S-01', round: 2 })
  assert.deepEqual([cleared.tier, cleared.rev, after.round?.evidence, after.evidence], ['文献', 3, [], []])

  // 基准过期入账；找不到的轮次不入账。
  const stale = f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'stale', id: 'S-01', round: 2, baseRev: 1, reason: '基于旧版', fields: {} })
  assert.deepEqual([stale.code, stale.details, stale.retryable], ['STALE_BASE', { id: 'S-01', round: 2, currentRev: 3 }, false])
  assert.equal(f.result(f.agent, 'stale').status, 'rejected')
  for (const input of [
    { type: 'round', requestId: 'm', id: 'S-09', fields: { ...IDEA, gaps: 'g' } },
    { type: 'round', requestId: 'm', id: 'S-01', round: 9, baseRev: 1, reason: 'r', fields: {} },
  ])
    assert.equal(f.fails(f.agent, 'labWrite', input).code, 'NOT_FOUND')
  assert.equal(f.result(f.agent, 'm').status, 'not_written')
  assert.deepEqual(f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'm', id: 'S-01', round: 0, baseRev: 1, reason: 'r', fields: {} }).fields, ['round'])
  for (const input of [{ id: 'S-01', round: 9 }, { id: 'S-01', round: 2, rev: 9 }]) assert.equal(f.fails(f.agent, 'labRead', input).code, 'NOT_FOUND')

  // 题面改版之后：修订旧轮仍指向它作答时的题面，新开的轮次才指向新题面；题面各版都读得回。
  pose({ requestId: 'edit', id: 'S-01', baseRev: 1, reason: '补充约束', fields: { goal: SUBJECT.goal + '，延迟不超过十秒' } })
  lab(f.agent, { type: 'round', requestId: 'old', id: 'S-01', round: 1, baseRev: 1, reason: '补一句适用范围', fields: { applies: '日志行长度均匀时' } })
  assert.equal(lab(f.agent, { type: 'round', requestId: 'new', id: 'S-01', fields: { ...IDEA, gaps: '按新题面重做，未实测' } }).round, 3)
  const whole = labRead(f.agent, { id: 'S-01', history: true })
  assert.deepEqual([whole.rounds?.map((r) => [r.round, r.rev, r.subjectRev, r.tier]), whole.history?.map((h) => [h.rev, 'fields' in h ? h.fields.goal : null])], [
    [[1, 2, 1, '推演'], [2, 3, 1, '文献'], [3, 1, 2, '推演']],
    [[1, SUBJECT.goal], [2, SUBJECT.goal + '，延迟不超过十秒']],
  ])

  // 两个宿主各写各的轮次：轮号顺延，互不覆盖；请求编号按操作者分开。
  const peer = host(f, '同伴')
  const mine = lab(f.agent, { type: 'round', requestId: 'same', id: 'S-02', fields: { ...IDEA, gaps: 'g' } })
  lab(f.agent, { type: 'round', requestId: 'first', id: 'S-02', fields: { ...IDEA, gaps: 'g' } })
  const theirs = lab(peer, { type: 'round', requestId: 'same', id: 'S-02', fields: { ...IDEA, gaps: 'g' } })
  assert.deepEqual([mine.round, theirs.round, mine.code === theirs.code], [1, 3, false])
  assert.deepEqual(labRead(peer).items[1].rounds.map((r) => [r.round, r.actor.name]), [[1, '测试宿主'], [2, '测试宿主'], [3, '同伴']])
})

test('a host with a limited scope sees only ordinary subjects and still runs rounds on them', (t) => {
  const f = fixture(t, ['P01'])
  const { pose, lab, labRead } = labTools(f)
  const wide = host(f, '全范围宿主')
  pose({ requestId: 'a', key: 'plain' })
  pose({ requestId: 'b', key: 'inner', level: '内部', fields: { ...SUBJECT, title: '内部题' } })
  pose({ requestId: 'c', key: 'locked', level: '受限', fields: { ...SUBJECT, title: '受限题' } })
  const narrow = (input: Record<string, unknown>) => f.fails(f.agent, 'labRead', input)

  assert.deepEqual([labRead(f.agent).items.map((s) => s.id), labRead(wide).items.map((s) => [s.id, s.level])], [['S-01'], [['S-01', '普通'], ['S-02', '内部'], ['S-03', '受限']]])
  assert.deepEqual([narrow({ id: 'S-02' }).code, narrow({ id: 'S-03' }).retryable, f.fails(f.agent, 'labWrite', { type: 'round', requestId: 'r', id: 'S-02', fields: { ...IDEA, gaps: 'g' } }).code], ['FORBIDDEN', true, 'FORBIDDEN'])
  assert.equal(lab(f.agent, { type: 'round', requestId: 'r', id: 'S-01', fields: { ...IDEA, gaps: 'g' } }).round, 1)

  // 题目升级之后，原来读得到的宿主立刻读不到；负责人和全范围宿主不受影响。
  pose({ requestId: 'raise', id: 'S-01', baseRev: 1, reason: '涉及未公开的设计', level: '受限' })
  assert.deepEqual([narrow({ id: 'S-01' }).code, labRead(f.agent).total, labRead(wide).items.map((s) => s.level)], ['FORBIDDEN', 0, ['受限', '内部', '受限']])
  assert.equal(labRead(wide, { id: 'S-01' }).rounds?.length, 1)

  // 实验室的读出结果里没有任何项目内容。
  assert.equal(/projectId|"records"|"modules"|"events"|"head"/.test(JSON.stringify(labRead(wide, { id: 'S-01', history: true }))), false)
})

test('lab evidence belongs to its uploader, and reuse is authorised per record', (t) => {
  const f = fixture(t)
  const { pose, lab, labRead, labAttach, fails: labFails } = labTools(f)
  const s = seed(f)
  const a = f.agent
  const b = host(f, '乙')
  const d = host(f, '丁')
  const c = host(f, '受限宿主', [s.p.id])
  pose({ requestId: 'locked', key: 'locked', level: '受限', fields: { ...SUBJECT, title: '受限题' } })
  pose({ requestId: 'open', key: 'open' })
  pose({ requestId: 'open2', key: 'open2' })
  const digest = createHash('sha256').update('foxos').digest('hex')

  // 每个上传者对同一内容各有一条记录，名称和备注互不可见；字节只存一份。
  const mine = labAttach(a, proofInput({ requestId: 'x', lab: true, name: '内部数据.csv', note: '受限项目导出' }))
  assert.deepEqual([mine.projectId, mine.lab, mine.duplicate, mine.attachmentId, mine.sha256, mine.size], [null, true, false, 'A-' + digest.slice(0, 16), digest, 5])
  assert.deepEqual([labAttach(a, proofInput({ requestId: 'x2', lab: true, name: '换个名字' })).duplicate, labAttach(a, proofInput({ requestId: 'x3', lab: true, name: '换个名字' })).name], [true, '内部数据.csv'])
  const theirs = labAttach(b, proofInput({ requestId: 'x', lab: true, name: '公开样本.csv' }))
  assert.deepEqual([theirs.duplicate, theirs.name, theirs.attachmentId], [false, '公开样本.csv', mine.attachmentId])
  assert.deepEqual(
    f.db.read((tx) => [tx.getBlob(LAB_SCOPE, digest)?.byteLength, tx.getBlob(s.p.id, digest)?.byteLength, tx.list(BUCKETS.labAttachments).length, tx.list(BUCKETS.attachments).length]),
    [5, undefined, 2, 0],
  )
  assert.equal(f.read(a, { type: 'attachment', projectId: s.p.id }).total, 0)
  assert.deepEqual(f.fails(a, 'attach', proofInput({ requestId: 'both', lab: true, projectId: s.p.id })).fields, ['projectId'])

  // 甲把自己的数据用在受限题上，乙把自己的同一份数据用在普通题上。
  assert.equal(lab(a, { type: 'round', requestId: 't', id: 'S-01', fields: MEASURED, evidence: [mine.attachmentId] }).tier, '实测')
  assert.equal(lab(b, { type: 'round', requestId: 'o', id: 'S-02', fields: MEASURED, evidence: [digest] }).tier, '实测')

  // 受限宿主按摘要引用这份数据：只认已用在普通题上的那条记录，带回来的是乙的名称，不是甲的受限文件名。
  assert.equal(lab(c, { type: 'round', requestId: 'c', id: 'S-03', fields: MEASURED, evidence: [digest] }).tier, '实测')
  const seen = labRead(c, { id: 'S-03' })
  assert.deepEqual([seen.rounds?.[0].evidence, seen.evidence.map((e) => [e.name, e.note, e.actor.name])], [[digest], [['公开样本.csv', null, '乙']]])
  assert.deepEqual(labRead(a, { id: 'S-01' }).evidence.map((e) => [e.name, e.note]), [['内部数据.csv', '受限项目导出']])
  // 丁没有登记过这份数据，也可以引用，同样只拿到已曝光的那条记录；同一记录只列一次。
  lab(d, { type: 'round', requestId: 'd', id: 'S-02', fields: MEASURED, evidence: [mine.attachmentId] })
  const shared = labRead(d, { id: 'S-02' })
  assert.deepEqual([shared.rounds?.map((r) => r.evidence), shared.evidence.map((e) => e.name)], [[[digest], [digest]], ['公开样本.csv']])

  // 只用在受限题上的数据，别人不能挂到普通题上；自己重新登记一份之后才可以。这类拒绝不入账。
  const other = Buffer.from('other').toString('base64')
  const yDigest = createHash('sha256').update('other').digest('hex')
  labAttach(a, { requestId: 'y', lab: true, name: '只给受限题', contentBase64: other })
  lab(a, { type: 'round', requestId: 't2', id: 'S-01', round: 1, baseRev: 1, reason: '补一份数据', fields: { gaps: 'g' }, evidence: [mine.attachmentId, yDigest] })
  const stranger = (actor: Actor, requestId: string) => labFails(actor, { type: 'round', requestId, id: 'S-02', fields: MEASURED, evidence: [yDigest] })
  assert.deepEqual([stranger(d, 'dy').code, stranger(d, 'dy').retryable, stranger(c, 'cy').code], ['FORBIDDEN', true, 'FORBIDDEN'])
  assert.deepEqual([f.result(d, 'dy').status, f.result(c, 'cy').status], ['not_written', 'not_written'])
  const own = labAttach(d, { requestId: 'y', lab: true, name: '公开副本', contentBase64: other })
  assert.deepEqual([own.duplicate, own.name], [false, '公开副本'])
  assert.equal(lab(d, { type: 'round', requestId: 'dy', id: 'S-02', round: 2, baseRev: 1, reason: '换用自己的副本', fields: MEASURED, evidence: [yDigest] }).tier, '实测')
  assert.deepEqual(labRead(d, { id: 'S-02', round: 2 }).evidence.map((e) => e.name), ['公开副本'])

  // 证据不跨范围：项目里的附件不能挂到实验室，实验室的证据也不能挂到项目的技术卡。
  const projectProof = f.attach(a, { requestId: 'project', projectId: s.p.id, name: '项目内.txt', contentBase64: Buffer.from('project-only').toString('base64') })
  assert.equal(labFails(a, { type: 'round', requestId: 'mix', id: 'S-02', fields: MEASURED, evidence: [projectProof.attachmentId] }).code, 'MISSING_EVIDENCE')
  assert.equal(f.fails(a, 'write', card({ requestId: 'card', evidence: [mine.attachmentId] })).code, 'MISSING_EVIDENCE')
})

test('a card references a lab subject by exact round and revision', (t) => {
  const f = fixture(t)
  const { pose, lab, labRead } = labTools(f)
  const s = seed(f)
  pose({ requestId: 's' })
  lab(f.agent, { type: 'round', requestId: 'lab-r', id: 'S-01', fields: { ...IDEA, gaps: 'g' } })
  const refs = () => (f.read(f.agent, { id: written.id }).revision?.fields as CardFields).labRefs
  const linked = (actor: Actor) => f.read(actor, { id: written.id }).linked?.lab

  // rev 省略时钉住那一轮当时的最新版；之后轮次再改，卡仍指向原来那一版。
  const written = f.write(f.agent, card({ requestId: 'c1', fields: { labRefs: [{ id: 'S-01', round: 1 }] } }))
  const summary = { id: 'S-01', title: SUBJECT.title, round: 1, rev: 1, tier: '推演' }
  assert.deepEqual([refs(), linked(f.agent)], [[{ id: 'S-01', round: 1, rev: 1 }], [summary]])
  lab(f.agent, { type: 'round', requestId: 'lab-r2', id: 'S-01', round: 1, baseRev: 1, reason: '补文献', fields: SOURCED })
  assert.deepEqual([refs(), linked(f.agent)], [[{ id: 'S-01', round: 1, rev: 1 }], [summary]])

  // 修订卡片不给 labRefs 就沿用；给了就换成新的指向。
  f.write(f.agent, { type: 'card', requestId: 'c2', id: written.id, baseRev: 1, reason: '补充实现', fields: { impl: '修订与事件在同一事务中写入。' } })
  assert.deepEqual(refs(), [{ id: 'S-01', round: 1, rev: 1 }])
  f.write(f.agent, { type: 'card', requestId: 'c3', id: written.id, baseRev: 2, reason: '指向最新版', fields: { labRefs: [{ id: 'S-01', round: 1, rev: 2 }] } })
  assert.deepEqual([refs(), linked(f.agent)], [[{ id: 'S-01', round: 1, rev: 2 }], [{ ...summary, rev: 2, tier: '文献' }]])
  // 没有引用的卡不带这个字段；实验室的读出结果里也没有卡片。
  const plain = f.write(f.agent, card({ requestId: 'plain', key: 'plain', fields: receiptFields }))
  assert.equal(f.read(f.agent, { id: plain.id }).linked?.lab, undefined)
  assert.equal(JSON.stringify(labRead(f.agent)).includes(written.id), false)

  // 题号、轮次或版本不存在，整张卡写不进去，并且入账。
  const referenced = (requestId: string, ref: unknown) => card({ requestId, fields: { ...receiptFields, nodeId: s.build.id, labRefs: [ref] } })
  for (const [ref, requestId, details] of [
    [{ id: 'S-09', round: 1 }, 'no-subject', { id: 'S-09' }],
    [{ id: 'S-01', round: 9 }, 'no-round', { id: 'S-01', round: 9, lastRound: 1 }],
    [{ id: 'S-01', round: 1, rev: 9 }, 'no-rev', { id: 'S-01', round: 1, currentRev: 2 }],
  ] as const) {
    const err = f.fails(f.agent, 'write', referenced(requestId, ref))
    assert.deepEqual([err.code, err.fields, err.details, err.retryable], ['BAD_REFERENCE', ['labRefs'], details, false])
    assert.equal(f.result(f.agent, requestId).status, 'rejected')
  }
  for (const ref of [{ id: 'P01', round: 1 }, { id: 'S-01' }, { id: 'S-01', round: 0 }, { id: 'S-01', round: 1, rev: 0 }, 'S-01']) {
    const err = f.fails(f.agent, 'write', referenced('shape', ref))
    assert.deepEqual([err.code, err.fields], ['NEEDS_INPUT', ['labRefs']])
  }
  assert.equal(f.result(f.agent, 'shape').status, 'not_written')

  // 题升到内部之后，读不到这道题的宿主看卡片时引用摘要里不再出现它，也不能再引用；读得到的宿主照常。
  const narrow = host(f, '受限宿主', [s.p.id])
  assert.equal(linked(narrow)?.length, 1)
  pose({ requestId: 'raise', id: 'S-01', baseRev: 1, reason: '内部讨论', level: '内部' })
  assert.deepEqual([linked(narrow), linked(f.agent)?.[0].title], [[], SUBJECT.title])
  assert.equal(f.fails(narrow, 'write', referenced('n', { id: 'S-01', round: 1 })).code, 'FORBIDDEN')
  assert.equal(f.result(narrow, 'n').status, 'not_written')
})
