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
  title: 'SQLite',
  kind: '数据库',
  purpose: '本机怎样保存记录',
  constraint: '使用本地数据库',
  decision: 'candidate',
  decide: '先试用，重启后复核',
  cases: [
    { key: 'offline', name: '离线可用' },
    { key: 'restart', name: '重启后可读' },
  ],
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
