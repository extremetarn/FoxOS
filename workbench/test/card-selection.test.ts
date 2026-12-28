import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { owner } from '../src/auth.ts'
import { call } from '../src/service.ts'
import { key } from '../src/service/ids.ts'
import { BUCKETS, type CardFields, type RecordHead, type Revision, type WriteInput } from '../src/service/types.ts'
import { append, atLevel, card, fixture, proofInput, resultInput, seed } from './service-fixture.ts'
import { fields as poolFields, measured, project } from './tech-sample.ts'

function setup(t: TestContext) {
  const f = fixture(t, '*', ':memory:')
  const { p, choose } = seed(f)
  const read = (id: string, rev?: number) => f.read(f.agent, { id, rev })
  const fields = (id: string, rev?: number) => read(id, rev).revision!.fields as CardFields
  const reject = (input: WriteInput, ...missing: string[]) => {
    const error = f.fails(f.agent, 'write', input)
    assert.equal(error.code, 'NEEDS_INPUT', input.requestId)
    for (const field of missing) assert.ok(error.fields?.includes(field), input.requestId + ' / ' + error.message)
    assert.equal(f.result(f.agent, input.requestId).status, 'not_written')
  }
  return { ...f, projectId: p.id, nodeId: choose.id, detail: read, fields, reject }
}

test('project cards require a node, a concrete choice, its rationale, trade-offs, review trigger and verification cases', (t) => {
  const f = setup(t)
  for (const field of ['moduleId', 'nodeId', 'choice', 'kind', 'purpose', 'constraint', 'decide', 'decision', 'cost', 'recheck', 'cases']) {
    const fields = { ...card().fields }
    delete fields[field]
    f.reject({ ...card({ requestId: 'missing-' + field }), fields }, field)
  }
  f.reject(card({ requestId: 'no-cases', fields: { cases: [] } }), 'cases')
  f.reject(card({ requestId: 'placeholder', fields: { cost: '待补充' } }), 'cost')
  f.reject(card({ requestId: 'tautology', fields: { decide: 'SQLite' } }), 'decide')
  f.reject(card({ requestId: 'purpose-as-reason', fields: { decide: card().fields.purpose } }), 'decide')
  assert.equal(f.detail(f.nodeId).linked?.cards?.length, 0)
  assert.equal(f.write(f.agent, card()).id, 'DB-01')
})

test('a card names one technology, never a module, node, category, list or free-form heading', (t) => {
  const f = setup(t)
  const invalid = ['待定', 'T\u200bBD', '...', '存 储', '选型', '数据库', 'SQLite、JSON', 'SQLite；JSON', 'SQLite\nJSON']
  for (const [index, choice] of invalid.entries()) {
    // 省略标题，避免标题不匹配掩盖技术名本身的问题。
    const fields = { ...card().fields }
    delete fields.title
    f.reject({ ...card({ requestId: 'name-' + index }), fields: { ...fields, choice } }, 'choice')
  }
  f.reject(card({ requestId: 'bad-title', fields: { title: '离线存储的实现经过' } }), 'title')
  const { id } = f.write(f.agent, card({ fields: { title: 'SQLite' } }))
  f.reject(append(id, 1, 'rename', { title: '存储模块' }), 'title')
  assert.equal(f.detail(id).record?.rev, 1)
  f.reject(append(id, 1, 'subtitle', { title: 'SQLite · 业务验收安排' }), 'title')
  assert.equal(f.fields(id).title, 'SQLite')
  assert.equal(f.fields(id, 1).title, 'SQLite')
})

const locked = '既有设备只接受 SQLite 格式的单文件数据库，交付时禁止转换格式。'
const alternatives = [{ name: 'JSON 文件', cost: '需自行处理并发写入和异常恢复。' }]

