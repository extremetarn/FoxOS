import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Store } from '../src/store.ts'
import { call } from '../src/service.ts'
import { routes } from '../src/routes.ts'
import { issue, owner, revoke } from '../src/auth.ts'
import { measured, fields, practice, project } from './tech-sample.ts'

async function request(client: Client, name: string, args: Record<string, unknown>, failed = false) {
  const r = await client.callTool({ name, arguments: args })
  assert.equal(!!r.isError, failed, JSON.stringify(r.content).slice(0, 480))
  if (name === 'techSearch' || name === 'techRead') {
    assert.equal(r.structuredContent, undefined)
    assert.equal((r.content as object[]).length, 1)
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= (name === 'techSearch' ? 4096 : 8192))
  }
  return JSON.parse((r.content as { text: string }[])[0].text)
}
test('tech: scoped MCP, 100 long cards, escaped UTF-8 pages and concurrent receipts', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'foxos-技术池 MCP-'))
  const store = new Store(home)
  const clients: Client[] = []
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()))
    store.close()
    rmSync(home, { recursive: true, force: true })
  })
  async function connect(token: string) {
    const c = new Client({ name: 'tech-integration', version: '1' })
    clients.push(c)
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('src/mcp.ts')],
        env: { FOXOS_HOME: home, FOXOS_TOKEN: token },
      }),
    )
    return c
  }
  const scope = issue(store, '独立查写', [])
  const { projectId, roundId, card } = project(store)
  const [pool, a, b] = await Promise.all(
    [scope, issue(store, '项目一', [projectId]), issue(store, '项目二', ['P02'])].map((g) =>
      connect(g.token),
    ),
  )
  assert.deepEqual((await pool.listTools()).tools.map((t) => t.name).sort(), [
    'context',
    'result',
    'techRead',
    'techSearch',
    'techWrite',
  ])
  assert.deepEqual((await request(pool, 'context', {})).projects, [])
  for (const [n, arg] of [
    ['context', { projectId }],
    ['labRead', {}],
    ['read', { projectId }],
    ['poolExport', {}],
    ['poolImport', {}],
    ['issue', {}],
  ] as const)
    await request(pool, n, arg, true)
  const subject = measured(store)
  const first = { requestId: 'new', type: 'card', subject, fields }
  await request(pool, 'techWrite', first, true)
  const metrics = '中文🦊"\\\n'.repeat(1800) + '正文末尾'
  const created = await request(a, 'techWrite', {
    ...first,
    fields: { ...fields, metrics },
  })
  const { id, rev } = created
  const ref = { id, rev }
  const limited = await request(pool, 'techRead', {
    ...ref,
    section: 'source',
  })
  assert.doesNotMatch(JSON.stringify(limited), /私有题面标记|仅实验室可见|不公开的项目名称/)
  const q = { query: '去重' }
  const before = await request(pool, 'techSearch', q)
  assert.equal(before.total, 1)
  const long = fields.problem.repeat(92)
  for (let i = 1; i < 100; i++) {
    const source = measured(store, 'working-' + i)
    call(store, owner, 'techWrite', {
      ...first,
      subject: source,
      requestId: 'card-' + i,
      fields: { ...fields, title: '去重实验 ' + i, problem: long, metrics },
    })
  }
  const top = await request(pool, 'techSearch', q)
  assert.equal(top.total, 100)
  const byCategory = await request(pool, 'techSearch', { category: '全部', limit: 10 })
  assert.equal(byCategory.categoryCounts['校验与去重'], 100)
  assert.equal((await request(pool, 'techSearch', { ...q, category: '校验与去重' })).total, 100)
  assert.equal((await request(pool, 'techSearch', { ...q, category: '前端' })).total, 0)
  await request(pool, 'techSearch', { ...q, unexpected: true }, true)
  assert.ok(top.items.length > 0 && top.items.length <= 3)
  assert.doesNotMatch(JSON.stringify(top), /正文末尾|仅实验室可见|私有题面标记|contentBase64|techRevisions/)
  assert.equal((await request(pool, 'techSearch', { query: '完全没有收录的图像渲染器' })).total, 0)
  await request(pool, 'techSearch', { query: '其他', cursor: top.nextCursor }, true)
  const seen = new Set()
  let cursor: string | undefined
  do {
    const page = await request(b, 'techSearch', { ...q, limit: 999, cursor })
    assert.ok(page.items.length > 0 && page.items.length <= 10)
    for (const x of page.items) {
      assert.ok(!seen.has(x.id))
      seen.add(x.id)
    }
    cursor = page.nextCursor
  } while (cursor)
  assert.equal(seen.size, 100)

  const record = {
    type: 'record',
    id,
    cardRev: rev,
    fields: { kind: 'impl', text: '追加一条可共享说明' },
  }
  await request(
    pool,
    'techWrite',
    { ...record, evidence: ['A-1234567890abcdef'], requestId: 'blocked' },
    true,
  )
  const writes = [pool, b].map((c, i) => request(c, 'techWrite', { ...record, requestId: 'extra-' + i }))
  const [r1, r2] = await Promise.all(writes)
  assert.notEqual(r1.id, r2.id)
  assert.equal((await request(pool, 'result', { requestId: 'extra-0' })).status, 'done')
  assert.equal((await request(pool, 'techWrite', { ...record, requestId: 'extra-0' })).replayed, true)
  const edits = [pool, b].map((c, i) =>
    c.callTool({
      name: 'techWrite',
      arguments: {
        type: 'card',
        id,
        requestId: 'edit-' + i,
        baseRev: rev,
        reason: '补充读法',
        fields: { metrics: '新指标' + i },
      },
    }),
  )
  const replies = await Promise.all(edits)
  assert.equal(replies.filter((x) => x.isError).length, 1)
  assert.match(JSON.stringify(replies), /STALE_BASE/)
  const read = { ...ref, section: 'metrics' }
  let reconstructed = '',
    pages = 0
  do {
    const answer = await request(pool, 'techRead', { ...read, cursor })
    assert.equal(answer.current.rev, 2)
    assert.deepEqual(Object.keys(answer.data.parts), ['metrics'])
    assert.doesNotMatch(JSON.stringify(answer), /仅实验室可见|事件里存在|contentBase64/)
    reconstructed += answer.data.parts.metrics
    cursor = answer.nextCursor
    if (!pages++) {
      assert.ok(cursor)
      await request(pool, 'techRead', { ...read, cursor, rev: 2 }, true)
      await request(pool, 'techRead', { ...read, cursor, section: 'overview' }, true)
    }
    assert.ok(pages < 100)
  } while (cursor)
  assert.equal(reconstructed, metrics)
  console.log('MCP: 100 long cards, metrics UTF-8 bytes', Buffer.byteLength(metrics), 'pages', pages)
  const api = routes(store, call)
  assert.equal((api('poolCard', ref) as any).records.length, 2)
  const linked = await request(a, 'write', {
    requestId: 'project-ref',
    projectId,
    roundId,
    type: 'card',
    fields: { ...card, techRefs: [ref] },
  })
  const adopt = {
    requestId: 'a',
    type: 'adopt',
    id,
    cardRev: rev,
    projectId,
    projectCard: { id: linked.id, rev: linked.rev },
    fields: practice,
  }
  await request(b, 'techWrite', adopt, true)
  await request(pool, 'techWrite', adopt, true)
  const adoption = await request(a, 'techWrite', adopt)
  const visit = {
    type: 'visit',
    adoptionId: adoption.id,
    fields: {
      outcome: 'counterexample',
      actual: '输出顺序错乱',
      defect: '并发归并出现错序',
    },
    requestId: 'visit',
  }
  await request(b, 'techWrite', visit, true)
  await request(pool, 'techWrite', visit, true)
  await request(a, 'techWrite', visit)
  assert.equal((await request(a, 'techWrite', visit)).replayed, true)
  assert.equal((api('poolCard', ref) as any).adoptions[0].visits.length, 1)
  const feedback = await request(pool, 'techRead', {
    ...ref,
    section: 'feedback',
  })
  assert.doesNotMatch(JSON.stringify(feedback), /不公开的项目名称|私有题面标记/)
  assert.ok(revoke(store, scope.host.id))
  assert.deepEqual((await pool.listTools()).tools, [])
  await request(pool, 'techSearch', q, true)
})

