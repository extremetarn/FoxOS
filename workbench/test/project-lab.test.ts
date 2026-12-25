import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { call } from '../src/service.ts'
import { owner } from '../src/auth.ts'
import { routes } from '../src/routes.ts'
import { append, card, fixture, proofInput, resultInput, seed } from './service-fixture.ts'
import { host, labTools, MEASURED, SUBJECT } from './lab-fixture.ts'

function arrange(t: TestContext) {
  const f = fixture(t)
  const { agent, db } = f
  seed(f)
  const lab = labTools(f)
  const input = {
    requestId: 'private-project-number',
    projectId: 'P01',
    cardId: 'DB-01',
    cardRev: 1,
    fields: SUBJECT,
  }
  const propose = (extra = {}) => call(db, agent, 'labPropose', { ...input, ...extra })
  const read = () => lab.labRead(owner, { id: 'S-01', history: true })
  const measure = (round: number, fields = {}, file = round, extraProofs: string[] = []) => {
    const a = lab.labAttach(agent, {
      lab: true,
      requestId: 'f' + round,
      name: '试验.txt',
      contentBase64: Buffer.from('evidence-' + file).toString('base64'),
    })
    return lab.lab(agent, {
      type: 'round',
      id: 'S-01',
      requestId: 'r' + round,
      evidence: [a.attachmentId, ...extraProofs],
      fields: {
        ...MEASURED,
        measurement: { ...MEASURED.measurement, data: '样本' + round },
        scenario: '条件' + round,
        criterion: '内存小于 2 GB',
        verdict: 'pass',
        applies: '允许两次扫描',
        excludes: '单遍输入',
        ...fields,
      },
    })
  }
  return { ...lab, ...f, input, propose, readSubject: read, measure, maturity: () => read().maturity! }
}

test('maturity keeps trials through level and title edits but isolates changed scenarios and goals', (t) => {
  const f = arrange(t)
  const { id } = f.pose()
  const edit = (baseRev: number, fields: Record<string, string>, level: '内部' | '普通' = '普通') =>
    f.lab(owner, { id, type: 'subject', requestId: 'edit' + baseRev, baseRev, reason: '修订', level, fields })
  for (const n of [1, 2, 3]) f.measure(n)
  const before = f.maturity()
  assert.equal(before.status, '待入池复核')
  edit(1, {}, '内部')
  assert.deepEqual(f.maturity(), before)
  edit(2, { ...SUBJECT, title: '修正后的标题' })
  assert.deepEqual(f.maturity(), before)
  f.measure(4)
  assert.deepEqual(f.maturity().rounds, [1, 2, 3, 4])
  edit(3, { goal: '处理速度优先' })
  assert.equal(f.maturity().count, 0)
  f.measure(5)
  edit(4, { title: '标题再次修正' })
  assert.deepEqual(f.maturity().rounds, [5])
  edit(5, { scenario: '内存限制变成 1 GB' })
  assert.equal(f.maturity().count, 0)
  assert.equal(f.labRead(owner, { id, rev: 2 }).maturity!.count, 3)
  assert.equal(f.labRead(owner, { id, round: 1 }).round!.subjectRev, 1)
})

test('maturity preserves authorized project credit and source across renamed and relabeled subjects', (t) => {
  const f = arrange(t)
  const { agent } = f
  f.write(agent, card())
  const evidence = [f.attach(agent, proofInput()).attachmentId]
  for (const c of ['offline', 'restart']) f.write(agent, resultInput('DB-01', c, 'pass', { evidence }))
  const { id } = f.propose()
  const source = f.readSubject().subject!.source
  assert.ok(source)
  f.measure(1)
  f.measure(2)
  const initial = f.maturity()
  assert.equal(initial.count, 3)
  f.lab(owner, {
    type: 'subject',
    id,
    requestId: 'relabel',
    level: '内部',
    reason: '调级',
    fields: { title: '修正一个错字' },
    baseRev: 1,
  })
  assert.deepEqual(f.readSubject().subject!.source, source)
  assert.deepEqual(f.maturity(), initial)
  assert.equal(f.labRead(host(f, '仅限当前项目', ['P01'])).total, 0)
  f.lab(owner, {
    type: 'subject',
    id,
    requestId: 'new-goal',
    reason: '修订目标',
    fields: { goal: '低延迟' },
    baseRev: 2,
  })
  assert.equal(f.readSubject().subject!.source, undefined)
  assert.equal(f.maturity().count, 0)
  assert.equal(f.labRead(owner, { id, rev: 2 }).maturity!.projectCount, 1)
  assert.equal(f.fails(agent, 'labPropose', { ...f.input, requestId: 'changed-subject' }).code, 'NEEDS_INPUT')
  assert.equal(f.maturity().projectCount, 0)
})