test('alternatives are distinct and justified, or an external constraint rules them out', (t) => {
  const f = setup(t)
  f.reject(card({ requestId: 'neither', fields: { options: [] } }), 'options', 'noAlternativeReason')
  f.reject(card({ requestId: 'both', fields: { noAlternativeReason: locked } }), 'options', 'noAlternativeReason')
  f.reject(card({ requestId: 'excuse', fields: { options: [], noAlternativeReason: '无' } }), 'noAlternativeReason')
  f.reject(card({ requestId: 'no-cost', fields: { options: [{ name: 'JSON 文件' }] } }), 'options')
  f.reject(card({ requestId: 'same', fields: { options: [{ name: 'ＳＱＬite', cost: '只能串行写入。' }] } }), 'options')
  const duplicate = { name: 'json文\u200b件', cost: '故障后需要恢复。' }
  f.reject(card({ requestId: 'duplicate', fields: { options: [...alternatives, duplicate] } }), 'options')

  const { id } = f.write(f.agent, card({ fields: { options: [], noAlternativeReason: locked } }))
  f.reject(append(id, 1, 'still-locked', { options: alternatives }), 'options')
  f.write(f.agent, append(id, 1, 'unlock', { options: alternatives, noAlternativeReason: null }))
  assert.deepEqual(f.fields(id).options, alternatives)
  assert.equal(f.fields(id).noAlternativeReason, null)
  f.reject(append(id, 2, 'still-open', { noAlternativeReason: locked }), 'noAlternativeReason')
  f.write(f.agent, append(id, 2, 'lock', { options: [], noAlternativeReason: locked }))
  assert.deepEqual(f.fields(id).options, [])
  assert.equal(f.fields(id).noAlternativeReason, locked)
  assert.equal(f.fields(id, 1).noAlternativeReason, locked)
  assert.deepEqual(f.fields(id, 2).options, alternatives)
})

test('reject bundled technologies and copied node goals while allowing protocol names and short constraints', (t) => {
  const f = setup(t)
  for (const [i, choice] of ['Vue+Vite', 'Vue 3.5 与 TypeScript', 'Vue 3.5 以及 Vite', '架构决策', '技术选型',
    '关键线路法与挣得值分析', '层次分析法和关键线路法', 'SQLite · 验收计划', 'PostgreSQL '.repeat(9)].entries()) {
    f.reject(card({ requestId: 'bundle-' + i, fields: { choice, title: choice } }), 'choice')
  }
  const goal = '核验每一笔提交的项目修订、对应的回执以及重启之后的数据一致性。'
  f.write(f.agent, append(f.nodeId, 1, 'extend-goal', { goal }, { type: 'node' }))
  f.reject(card({ requestId: 'paste-constraint', fields: { constraint: '规划中。' + goal } }), 'constraint')
  f.reject(card({ requestId: 'paste-problem', fields: { purpose: goal.slice(0, -1) } }), 'purpose')
  f.write(f.agent, append(f.nodeId, 2, 'short-goal', { goal: '离线运行' }, { type: 'node' }))
  for (const [i, choice] of ['C++', 'TCP/IP', 'HTTP/2', 'B+ 树', '前缀和算法', '位与运算', '.NET', 'Ant Design Vue 4'].entries()) {
    f.write(f.agent, card({ requestId: 'valid-' + i, fields: { choice, title: choice, constraint: '离线运行' } }))
  }
})

test('reject generic categories and duplicates on the same node while preserving distinct applications', (t) => {
  const f = setup(t)
  for (const [i, kind] of ['技术', '其他', '架构决策'].entries()) {
    f.reject(card({ requestId: 'generic-' + i, fields: { kind } }), 'kind')
  }
  const original = f.write(f.agent, card())
  const purpose = String(card().fields.purpose)
  const choice = 'ＳＱＬｉｔｅ'
  f.reject(card({ requestId: 'dup', fields: { title: choice, choice, purpose: '  ' + purpose.replace('？', '?') } }), 'choice', 'purpose')
  f.register(f.agent, { type: 'round', requestId: 'new-round', key: 'next', title: '下一轮' })
  f.reject(card({ requestId: 'wrong-round-duplicate', roundId: 'R02' }), 'roundId')
  const second = f.write(f.agent, card({ requestId: 'other-problem', fields: { purpose: '如何通过本地索引按批次检索？' } }))
  const third = f.write(f.agent, card({ requestId: 'other-node', fields: { nodeId: 'N02' } }))
  f.reject(append(second.id, 1, 'dup-question', { purpose }), 'purpose')
  f.reject(append(third.id, 1, 'dup-move', { nodeId: f.nodeId }), 'choice')
  assert.equal(f.write(f.agent, append(original.id, 1, 'revise', { choice: 'SQLite', purpose, cost: '串行写入需要排队。' })).rev, 2)
  assert.equal(f.detail(f.nodeId).linked?.cards?.length, 2)
  assert.equal(f.detail('N02').linked?.cards?.length, 1)
})

