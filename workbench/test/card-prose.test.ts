import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardProse, cardText } from '../src/service/card-prose.mjs'
import { BUCKETS, type TechRevision } from '../src/service/types.ts'
import { key } from '../src/service/ids.ts'
import type { CardFields } from '../src/service/types.ts'
import { CARD, pool } from './pool-fixture.ts'
import { project } from './tech-sample.ts'

const raw = '导出片段。，逐项对照。。，核对。'
const clean = '导出片段。逐项对照。。，核对。'

test('card prose: only collapse doubled separators after a word, including at line ends', () => {
  const value = '读取数值。，核对结果。。 −2.5 ms。。\r\n再次验证。， 3 个样本。。'
  const expected = '读取数值。核对结果。 −2.5 ms。\r\n再次验证。 3 个样本。'
  for (const key of ['decide', 'recheck', '采用理由', '复核条件', 'applies', 'excludes', 'principle', 'comparison', 'metrics']) {
    assert.equal(cardText(key, value), expected)
    assert.equal(cardText(key, expected), expected)
  }
  assert.equal(cardText('comparison', raw), clean)
  const literals = [
    '。，或。。或停顿。。。再继续', '“甲。，乙”', '「甲。。乙」', '‘甲。。乙’', '"甲。。乙"', "'甲。。乙'",
    '`甲。，乙`', '```txt\n甲。。乙\n```', 'https://example.org/甲。。乙',
  ].join(' ')
  assert.equal(cardText('decide', literals + ' 修正。。此处'), literals + ' 修正。此处')
  const original = Object.freeze({ title: raw, paths: [raw], impl: raw, algorithm: { example: raw }, decide: raw })
  assert.deepEqual(cardProse(original), { ...original, decide: clean })
  assert.equal(original.decide, raw)
  assert.deepEqual(cardProse(original, original), original)
})

test('card prose: new project and pool writes, including revisions, store clean prose', (t) => {
  const p = pool(t)
  const { projectId, roundId, card } = project(p.db)
  const saved = p.projectWrite(p.agent, {
    type: 'card', requestId: 'new-project-card', projectId, roundId,
    fields: { ...card, decide: '保留顺序。，便于核对。。' },
  })
  const read = p.read(p.agent, { projectId, id: saved.id })
  assert.equal((read.revision!.fields as CardFields).decide, '保留顺序。便于核对。')
  const out = p.enter(p.agent, 'prose', { fields: { ...CARD, recheck: '超过限制。，重新评估。。' } })
  p.tech(p.agent, {
    type: 'card', requestId: 'edit', id: out.id, baseRev: 1, reason: '记录指标',
    fields: { metrics: '计时。。重复三次。' },
  })
  const [one, two] = p.db.read(tx => tx.list<TechRevision>(BUCKETS.techRevisions)).sort((a,b) => a.rev - b.rev)
  assert.equal(one.fields.recheck, '超过限制。重新评估。')
  assert.equal(two.fields.metrics, '计时。重复三次。')
})

test('card prose: a partial revision preserves the old text and unrelated fields byte for byte', (t) => {
  const p = pool(t)
  const { id } = p.enter()
  const revisions = () => p.db.read(tx => tx.list<TechRevision>(BUCKETS.techRevisions)).sort((a, b) => a.rev - b.rev)
  const [legacy] = revisions()
  legacy.fields.recheck = raw
  p.db.transact(tx => tx.put(BUCKETS.techRevisions, key(id, legacy.op), legacy))
  p.tech(p.agent, {
    type: 'card', requestId: 'update', id, baseRev: 1, reason: '补充指标',
    fields: { metrics: '核对两次。。' },
  })
  const [old, current] = revisions()
  assert.deepEqual(old, legacy)
  assert.deepEqual(current.fields, { ...legacy.fields, metrics: '核对两次。' })
  assert.equal(cardProse(current.fields).recheck, clean)
})
