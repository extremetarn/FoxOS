// 桌面包的独立复核：私有管道协议、MCP 与 Skill 路径、与仓库这一套的双向数据兼容。
// 默认检查 output/desktop/FoxOS；包不存在时退回开发入口 node src/desktop.ts。
// 只用临时 FOXOS_HOME 和现签的合成凭据，不读取也不打印凭据，不动打包产物。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const workbench = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = resolve(process.env.FOXOS_DESKTOP_DIR ?? join(
  process.env.FOXOS_DESKTOP_OUTPUT || join(workbench, '..', 'output', 'desktop'), 'FoxOS',
))
const bundled = join(pkg, 'runtime', 'node.exe')
const app = (name) => join(pkg, 'app', name)
const packaged = existsSync(bundled) && existsSync(app('desktop.mjs')) && existsSync(app('mcp.mjs'))
const entry = packaged ? { command: bundled, args: [app('desktop.mjs')] } : { command: process.execPath, args: [join(workbench, 'src', 'desktop.ts')] }
const skillDir = packaged ? join(pkg, 'skills', 'foxos') : join(workbench, 'skills', 'foxos')

// 仓库这一套：与桌面包相对的另一端。
const { Store } = await import(new URL('../src/store.ts', import.meta.url))
const { owner } = await import(new URL('../src/auth.ts', import.meta.url))
const { call } = await import(new URL('../src/service.ts', import.meta.url))

const MIB = 1024 * 1024
let seq = 0

/** 桌面后端：一次写一行请求，读回一行应答。 */
class Backend {
  constructor(home, program = entry) {
    this.child = spawn(program.command, program.args, { env: { ...process.env, FOXOS_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.lines = []
    this.waiters = []
    this.stderr = ''
    this.exited = new Promise((done) => this.child.once('close', (code) => done(code)))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const waiter = this.waiters.shift()
      if (waiter) waiter(line)
      else this.lines.push(line)
    })
  }
  next() {
    if (this.lines.length) return Promise.resolve(this.lines.shift())
    return Promise.race([
      new Promise((done) => {
        const timer = setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(done), 1)
          done(Error('桌面后端 30 秒内没有应答'))
        }, 30000)
        this.waiters.push((line) => {
          clearTimeout(timer)
          done(line)
        })
      }),
      new Promise((_, reject) => this.exited.then((code) => reject(Error(`桌面后端提前退出（${code}）\n${this.stderr}`)))),
    ]).then((line) => {
      if (line instanceof Error) throw line
      return line
    })
  }
  async send(line) {
    if (!this.child.stdin.write(line + '\n')) await once(this.child.stdin, 'drain')
  }
  /** 发一条请求并等它的应答。应答必须是下一行，说明没有欢迎信息，也不会串行错位。 */
  async request(route, body = {}) {
    const id = 't' + ++seq
    await this.send(JSON.stringify({ id, route, body }))
    const answer = JSON.parse(await this.next())
    assert.equal(answer.id, id)
    return answer
  }
  /** 发一条预期被协议拒绝的请求。 */
  async malformed(line, status, id = '') {
    await this.send(line)
    const answer = JSON.parse(await this.next())
    assert.deepEqual([answer.id, answer.status], [id, status])
    return answer.data
  }
  async close() {
    this.child.stdin.end()
    return this.exited
  }
}

async function connect(config, token) {
  const client = new Client({ name: 'foxos-desktop-compat', version: '1.0' })
  await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env: { ...config.env, FOXOS_TOKEN: token } }))
  return client
}
async function invoke(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, result.structuredContent?.error?.message || 'MCP 调用失败：' + name)
  return result.structuredContent
}

