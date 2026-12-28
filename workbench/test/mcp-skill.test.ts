import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Store } from '../src/store.ts'
import { issue } from '../src/auth.ts'

test('replay the actual Skill examples over stdio, including replays of every request', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'foxos-skill-'))
  const db = new Store(home)
  const client = new Client({ name: 'skill-example-test', version: '1.0' })
  t.after(async () => {
    await client.close()
    db.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { token } = issue(db, '示例验收', '*')
  const doc = readFileSync(new URL('../skills/foxos/references/tools.md', import.meta.url), 'utf8')
  const examples = doc
    .split(/\r?\n/)
    .filter((line) => line.startsWith('{"requestId"'))
    .map((line) => JSON.parse(line))
  assert.equal(examples.length, 10)
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/mcp.ts', import.meta.url))],
      env: { FOXOS_HOME: home, FOXOS_TOKEN: token },
    }),
  )
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result.content).slice(0, 300))
    return JSON.parse((result.content as { text: string }[])[0].text)
  }
  for (const input of examples) {
    const tool = ['project', 'round', 'module', 'node'].includes(input.type) ? 'register' : 'write'
    const receipt = await invoke(tool, input)
    assert.equal(receipt.onlyLocal, true)
    const replay = await invoke(tool, input)
    assert.equal(replay.replayed, true)
    assert.equal(receipt.code, replay.code)
  }
  const card = await invoke('read', { projectId: 'P01', id: 'DB-01', history: true })
  assert.equal(card.history.length, 2)
  assert.equal(card.revision.fields.title, 'SQLite')
  assert.equal(card.revision.fields.nodeId, 'N01')
  const node = await invoke('read', { projectId: 'P01', id: 'N01' })
  assert.equal(node.linked.cards.length, 1)
  assert.equal(node.linked.cards[0].head.id, card.record.id)
  assert.equal(node.linked.cards[0].fields.choice, 'SQLite')
  assert.equal(card.validation.failed, 1)
  const idea = await invoke('read', { projectId: 'P01', id: 'I-01' })
  assert.equal(idea.revision.fields.link.rev, 1)
  assert.equal((await invoke('result', { requestId: 'demo-07' })).status, 'done')
  assert.equal((await invoke('read', { projectId: 'P01', type: 'report' })).total, 1)
})
