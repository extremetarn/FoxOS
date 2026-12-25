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
import { sha256Hex, stableStringify } from '../src/service/ids.ts'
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

test('tech: owner-only file exchange, restart, both heads, evidence binding, replay and isolation', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foxos-技术池 交换-'))
  const a = new Store(join(root, 'a'))
  let b = new Store(join(root, 'b'))
  t.after(() => {
    a.close()
    b.close()
    rmSync(root, { recursive: true, force: true })
  })
  const left = routes(a, call)
  let right = routes(b, call)
  const first = call(a, owner, 'techWrite', {
    type: 'card',
    subject: measured(a, 'one'),
    fields,
    requestId: 'left',
  })
  const second = call(b, owner, 'techWrite', {
    type: 'card',
    subject: measured(b, 'two'),
    fields: { ...fields, title: '另一设备的技术' },
    requestId: 'right',
  })
  const { id } = first
  const packet = left('poolExport', {}) as any
  assert.doesNotMatch(JSON.stringify(packet), /私有题面标记|仅实验室可见|FOXOS_TOKEN|contentBase64/)
  assert.equal((left('poolStatus', {}) as any).pending, 1)
  assert.throws(() => left('poolImport', { pack: packet }), /本机/)
  const oversized = structuredClone(packet)
  oversized.pool.revisions[0].fields.metrics = '字'.repeat(4 * 1024 * 1024)
  assert.throws(() => right('poolImport', { pack: oversized }), /11 MiB/)
  const corrupt = structuredClone(packet)
  corrupt.pool.revisions[0].fields.title = '意外丢失部分数据'
  assert.throws(() => right('poolImport', { pack: corrupt }), /校验/)
  const smuggled = structuredClone(packet)
  smuggled.pool.revisions[0].extra = '原始内容'
  const { digest, ...rest } = smuggled
  smuggled.digest = sha256Hex(stableStringify(rest))
  assert.throws(() => right('poolImport', { pack: smuggled }))
  assert.equal((right('poolStatus', {}) as any).total, 1)
  right('poolImport', { pack: packet })
  b.close()
  b = new Store(join(root, 'b'))
  right = routes(b, call)
  assert.equal((right('poolImport', { pack: packet }) as any).added, 0)
  assert.equal((right('poolCard', { id }) as any).localOrigin, false)
  assert.equal((right('poolCard', { id: second.id }) as any).localOrigin, true)
  assert.doesNotMatch(
    JSON.stringify(call(b, owner, 'techRead', { id, rev: 1, section: 'source' })),
    /私有题面标记two/,
  )
  left('poolImport', { pack: right('poolExport', {}) })
  // The right-hand device has sent its own card, but has not yet seen an acknowledgement.
  assert.deepEqual(right('poolStatus', {}), { pending: 1, total: 2 })
  right('poolImport', { pack: left('poolExport', {}) })
  for (const api of [left, right]) assert.deepEqual(api('poolStatus', {}), { pending: 0, total: 2 })
  for (const [db, name] of [
    [a, '左端'],
    [b, '右端'],
  ] as const) {
    call(db, owner, 'techWrite', {
      type: 'card',
      id,
      baseRev: 1,
      fields: { title: name + '修订' },
      reason: '独立修改',
      requestId: 'revise',
    })
    call(db, owner, 'techWrite', {
      type: 'record',
      id,
      cardRev: 2,
      fields: { kind: 'impl', text: name + '记录' },
      requestId: 'impl',
    })
  }
  const a2 = left('poolExport', {}),
    b2 = right('poolExport', {})
  left('poolImport', { pack: b2 })
  right('poolImport', { pack: a2 })
  const detail = left('poolCard', { id }) as any
  assert.equal(detail.branches.length, 1)
  assert.equal(detail.records.length, 1)
  assert.equal(detail.records[0].text, '左端记录')
  const fork = { id, rev: 2, op: detail.branches[0].op }
  const branch = left('poolCard', fork) as any
  assert.equal(branch.records[0].text, '右端记录')
  assert.equal((right('poolCard', { id }) as any).records[0].text, '右端记录')
  const resolved = call(a, owner, 'techWrite', {
    type: 'card',
    id,
    baseRev: 2,
    requestId: 'merge',
    fields: { title: '经复核的共同版本' },
    reason: '按讨论结论收拢两端记录',
    resolves: [fork.op],
  })
  assert.equal(resolved.rev, 3)
  right('poolImport', { pack: left('poolExport', {}) })
  left('poolImport', { pack: right('poolExport', {}) })
  for (const api of [left, right]) {
    const view = api('poolCard', { id }) as any
    assert.equal(view.branches.length, 0)
    assert.equal(view.revision.rev, 3)
    assert.equal((api('poolCard', fork) as any).records[0].text, '右端记录')
    assert.deepEqual(api('poolStatus', {}), { pending: 0, total: 7 })
  }
  assert.deepEqual((left('poolExport', {}) as any).pool, (right('poolExport', {}) as any).pool)
  for (const base of [null, packet]) {
    const clean = new Store(':memory:')
    try {
      const restore = routes(clean, call)
      if (base) restore('poolImport', { pack: base })
      restore('poolImport', { pack: left('poolExport', {}) })
      const restored = restore('poolCard', { id }) as any
      assert.equal(restored.revision.rev, 3, 'resolved fork must also converge from an empty or old library')
      assert.equal(restored.branches.length, 0)
      assert.equal(restored.versions.length, 4)
      assert.equal((restore('poolCard', fork) as any).records[0].text, '右端记录')
    } finally {
      clean.close()
    }
  }
})