test('tech: practice and implementation text must not carry marks from another scoped restricted project', (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const api = routes(db, call)
  const privatePath = 'ops/isolated-name/task.yml'
  const privateName = '不公开的项目名称'
  const one = project(db)
  call(db, owner, 'write', {
    requestId: 'private-card',
    type: 'card',
    projectId: one.projectId,
    roundId: one.roundId,
    fields: { ...one.card, paths: [privatePath] },
  })
  api('mark', { projectId: one.projectId, restricted: true })
  const { id: projectId } = call(db, owner, 'register', {
    type: 'project',
    requestId: 'project-two',
    key: 'second',
    title: '另一项内部工作',
  })
  const { id: roundId } = call(db, owner, 'register', {
    type: 'round',
    requestId: 'round-two',
    projectId,
    key: 'r2',
    title: '第一轮',
  })
  const { id: moduleId } = call(db, owner, 'register', {
    type: 'module',
    requestId: 'module-two',
    projectId,
    key: 'm2',
    code: 'MOD',
    title: '批处理',
  })
  const { id: nodeId } = call(db, owner, 'register', {
    type: 'node',
    requestId: 'node-two',
    projectId,
    roundId,
    key: 'dedup',
    title: '批内去重',
    done: '同批任务不重复，保留原始次序。',
  })
  const { id, rev } = call(db, owner, 'techWrite', {
    requestId: 'pool-two',
    type: 'card',
    subject: measured(db),
    fields,
  })
  call(db, owner, 'write', {
    requestId: 'public-card',
    type: 'card',
    projectId,
    roundId,
    fields: { ...one.card, moduleId, nodeId, techRefs: [{ id, rev }] },
  })
  const actor = issue(db, '双项目宿主', [one.projectId, projectId]).host
  const adopt = { type: 'adopt', id, cardRev: rev, projectId, fields: practice }
  const seen: string[] = []
  const check = (input: object, marker: string) => {
    try {
      call(db, actor, 'techWrite', { ...input, requestId: 'check-' + seen.length })
      seen.push('accepted')
    } catch (err: any) {
      assert.equal(err.code, 'NEEDS_INPUT')
      assert.ok(!JSON.stringify(err).includes(marker))
      seen.push(err.details.kind)
    }
  }
  for (const marker of [privateName, privatePath]) {
    check({ type: 'record', id, cardRev: rev, fields: { kind: 'impl', text: '参照 ' + marker } }, marker)
    check({ ...adopt, fields: { ...practice, why: '参考 ' + marker } }, marker)
  }
  const { id: adoptionId } = call(db, actor, 'techWrite', { ...adopt, requestId: 'clean' })
  for (const marker of [privateName, privatePath])
    check({ type: 'visit', adoptionId, fields: { outcome: 'confirmed', actual: '实测见 ' + marker } }, marker)
  assert.deepEqual(seen, ['project', 'project', 'path', 'path', 'project', 'path'])
  const detail = JSON.stringify(api('poolCard', { id }))
  for (const marker of [privateName, privatePath]) assert.ok(!detail.includes(marker))
})

