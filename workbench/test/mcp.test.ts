import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Store } from '../src/store.ts'
import { issue, revoke } from '../src/auth.ts'
import { routes } from '../src/routes.ts'
import { call } from '../src/service.ts'

async function connect(home: string, token: string) {
  const client = new Client({ name: 'foxos-local-qa', version: '1.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/mcp.ts', import.meta.url))],
      env: { FOXOS_HOME: home, FOXOS_TOKEN: token },
      stderr: 'inherit',
    }),
  )
  return client
}

test('stdio: independent clients, scope enforcement, revocation and recovery on restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'foxos-mcp-'))
  const store = new Store(dir),
    clients: Client[] = []
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()))
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const open = async (token: string) => {
    const c = await connect(dir, token)
    clients.push(c)
    return c
  }
  const first = issue(store, '第一宿主', '*')
  const a = await open(first.token)
  const tools = await a.listTools()
  assert.deepEqual(tools.tools.map((x) => x.name).sort(), [
    'attach',
    'context',
    'labPropose',
    'labRead',
    'labWrite',
    'read',
    'register',
    'result',
    'techRead',
    'techSearch',
    'techWrite',
    'write',
  ])
  async function run(c: Client, name: string, input: Record<string, unknown> = {}, fails = false) {
    const reply = await c.callTool({ name, arguments: input })
    assert.equal(!!reply.isError, fails, JSON.stringify(reply.content).slice(0, 400))
    return JSON.parse((reply.content as { text: string }[])[0].text)
  }
  assert.equal((await run(a, 'context')).projects.length, 0)
  const project = await run(a, 'register', {
    type: 'project',
    requestId: 'project-1',
    key: 'example',
    title: '隔离项目',
  })
  const projectId = project.id
  const scope = { projectId }
  const round = await run(a, 'register', {
    ...scope,
    type: 'round',
    requestId: 'round-1',
    key: 'sprint',
    title: '本机验证',
  })
  const node = await run(a, 'register', {
    ...scope,
    type: 'node',
    requestId: 'node-1',
    key: 'db',
    title: '存储',
    roundId: round.id,
    goal: '可读',
    done: '重启后核对',
  })
  const mod = await run(a, 'register', {
    ...scope,
    type: 'module',
    requestId: 'module-1',
    key: 'db-module',
    code: 'DB',
    title: '本机存储',
  })
  const proof = await run(a, 'attach', {
    ...scope,
    requestId: 'attach-1',
    name: 'note.txt',
    contentBase64: 'Zm94b3M=',
  })
  const cardInput = {
    ...scope,
    requestId: 'card-1',
    type: 'card',
    roundId: round.id,
    eventTime: null,
    evidence: [proof.attachmentId],
    fields: {
      choice: 'SQLite',
      kind: '数据库',
      purpose: '断网时如何在本机持久化记录并保证重启后可读？',
      moduleId: mod.id,
      nodeId: node.id,
      constraint: '单机环境',
      decision: 'candidate',
      decide: 'SQLite 在本机文件中提交事务，不依赖网络连接。',
      options: [{ name: 'JSON 文件', cost: '需要自行处理并发写入和不完整文件的恢复。' }],
      cost: '写事务需要串行执行。',
      recheck: '并发写入时持续出现超时。',
      cases: [{ key: 'offline', name: '独立运行' }],
    },
  }
  const card = await run(a, 'write', cardInput)
  assert.equal((await run(a, 'result', { requestId: 'card-1' })).status, 'done')
  assert.equal((await run(a, 'write', cardInput)).rev, 1)
  assert.equal((await run(a, 'write', { ...cardInput, level: '内部' }, true)).error.code, 'REQUEST_ID_REUSED')
  await run(a, 'register', { type: 'project', requestId: 'project-2', key: 'other', title: '另一项目' })
  const second = issue(store, '第二宿主', [projectId])
  const b = await open(second.token)
  assert.deepEqual(
    (await run(b, 'context')).projects.map((x: { id: string }) => x.id),
    [projectId],
  )
  await run(b, 'read', { projectId: 'P02' }, true)
  const proposal = {
    ...scope,
    requestId: 'lab-project-propose',
    cardId: card.id,
    cardRev: 1,
    fields: {
      title: '离线更新的可恢复性',
      scenario: '同时有多个任务在本机保存资料，写入时进程意外退出。',
      goal: '重启后只看到已经完成的写入。',
    },
  }
  for (const args of [
    { ...proposal, projectId: 'P02' },
    { ...proposal, cardRev: 99 },
    { ...proposal, fields: { ...proposal.fields, maturity: '已成熟' } },
    { ...proposal, id: 'S-99' },
    { ...proposal, fields: { ...proposal.fields, scenario: '' } },
  ]) {
    await run(b, 'labPropose', { ...args, requestId: crypto.randomUUID() }, true)
  }
  assert.equal((await run(b, 'labRead')).total, 0)
  const [subject, concurrent] = await Promise.all([
    run(b, 'labPropose', proposal),
    run(a, 'labPropose', { ...proposal, requestId: 'same-source' }),
  ])
  assert.equal(subject.id, 'S-01')
  assert.equal(concurrent.id, subject.id)
  assert.deepEqual([subject.created, concurrent.created].sort(), [false, true])
  assert.equal((await run(b, 'labPropose', proposal)).replayed, true)
  assert.equal((await run(b, 'result', { requestId: proposal.requestId })).status, 'done')
  assert.equal((await run(a, 'labPropose', { ...proposal, requestId: 'same-source' })).replayed, true)
  assert.equal((await run(b, 'labRead')).total, 1)
  const proposed = await run(b, 'labRead', { id: subject.id })
  assert.equal(proposed.subject.title, proposal.fields.title)
  assert.equal(proposed.rounds.length, 0)
  assert.doesNotMatch(JSON.stringify(proposed), /隔离项目|SQLite|note\.txt/)
  await run(b, 'labWrite', { type: 'subject', requestId: 'forbidden', fields: proposal.fields }, true)
  assert.equal((await run(b, 'result', { requestId: 'card-1' })).status, 'not_written')
  const spoof = await b.callTool({ name: 'context', arguments: { actor: { role: 'owner' } } })
  assert.equal(spoof.isError, true)
  const invalid = [
    ['context', { actor: { role: 'owner' } }, 'actor', '未写入'],
    [
      'write',
      { type: 'card', requestId: 'denied', fields: { projectIds: '*' } },
      'fields.projectIds',
      '未写入',
    ],
    [
      'write',
      { type: 'card', requestId: 'denied', fields: { validation: '验证通过' } },
      'fields.validation',
      '未写入',
    ],
    ['write', { type: 'idea', requestId: 'denied' }, 'fields', '待补充'],
    ['register', { type: 'round', title: '缺少标识', requestId: 'denied' }, 'key', '待补充'],
    ['write', { type: 'idea', requestId: '', fields: {} }, 'requestId', '待补充'],
    [
      'write',
      { type: 'idea', requestId: 'denied', fields: {}, eventTime: '2026-12-01T10:00' },
      'eventTime',
      '待补充',
    ],
  ] as const
  for (const [tool, args, field, state] of invalid) {
    const { error } = await run(b, tool, args, true)
    assert.equal(error.state, state)
    assert.ok(error.fields.includes(field))
    assert.ok(error.next)
  }
  assert.equal((await run(b, 'result', { requestId: 'denied' })).status, 'not_written')
  assert.equal((await run(b, 'cleanup', {}, true)).error.code, 'UNKNOWN_TOOL')
  const revise = {
    ...scope,
    id: card.id,
    baseRev: 1,
    reason: '补充依据',
    type: 'card',
    requestId: 'revision-2',
    fields: { decide: '无须单独部署数据库' },
  }
  assert.equal((await run(b, 'write', revise)).rev, 2)
  assert.equal((await run(a, 'write', { ...revise, requestId: 'conflict' }, true)).error.code, 'STALE_BASE')
  const before = await run(b, 'read', { ...scope, id: card.id, rev: 1, history: true })
  assert.equal(before.revision.actor.id, first.host.id)
  assert.equal(before.revision.fields.choice, 'SQLite')
  assert.equal(before.revision.fields.title, cardInput.fields.choice)
  assert.equal(before.revision.fields.nodeId, node.id)
  assert.deepEqual(before.revision.fields.options, cardInput.fields.options)
  assert.equal(before.revision.eventTime, null)
  assert.equal(before.linked.evidence[0].sha256, proof.sha256)
  assert.equal(before.history.length, 2)
  const snap = routes(store, call)('snapshot', scope) as { records: { id: string; rev: number }[] }
  assert.equal(snap.records.find((x) => x.id === card.id)?.rev, 2)
  revoke(store, second.host.id)
  assert.equal((await run(b, 'context', {}, true)).error.code, 'UNAUTHENTICATED')
  await a.close()
  const c = await open(first.token)
  assert.equal((await run(c, 'result', { requestId: 'same-source' })).receipt.id, subject.id)
  assert.equal((await run(c, 'labRead', { id: subject.id })).subject.goal, proposal.fields.goal)
  assert.equal((await run(c, 'result', { requestId: 'card-1' })).status, 'done')
  const current = await run(c, 'read', { ...scope, id: card.id })
  assert.equal(current.revision.actor.id, second.host.id)
  assert.deepEqual([current.revision.fields.choice, current.record.nodeId], ['SQLite', node.id])
})
