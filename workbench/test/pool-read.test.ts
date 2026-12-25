import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.ts'
import { key } from '../src/service/ids.ts'
import { techRead, techSearch } from '../src/service/pool-read.ts'
import { owner } from '../src/auth.ts'
import type {
  TechReadInput,
  TechSection,
  TechRevision,
  TechFields,
  TechSearchInput,
} from '../src/service/types.ts'

const id = 'T-12345678'
const first = '0000000000000001'
const actor = {
  id: 'pool',
  role: 'agent' as const,
  name: '独立测试',
  projectIds: [],
}
const at = '2026-12-25T00:00:00.000Z'
const huge = '标点"\\\n🦊'.repeat(2400) + '完整末尾'
const fields: TechFields = {
  title: '批量去重',
  problem: '保留首次出现的标识',
  env: 'Node.js 24',
  applies: '有界输入',
  excludes: '跨设备持久化',
  preconditions: '有足够内存',
  principle: '集合迭代',
  metrics: '未测耗时',
  comparison: '与线性查找对比',
  recheck: '规模变化',
}
function insert(db: Store, index: number, overrides: Partial<TechFields> = {}) {
  const cardId = index === 1 ? id : 'T-' + index.toString(16).padStart(8, '0')
  const r: TechRevision = {
    id: cardId,
    rev: 1,
    prevRev: null,
    parent: null,
    op: index.toString(16).padStart(16, '0'),
    at,
    eventTime: null,
    timeSource: 'unknown',
    actor,
    endpoint: 'workbench',
    requestId: 'example',
    code: 'W-01',
    reason: null,
    fields: { ...fields, ...overrides },
    resolves: [],
    origin: {
      lab: [1, 2, 3].map((round) => ({ id: 'S-01', round, rev: 1 })),
      project: null,
      note: null,
    },
    basis: {
      subject: 'S-01',
      subjectRev: 1,
      count: 3,
      projectCount: 0,
      rounds: [1, 2, 3],
    },
  }
  db.transact((tx) => {
    tx.put('techRevisions', key(cardId, r.op), r)
    tx.put('techCards', key(cardId), {
      id: cardId,
      rev: 1,
      head: r.op,
      title: r.fields.title,
      pending: [],
      updatedAt: at,
    })
  })
  return r
}
function size(data: unknown) {
  return Buffer.byteLength(
    JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      isError: false,
    }),
  )
}
const rejected = (e: any) => e.code === 'NEEDS_INPUT' && e.fields.includes('cursor')

test('pool query: distinguish C, C++ and C# in technical names', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const [i, language] of ['C', 'C++17', 'C#'].entries()) {
    insert(db, i + 1, { title: language + ' 实现' })
  }
  for (const [query, language] of [
    ['c', 'C'],
    ['Ｃ＋＋', 'C++17'],
    ['c++17', 'C++17'],
    ['C#', 'C#'],
  ]) {
    const results = db.read((tx) => techSearch(tx, actor, { query }))
    assert.deepEqual(
      results.items.map((item) => item.title),
      [language + ' 实现'],
    )
  }
  const empty = db.read((tx) => techSearch(tx, actor, { query: 'C++20' }))
  assert.equal(empty.total, 0)
  assert.match(JSON.stringify(empty), /没有符合当前检索条件/)
})

test('pool query: positive topic match first, constraints, rank, suspension and bounded pages', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const search = (input: TechSearchInput) => db.read((tx) => techSearch(tx, actor, input))
  insert(db, 1)
  insert(db, 2, { title: '集合迭代', metrics: '对去重后的输出逐一比较' })
  insert(db, 3, { title: '不可选', excludes: '去重' })
  const q = { query: '去重' }
  assert.deepEqual(
    search(q).items.map((i) => i.title),
    ['批量去重', '集合迭代'],
  )
  assert.equal(search({ query: '去重', constraints: ['跨设备持久化'] }).total, 0)
  assert.equal(search({ query: '去重', goals: ['跨设备持久化'] }).total, 0)
  assert.deepEqual(search({ ...q, constraints: ['显存上限'] }).items[0].unknown, ['显存上限'])
  assert.equal(search({ query: '不存在的主题', env: 'Node.js 24', goals: ['保留'] }).total, 0)
  assert.equal(search({ query: 'ＮＯＤＥ．ＪＳ' }).total, 3)
  db.transact((tx) =>
    tx.put('techRecords', key('record'), {
      id: 'issue',
      revOp: first,
      cardId: id,
      cardRev: 1,
      kind: 'failure',
      verdict: 'fail',
      at,
    }),
  )
  assert.equal(search(q).items.length, 1)
  assert.equal(search({ ...q, includePaused: true }).items[1].paused, true)
  for (let i = 4; i <= 21; i++)
    insert(db, i, {
      title: '去重' + '"'.repeat(190),
      excludes: '\\'.repeat(400),
    })
  const input = {
    ...q,
    constraints: Array.from({ length: 20 }, (_, i) => '显存' + i + '"'.repeat(60)),
  }
  const page = search(input)
  assert.ok(size(page) <= 4096 && page.nextCursor && page.items.length)
  assert.throws(() => search({ ...input, query: '内存', cursor: page.nextCursor }), rejected)
  assert.throws(() => search({ ...input, goals: ['跨设备'], cursor: page.nextCursor }), rejected)
  assert.throws(() => search({ ...input, cursor: 'bad cursor' }), rejected)
  assert.ok(size(search({ ...input, cursor: page.nextCursor })) <= 4096)
})