test('tech: adoption round trip keeps feedback but separates same-number projects and private receipts', (t) => {
  const a = new Store(':memory:')
  const b = new Store(':memory:')
  t.after(() => {
    a.close()
    b.close()
  })
  const left = routes(a, call)
  const right = routes(b, call)
  const { id, rev } = call(a, owner, 'techWrite', {
    requestId: 'private-source',
    type: 'card',
    subject: measured(a),
    fields,
  })
  function adopt(db: Store) {
    const { projectId, roundId, card } = project(db)
    const actor = issue(db, '私有宿主标记', [projectId]).host
    const linked = call(db, actor, 'write', {
      requestId: 'private-link',
      type: 'card',
      projectId,
      roundId,
      fields: { ...card, techRefs: [{ id, rev }] },
    })
    const adoption = call(db, actor, 'techWrite', {
      requestId: 'private-adopt',
      type: 'adopt',
      id,
      cardRev: rev,
      projectId,
      fields: practice,
      projectCard: { id: linked.id, rev: linked.rev },
    })
    return { actor, projectId, adoption, linked }
  }
  const first = adopt(a)
  const before = left('poolExport', {}) as any
  assert.equal((right('poolImport', { pack: before }) as any).added, 2)
  const second = adopt(b)
  assert.equal(second.projectId, first.projectId)
  assert.equal(second.linked.id, first.linked.id)
  assert.notEqual(first.adoption.id, second.adoption.id)
  const visit = {
    requestId: 'private-visit',
    type: 'visit',
    adoptionId: first.adoption.id,
    fields: {
      outcome: 'counterexample',
      actual: '重复任务重新出现',
      defect: '归并后次序错误',
    },
  }
  assert.throws(() => call(b, second.actor, 'techWrite', visit), /另一端/)
  call(a, first.actor, 'techWrite', visit)
  left('mark', { projectId: first.projectId, restricted: true })
  assert.throws(
    () =>
      call(a, first.actor, 'techWrite', {
        ...visit,
        requestId: 'private-restricted',
      }),
    /受限/,
  )
  const after = left('poolExport', {}) as any
  const body = JSON.stringify(after)
  for (const secret of [
    'private-',
    '私有宿主标记',
    '不公开的项目名称',
    first.actor.id,
    first.adoption.code,
    'requestId',
    'contentBase64',
  ]) {
    assert.ok(!body.includes(secret), 'private metadata escaped in exchange')
  }
  assert.equal((right('poolImport', { pack: after }) as any).added, 1)
  assert.equal((right('poolImport', { pack: before }) as any).added, 0)
  left('poolImport', { pack: right('poolExport', {}) })
  right('poolImport', { pack: left('poolExport', {}) })
  for (const api of [left, right]) {
    const view = api('poolCard', { id }) as any
    assert.equal(view.paused, true)
    assert.equal(view.adoptions.length, 2)
    const reviewed = view.adoptions.find((v: any) => v.id === first.adoption.id)
    assert.equal(reviewed.local, api === left)
    assert.equal(reviewed.status, 'counterexample')
    assert.equal(reviewed.visits.length, 1)
    assert.equal(view.adoptions.find((v: any) => v.id === second.adoption.id).status, 'pending')
    assert.deepEqual(api('poolStatus', {}), { pending: 0, total: 4 })
  }
  assert.deepEqual((left('poolExport', {}) as any).pool, (right('poolExport', {}) as any).pool)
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
    fields: { ...one.card, moduleId, techRefs: [{ id, rev }] },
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
  const pack = JSON.stringify(api('poolExport', {}))
  for (const marker of [privateName, privatePath]) assert.ok(!pack.includes(marker))
})