test('tech: one real project plus two lab trials, no indirect disclosure after restriction', () => {
  const db = new Store(':memory:')
  try {
    const api = routes(db, call)
    const { projectId, roundId, card } = project(db)
    const created = call(db, owner, 'write', {
      requestId: 'source-card',
      projectId,
      roundId,
      type: 'card',
      fields: card,
    })
    const proof = call(db, owner, 'attach', {
      requestId: 'p-proof',
      projectId,
      name: '项目原件.txt',
      contentBase64: Buffer.from('empty input returned empty').toString('base64'),
    })
    call(db, owner, 'write', {
      requestId: 'result',
      projectId,
      roundId,
      type: 'result',
      evidence: [proof.attachmentId],
      fields: {
        cardId: created.id,
        cardRev: 1,
        caseKey: 'qa',
        outcome: 'pass',
      },
    })
    const subject = call(db, owner, 'labPropose', {
      requestId: 'propose',
      projectId,
      cardId: created.id,
      cardRev: 1,
      fields: {
        title: '批量标识去重',
        scenario: '空输入',
        goal: '按首次出现的顺序输出',
      },
    }).id
    measured(db, 'from-project', 2, subject)
    const { id } = call(db, owner, 'techWrite', {
      requestId: 'from-lab',
      subject,
      type: 'card',
      fields,
    })
    const saved = api('poolCard', { id }) as any
    assert.deepEqual(saved.revision.origin.project, {
      projectId,
      cardId: created.id,
      cardRev: 1,
    })
    assert.equal(saved.basis.projectCount, 1)
    assert.equal(saved.basis.rounds.length, 2)
    api('mark', { projectId, restricted: true })
    const source = call(db, owner, 'techRead', {
      id,
      rev: 1,
      section: 'source',
    })
    assert.doesNotMatch(JSON.stringify(source), /不公开的项目名称|项目原件|JOB-01/)
    assert.doesNotMatch(
      JSON.stringify(saved),
      /不公开的项目名称|项目原件|empty input returned empty/,
    )
  } finally {
    db.close()
  }
})

