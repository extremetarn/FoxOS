// Exercise the actual launcher entry point, SDK transport and browser against one isolated home.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright-core'
import { unzipSync } from 'fflate'

const home = mkdtempSync(join(tmpdir(), 'foxos-mcp-ui-'))
let service, client, browser
async function start() {
  service = spawn(process.execPath, ['src/start.ts'], {
    env: { ...process.env, FOXOS_HOME: home },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const timer = setTimeout(() => service.kill(), 12000)
  try {
    for await (const line of createInterface({ input: service.stdout })) {
      if (line.startsWith('http://127.0.0.1:')) return new URL(line)
    }
    throw Error('No local session was issued')
  } finally {
    clearTimeout(timer)
  }
}
async function stop() {
  await client?.close()
  client = undefined
  if (service && service.exitCode === null && service.signalCode === null) {
    const done = once(service, 'close')
    service.kill()
    await done
  }
}
async function post(url, route, body = {}) {
  const session = new URLSearchParams(url.hash.slice(1)).get('session')
  const res = await fetch(url.origin + '/api/' + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session },
    body: JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return res.json()
}
async function connect(url, token) {
  const config = await post(url, 'config')
  assert.equal(config.env.FOXOS_HOME, home)
  client = new Client({ name: 'foxos-acceptance', version: '1.0' })
  await client.connect(new StdioClientTransport({ ...config, env: { ...config.env, FOXOS_TOKEN: token } }))
}
async function invoke(name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, result.structuredContent?.error?.message || 'MCP call failed: ' + name)
  return result.structuredContent
}
try {
  const first = await start()
  assert.deepEqual((await post(first, 'snapshot')).projects, [])
  const { token } = await post(first, 'issue', { name: '本机联调助手', projectIds: '*' })
  await connect(first, token)
  assert.deepEqual((await invoke('context')).projects, [])
  const register = (type, title, args = {}) =>
    invoke('register', { requestId: 'setup-' + type, key: type, type, title, ...args })
  const { id: projectId } = await register('project', 'FoxOS · 本机联调')
  const { id: roundId } = await register('round', '第 1 轮 · 离线写入', { projectId })
  const { id: moduleId } = await register('module', '本机存储', { projectId, code: 'DB' })
  const { id: nodeId } = await register('node', '核对重启前后的记录', {
    projectId,
    roundId,
    done: '重启后能查到回执，重试不新增版本。',
  })
  const input = {
    type: 'card',
    projectId,
    roundId,
    requestId: 'storage-card',
    fields: {
      title: 'SQLite 事务',
      choice: 'SQLite 事务',
      options: [{ name: '独立回执文件', cost: '文件与数据库分开写入，崩溃后需要额外核对和补偿。' }],
      moduleId,
      nodeId,
      kind: '数据库',
      decision: 'adopted',
      purpose: '助手提交后断线，重新连接时能判断上次写入是否成功。',
      constraint: '笔记本离线时仍须独立工作，两个宿主可能同时追加记录。',
      decide:
        '用 Node.js 内置 SQLite 在同一事务内保存修订、事件和回执。先按宿主和请求号查回执，重试原内容时复用原编号。',
      cost: 'SQLite 同一时刻只有一个写入方。大附件可能延长等待。',
      recheck: '出现持续写入排队或需要跨机器直接写入时复评。',
      paths: ['workbench/src/store.ts', 'workbench/src/service.ts'],
      cases: [{ key: 'restart', name: '重启后回查与重试' }],
    },
  }
  const saved = await invoke('write', input)
  await stop()
  const second = await start()
  await connect(second, token)
  const checked = await invoke('result', { requestId: input.requestId })
  assert.equal(checked.status, 'done')
  assert.equal(checked.receipt.code, saved.code)
  const replay = await invoke('write', input)
  assert.equal(replay.replayed, true)
  assert.equal(replay.code, saved.code)
  const card = await invoke('read', { projectId, id: saved.id, history: true })
  assert.equal(card.history.length, 1)
  assert.equal(card.revision.fields.decide, input.fields.decide)
  assert.equal(card.revision.fields.choice, input.fields.choice)
  assert.equal(card.record.nodeId, nodeId)
  assert.deepEqual(card.revision.fields.options, input.fields.options)
  const evidence = Buffer.from(
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        platform: process.platform,
        node: process.version,
        test: 'workbench/test/mcp-ui.mjs',
        projectId,
        roundId,
        cardId: saved.id,
        originalReceipt: saved.code,
        afterRestart: checked.receipt.code,
        requestStatus: checked.status,
        replayReceipt: replay.code,
        replayed: replay.replayed,
        revisionCount: card.history.length,
      },
      null,
      2,
    ),
  )
  const proof = await invoke('attach', {
    projectId,
    requestId: 'proof',
    name: 'receipt.json',
    contentBase64: evidence.toString('base64'),
  })
  const validation = await invoke('write', {
    type: 'result',
    projectId,
    requestId: 'verified',
    evidence: [proof.attachmentId],
    fields: {
      cardId: saved.id,
      cardRev: saved.rev,
      caseKey: 'restart',
      outcome: 'pass',
      env: process.platform + ' / Node.js ' + process.version,
      note: '工作台和 MCP 进程均重启后，回查与重试返回同一回执，原技术卡仍只有一版。',
    },
  })
  browser = await chromium.launch(
    process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' },
  )
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(second.href)
  await page.locator('main .entry .status', { hasText: '验证通过' }).waitFor()
  assert.ok(!page.url().includes('session='))
  const title = '断线后怎样确认写入成功'
  const report = await invoke('write', {
    projectId,
    roundId,
    requestId: 'report',
    type: 'report',
    evidence: [proof.sha256],
    fields: {
      title,
      goal: '确认本机记录在进程重启后可回查，重发请求不会造成重复。',
      result:
        '用原宿主重新连接后，回查与重试均得到 ' +
        saved.code +
        '，技术卡 ' +
        saved.id +
        ' 只有第 1 版。附件列出实际回执。',
      changes: '使用操作者和请求编号定位回执。收到超时先查结果，再决定是否重试。',
      gaps: '仅验证独立测试目录和 SDK 客户端。尚未测试真实宿主、断电和长期负载。',
      decisionsNeeded: '本项无需新增决策。',
      refs: [saved, validation].map(({ id, rev }) => ({ id, rev })),
    },
  })
  // No reload. A second process wrote the report while the browser was already open.
  await page.locator('.left .leaf', { hasText: title }).click()
  await page.locator('main .caption', { hasText: '本机联调助手' }).waitFor()
  const file = page.waitForEvent('download')
  await page.locator('main .option', { hasText: 'receipt.json' }).click()
  assert.deepEqual(readFileSync(await (await file).path()), evidence)
  await page.getByRole('button', { name: '项目档案', exact: true }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出项目档案', exact: true }).click()
  const bytes = readFileSync(await (await download).path())
  assert.ok(!bytes.includes(token) && !bytes.includes(second.hash.slice(9)) && !bytes.includes(home))
  const files = unzipSync(bytes)
  const reading = Buffer.from(files['README.md']).toString()
  assert.ok(reading.includes('选型依据') && reading.includes('阶段报告') && reading.includes(title))
  assert.ok(reading.includes('[receipt.json](evidence/' + proof.sha256 + ')'))
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  assert.equal(manifest.attachments.length, 1)
  assert.deepEqual(Buffer.from(files['evidence/' + proof.sha256]), evidence)
  const summary = manifest.revisions.find((r) => r.id === report.id)
  assert.deepEqual(summary.fields.refs, [
    { id: saved.id, rev: 1 },
    { id: validation.id, rev: 1 },
  ])
  assert.deepEqual(errors, [])
  if (process.env.FOXOS_QA_OUTPUT)
    writeFileSync(join(process.env.FOXOS_QA_OUTPUT, 'foxos-acceptance.zip'), bytes)
  console.log('OK: CLI and MCP restart, receipt replay, live browser report and exported binary evidence')
} finally {
  await browser?.close()
  await stop()
  rmSync(home, { force: true, recursive: true, maxRetries: 4 })
}