const temp = () => mkdtempSync(join(tmpdir(), 'foxos-desktop-compat-'))
const homes = [temp()]
let desk = new Backend(homes[0])
let mcp
let repo
try {
  // ── 协议 ──
  const version = await desk.request('version')
  assert.deepEqual([version.status, typeof version.data], [200, 'string'])
  assert.match((await desk.malformed('{"id":"b1","route":', 400)).error, /请求格式错误/)
  // 编号合法时原样带回，哪怕请求被拒；解析不出编号时留空。
  assert.match((await desk.malformed(JSON.stringify({ id: 'b2', body: {} }), 400, 'b2')).error, /操作名称/)
  assert.equal((await desk.malformed(JSON.stringify({ id: 'b3', route: 'no-such-route', body: {} }), 404, 'b3')).error, '找不到记录或操作')
  assert.match((await desk.malformed(JSON.stringify({ id: 'bad id', route: 'version', body: {} }), 400)).error, /请求编号无效/)
  assert.equal((await desk.malformed(JSON.stringify({ id: 7, route: 'version', body: {} }), 400)).error, '请求编号无效')
  assert.match((await desk.malformed(JSON.stringify({ id: 'b5', route: 'version', body: [] }), 400, 'b5')).error, /操作名称/)
  assert.equal((await desk.request('version')).status, 200, '被拒绝的请求之后后端仍在服务')
  // 一次挤进来的多个请求，按先后逐条应答，编号不串。
  await desk.send(JSON.stringify({ id: 'q1', route: 'version', body: {} }))
  await desk.send(JSON.stringify({ id: 'q2', route: 'hosts', body: {} }))
  await desk.send(JSON.stringify({ id: 'q3', route: 'snapshot', body: {} }))
  assert.deepEqual([JSON.parse(await desk.next()).id, JSON.parse(await desk.next()).id, JSON.parse(await desk.next()).id], ['q1', 'q2', 'q3'])
  // 超过上限的请求在协议层被拒，后端继续工作。
  const huge = '{"id":"huge","route":"attach","body":{"name":"huge.bin","requestId":"huge","contentBase64":"' + 'A'.repeat(12 * MIB) + '"}}'
  assert.match((await desk.malformed(huge, 400, 'huge')).error, /请求过大/)
  assert.equal((await desk.request('version')).status, 200)

  // ── 负责人路由与路径 ──
  assert.deepEqual((await desk.request('snapshot')).data.projects, [])
  const config = (await desk.request('config')).data
  assert.equal(config.env.FOXOS_HOME, resolve(homes[0]))
  assert.ok(existsSync(config.command) && existsSync(config.args[0]), 'config 给出的命令和脚本必须存在')
  if (packaged) {
    assert.equal(resolve(config.command), resolve(bundled), '桌面版应指向包内的 node.exe')
    assert.equal(resolve(config.args[0]), resolve(app('mcp.mjs')), '桌面版应指向包内的 mcp.mjs')
  }
  const grant = (await desk.request('issue', { name: '桌面复核宿主', projectIds: '*' })).data
  const listed = JSON.stringify((await desk.request('hosts')).data)
  assert.equal((await desk.request('hosts')).data.length, 1)
  assert.ok(!listed.includes(grant.token), '宿主清单不出现凭据')

  // ── 宿主按 config 拉起 MCP，写入后桌面端读得到 ──
  mcp = await connect(config, grant.token)
  assert.deepEqual(
    (await mcp.listTools()).tools.map((t) => t.name).sort(),
    ['attach', 'context', 'labPropose', 'labRead', 'labWrite', 'read', 'register', 'result', 'techRead', 'techSearch', 'techWrite', 'write'],
  )
  const reg = (requestId, type, key, title, args = {}) => invoke(mcp, 'register', { requestId, type, key, title, ...args })
  const { id: projectId } = await reg('p', 'project', 'desktop-compat', '桌面兼容复核')
  const { id: roundId } = await reg('r', 'round', 'sprint', '第 1 轮', { projectId })
  const { id: moduleId } = await reg('m', 'module', 'store', '存储', { projectId, code: 'DB' })
  const { id: nodeId } = await reg('n', 'node', 'choose', '选型', { projectId, roundId, done: '定下存储' })
  const scope = { projectId }
  const card = await invoke(mcp, 'write', {
    ...scope,
    requestId: 'card',
    type: 'card',
    fields: {
      moduleId,
      nodeId,
      title: 'SQLite',
      choice: 'SQLite',
      kind: '数据库',
      purpose: '怎样保证本机记录在进程重启后依然可以回读？',
      constraint: '离线环境',
      decision: 'candidate',
      decide: 'SQLite 支持本地事务，可在重启后读取已提交的记录。',
      options: [{ name: 'JSON 文件', cost: '需要自建原子替换与恢复机制。' }],
      cost: '多个进程写入时需要排队。',
      recheck: '出现持续写锁等待时复核。',
      cases: [{ key: 'restart', name: '重启回读' }],
    },
  })
  assert.equal(card.id, 'DB-01')
  const seen = await desk.request('read', { ...scope, id: card.id, history: true })
  assert.deepEqual([seen.status, seen.data.revision.rev, seen.data.revision.actor.id, seen.data.history.length], [200, 1, grant.host.id, 1])
  assert.deepEqual([seen.data.record.nodeId, seen.data.revision.fields.choice], [nodeId, 'SQLite'])
  assert.equal((await desk.request('snapshot', scope)).data.records.filter((r) => r.id === card.id).length, 1)

  // ── 仓库这一套与桌面包共用同一个数据目录 ──
  repo = new Store(homes[0])
  const repoRead = (input) => call(repo, owner, 'read', { projectId, ...input })
  assert.deepEqual([repoRead({ id: card.id }).record.rev, call(repo, owner, 'context', {}).projects[0].id], [1, projectId])
  const append = (requestId, baseRev, reason, fields) => ({ ...scope, requestId, type: 'card', id: card.id, baseRev, reason, fields })
  call(repo, owner, 'write', append('repo-2', 1, '仓库这一侧补充', { impl: '已实现' }))
  assert.equal((await desk.request('read', { ...scope, id: card.id })).data.record.rev, 2)
  assert.equal((await invoke(mcp, 'read', { ...scope, id: card.id })).record.rev, 2)
  assert.equal((await desk.request('write', append('owner-3', 2, '负责人在桌面端补充', { decide: '本地事务可以同时提交记录和修订。' }))).data.rev, 3)
  assert.deepEqual([repoRead({ id: card.id }).record.rev, repoRead({ id: card.id }).revision.actor.role], [3, 'owner'])
  await invoke(mcp, 'write', append('mcp-4', 3, '助手补充', { impl: '已验证' }))
  assert.equal(repoRead({ id: card.id }).record.rev, 4)

  // ── 两个进程基于同一基准并发写，只有一次成功 ──
  const [fromDesktop, fromMcp] = await Promise.all([
    desk.request('write', append('owner-5', 4, '并发：桌面端', { decide: '写事务串行化，便于校验修订的基准版本。' })),
    mcp.callTool({ name: 'write', arguments: append('mcp-5', 4, '并发：助手', { impl: '并发写入' }) }),
  ])
  const desktopWon = fromDesktop.data.rev === 5
  const mcpWon = !fromMcp.isError && fromMcp.structuredContent.rev === 5
  assert.ok(desktopWon !== mcpWon, '同一基准只能成功一次')
  if (!desktopWon) assert.equal(fromDesktop.data.code, 'STALE_BASE')
  if (!mcpWon) assert.equal(fromMcp.structuredContent.error.code, 'STALE_BASE')
  assert.equal(repoRead({ id: card.id, history: true }).history.length, 5)

  // ── 8 MiB 附件走一行协议写进去，三处取回都一致 ──
  const bytes = Buffer.alloc(8 * MIB)
  for (let offset = 0; offset < bytes.length; offset += 4096) bytes.writeUInt32LE(offset, offset)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const big = await desk.request('attach', { ...scope, requestId: 'big', name: 'big.bin', contentBase64: bytes.toString('base64') })
  assert.deepEqual([big.status, big.data.size, big.data.sha256], [200, bytes.length, digest])
  assert.deepEqual(Buffer.from((await desk.request('evidence', { projectId, sha256: digest })).data.base64, 'base64'), bytes)
  assert.ok(repo.read((tx) => Buffer.from(tx.getBlob(projectId, digest)).equals(bytes)), '仓库这一套取回同样的内容')
  assert.equal((await invoke(mcp, 'read', { ...scope, id: big.data.attachmentId })).items.length, 1)
  const tooBig = await desk.request('attach', { ...scope, requestId: 'too-big', name: 'large.bin', contentBase64: Buffer.alloc(8 * MIB + 1).toString('base64') })
  assert.equal(tooBig.data.code, 'ATTACHMENT_TOO_LARGE')

  // ── 吊销立即生效 ──
  assert.equal((await desk.request('revoke', { id: grant.host.id })).data.revoked, true)
  const revoked = await mcp.callTool({ name: 'context', arguments: {} })
  assert.deepEqual([revoked.isError, revoked.structuredContent.error.code], [true, 'UNAUTHENTICATED'])
  await mcp.close()
  mcp = undefined

  // ── 关闭管道后自行退出；重开数据还在，账本还在 ──
  assert.equal(await desk.close(), 0, '关闭 stdin 后应正常退出')
  desk = new Backend(homes[0])
  assert.equal((await desk.request('read', { ...scope, id: card.id })).data.record.rev, 5)
  const again = (await desk.request('issue', { name: '重新连接的宿主', projectIds: [projectId] })).data
  mcp = await connect(config, again.token)
  const last = append('mcp-6', 5, '重启后继续', { impl: '重启后可续写' })
  const sixth = await invoke(mcp, 'write', last)
  assert.deepEqual([(await invoke(mcp, 'write', last)).replayed, (await invoke(mcp, 'context')).projects.map((p) => p.id)], [true, [projectId]])
  await desk.close()
  await mcp.close()
  mcp = undefined
  desk = new Backend(homes[0])
  mcp = await connect(config, again.token)
  assert.deepEqual([(await invoke(mcp, 'result', { requestId: 'mcp-6' })).status, (await desk.request('read', { ...scope, id: card.id })).data.record.rev], ['done', 6])
  assert.equal((await invoke(mcp, 'result', { requestId: 'mcp-6' })).receipt.code, sixth.code)
  await mcp.close()
  mcp = undefined
  await desk.close()

  // ── Skill：包内文件与仓库一致，不含凭据和私有路径，示例经包内 MCP 全部可回放 ──
  const files = ['SKILL.md', 'references/tools.md', 'agents/openai.yaml']
  const text = files
    .map((name) => {
      const target = join(skillDir, name)
      assert.ok(existsSync(target), '包内缺少 ' + name)
      if (packaged) assert.ok(readFileSync(target).equals(readFileSync(join(workbench, 'skills', 'foxos', name))), '包内 ' + name + ' 与仓库版本不一致')
      return readFileSync(target, 'utf8')
    })
    .join('\n')
  assert.ok(!/foxos_[A-Za-z0-9_-]{20,}/.test(text), 'Skill 里不应有凭据')
  assert.ok(!/[A-Za-z]:[\\/](Users|FoxOS)|\/home\/|\/Users\//.test(text), 'Skill 里不应有私有路径')
  const examples = readFileSync(join(skillDir, 'references', 'tools.md'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('{"requestId"'))
    .map((line) => JSON.parse(line))
  assert.equal(examples.length, 10)
  homes.push(temp())
  const fresh = new Backend(homes.at(-1))
  desk = fresh // Close the active backend on failure before cleaning up its temporary SQLite files.
  const freshConfig = (await fresh.request('config')).data
  assert.equal(freshConfig.env.FOXOS_HOME, resolve(homes.at(-1)))
  mcp = await connect(freshConfig, (await fresh.request('issue', { name: 'Skill 示例回放', projectIds: '*' })).data.token)
  const exampleSource = readFileSync(join(skillDir, 'references', 'tools.md'), 'utf8').split('## 思维实验室')[1]
  const experiment = JSON.parse(exampleSource.split('```json')[1].split('```')[0])
  const subject = await fresh.request('labWrite', { requestId: 'lab-demo-subject', type: 'subject',
    fields: { title: '事件去重', scenario: '输入一批事件，同一个事件会重复出现。', goal: '保留首次出现顺序。' } })
  assert.equal(subject.data.id, experiment.id)
  assert.equal((await invoke(mcp, 'labRead', { id: experiment.id })).rounds.length, 0)
  const firstRound = await invoke(mcp, 'labWrite', experiment)
  assert.deepEqual([firstRound.round, firstRound.rev, firstRound.tier], [1, 1, '推演'])
  assert.equal((await invoke(mcp, 'labWrite', experiment)).replayed, true)
  assert.equal((await fresh.request('labRead', { id: experiment.id, round: 1 })).data.round.fields.proposal, experiment.fields.proposal)
  const textProof = Buffer.from('只在实验室登记的推演说明。').toString('base64')
  const attached = await invoke(mcp, 'attach', {
    lab: true, requestId: 'lab-note', name: '推演说明.txt', contentBase64: textProof,
  })
  const revision = await invoke(mcp, 'labWrite', {
    id: experiment.id, type: 'round', requestId: 'lab-note-link', round: 1, baseRev: 1,
    reason: '补充推演材料', evidence: [attached.attachmentId], fields: {},
  })
  assert.deepEqual([revision.rev, revision.tier], [2, '推演'])
  const labFile = await fresh.request('evidence', { lab: true, sha256: attached.sha256 })
  assert.deepEqual([labFile.status, labFile.data.base64], [200, textProof])
  const clear = {
    type: 'round', id: experiment.id, round: 1, baseRev: 2, requestId: 'lab-clear',
    reason: '撤下不适用的前提和推演，保留历史',
    fields: { title: null, limits: null, applies: null, reasoning: null, counterexamples: null },
  }
  const invalid = await mcp.callTool({ name: 'labWrite', arguments: { ...clear, reason: '长'.repeat(2001) } })
  assert.equal(invalid.isError, true)
  assert.equal((await invoke(mcp, 'labWrite', clear)).rev, 3)
  const readRound = async (rev) => (await invoke(mcp, 'labRead', { id: experiment.id, round: 1, rev })).round
  const original = await readRound(2)
  const cleared = await readRound(3)
  for (const key of Object.keys(clear.fields)) {
    assert.ok(original.fields[key])
    assert.equal(cleared.fields[key], null)
  }
  assert.equal(cleared.fields.proposal, original.fields.proposal)
  assert.deepEqual(cleared.evidence, [attached.sha256])
  console.log('OK: packaged Skill lab example, owner subject, MCP round and replay, desktop read-back, evidence bytes, clear optional fields with retained history')
  for (const input of examples) {
    const tool = ['project', 'round', 'module', 'node'].includes(input.type) ? 'register' : 'write'
    const receipt = await invoke(mcp, tool, input)
    const replay = await invoke(mcp, tool, input)
    assert.deepEqual([receipt.onlyLocal, replay.replayed, replay.code], [true, true, receipt.code])
  }
  const skillCard = await invoke(mcp, 'read', { projectId: 'P01', id: 'DB-01', history: true })
  assert.equal((await fresh.request('evidence', { projectId: 'P01', sha256: attached.sha256 })).status, 404)
  assert.deepEqual([skillCard.history.length, skillCard.validation.failed], [2, 1])
  assert.equal((await invoke(mcp, 'result', { requestId: 'demo-07' })).status, 'done')
  assert.equal((await invoke(mcp, 'read', { projectId: 'P01', type: 'report' })).total, 1)
  const proposalText = text.split('## 项目提炼情景')[1]
  const proposal = JSON.parse(proposalText.split('```json')[1].split('```')[0])
  const denied = await mcp.callTool({ name: 'labPropose', arguments: { ...proposal,
    requestId: 'internal-card', cardId: 'DB-01', cardRev: 2 } })
  assert.equal(denied.isError, true)
  const ordinary = await invoke(mcp, 'write', { ...examples[4], requestId: 'public-card', level: '普通',
    fields: {
      ...examples[4].fields,
      purpose: '断线后重发本机请求时如何阻止重复提交？',
      decide: 'SQLite 的唯一索引能在事务内识别已经处理过的请求。',
      cases: [{ key: 'replay', name: '重发同一请求不新增记录' }],
      paths: [],
    } })
  assert.deepEqual([ordinary.id, ordinary.rev], [proposal.cardId, proposal.cardRev])
  const peer = await connect(freshConfig, (await fresh.request('issue', { name:'并发验证', projectIds:['P01'] })).data.token)
  let proposed
  try {
    const responses = await Promise.all([mcp, peer].map(client => invoke(client, 'labPropose', proposal)))
    assert.deepEqual(responses.map(r => r.created).sort(), [false, true])
    assert.equal(responses[0].id, responses[1].id)
    proposed = responses[0]
    assert.equal((await invoke(peer, 'result', {requestId: proposal.requestId})).receipt.id, proposed.id)
    assert.equal((await invoke(peer, 'labRead')).total, 2)
  } finally {
    await peer.close()
  }
  assert.equal(proposed.id, 'S-02')
  assert.equal((await invoke(mcp, 'labPropose', proposal)).replayed, true)
  assert.equal((await invoke(mcp, 'result', {requestId: proposal.requestId})).status, 'done')
  const info = (await fresh.request('labRead', {id: proposed.id})).data
  assert.deepEqual([info.subject.title, info.subject.fromProject, info.maturity.count, info.maturity.required],
    [proposal.fields.title, true, 0, 3])
  assert.equal((await fresh.request('mark',{projectId:'P01',restricted:true})).data.restricted,true)
  const refused = await mcp.callTool({name:'labPropose',arguments:{...proposal,requestId:'restricted-project'}})
  assert.equal(refused.isError,true)
  assert.equal((await invoke(mcp, 'labRead',{id:proposed.id})).subject.source,undefined)
  console.log('OK: packaged Skill, concurrent labPropose, receipt replay, internal card and restricted project denied, maturity read-back, 12 MCP tools')
  const { fields, measured } = await import('./tech-sample.ts')
  const source = new Store(homes.at(-1))
  let labId, secondId
  try {
    labId = measured(source, 'packaged')
    secondId = measured(source, 'privacy')
  } finally { source.close() }
  const created = await invoke(mcp, 'techWrite', {
    requestId: 'desktop-pool-create', subject: labId, type: 'card', fields,
  })
  // A restricted project still belongs to its scoped host. Its name must not enter the shared pool.
  const restrictedHost = await connect(freshConfig,
    (await fresh.request('issue', { name: '受限标记复验', projectIds: ['P01'] })).data.token)
  try {
    const title = examples[0].title
    const privateText = '在' + title + '中验证'
    const before = (await fresh.request('poolCard', { id: created.id })).data
    const outcomes = []
    for (const restricted of [false, true]) {
      assert.equal((await fresh.request('mark', {projectId:'P01', restricted})).data.restricted, restricted)
      const sample = [
        { type: 'record', id: created.id, cardRev: 1, fields: { kind: 'impl', text: privateText } },
        { type: 'card', subject: secondId, fields: { ...fields, comparison: privateText } },
        { type: 'card', id: created.id, baseRev: 1, reason: privateText, fields: { title: '说明适用环境' } },
      ]
      for (const [i, input] of sample.entries()) {
        const requestId = 'privacy-' + restricted + '-' + i
        const reply = await restrictedHost.callTool({name:'techWrite', arguments:{requestId, ...input}})
        const error = JSON.parse(reply.content[0].text).error
        assert.ok(!JSON.stringify(reply).includes(title))
        outcomes.push(error ? error.code + '/' + error.details?.kind : 'accepted')
      }
    }
    const after = (await fresh.request('poolCard', { id: created.id })).data
    const exposed = JSON.stringify(after).includes(title)
    console.log('Scoped MCP (record, entry, revision) unrestricted / restricted:', outcomes.join(', '),
      'project name in pool:', exposed)
    assert.deepEqual(outcomes, Array(6).fill('NEEDS_INPUT/project'))
    assert.equal(exposed, false)
    assert.deepEqual(after, before)
    console.log('OK: scoped project name refused before and after restriction; local card unchanged')
  } finally {
    await restrictedHost.close()
  }
  const poolGrant = (await fresh.request('issue', { name: '独立技术检索', projectIds: [] })).data
  const limited = await connect(freshConfig, poolGrant.token)
  try {
    assert.deepEqual((await limited.listTools()).tools.map(t => t.name).sort(),
      ['context', 'result', 'techRead', 'techSearch', 'techWrite'])
    const snippets = exampleSource.split('## 技术储备池')[1].split('```json').slice(1).map(s => JSON.parse(s.split('```')[0]))
    const compact = async (name, args, budget) => {
      const r = await limited.callTool({name, arguments: args})
      assert.equal(!!r.isError, false, JSON.stringify(r.content).slice(0, 240))
      assert.equal(r.structuredContent, undefined)
      assert.ok(Buffer.byteLength(JSON.stringify(r)) <= budget)
      return JSON.parse(r.content[0].text)
    }
    const match = await compact('techSearch', snippets[0], 4096)
    assert.equal(match.items[0].id, created.id)
    const page = await compact('techRead', {...snippets[1], id:created.id}, 8192)
    assert.equal(page.data.parts.metrics, fields.metrics)
    assert.equal((await limited.callTool({name:'labRead',arguments:{id:labId}})).isError,true)
    const card = (await fresh.request('poolCard',{id:created.id})).data
    assert.deepEqual([card.basis.count, card.revision.fields.title], [3, fields.title])
    assert.equal(card.versions.length, 1)
    assert.doesNotMatch(JSON.stringify(card), /仅实验室可见|私有题面标记|contentBase64/)
    const catalog = await compact('techSearch', { category: '全部' }, 4096)
    assert.equal(catalog.total, 1)
    assert.ok(catalog.items[0].categories.length)
    for (const route of ['poolStatus', 'poolExport', 'poolImport', 'poolSync'])
      assert.equal((await fresh.request(route)).status, 404, route)
    console.log('OK: packaged local pool, scoped host, category search and no exchange endpoints')
  } finally {
    await limited.close()
  }
  await mcp.close()
  mcp = undefined
  await fresh.close()

  // 旧桌面包创建的档案及授权，升级后可继续使用。只在指定旧程序目录时运行。
  const previous = process.env.FOXOS_PREVIOUS_DESKTOP_DIR
  if (previous) {
    homes.push(temp())
    const isolated = homes.at(-1)
    desk = new Backend(isolated, {
      command: join(previous, 'runtime', 'node.exe'),
      args: [join(previous, 'app', 'desktop.mjs')],
    })
    const before = (await desk.request('config')).data
    assert.equal(before.env.FOXOS_HOME, resolve(isolated))
    const issued = (await desk.request('issue', {name:'旧版兼容测试', projectIds:'*'})).data
    const {id} = (await desk.request('labWrite', {requestId:'legacy',type:'subject',
      fields:{title:'旧版命题',scenario:'重复标识',goal:'按首次出现顺序输出'}})).data
    assert.equal(id,experiment.id)
    mcp = await connect(before,issued.token)
    const oldProof = await invoke(mcp, 'attach', {requestId:'legacy-evidence',lab:true,
      name:'旧版记录.txt',contentBase64:textProof})
    const event = {...experiment, evidence:[oldProof.attachmentId]}
    const oldReceipt = await invoke(mcp, 'labWrite', event)
    const oldValue = (await invoke(mcp, 'labRead', {id})).rounds
    const supportsMaturity = (await mcp.listTools()).tools.some(tool => tool.name === 'labPropose')
    let originalCount, oldCount
    if (supportsMaturity) {
      const trial = (await desk.request('labWrite', {requestId:'upgrade-title',type:'subject',
        fields:{title:'旧题名',scenario:'验证保序',goal:'保留首次出现次序'}})).data
      assert.equal(trial.id,'S-02')
      const input = ['a','b','a']
      const baseline = input.filter((v,i)=>input.indexOf(v)===i)
      const result = [...new Set(input)]
      assert.deepEqual(result, baseline)
      const evidence = await invoke(mcp,'attach',{lab:true,requestId:'upgrade-proof',name:'test.json',
        contentBase64:Buffer.from(JSON.stringify({input,result,baseline})).toString('base64')})
      await invoke(mcp,'labWrite',{type:'round',id:trial.id,requestId:'upgrade-round',evidence:[evidence.attachmentId],
        fields:{...experiment.fields,criterion:'逐项相同',verdict:'pass',excludes:'输入超出内存',
          metrics:[{name:'次序',mainstream:baseline.join(','),ours:result.join(',')}],
          measurement:{env:'Node',data:input.join(','),steps:['比较首次出现位置与集合迭代顺序'],result:'一致'}}})
      originalCount = (await invoke(mcp,'labRead',{id:trial.id})).maturity.count
      assert.equal(originalCount,1)
      const edit = await desk.request('labWrite',{type:'subject',id:trial.id,requestId:'upgrade-level',baseRev:1,
        level:'内部',fields:{title:'修正题名'},reason:'变更可见级别并修正题名'})
      assert.equal(edit.data.rev,2)
      oldCount = (await invoke(mcp,'labRead',{id:trial.id})).maturity.count
    }
    await mcp.close()
    await desk.close()
    desk = new Backend(isolated)
    const next = (await desk.request('config')).data
    assert.equal(next.env.FOXOS_HOME, resolve(isolated))
    mcp = await connect(next,issued.token)
    const upgraded = await invoke(mcp, 'labRead', {id})
    if (supportsMaturity) {
      const now = await invoke(mcp,'labRead',{id:'S-02',history:true})
      assert.equal(now.subject.rev,2)
      assert.equal(now.subject.level,'内部')
      assert.equal(now.subject.title,'修正题名')
      assert.equal(now.history.length,2)
      assert.equal(now.rounds[0].subjectRev,1)
      assert.equal(now.maturity.count,originalCount)
      console.log('OK: existing lab maturity before edit / after edit in prior app / reopened in new app =',
        originalCount, oldCount, now.maturity.count)
    }
    assert.deepEqual(upgraded.rounds,oldValue)
    assert.equal(upgraded.maturity.count,0)
    assert.equal((await invoke(mcp,'result',{requestId:event.requestId})).receipt.code,oldReceipt.code)
    assert.equal((await invoke(mcp,'labWrite',event)).replayed,true)
    assert.equal((await desk.request('evidence',{lab:true,sha256:oldProof.sha256})).data.base64,textProof)
    assert.equal((await invoke(mcp,'labWrite',{id,type:'round',round:1,baseRev:1,reason:'补录判据',
      fields:{criterion:'输出顺序一致'},requestId:'new-field'})).rev,2)
    assert.deepEqual((await invoke(mcp,'labRead',{id,round:1,rev:1})).round,oldValue[0])
    await mcp.close()
    mcp = undefined
    await desk.close()
    console.log('OK: upgrade from previous desktop, synthetic grant, old lab history, receipt and proof preserved, revision with new criterion')
  }

  console.log(`OK: ${packaged ? 'packaged' : 'development'} desktop backend — protocol, MCP and Skill paths, two-way data, concurrency, 8 MiB evidence, revocation, restart`)
} finally {
  await mcp?.close()
  repo?.close()
  if (desk && desk.child.exitCode === null && desk.child.signalCode === null) {
    await desk.close()
  }
  for (const home of homes) rmSync(home, { recursive: true, force: true, maxRetries: 8 })
}