test('tech: incomplete research leaves the pool empty and a counterexample requires revalidation', () => {
  const db = new Store(':memory:')
  try {
    const input = {
      type: 'card',
      fields,
      requestId: 'short',
      subject: measured(db, 'short', 2),
    }
    assert.throws(
      () => call(db, owner, 'techWrite', input),
      (e: any) => e.code === 'NEEDS_INPUT',
    )
    assert.equal(call(db, owner, 'techSearch', { query: '去重' }).total, 0)
    const subject = measured(db, 'full')
    const { id } = call(db, owner, 'techWrite', {
      ...input,
      subject,
      requestId: 'complete',
    })
    const failure = call(db, owner, 'techWrite', {
      type: 'record',
      id,
      cardRev: 1,
      requestId: 'fail',
      fields: {
        kind: 'failure',
        scenario: '超限输入',
        criterion: '保持顺序',
        verdict: 'fail',
        text: '次序不一致',
      },
    })
    const search = () => call(db, owner, 'techSearch', { query: '去重' })
    assert.equal(search().total, 0)
    call(db, owner, 'techWrite', {
      type: 'card',
      id,
      baseRev: 1,
      reason: '改名',
      fields: { title: '有序去重' },
      requestId: 'rename',
    })
    assert.equal(search().total, 0)
    const verification = {
      type: 'record',
      id,
      cardRev: 2,
      resolves: [failure.id],
      fields: {
        kind: 'verify',
        scenario: '复测超限输入',
        criterion: '保持顺序',
        verdict: 'pass',
        text: '在收窄的规模内逐项一致',
      },
    }
    assert.throws(() => call(db, owner, 'techWrite', { ...verification, requestId: 'unproved' }))
    const evidence = call(db, owner, 'labRead', { id: subject, round: 1 }).round!.evidence
    call(db, owner, 'techWrite', {
      ...verification,
      requestId: 'verified',
      evidence,
    })
    assert.equal(search().total, 1)
    call(db, owner, 'techWrite', {
      type: 'card',
      id,
      baseRev: 2,
      reason: '变更适用边界',
      fields: { applies: '新的适用边界' },
      requestId: 'boundary',
    })
    assert.equal(search().total, 0)
  } finally {
    db.close()
  }
})