test('tech: simultaneous follow-ups keep their order and final outcome on both devices', (t) => {
  const local = new Store(':memory:')
  const peer = new Store(':memory:')
  t.after(() => {
    local.close()
    peer.close()
  })
  const left = routes(local, call)
  const right = routes(peer, call)
  const { projectId, roundId, card } = project(local)
  const subject = measured(local)
  const { id, rev } = call(local, owner, 'techWrite', {
    type: 'card',
    subject,
    fields,
    requestId: 'create',
  })
  call(local, owner, 'write', {
    requestId: 'link',
    type: 'card',
    projectId,
    roundId,
    fields: { ...card, techRefs: [{ id, rev }] },
  })
  const adoption = call(local, owner, 'techWrite', {
    type: 'adopt',
    id,
    cardRev: rev,
    fields: practice,
    projectId,
    requestId: 'adoption',
  })
  const sameTick = { now: () => '2026-12-25T09:00:00.000Z' }
  const expected: string[] = []
  for (let i = 0; i < 10; i++) {
    const actual = '第 ' + (i + 1) + ' 次回访'
    expected.push(actual)
    const fields =
      i % 2
        ? { outcome: 'partial', actual, difference: '部分成功' }
        : { outcome: 'counterexample', actual, defect: '部分次序改变' }
    call(
      local,
      owner,
      'techWrite',
      {
        type: 'visit',
        adoptionId: adoption.id,
        requestId: 'rapid-' + i,
        fields,
      },
      sameTick,
    )
  }
  const packet = left('poolExport', {})
  right('poolImport', { pack: packet })
  right('poolImport', { pack: packet })
  for (const api of [left, right]) {
    const view = api('poolCard', { id }) as any
    assert.equal(view.paused, true)
    assert.equal(view.adoptions[0].status, 'partial')
    assert.deepEqual(
      view.adoptions[0].visits.map((v: any) => v.actual),
      expected.toReversed(),
    )
    const feedback = api('techRead', { id, rev, section: 'feedback' }) as any
    assert.deepEqual(
      feedback.data.items.slice(1).map((v: any) => v.parts.actual),
      expected,
    )
  }
  // A review may name counterexample visits, including when all arrive in one package.
  const issues = (left('poolCard', { id }) as any).open
  assert.equal(issues.length, 5)
  const evidence = call(local, owner, 'labRead', { id: subject, round: 1 }).round!.evidence
  call(local, owner, 'techWrite', {
    type: 'record',
    id,
    cardRev: rev,
    requestId: 'visit-check',
    evidence,
    resolves: issues.map((v: any) => v.id),
    fields: {
      kind: 'verify',
      scenario: '复核保序',
      criterion: '逐项相同',
      verdict: 'pass',
      text: '已核实次序',
    },
  })
  const reviewed = left('poolExport', {}) as any
  const { digest, ...missingProof } = structuredClone(reviewed)
  missingProof.pool.records[0].evidence = []
  const invalid = { ...missingProof, digest: sha256Hex(stableStringify(missingProof)) }
  const before = right('poolExport', {})
  assert.throws(() => right('poolImport', { pack: invalid }))
  assert.deepEqual(right('poolExport', {}), before)
  assert.equal((right('poolCard', { id }) as any).paused, true)
  const clean = new Store(':memory:')
  t.after(() => clean.close())
  for (const receive of [right, routes(clean, call)]) {
    receive('poolImport', { pack: reviewed })
    assert.equal((receive('poolCard', { id }) as any).paused, false)
    assert.deepEqual((receive('poolExport', {}) as any).pool, reviewed.pool)
  }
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
      JSON.stringify(api('poolExport', {})),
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
