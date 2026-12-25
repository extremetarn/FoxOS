import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authenticate, issue } from '../src/auth.ts'
import { call } from '../src/service.ts'
import type { Actor, ContextOutput, EventRow, IdeaFields, ReadOutput, RecordView, RegisterOutput, ReportFields, ResultOutput } from '../src/service/types.ts'
import { Store } from '../src/store.ts'
import { NOW, card, fixture, idea, proofInput, report, resultInput, seed } from './service-fixture.ts'

test('a second session reads back one set of ids with pinned references, results and evidence', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-readback-'))
  const first = fixture(t, '*', dir)
  const s = seed(first)
  const proof = first.attach(first.agent, proofInput())
  const c = first.write(
    first.agent,
    card({
      requestId: 'card',
      fields: {
        nodeId: s.choose.id,
        algorithm: {
          io: '一条记录 → 文件里的一行',
          steps: ['开一个写事务', '写修订与事件', '提交'],
          example: '登记一张卡后重启，再读仍是第 1 版',
          complexity: '每次写入一个事务',
          edge: '写到一半退出则整体回滚',
        },
      },
    }),
  )
  first.write(first.agent, idea('断电后还能读吗？', { requestId: 'idea', fields: { link: { type: 'card', id: c.id } } }))
  first.write(first.agent, resultInput(c.id, 'restart', 'fail', { fields: { note: '重启后索引丢失' }, evidence: [proof.attachmentId] }))
  first.write(first.agent, report([{ id: c.id }, { id: 'I-01' }], { requestId: 'report' }))

  // 换一个连接和一份只授权这个项目的凭据，相当于换会话回读。
  const second = new Store(dir)
  t.after(() => {
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const reader = authenticate(second, issue(second, '回读的宿主', ['P01']).token) as Actor
  const options = { now: () => NOW }
  const ctx = call(second, reader, 'context', {}, options) as ContextOutput
  assert.deepEqual([ctx.bound?.projectId, ctx.bound?.roundId], ['P01', 'R01'])
  const summary = ctx.projects[0]
  assert.deepEqual(summary.counts, { nodes: 2, cards: 1, ideas: 1, reports: 1, results: 1, attachments: 1 })
  assert.deepEqual([summary.onlyLocal, summary.modules.map((m) => m.code)], [8, ['DB']])

  const read = (input: Record<string, unknown>) => call(second, reader, 'read', input, options) as ReadOutput
  const cardView = read({ id: c.id, history: true })
  assert.deepEqual([cardView.record?.id, cardView.current?.rev, cardView.history?.length, cardView.revision?.actor.name], ['DB-01', 1, 1, '测试宿主'])
  assert.deepEqual([cardView.validation?.status, cardView.validation?.failed], ['验证不通过', 1])
  assert.deepEqual(
    cardView.linked?.results.map((r) => r.head.id),
    ['V-01'],
  )
  assert.deepEqual(
    cardView.linked?.ideas.map((i) => i.head.id),
    ['I-01'],
  )
  assert.deepEqual(
    cardView.linked?.evidence.map((e) => e.id),
    [proof.attachmentId],
  )
  assert.deepEqual((read({ id: 'I-01' }).revision?.fields as IdeaFields).link, { type: 'card', id: c.id, rev: 1 })
  assert.deepEqual((read({ id: 'RP-01' }).revision?.fields as ReportFields).refs, [
    { id: c.id, rev: 1 },
    { id: 'I-01', rev: 1 },
  ])
  assert.equal(read({ id: 'V-01' }).record?.roundId, 'R01')

  // 流程节点带出挂在它下面的卡。
  assert.deepEqual(
    read({ id: s.choose.id }).linked?.cards?.map((x) => x.head.id),
    [c.id],
  )

  // 清单：按类型、关键字、轮次筛选，限量时仍给出总数。
  assert.deepEqual([read({ type: 'card' }).total, read({ type: 'card', q: 'sqlite' }).total, read({ type: 'card', q: '没有这段话' }).total], [1, 1, 0])
  const limited = read({ type: 'node', limit: 1 })
  assert.deepEqual([limited.items.length, limited.total, (limited.items[0] as RecordView).head.id], [1, 2, 'N01'])
  assert.equal(read({ type: 'node', roundId: 'R01' }).items.length, 2)
  assert.equal(read({ type: 'node', roundId: 'R02' }).items.length, 0)

  const events = read({ type: 'event' }).items as EventRow[]
  assert.deepEqual([events.length, events[0].seq, events.at(-1)?.seq, events.at(-1)?.text], [10, 10, 1, '新建项目「示例项目」'])
  assert.equal(read({ type: 'attachment' }).items.length, 1)

  // 再次接手只复用原编号，不多出一套。
  const again = call(second, reader, 'register', { type: 'round', requestId: 'again', key: 'sprint', title: '第 1 轮' }, options) as RegisterOutput
  assert.deepEqual([again.created, again.id, again.replayed], [false, 'R01', undefined])
  assert.equal((call(second, reader, 'context', {}, options) as ContextOutput).projects[0].rounds.length, 1)
  // 账本按操作者分开：别人的请求在这里是未写入。
  assert.equal((call(second, reader, 'result', { requestId: 'card' }, options) as ResultOutput).status, 'not_written')

  // 编号或版本写错时说明下一步。
  assert.throws(() => read({ id: 'DB-09' }), { code: 'NOT_FOUND' })
  assert.throws(() => read({ id: c.id, rev: 9 }), { code: 'NOT_FOUND' })
  assert.throws(() => read({ type: 'no-such-type' }), { code: 'NEEDS_INPUT' })
})