test('maturity suspends the source on card edits before new results arrive and rechecks exact fields', (t) => {
  const f = arrange(t)
  const { agent, input } = f
  f.write(agent, card())
  const evidence = [f.attach(agent, proofInput()).attachmentId]
  for (const c of ['offline', 'restart']) f.write(agent, resultInput(input.cardId, c, 'pass', { evidence }))
  f.propose()
  assert.equal(f.maturity().projectCount, 1)
  f.write(agent, append(input.cardId, 1, 'edit-card', { impl: '修订实现' }))
  assert.equal(f.maturity().projectCount, 0)
  assert.equal(f.readSubject().subject!.source, undefined)
  const revised = { ...input, requestId: 'relink-card', cardRev: 2 }
  assert.equal(
    f.fails(agent, 'labPropose', { ...revised, fields: { ...SUBJECT, goal: '其他目标' } }).code,
    'NEEDS_INPUT',
  )
  assert.equal(f.propose(revised).created, false)
  assert.equal(f.readSubject().subject!.source!.cardRev, 2)
  f.write(owner, append(input.cardId, 2, 'sensitive', {}, { level: '内部' }))
  assert.equal(f.readSubject().subject!.source, undefined)
  assert.equal(f.maturity().projectCount, 0)
})

test('maturity requires three distinct measured trials and rejects unsupported verdicts', (t) => {
  const f = arrange(t)
  const { id } = f.pose()
  assert.equal(f.maturity().required, 3)
  assert.deepEqual(f.maturity().gaps, ['还需 3 个不同情景的实测', '待完成实验室对照验证'])
  const fields = {
    ...MEASURED,
    measurement: null,
    literature: [],
    scenario: '理论计算',
    gaps: '无实测',
    criterion: '未实测',
    verdict: 'pass',
  }
  const trial = { type: 'round' as const, requestId: 'unmeasured', id, fields }
  assert.equal(
    f.fails(f.agent, 'labWrite', { ...trial, fields: { ...fields, verdict: 'unknown' } }).code,
    'NEEDS_INPUT',
  )
  assert.equal(f.lab(f.agent, trial).tier, '推演')
  assert.equal(f.maturity().count, 0)
  f.measure(2)
  f.measure(3)
  assert.equal(f.maturity().count, 2)
  assert.equal(f.maturity().status, '验证中')
  assert.deepEqual(f.maturity().gaps, ['还需 1 个不同情景的实测'])
  f.measure(4, { applies: '允许两次扫描。', excludes: '单遍输入。' })
  assert.equal(f.maturity().status, '待入池复核')
})

test('maturity flags distinct methods, inconsistent boundaries and identical use and exclusion criteria', (t) => {
  const f = arrange(t)
  const { id } = f.pose()
  f.measure(1, { applies: '条件相同', excludes: '条件相同' })
  assert.equal(f.maturity().status, '需复核')
  f.measure(2)
  f.measure(3)
  const normal = { proposal: MEASURED.proposal, applies: '允许两次扫描', excludes: '单遍输入' }
  const changes = [{ proposal: '另一种方法' }, { applies: '仅限小数据' }, { excludes: '输入量大' }, {}]
  for (const [i, change] of changes.entries()) {
    f.lab(f.agent, {
      id,
      round: 1,
      baseRev: i + 1,
      requestId: 'recheck-' + i,
      type: 'round',
      reason: '核实边界',
      fields: { ...normal, ...change },
    })
    assert.equal(f.maturity().count, 3)
    assert.equal(f.maturity().status, i === 3 ? '待入池复核' : '需复核')
  }
})