test('pool pages: exact multi-field reconstruction, records, feedback and long source notes', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const r = insert(db, 1, {
    problem: huge,
    applies: huge + 'a',
    excludes: huge + 'b',
    env: huge,
    preconditions: huge,
  })
  const note = '\\'.repeat(2000)
  r.origin.note = note
  r.origin.lab = Array.from({ length: 192 }, (_, i) => ({
    id: 'S-01',
    round: i + 1,
    rev: 1,
  }))
  r.basis!.rounds = r.origin.lab.map((s) => s.round)
  r.basis!.count = r.origin.lab.length
  db.transact((tx) => {
    tx.put('techRevisions', key(id, first), r)
    const base = { at, actor, revOp: first, cardId: id, cardRev: 1 }
    tx.put('techRecords', key('r'), {
      ...base,
      id: 'r',
      kind: 'impl',
      text: huge,
      evidence: ['private-digest'],
      resolves: [],
    })
    tx.put('techAdoptions', key('a'), {
      ...base,
      id: 'a',
      op: 'a',
      project: { projectId: 'P01' },
      fields: { summary: huge, env: huge, why: huge },
      status: 'partial',
    })
    tx.put('techVisits', key('a', 'v'), {
      at,
      actor,
      adoptionId: 'a',
      id: 'v',
      outcome: 'partial',
      actual: huge,
      difference: huge,
    })
  })
  const read = (opts: TechReadInput) => db.read((tx) => techRead(tx, actor, opts))
  const gather = (section: TechSection) => {
    let cursor,
      pages = 0
    const parts: Record<string, string> = {}
    do {
      const answer = read({ id, rev: 1, section, cursor })
      assert.ok(size(answer) <= 8192)
      assert.doesNotMatch(JSON.stringify(answer), /private-digest|P01/)
      const data = answer.data as any
      for (const row of data.items || [data]) {
        for (const [k, v] of Object.entries(row.parts as Record<string, string>)) {
          assert.ok(v.isWellFormed())
          parts[k] = (parts[k] || '') + v
        }
      }
      cursor = answer.nextCursor
      assert.ok(++pages < 200)
    } while (cursor)
    return parts
  }
  assert.deepEqual(gather('env'), { env: huge, preconditions: huge })
  assert.deepEqual(gather('records'), { text: huge })
  assert.deepEqual(gather('feedback'), {
    summary: huge,
    env: huge,
    why: huge,
    actual: huge,
    difference: huge,
  })
  assert.equal(gather('overview').excludes, huge + 'b')
  const page = read({ id, rev: 1, section: 'overview' })
  assert.throws(() => read({ id, rev: 1, section: 'env', cursor: page.nextCursor }), rejected)
  let cursor,
    all = '',
    lab: object[] = []
  do {
    const source = read({ id, rev: 1, section: 'source', cursor })
    assert.ok(size(source) <= 8192)
    const d = source.data as any
    all += d.note || ''
    lab.push(...d.lab)
    cursor = source.nextCursor
    assert.ok(all.length <= note.length && lab.length <= 192)
  } while (cursor)
  assert.equal(all, note)
  assert.deepEqual(lab, r.origin.lab)
  assert.throws(
    () =>
      db.read((tx) =>
        techRead(tx, owner, {
          id,
          rev: 1,
          section: 'overview',
          cursor: page.nextCursor,
        }),
      ),
    rejected,
  )
})