test('one node exposes separate choices and read filters by technology or engineering question', (t) => {
  const f = setup(t)
  const storage = f.write(f.agent, card())
  const journal = f.write(f.agent, card({
    requestId: 'journal',
    fields: {
      choice: 'WAL',
      title: 'WAL',
      kind: '日志模式',
      purpose: '读事务较长时怎样避免阻塞新记录提交？',
      constraint: '多个本地连接共用同一磁盘。',
      decide: '写入方追加日志，读取方使用已有快照。',
      options: [{ name: '回滚日志', cost: '提交前需等待读取方释放共享锁。' }],
      cost: '长读事务可能导致日志不断增大。',
      recheck: '检查点长时间无法推进时复核。',
      cases: [{ key: 'reader', name: '只读事务期间提交新记录' }],
    },
  }))
  const cards = f.detail(f.nodeId).linked?.cards
  assert.deepEqual(cards?.map(c => [c.head.id, (c.fields as CardFields).choice]), [[storage.id, 'SQLite'], [journal.id, 'WAL']])
  const find = (q: string) => f.read(f.agent, { type: 'card', q }).items.map(item => 'head' in item && item.head.id)
  assert.deepEqual(find('sqlite'), [storage.id])
  assert.deepEqual(find('wal'), [journal.id])
  assert.deepEqual(find('阻塞新记录'), [journal.id])
  assert.deepEqual(find('不存在的技术'), [])
})

test('replacing a choice requires fresh decision data and cannot reuse old validation results', (t) => {
  const f = setup(t)
  const { id } = f.write(f.agent, card())
  const original = f.fields(id)
  const proof = f.attach(f.agent, proofInput())
  for (const c of original.cases) f.write(f.agent, resultInput(id, c.key, 'pass', { evidence: [proof.attachmentId] }))
  assert.equal(f.detail(id).validation?.status, '验证通过')

  const updated = {
    choice: 'DuckDB',
    decision: 'candidate',
    decide: '单机列式执行适合在本地批量回读历史记录并分组汇总。',
    cost: '小事务需要合并提交，还要迁移旧文件。',
    recheck: '需要多个进程同时写入时重新评估。',
    cases: [{ key: 'import', name: '迁移后重启，逐条核对修订和分组汇总结果' }],
    options: [{ name: 'SQLite', cost: '需要为不同的聚合查询维护额外索引。' }],
  }
  f.reject(append(id, 1, 'name-only', { choice: updated.choice }), 'decide')
  for (const field of ['decide', 'decision', 'cost', 'recheck', 'cases', 'options']) {
    const partial: WriteInput['fields'] = { ...updated }
    delete partial[field]
    f.reject(append(id, 1, 'reuse-' + field, partial), field)
  }
  assert.equal(f.detail(id).record?.rev, 1)
  const changed = f.write(f.agent, append(id, 1, 'replace', updated, { reason: '读回后需在本机完成分组汇总' }))
  assert.equal(changed.rev, 2)
  assert.deepEqual(f.fields(id), { ...original, ...updated, title: updated.choice })
  assert.deepEqual(f.fields(id, 1), original)
  assert.equal(f.detail(id, 1).validation?.status, '验证通过')
  assert.deepEqual([changed.validation?.status, changed.validation?.stale, changed.validation?.passed], ['待验证', true, 0])
  assert.deepEqual(f.detail(f.nodeId).linked?.cards?.map(c => [c.head.id, c.head.rev]), [[id, 2]])
  assert.equal(f.read(f.agent, { type: 'card', q: 'duckdb' }).total, 1)
})