test('labPropose accepts public web references while rejecting actual local paths', (t) => {
  const f = arrange(t)
  f.write(f.agent, card())
  for (const [i, goal] of [
    '目录 D:/private/notes',
    '保存 C:\\work\\logs',
    '目标 \\\\network\\share',
  ].entries()) {
    assert.equal(
      f.fails(f.agent, 'labPropose', { ...f.input, requestId: 'invalid' + i, fields: { ...SUBJECT, goal } })
        .code,
      'NEEDS_INPUT',
    )
  }
  assert.equal(
    f.propose({ fields: { ...SUBJECT, goal: '达到规范 https://example.com/spec 第 3 节的要求' } }).id,
    'S-01',
  )
})

test('labPropose accepts /home/ inside a web URL but refuses a local Unix path', (t) => {
  const f = arrange(t)
  f.write(f.agent, card())
  const goal = '核对 https://example.com/home/spec 中的边界条件'
  const denied = f.fails(f.agent, 'labPropose', {
    ...f.input,
    fields: { ...SUBJECT, goal: '核对 /home/demo/spec 中的边界条件' },
  })
  assert.equal(denied.code, 'NEEDS_INPUT')
  assert.equal(denied.details?.kind, 'path')
  assert.deepEqual(denied.fields, ['fields.goal'])
  assert.equal(f.propose({ fields: { ...SUBJECT, goal } }).created, true)
  assert.equal(f.readSubject().subject?.goal, goal)
})

test('labPropose screens referenced names without blocking ordinary words and unrelated files', (t) => {
  const f = arrange(t)
  const ids = ['数据', '日志', 'data', '报告.pdf', '留存的内部样本', '无关附件.txt'].map(
    (name, i) =>
      f.attach(
        f.agent,
        proofInput({
          name,
          requestId: 'p' + i + '-attachment',
          contentBase64: Buffer.from('file-' + i).toString('base64'),
        }),
      ).attachmentId,
  )
  f.write(f.agent, card({ evidence: ids.slice(0, -1) }))
  for (const name of ['报告.pdf', '留存的内部样本']) {
    const err = f.fails(f.agent, 'labPropose', { ...f.input, fields: { ...SUBJECT, goal: name } })
    assert.equal(err.code, 'NEEDS_INPUT')
    assert.deepEqual(err.fields, ['fields.goal'])
    assert.equal(err.details?.kind, 'attachment')
  }
  assert.equal(
    f.propose({ fields: { ...SUBJECT, goal: '数据来自多台机器，input data 为日志。无关附件.txt' } }).id,
    'S-01',
  )
})

test('labPropose screens invisible source traces and never echoes secret content', (t) => {
  const f = arrange(t)
  f.write(f.agent, card())
  for (const mark of ['\u00ad', '\u2060', '\ufe0f']) {
    assert.equal(
      f.fails(f.agent, 'labPropose', { ...f.input, fields: { ...SUBJECT, title: '示例' + mark + '项目' } })
        .code,
      'NEEDS_INPUT',
    )
  }
  const secret = 'foxos_' + 'z'.repeat(43)
  const err = f.fails(f.agent, 'labPropose', { ...f.input, fields: { ...SUBJECT, goal: secret } })
  assert.equal(err.code, 'NEEDS_INPUT')
  assert.equal(JSON.stringify(err.toJSON()).includes(secret), false)
})

test('maturity excludes mixed evidence from a verified project or an earlier counted round', (t) => {
  const f = arrange(t)
  const { agent } = f
  f.write(agent, card())
  const evidence = [f.attach(agent, proofInput()).attachmentId]
  for (const c of ['offline', 'restart']) f.write(agent, resultInput('DB-01', c, 'pass', { evidence }))
  f.propose()
  const copy = f.labAttach(agent, proofInput({ lab: true, requestId: 'copied' }))
  f.measure(1, {}, 1, [copy.attachmentId])
  assert.deepEqual(f.maturity().rounds, [])
  f.measure(2)
  const seen = f.readSubject().rounds![1].evidence[0]
  f.measure(3, {}, 3, [seen])
  assert.deepEqual(f.maturity().rounds, [2])
  assert.equal(f.maturity().count, 2)
})

