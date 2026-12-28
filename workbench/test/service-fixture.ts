// 服务测试共用的现场：一个库、一个合成凭据的宿主、固定时钟，以及几种入参样例。
import type { TestContext } from 'node:test'
import { authenticate, issue } from '../src/auth.ts'
import { call, ServiceError } from '../src/service.ts'
import { Store } from '../src/store.ts'
import type {
  Actor,
  AttachInput,
  AttachOutput,
  Level,
  ReadOutput,
  RegisterInput,
  RegisterOutput,
  ResultOutput,
  ToolName,
  WriteInput,
  WriteOutput,
} from '../src/service/types.ts'

export const NOW = '2026-12-24T08:00:00.000Z'

export function fixture(t: TestContext, scope: string[] | '*' = '*', dir = ':memory:') {
  const db = new Store(dir)
  t.after(() => db.close())
  const grant = issue(db, '测试宿主', scope)
  const agent = authenticate(db, grant.token) as Actor
  const options = { now: () => NOW }
  const attempt = (actor: Actor, tool: ToolName, input: unknown) => call(db, actor, tool, input, options)
  const fails = (actor: Actor, tool: string, input: unknown): ServiceError => {
    try {
      attempt(actor, tool as ToolName, input)
    } catch (err) {
      if (err instanceof ServiceError) return err
      throw err
    }
    throw new Error(`${tool} 没有被拒绝`)
  }
  return {
    db,
    grant,
    agent,
    options,
    fails,
    register: (actor: Actor, input: RegisterInput) => attempt(actor, 'register', input) as RegisterOutput,
    attach: (actor: Actor, input: AttachInput) => attempt(actor, 'attach', input) as AttachOutput,
    write: (actor: Actor, input: WriteInput) => attempt(actor, 'write', input) as WriteOutput,
    read: (actor: Actor, input: Record<string, unknown>) => attempt(actor, 'read', input) as ReadOutput,
    result: (actor: Actor, requestId: string) => attempt(actor, 'result', { requestId }) as ResultOutput,
  }
}
export type Fixture = ReturnType<typeof fixture>

/** 项目、轮次、模块和两个前后依赖的节点。 */
export function seed(f: Fixture, actor: Actor = f.agent) {
  const p = f.register(actor, { type: 'project', requestId: 'p', key: 'demo', title: '示例项目', goal: '验证写入规则' })
  const r = f.register(actor, { type: 'round', requestId: 'r', key: 'sprint', title: '第 1 轮', goal: '跑通登记与回读' })
  const m = f.register(actor, { type: 'module', requestId: 'm', key: 'storage', code: 'DB', title: '存储' })
  const choose = f.register(actor, { type: 'node', requestId: 'n1', key: 'choose', title: '选型', done: '定下数据库', roundId: r.id })
  const build = f.register(actor, { type: 'node', requestId: 'n2', key: 'build', title: '实现', done: '迁移可以重放', deps: [choose.id] })
  return { p, r, m, choose, build }
}

const CARD_FIELDS = {
  moduleId: 'M01',
  nodeId: 'N01',
  title: 'SQLite',
  choice: 'SQLite',
  kind: '数据库',
  purpose: '本机重启后如何完整读回记录及其修订历史？',
  constraint: '只允许本机存储，不能依赖常驻服务。',
  decision: 'candidate',
  decide: 'SQLite 支持在一个本地事务中提交记录和修订，无需额外部署服务。',
  options: [{ name: 'JSON 文件', cost: '需要自行处理多文件的一致性和崩溃恢复。' }],
  cost: '同时只能有一个事务写入。',
  recheck: '多个宿主同时提交时持续出现锁等待。',
  cases: [
    { key: 'offline', name: '离线可用' },
    { key: 'restart', name: '重启后可读' },
  ],
}

/** 同一技术用于另一项选型，重试请求时不能重复提交。 */
export const receiptFields = {
  purpose: '客户端断线重试时，如何识别已经提交过的请求？',
  decide: 'SQLite 的唯一约束可以在提交事务中阻止重复写入相同请求号。',
  options: [{ name: '内存集合', cost: '重启后无法判断请求是否已经提交。' }],
  cost: '需要保存回执并维护请求号唯一索引。',
  recheck: '回执占用空间超过本机预算时复核保留周期。',
  cases: [{ key: 'replay', name: '重启后重发同一请求只得到一份回执' }],
}

export const card = (extra: Partial<WriteInput> = {}): WriteInput => ({
  type: 'card',
  requestId: 'card',
  fields: CARD_FIELDS,
  ...extra,
  ...(extra.fields ? { fields: { ...CARD_FIELDS, ...extra.fields } } : {}),
})

export const idea = (text: string, extra: Partial<WriteInput> = {}): WriteInput => ({
  type: 'idea',
  requestId: 'idea',
  fields: { text, link: { type: 'node', id: 'N01' } },
  ...extra,
  ...(extra.fields ? { fields: { text, link: { type: 'node', id: 'N01' }, ...extra.fields } } : {}),
})

export const resultInput = (cardId: string, caseKey: string, outcome: string, extra: Partial<WriteInput> = {}): WriteInput => ({
  type: 'result',
  requestId: `result-${caseKey}-${outcome}`,
  fields: { cardId, cardRev: 1, caseKey, outcome },
  ...extra,
  ...(extra.fields ? { fields: { cardId, cardRev: 1, caseKey, outcome, ...extra.fields } } : {}),
})

export const report = (refs: { id: string; rev?: number }[], extra: Partial<WriteInput> = {}): WriteInput => ({
  type: 'report',
  requestId: 'report',
  fields: {
    title: '第 1 轮报告',
    goal: '跑通登记与回读',
    result: '存储方案可用',
    changes: '补充了重启后的验证',
    gaps: '并发写入未测',
    decisionsNeeded: '无',
    refs,
  },
  ...extra,
})

/** contentBase64 是 "foxos" 的标准编码。 */
export const PROOF = 'Zm94b3M='
export const proofInput = (extra: Partial<AttachInput> = {}): AttachInput => ({ requestId: 'proof', name: 'note.txt', contentBase64: PROOF, ...extra })

/** 在原记录上追加一版。 */
export const append = (id: string, baseRev: number, requestId: string, fields: WriteInput['fields'], extra: Partial<WriteInput> = {}): WriteInput => ({
  type: 'card',
  id,
  baseRev,
  requestId,
  reason: '补充依据',
  fields,
  ...extra,
})

export const atLevel = (id: string, baseRev: number, requestId: string, level: Level): WriteInput => ({
  type: 'card',
  id,
  baseRev,
  requestId,
  reason: '调整资料级别',
  level,
  fields: {},
})