test('a different method clears implicit implementation details and references but retains explicit replacements', (t) => {
  const f = fixture(t, '*', ':memory:')
  const { projectId, roundId, card: sample } = project(f.db)
  const subject = measured(f.db)
  const pool = call(f.db, owner, 'techWrite', { type: 'card', requestId: 'pool', subject, fields: poolFields })
  const prior = {
    ...sample,
    impl: '使用 Set 构造函数依次加入任务标识。',
    env: 'Node.js 24',
    facts: [{ kind: 'fact', text: 'Set 按插入顺序迭代。' }],
    paths: ['src/set.ts'],
    algorithm: {
      io: '输入字符串数组，输出保序去重的数组。',
      steps: ['构造 Set', '按插入顺序遍历'],
      example: 'a b a → a b',
      complexity: '平均时间 O(n)，额外空间 O(k)。',
      edge: '空输入返回空数组。',
    },
    labRefs: [{ id: subject, round: 1 }],
    techRefs: [{ id: pool.id, rev: 1 }],
  }
  const { id } = f.write(f.agent, { type: 'card', requestId: 'first', projectId, roundId, fields: prior })
  const read = (rev?: number) => f.read(f.agent, { id, rev }).revision!.fields as CardFields
  const original = read()
  assert.equal(original.labRefs.length, 1)
  assert.equal(original.techRefs.length, 1)
  f.write(f.agent, append(id, 1, 'same', { choice: sample.choice }))
  assert.deepEqual(read(), original)
  const next = {
    choice: 'ECMAScript Map',
    decision: 'candidate',
    decide: '按插入次序迭代并同时保留每个标识的首次下标。',
    cost: '每个标识还需要存储一个下标。',
    recheck: '上游取消首次下标要求时重新评估。',
    cases: [{ key: 'index', name: '任务重复时保留首个下标' }],
    noAlternativeReason: '下游接口固定要求 Map<string, number> 且禁止额外转换。',
  }
  f.write(f.agent, append(id, 2, 'map', next))
  assert.deepEqual(read(), {
    ...original, ...next, title: next.choice,
    impl: null, env: null, facts: [], paths: [], options: [], algorithm: null, labRefs: [], techRefs: [],
  })
  assert.deepEqual(read(2), original)
  assert.deepEqual(read(1), original)
  f.write(f.agent, append(id, 3, 'restore', prior))
  assert.deepEqual(read(), original)
})

test('legacy cards stay readable and accept evidence and level changes without inventing a choice', (t) => {
  const f = setup(t)
  const { id } = f.write(f.agent, card())
  // 仅在此用例的内存库还原旧档形状，记录头与首版快照都没有节点。
  f.db.transact(tx => {
    const headKey = key(f.projectId, id)
    const revKey = key(f.projectId, id, 1)
    const head = tx.get<RecordHead>(BUCKETS.records, headKey)!
    const rev = tx.get<Revision>(BUCKETS.revisions, revKey)!
    const legacy = rev.fields as CardFields
    delete legacy.choice
    delete legacy.noAlternativeReason
    Object.assign(legacy, { title: '存储模块', nodeId: null, cost: '', recheck: '', options: [], cases: [] })
    tx.put(BUCKETS.records, headKey, { ...head, nodeId: null })
    tx.put(BUCKETS.revisions, revKey, rev)
  })
  const original = f.fields(id)
  assert.equal(original.choice, undefined)
  assert.equal(f.detail(id).validation?.status, '未测')
  const proof = f.attach(f.agent, proofInput())
  f.write(f.agent, append(id, 1, 'evidence', { title: original.title, decision: original.decision }, { evidence: [proof.attachmentId] }))
  f.write(owner, atLevel(id, 2, 'level', '内部'))
  for (const rev of [2, 3]) {
    const fields = f.fields(id, rev)
    assert.deepEqual([fields.title, fields.choice, fields.nodeId], ['存储模块', undefined, null])
  }
  assert.equal(f.detail(id).record?.levelBy?.role, 'owner')
  f.reject(append(id, 3, 'rewrite', { decide: '更新选型理由' }), 'choice', 'nodeId')
  f.reject(append(id, 3, 'patch-name', { choice: 'SQLite', nodeId: f.nodeId }), 'cost', 'recheck', 'cases')
  assert.equal(f.detail(id).record?.rev, 3)
  const revised = f.write(f.agent, append(id, 3, 'complete', card().fields))
  assert.equal(revised.rev, 4)
  assert.deepEqual([f.fields(id).choice, f.detail(id).record?.nodeId, f.detail(id).record?.level], ['SQLite', f.nodeId, '内部'])
  assert.deepEqual(f.detail(id, 2).linked?.evidence.map(a => a.id), [proof.attachmentId])
  assert.deepEqual(f.fields(id, 1), original)
})