test('labPropose enforces project scope, exact card, ordinary level, privacy and owner-only edits', (t) => {
  const f = arrange(t)
  const { agent, input, fails } = f
  const proof = f.attach(agent, proofInput())
  f.write(agent, card({ fields: { paths: ['src/private.ts'] }, evidence: [proof.attachmentId] }))
  const otherProject = f.register(agent, {
    type: 'project',
    requestId: 'other',
    key: 'other',
    title: '其他项目',
  })
  const other = host(f, '未授权项目', [otherProject.id])
  assert.equal(fails(other, 'labPropose', input).code, 'FORBIDDEN')
  for (const [i, change] of [
    { cardId: 'N01' },
    { cardRev: 9 },
    { fields: { ...SUBJECT, maturity: 3 } },
    ...['示例项目', 'src/private.ts', 'note.txt', 'D:/secret/data', 'foxos_' + 'x'.repeat(43)].map(
      (goal) => ({ fields: { ...SUBJECT, goal } }),
    ),
  ].entries())
    fails(agent, 'labPropose', { ...input, requestId: 'deny-' + i, ...change })
  assert.equal(f.labRead(agent).total, 0)
  const s = f.propose()
  assert.equal(s.id, 'S-01')
  assert.equal(f.propose().replayed, true)
  const reused = f.propose({ requestId: 'reuse', fields: { ...SUBJECT, title: '不能改名' } })
  assert.equal(reused.created, false)
  assert.match(reused.hint ?? '', /未覆盖/)
  assert.equal(f.readSubject().subject!.title, SUBJECT.title)
  assert.equal(f.readSubject().subject!.fromProject, true)
  assert.doesNotMatch(
    JSON.stringify(f.labRead(other, { id: s.id, history: true })),
    /P01|DB-01|private-project-number|示例项目|private\.ts|note\.txt|SQLite/,
  )
  const lost = { ...agent, projectIds: [] }
  assert.equal(fails(lost, 'labPropose', input).code, 'FORBIDDEN')
  assert.equal(fails(lost, 'result', { requestId: input.requestId }).code, 'FORBIDDEN')
  f.lab(owner, {
    type: 'subject',
    id: s.id,
    baseRev: 1,
    reason: '调级',
    level: '内部',
    fields: {},
    requestId: 'hide',
  })
  assert.equal(
    fails(host(f, '部分授权', ['P01']), 'labPropose', { ...input, requestId: 'hidden' }).code,
    'FORBIDDEN',
  )
  f.write(owner, append(input.cardId, 1, 'restrict', {}, { level: '受限', projectId: 'P01' }))
  assert.equal(
    fails(agent, 'labPropose', { ...input, cardRev: 2, requestId: 'no-restrict' }).code,
    'FORBIDDEN',
  )
})

test('labPropose honors owner project marks independently of ordinary card level', (t) => {
  const f = arrange(t)
  const api = routes(f.db, call)
  const { projectId, cardId } = f.input
  f.write(f.agent, card())
  const evidence = [f.attach(f.agent, proofInput()).attachmentId]
  for (const name of ['offline', 'restart']) f.write(f.agent, resultInput(cardId, name, 'pass', { evidence }))
  api('mark', { projectId, restricted: true })
  assert.equal(f.fails(f.agent, 'labPropose', { ...f.input, requestId: 'blocked' }).code, 'FORBIDDEN')
  assert.equal(f.labRead(owner).total, 0)
  api('mark', { projectId, restricted: false })
  const { id } = f.propose()
  assert.deepEqual(f.readSubject().subject?.source, { projectId, cardId, cardRev: 1 })
  assert.equal(f.maturity().projectCount, 1)
  api('mark', { projectId, restricted: true })
  assert.equal(f.maturity().projectCount, 0)
  assert.equal(f.fails(f.agent, 'labPropose', { ...f.input, requestId: 'blocked-again' }).code, 'FORBIDDEN')
  assert.doesNotMatch(
    JSON.stringify(f.labRead(owner, { id, history: true })),
    /P01|DB-01|private-project-number/,
  )
})

test('maturity counts one fully verified project plus distinct lab trials, invalidates stale and failed results', (t) => {
  const f = arrange(t)
  const { agent, input, maturity, measure } = f
  f.write(agent, card())
  f.propose()
  assert.equal(maturity().projectCount, 0)
  const evidence = [f.attach(agent, proofInput()).attachmentId]
  const pass = (key: string, rev = 1) =>
    f.write(
      agent,
      resultInput('DB-01', key, 'pass', {
        requestId: 'pass-' + key + rev,
        evidence,
        fields: { cardRev: rev, env: 'Node', note: '实测通过' },
      }),
    )
  pass('offline')
  assert.equal(maturity().count, 0)
  pass('restart')
  assert.equal(maturity().count, 1)
  measure(1, { scenario: null })
  measure(2)
  measure(3)
  assert.deepEqual(maturity().rounds, [2, 3])
  assert.equal(maturity().count, 3)
  assert.equal(maturity().status, '待入池复核')
  f.write(agent, resultInput(input.cardId, 'restart', 'fail', { fields: { note: '失败' } }))
  assert.equal(maturity().count, 2)
  assert.equal(maturity().status, '需复核')
  f.write(agent, append(input.cardId, 1, 'revise', { impl: '新版' }))
  const stale = f.fails(agent, 'labPropose', { ...input, requestId: 'stale' })
  assert.equal(stale.code, 'STALE_BASE')
  assert.equal(stale.details?.currentRev, 2)
  pass('offline', 2)
  pass('restart', 2)
  assert.equal(maturity().projectCount, 0)
  assert.equal(f.propose({ requestId: 'refresh', cardRev: 2 }).created, false)
  assert.equal(maturity().projectCount, 1)
  assert.equal(maturity().count, 3)
  assert.equal(f.labRead(agent).total, 1)
})

test('maturity excludes renamed samples, recycled proof, old statements and incomplete or retracted trials', (t) => {
  const f = arrange(t)
  const { agent, maturity, measure } = f
  const { id } = f.pose()
  measure(1)
  measure(2, { scenario: '条 件１' })
  measure(3, { measurement: { ...MEASURED.measurement, data: '样本1' } })
  measure(4, {}, 1)
  measure(5, { criterion: null })
  measure(6, { verdict: null })
  assert.equal(maturity().count, 1)
  assert.equal(maturity().excluded.length, 5)
  measure(7)
  measure(8, { excludes: null })
  assert.equal(maturity().count, 3)
  assert.match(maturity().gaps.join(''), /禁用/)
  const amend = (baseRev: number, fields: Record<string, unknown>, extra = {}) =>
    f.lab(agent, {
      type: 'round',
      id,
      round: 8,
      baseRev,
      requestId: 'edit-' + baseRev,
      fields,
      reason: '复验',
      ...extra,
    })
  amend(1, { excludes: '单遍输入' })
  assert.equal(maturity().status, '待入池复核')
  amend(2, { excludes: '允许两次扫描' })
  assert.equal(maturity().status, '需复核')
  amend(3, { excludes: '单遍输入', verdict: 'fail' })
  assert.equal(maturity().status, '需复核')
  assert.equal(maturity().count, 2)
  amend(4, { verdict: 'pass' })
  assert.equal(maturity().count, 3)
  amend(5, { gaps: '证据已撤回', verdict: null }, { evidence: [] })
  assert.equal(maturity().count, 2)
  assert.equal(
    f.fails(agent, 'labWrite', {
      requestId: 'spoof',
      id,
      type: 'round',
      fields: { ...MEASURED, maturity: 3 },
    }).code,
    'FORBIDDEN_FIELD',
  )
  f.lab(owner, {
    type: 'subject',
    id,
    requestId: 'subject-2',
    baseRev: 1,
    reason: '换条件',
    fields: { scenario: '只允许顺序读取' },
  })
  assert.equal(maturity().count, 0)
  assert.equal(f.labRead(agent, { id, rev: 1 }).maturity!.count, 2)
})
