import { cardProse } from './card-prose.mjs'
// 六个项目工具的实现。校验、修订与事件都在 call 给出的事务里完成，幂等账本由 call 处理。
// 与实验室关联的项目卡或实测变动时同步更新来源验证摘要。
import { refreshTrial } from './proposal.ts'
import { ServiceError, type ServiceErrorJSON } from './errors.ts'
import { RESERVED_MODULE_CODES, actorRef, attachmentId, isObject, key, nextCounter, pad } from './ids.ts'
import { decodeAttachment, eventTimeOf, given, needs, optString, requireString } from './input.ts'
import { labRefViews, pinLabRefs } from './lab.ts'
import { pinTechRefs, techRefViews } from './pool.ts'
import { LEVELS, OUTCOME_LABEL, cardFields, ideaFields, needsOwnerFlag, nodeFields, rejectUnknown, reportFields, resultFields, roundFields } from './schema.ts'
import { checkChoiceName, checkDuplicateSelection } from './selection.ts'
import { computeFromRevision, outcomesOf } from './validation.ts'
import {
  BUCKETS,
  type Actor,
  type ActorRef,
  type AttachInput,
  type AttachOutput,
  type Attachment,
  type CallContext,
  type CardFields,
  type ContextInput,
  type ContextOutput,
  type EventRow,
  type Fields,
  type IdeaFields,
  type Level,
  type Module,
  type NodeFields,
  type Project,
  type ProjectSummary,
  type ReadInput,
  type ReadOutput,
  type RecType,
  type RecordHead,
  type RecordView,
  type RegisterInput,
  type RegisterOutput,
  type RegisterType,
  type RequestEntry,
  type ResultInput,
  type ResultOutput,
  type Revision,
  type RoundFields,
  type RoundSummary,
  type Tx,
  type WriteInput,
  type WriteOutput,
  type WriteType,
} from './types.ts'

export { eventTimeOf } from './input.ts'

const ref = actorRef
const digits = (id: string) => Number(id.replace(/\D/g, '')) || 0
const TYPE_LABEL: Record<string, string> = { project: '项目', round: '轮次', module: '模块', node: '节点', card: '技术卡', idea: '想法', report: '报告', result: '验证结果', attachment: '附件' }
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true })

// ── 查找 ────────────────────────────────────────────────────
const canAccess = (actor: Actor, projectId: string) => actor.projectIds === '*' || actor.projectIds.includes(projectId)
const headOf = (tx: Tx, projectId: string, id: string) => tx.get<RecordHead>(BUCKETS.records, key(projectId, id))
const headsOf = (tx: Tx, projectId: string) => tx.list<RecordHead>(BUCKETS.records).filter(h => h.projectId === projectId)
const revOf = (tx: Tx, projectId: string, id: string, rev: number) => tx.get<Revision>(BUCKETS.revisions, key(projectId, id, rev))
const fieldsOf = (tx: Tx, h: RecordHead) => revOf(tx, h.projectId, h.id, h.rev)?.fields ?? {}
const modulesOf = (tx: Tx, projectId: string) => tx.list<Module>(BUCKETS.modules).filter(m => m.projectId === projectId)
const attachmentsOf = (tx: Tx, projectId: string) => tx.list<Attachment>(BUCKETS.attachments).filter(a => a.projectId === projectId)
const revisionsOf = (tx: Tx, projectId: string, id: string) =>
  tx.list<Revision>(BUCKETS.revisions).filter(r => r.projectId === projectId && r.id === id).sort((a, b) => a.rev - b.rev)

const ATTACHMENT_ID = /^a-[0-9a-f]{16}$/
const SHA256 = /^[0-9a-f]{64}$/
/** 证据可以用附件编号（A- 加 16 位）或完整的 sha256 指代。 */
function findAttachment(tx: Tx, projectId: string, refId: string): Attachment | undefined {
  const id = refId.trim().toLowerCase()
  if (SHA256.test(id)) return tx.get<Attachment>(BUCKETS.attachments, key(projectId, id))
  if (!ATTACHMENT_ID.test(id)) return undefined
  const hits = attachmentsOf(tx, projectId).filter(a => a.id.toLowerCase() === id)
  if (hits.length > 1) throw needs(['evidence'], `附件编号 ${refId} 对应多个附件，请给出完整的 sha256。`)
  return hits[0]
}
function assertEvidence(tx: Tx, projectId: string, evidence: string[]): void {
  const missing = evidence.filter(id => !findAttachment(tx, projectId, id))
  if (missing.length) {
    throw new ServiceError('MISSING_EVIDENCE', `证据 ${missing.join('、')} 没有在这个项目里登记，依赖它的修订没有发布。`, {
      fields: ['evidence'],
      details: { missing },
      next: '先用 attach 登记这些证据，再把附件编号放进 evidence，用新的请求编号重发。',
    })
  }
}

/** 取一条指定类型的记录。类型不符按不存在处理，因为编号在各类型间不通用。 */
function typedHead(tx: Tx, projectId: string, id: string, type: RecType): RecordHead | undefined {
  const h = headOf(tx, projectId, id)
  return h && h.type === type ? h : undefined
}

// ── 入参取值 ────────────────────────────────────────────────

/** 不给 projectId 时：只有一个可写项目就用它；没有或有多个都暂停写入。 */
function resolveProject(tx: Tx, actor: Actor, projectId: unknown, ctx: CallContext): Project {
  const all = tx.list<Project>(BUCKETS.projects)
  const found = (p: Project) => {
    if (!canAccess(actor, p.id)) throw new ServiceError('FORBIDDEN', `当前身份没有项目 ${p.id} 的权限。`, { next: '请负责人在项目设置里调整这个宿主的可写范围。' })
    ctx.projectId = p.id
    return p
  }
  if (given(projectId)) {
    const id = requireString(projectId, 'projectId', '项目编号')
    const p = all.find(x => x.id === id)
    if (!p) throw new ServiceError('NOT_FOUND', `没有项目 ${id}。`, { next: '先用 context 查看可用的项目编号。' })
    return found(p)
  }
  const visible = all.filter(p => canAccess(actor, p.id))
  if (visible.length === 1) return found(visible[0])
  if (!visible.length) {
    throw new ServiceError('NO_PROJECT', '还没有可写的项目。', {
      next: actor.projectIds === '*' ? '确认是获准新建的项目后，用 register {type:"project"} 登记。' : '请负责人先建项目，或把这个项目授权给当前宿主。',
    })
  }
  throw new ServiceError('AMBIGUOUS_PROJECT', '有多个可写项目，请指明写到哪一个。', {
    details: { candidates: visible.map(p => ({ projectId: p.id, title: p.title })) },
    next: '确认目标项目后，在入参里带上 projectId 重发。',
  })
}

function roundSummaries(tx: Tx, projectId: string): RoundSummary[] {
  return headsOf(tx, projectId)
    .filter(h => h.type === 'round')
    .map(h => ({ id: h.id, number: digits(h.id), ...(revOf(tx, projectId, h.id, h.rev)?.fields as RoundFields | undefined) }))
    .sort((a, b) => a.number - b.number)
    .map(r => ({ id: r.id, number: r.number, title: r.title ?? r.id, goal: r.goal ?? null }))
}
const latestRoundId = (tx: Tx, projectId: string) => roundSummaries(tx, projectId).at(-1)?.id ?? null

function summarize(tx: Tx, p: Project): ProjectSummary {
  const heads = headsOf(tx, p.id)
  const count = (t: RecType) => heads.filter(h => h.type === t).length
  const attachments = attachmentsOf(tx, p.id)
  return {
    id: p.id,
    key: p.key,
    title: p.title,
    goal: p.goal,
    rounds: roundSummaries(tx, p.id),
    modules: modulesOf(tx, p.id).map(m => ({ id: m.id, code: m.code, title: m.title })),
    counts: { nodes: count('node'), cards: count('card'), ideas: count('idea'), reports: count('report'), results: count('result'), attachments: attachments.length },
    onlyLocal: heads.filter(h => revOf(tx, p.id, h.id, h.rev)?.endpoint === 'workbench').length + attachments.length,
  }
}

function roundById(tx: Tx, projectId: string, id: string): RecordHead {
  const h = typedHead(tx, projectId, id, 'round')
  if (!h) throw new ServiceError('NOT_FOUND', `项目 ${projectId} 里没有轮次 ${id}。`, { next: '用 read {type:"round"} 列出已有的轮次，或先 register 登记一个。' })
  return h
}
/** 登记节点、报告时归到哪一轮：用调用方给的，没给就归到最新一轮。 */
function roundFor(tx: Tx, projectId: string, roundId: unknown): string {
  if (given(roundId)) return roundById(tx, projectId, requireString(roundId, 'roundId', '轮次编号')).id
  const latest = latestRoundId(tx, projectId)
  if (!latest) throw needs(['roundId'], '项目还没有轮次。', '先用 register {type:"round"} 登记一个轮次。')
  return latest
}
/** 新建卡片、想法时归到哪一轮：先跟随它关联的记录，其次用调用方给的，都没有就归到最新一轮。 */
function roundForNew(tx: Tx, projectId: string, roundId: unknown, ...follows: (RecordHead | undefined)[]): string {
  const linked = follows.find(h => h?.roundId)
  if (given(roundId)) {
    const id = roundById(tx, projectId, requireString(roundId, 'roundId', '轮次编号')).id
    if (linked && linked.roundId !== id) {
      throw needs(['roundId'], `${linked.id} 属于第 ${digits(linked.roundId as string)} 轮，与给出的 roundId 不一致。`, '去掉 roundId 让记录跟随它关联的记录，或改对轮次后重发。')
    }
    return id
  }
  if (linked?.roundId) return linked.roundId
  return roundFor(tx, projectId, undefined)
}

// ── 时间与级别 ──────────────────────────────────────────────
function levelOf(value: unknown): Level | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !LEVELS.includes(value as Level)) throw needs(['level'], `level 只能是：${LEVELS.join('、')}。`)
  return value as Level
}

// ── 落库 ────────────────────────────────────────────────────
interface Put {
  projectId: string
  type: RecType
  id: string
  key?: string | null
  /** 只在新建时生效。追加修订不改变记录所属的轮次。 */
  roundId?: string | null
  moduleId?: string | null
  /** 不给就沿用记录头的值。 */
  nodeId?: string | null
  fields: Fields
  evidence: string[]
  actor: Actor
  at: string
  eventTime: string | null
  timeSource: Revision['timeSource']
  level?: Level
  requestId: string
  code: string
  decidedBy: ActorRef | null
  reason: string | null
  needsOwnerDecision: boolean
}

/** 追加一版。修订先落盘再更新记录头，旧版不动。 */
function putRecord(tx: Tx, a: Put): Revision {
  const prev = headOf(tx, a.projectId, a.id)
  const rev = (prev?.rev ?? 0) + 1
  const revision: Revision = {
    projectId: a.projectId,
    id: a.id,
    type: a.type,
    rev,
    prevRev: prev ? prev.rev : null,
    at: a.at,
    eventTime: a.eventTime,
    timeSource: a.timeSource,
    actor: ref(a.actor),
    decidedBy: a.decidedBy,
    reason: a.reason,
    level: a.level ?? null,
    endpoint: 'workbench',
    requestId: a.requestId,
    code: a.code,
    fields: a.fields,
    evidence: a.evidence,
  }
  const relabel = a.level !== undefined && a.level !== prev?.level
  const head: RecordHead = prev
    ? {
        ...prev,
        rev,
        nodeId: a.nodeId === undefined ? prev.nodeId : a.nodeId,
        level: relabel ? (a.level as Level) : prev.level,
        levelBy: relabel ? ref(a.actor) : prev.levelBy,
        levelAt: relabel ? a.at : prev.levelAt,
        needsOwnerDecision: a.needsOwnerDecision,
      }
    : {
        projectId: a.projectId,
        id: a.id,
        type: a.type,
        rev,
        key: a.key ?? null,
        roundId: a.roundId ?? null,
        moduleId: a.moduleId ?? null,
        nodeId: a.nodeId ?? null,
        createdAt: a.at,
        createdBy: ref(a.actor),
        level: a.level ?? '普通',
        levelBy: a.level === undefined ? null : ref(a.actor),
        levelAt: a.level === undefined ? null : a.at,
        needsOwnerDecision: a.needsOwnerDecision,
      }
  tx.put(BUCKETS.revisions, key(a.projectId, a.id, rev), revision)
  tx.put(BUCKETS.records, key(a.projectId, a.id), head)
  return revision
}

function logEvent(tx: Tx, e: Omit<EventRow, 'seq' | 'endpoint'>): void {
  const seq = nextCounter(tx, e.projectId, 'event')
  tx.put(BUCKETS.events, key(e.projectId, seq), { ...e, seq, endpoint: 'workbench' } satisfies EventRow)
}

const receipt = (r: { requestId: string; code: string; at: string; projectId: string }) => ({
  ok: true as const,
  endpoint: 'workbench' as const,
  onlyLocal: true as const,
  requestId: r.requestId,
  code: r.code,
  at: r.at,
  projectId: r.projectId,
})

function nodeGraph(tx: Tx, projectId: string, override?: { id: string; deps: string[] }): Map<string, string[]> {
  const g = new Map<string, string[]>()
  for (const h of headsOf(tx, projectId)) {
    if (h.type !== 'node') continue
    g.set(h.id, override && override.id === h.id ? override.deps : ((fieldsOf(tx, h) as NodeFields).deps ?? []))
  }
  return g
}
/** 前置节点必须已登记，且不能沿依赖走回自己。 */
function assertDeps(tx: Tx, projectId: string, id: string, deps: string[]): void {
  const g = nodeGraph(tx, projectId, { id, deps })
  const unknown = deps.filter(d => !g.has(d))
  if (unknown.length) throw new ServiceError('NOT_FOUND', `前置节点 ${unknown.join('、')} 没有登记。`, { next: '先用 register 登记这些节点，或改掉 deps。' })
  const seen = new Set<string>()
  const stack = [...deps]
  while (stack.length) {
    const cur = stack.pop() as string
    if (cur === id) throw new ServiceError('CYCLE', `前置依赖形成了包含 ${id} 的环，没有写入。`, { details: { via: [...seen, cur] }, next: '调整 deps 后，用新的请求编号重发。' })
    if (seen.has(cur)) continue
    seen.add(cur)
    stack.push(...(g.get(cur) ?? []))
  }
}

// ── context ─────────────────────────────────────────────────
export function context(tx: Tx, actor: Actor, input: ContextInput, ctx: CallContext): ContextOutput {
  const projects = tx.list<Project>(BUCKETS.projects).filter(p => canAccess(actor, p.id)).map(p => summarize(tx, p))
  let bound: ContextOutput['bound'] = null
  if (given(input.projectId) || projects.length === 1) {
    const p = resolveProject(tx, actor, input.projectId, ctx)
    bound = { projectId: p.id, roundId: latestRoundId(tx, p.id) }
  }
  const canCreateProject = actor.projectIds === '*'
  const hint = bound
    ? `已定位项目 ${bound.projectId}${bound.roundId ? `，最新轮次 ${bound.roundId}` : ''}。之后的调用带上 projectId；切换项目或轮次后重新核对。`
    : projects.length
      ? '有多个可写项目，写入前先确认目标，并在入参里带 projectId。'
      : canCreateProject
        ? '还没有项目。确认是获准新建的项目后，用 register {type:"project"} 登记。'
        : '当前身份没有可写的项目，也没有新建项目的权限。'
  return { endpoint: 'workbench', actor: ref(actor), scope: actor.projectIds, projects, bound, canCreateProject, hint }
}

// ── register ────────────────────────────────────────────────
const REGISTER_TYPES: readonly RegisterType[] = ['project', 'round', 'module', 'node']
const MODULE_CODE = /^[A-Z][A-Z0-9]{1,5}$/
export function register(tx: Tx, actor: Actor, input: RegisterInput, ctx: CallContext): RegisterOutput {
  const type = input.type as RegisterType
  if (!REGISTER_TYPES.includes(type)) throw needs(['type'], `register 的 type 只能是：${REGISTER_TYPES.join('、')}。`)
  const businessKey = requireString(input.key, 'key', '稳定业务标识', 80)
  const title = requireString(input.title, 'title', '标题')
  const goal = optString(input.goal, 'goal', 2000) ?? null
  const at = ctx.now()
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, at)
  const level = levelOf(input.level)
  const done = (extra: Omit<RegisterOutput, 'ok' | 'endpoint' | 'onlyLocal' | 'replayed' | 'at' | 'requestId' | 'code'>) =>
    ({ ...receipt({ requestId: input.requestId, code: ctx.code, at, projectId: extra.projectId }), ...extra }) as RegisterOutput
  const reuse = (projectId: string, t: RegisterType, id: string, rev: number | null, number?: number) =>
    done({ projectId, type: t, id, created: false, rev, ...(number === undefined ? {} : { number }) })

  if (type === 'project') {
    if (actor.projectIds !== '*') throw new ServiceError('FORBIDDEN', '当前身份不能新建项目。', { next: '请负责人先建项目，或把这个项目授权给当前宿主。' })
    const existing = tx.list<Project>(BUCKETS.projects).find(p => p.key === businessKey)
    if (existing) {
      ctx.projectId = existing.id
      return reuse(existing.id, 'project', existing.id, null)
    }
    const id = 'P' + pad(nextCounter(tx, '_', 'project'))
    const project: Project = { id, key: businessKey, title, goal, createdAt: at, createdBy: ref(actor), endpoint: 'workbench' }
    tx.put(BUCKETS.projects, id, project)
    ctx.projectId = id
    logEvent(tx, { projectId: id, at, eventTime, actor: ref(actor), kind: 'register', type: 'project', id, rev: null, text: `新建项目「${title}」`, requestId: input.requestId, code: ctx.code })
    return done({ projectId: id, type, id, created: true, rev: null })
  }

  const p = resolveProject(tx, actor, input.projectId, ctx)
  if (type === 'round') {
    const existing = headsOf(tx, p.id).find(h => h.type === 'round' && h.key === businessKey)
    if (existing) return reuse(p.id, type, existing.id, existing.rev, digits(existing.id))
    const id = 'R' + pad(nextCounter(tx, p.id, 'round'))
    const fields = roundFields({ title, goal }, null)
    putRecord(tx, { projectId: p.id, type: 'round', id, key: businessKey, roundId: id, fields, evidence: [], actor, at, eventTime, timeSource, level, requestId: input.requestId, code: ctx.code, decidedBy: null, reason: null, needsOwnerDecision: false })
    logEvent(tx, { projectId: p.id, at, eventTime, actor: ref(actor), kind: 'register', type: 'round', id, rev: 1, text: `登记第 ${digits(id)} 轮「${title}」`, requestId: input.requestId, code: ctx.code })
    return done({ projectId: p.id, type, id, created: true, rev: 1, number: digits(id) })
  }

  if (type === 'module') {
    const code = requireString(input.code, 'code', '模块前缀', 6).toUpperCase()
    if (RESERVED_MODULE_CODES.includes(code)) throw needs(['code'], `前缀 ${code} 留给固定编号，请换一个。`)
    if (!MODULE_CODE.test(code)) throw needs(['code'], 'code 用 2 到 6 位大写字母或数字，并以字母开头，如 DB。')
    const modules = modulesOf(tx, p.id)
    const existing = modules.find(m => m.key === businessKey)
    if (existing) return reuse(p.id, type, existing.id, null)
    const clash = modules.find(m => m.code === code)
    if (clash) throw needs(['code'], `前缀 ${code} 已被模块 ${clash.id}「${clash.title}」使用。`)
    const id = 'M' + pad(nextCounter(tx, p.id, 'module'))
    const module: Module = { projectId: p.id, id, key: businessKey, code, title, createdAt: at, createdBy: ref(actor) }
    tx.put(BUCKETS.modules, key(p.id, id), module)
    logEvent(tx, { projectId: p.id, at, eventTime, actor: ref(actor), kind: 'register', type: 'module', id, rev: null, text: `登记模块 ${code}「${title}」`, requestId: input.requestId, code: ctx.code })
    return done({ projectId: p.id, type, id, created: true, rev: null })
  }

  const roundId = roundFor(tx, p.id, input.roundId)
  const existing = headsOf(tx, p.id).find(h => h.type === 'node' && h.key === businessKey)
  if (existing) return reuse(p.id, type, existing.id, existing.rev)
  if (input.done === undefined || input.done === null) throw needs(['done'], '登记节点要写完成条件（done）。')
  const deps = Array.isArray(input.deps) ? input.deps.map(d => requireString(d, 'deps', '前置节点', 40)) : []
  const fields = nodeFields({ title, goal: input.goal ?? null, done: input.done, deps }, null, actor)
  assertDeps(tx, p.id, '__new__', deps)
  const id = 'N' + pad(nextCounter(tx, p.id, 'node'))
  putRecord(tx, { projectId: p.id, type: 'node', id, key: businessKey, roundId, fields, evidence: [], actor, at, eventTime, timeSource, level, requestId: input.requestId, code: ctx.code, decidedBy: null, reason: null, needsOwnerDecision: false })
  logEvent(tx, { projectId: p.id, at, eventTime, actor: ref(actor), kind: 'register', type: 'node', id, rev: 1, text: `登记节点 ${id}「${title}」`, requestId: input.requestId, code: ctx.code })
  return done({ projectId: p.id, type, id, created: true, rev: 1 })
}

// ── attach ──────────────────────────────────────────────────
export function attach(tx: Tx, actor: Actor, input: AttachInput, ctx: CallContext): AttachOutput {
  const p = resolveProject(tx, actor, input.projectId, ctx)
  const name = requireString(input.name, 'name', '证据名称', 255)
  const { bytes, digest } = decodeAttachment(input)
  const at = ctx.now()
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, at)
  const base = receipt({ requestId: input.requestId, code: ctx.code, at, projectId: p.id })
  // 内容相同的证据只存一份。
  const existing = tx.get<Attachment>(BUCKETS.attachments, key(p.id, digest))
  if (existing) return { ...base, attachmentId: existing.id, sha256: digest, name: existing.name, size: existing.size, duplicate: true }
  tx.putBlob(p.id, bytes)
  const id = attachmentId(digest)
  const attachment: Attachment = {
    projectId: p.id,
    id,
    sha256: digest,
    name,
    size: bytes.byteLength,
    mediaType: optString(input.mediaType, 'mediaType', 100) ?? null,
    note: optString(input.note, 'note', 2000) ?? null,
    at,
    eventTime,
    actor: ref(actor),
    requestId: input.requestId,
    code: ctx.code,
    endpoint: 'workbench',
  }
  tx.put(BUCKETS.attachments, key(p.id, digest), attachment)
  logEvent(tx, { projectId: p.id, at, eventTime, actor: ref(actor), kind: 'attach', type: 'attachment', id, rev: null, text: `登记证据「${name}」 ${bytes.byteLength} 字节`, requestId: input.requestId, code: ctx.code })
  return { ...base, attachmentId: id, sha256: digest, name, size: bytes.byteLength, duplicate: false }
}

// ── write ───────────────────────────────────────────────────
const WRITE_TYPES: readonly WriteType[] = ['node', 'card', 'idea', 'report', 'result']
const RANK: Record<Level, number> = { 普通: 0, 内部: 1, 受限: 2 }
const linkedNode = (tx: Tx, projectId: string, nodeId: string | null): RecordHead | undefined => {
  if (!nodeId) return undefined
  const node = typedHead(tx, projectId, nodeId, 'node')
  if (!node) throw new ServiceError('NOT_FOUND', `项目 ${projectId} 里没有节点 ${nodeId}。`, { next: '用 read {type:"node"} 核对节点编号。' })
  return node
}
/** 想法的来源：编号必须存在，修订不能超过当时的最新版。 */
function pinLink(tx: Tx, projectId: string, link: IdeaFields['link']): NonNullable<IdeaFields['link']> {
  if (!link) throw needs(['link'], '想法要写明来源（link）。')
  if (link.type === 'project') return { type: 'project', id: projectId, rev: null }
  const h = typedHead(tx, projectId, link.id, link.type)
  if (!h) throw new ServiceError('NOT_FOUND', `项目 ${projectId} 里没有${TYPE_LABEL[link.type]} ${link.id}。`, { next: '用 read 核对来源编号后重发。' })
  if (link.rev !== null && link.rev > h.rev) throw needs(['link'], `${link.id} 目前只有 ${h.rev} 版。`)
  return { type: link.type, id: link.id, rev: link.rev ?? h.rev }
}
/** 报告的引用：写入时钉住修订，之后记录再改也不影响这份报告指向。 */
function pinRef(tx: Tx, projectId: string, id: string, rev: number | null): { id: string; rev: number | null } {
  const h = headOf(tx, projectId, id)
  if (!h) throw new ServiceError('BAD_REFERENCE', `报告引用的 ${id} 没有登记，报告没有发布。`, { fields: ['refs'], details: { id }, next: '先登记被引用的记录，或去掉这条引用，再用新的请求编号重发。' })
  if (rev !== null && rev > h.rev) throw new ServiceError('BAD_REFERENCE', `报告引用 ${id} 第 ${rev} 版，但它目前只有 ${h.rev} 版。`, { fields: ['refs'], details: { id, currentRev: h.rev }, next: '改引用已存在的版本，再用新的请求编号重发。' })
  return { id, rev: rev ?? h.rev }
}

export function write(tx: Tx, actor: Actor, input: WriteInput, ctx: CallContext): WriteOutput {
  const type = input.type as WriteType
  if (!WRITE_TYPES.includes(type)) throw needs(['type'], `write 的 type 只能是：${WRITE_TYPES.join('、')}。`)
  if (!isObject(input.fields)) throw needs(['fields'], '缺少类型字段（fields）。')
  rejectUnknown(type, input.fields)
  const p = resolveProject(tx, actor, input.projectId, ctx)
  const at = ctx.now()
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, at)
  const level = levelOf(input.level)
  const evidence = [...new Set(Array.isArray(input.evidence) ? input.evidence.map(e => requireString(e, 'evidence', '证据编号')) : [])]
  assertEvidence(tx, p.id, evidence)

  // 不给 id 是新建；给了就在原记录上追加一版。
  const appendId = given(input.id) ? requireString(input.id, 'id', '记录编号') : undefined
  const head = appendId ? headOf(tx, p.id, appendId) : undefined
  if (appendId && !head) throw new ServiceError('NOT_FOUND', `项目 ${p.id} 里没有记录 ${appendId}。`, { next: '用 read 回查编号。' })
  if (head && head.type !== type) throw needs(['id'], `${appendId} 是${TYPE_LABEL[head.type] ?? head.type}，不能用 type:"${type}" 写入。`)
  if (type === 'result' && head) {
    throw new ServiceError('FORBIDDEN_FIELD', '验证结果只追加新记录，不改旧结果。', { fields: ['id'], next: '去掉 id，用新的请求编号登记一条新的结果。' })
  }
  const needsOwnerDecision = needsOwnerFlag(input.fields, head ?? null, actor)
  let reason: string | null = null
  if (head) {
    if (given(input.roundId) && input.roundId !== head.roundId) {
      throw needs(['roundId'], `${head.id} 属于第 ${digits(head.roundId as string)} 轮，追加修订不改变所属轮次。`, '去掉 roundId 后重发。')
    }
    const base = Number(input.baseRev)
    if (!given(input.baseRev) || !Number.isInteger(base)) throw needs(['baseRev'], '追加修订必须带 baseRev，填回读到的当前版本号。')
    if (base !== head.rev) {
      throw new ServiceError('STALE_BASE', `${head.id} 的当前版本是第 ${head.rev} 版，与给出的 baseRev（${base}）不一致，没有写入。`, {
        fields: ['baseRev'],
        details: { id: head.id, currentRev: head.rev },
        next: '回读当前版本，基于它重写，并换一个新的请求编号。如有分歧，请先确认修订内容。',
      })
    }
    reason = requireString(input.reason, 'reason', '变更理由', 2000)
    if (level !== undefined && actor.role !== 'owner') {
      if (head.levelBy?.role === 'owner' && level !== head.level) {
        throw new ServiceError('LEVEL_LOCKED', `资料级别已由负责人更正为${head.level}，助手不能改。`, { fields: ['level'], next: '去掉 level，用新的请求编号重发。确需变更请负责人在工作台更正。' })
      }
      if (RANK[level] < RANK[head.level]) {
        throw new ServiceError('LEVEL_LOCKED', `把资料级别从${head.level}降到${level}需要负责人决定。`, { fields: ['level'], next: '去掉 level，用新的请求编号重发。确需变更请负责人在工作台更正。' })
      }
    }
  }
  const prevFields = head ? fieldsOf(tx, head) : null
  const businessKey = given(input.key) ? requireString(input.key, 'key', '稳定业务标识', 80) : null
  const common = { projectId: p.id, actor, at, eventTime, timeSource, level, requestId: input.requestId, code: ctx.code, evidence, needsOwnerDecision }
  const create = { key: businessKey, decidedBy: null, reason: null }
  const append = { decidedBy: null as ActorRef | null, reason }
  let id = appendId ?? ''
  let rev: Revision
  let validation: WriteOutput['validation']
  let text = ''

  if (type === 'node') {
    const fields = nodeFields(input.fields, prevFields, actor)
    assertDeps(tx, p.id, id || '__new__', fields.deps)
    if (!head) {
      const roundId = roundFor(tx, p.id, input.roundId)
      id = 'N' + pad(nextCounter(tx, p.id, 'node'))
      rev = putRecord(tx, { ...common, ...create, type, id, roundId, fields })
      text = `登记节点 ${id}「${fields.title}」`
    } else {
      rev = putRecord(tx, { ...common, ...append, type, id, fields })
      text = `更新节点 ${id} 到第 ${rev.rev} 版：${reason}`
    }
  } else if (type === 'card') {
    if (head && input.fields.moduleId !== undefined && input.fields.moduleId !== (prevFields as CardFields).moduleId) {
      throw new ServiceError('FORBIDDEN_FIELD', '技术卡建档后不能换模块。', { fields: ['moduleId'], next: '去掉 moduleId，用新的请求编号重发。确需换模块请新建一张卡并说明关系。' })
    }
    const parsed = cardProse(cardFields(input.fields, prevFields, head ?? null, actor), prevFields)
    const node = linkedNode(tx, p.id, parsed.nodeId)
    if (head && node && node.roundId !== head.roundId && (parsed.choice || node.id !== head.nodeId)) {
      throw needs(['nodeId'], '技术卡与流程节点必须同轮。', '用 read 查询该卡所在轮次的节点。跨轮次的独立选型应另建卡。')
    }
    const module = tx.get<Module>(BUCKETS.modules, key(p.id, parsed.moduleId))
    if (!module) throw new ServiceError('NOT_FOUND', `项目 ${p.id} 里没有模块 ${parsed.moduleId}。`, { next: '先用 register {type:"module"} 登记模块。' })
    const roundId = head ? head.roundId : roundForNew(tx, p.id, input.roundId, node)
    const last = prevFields as CardFields | null
    const newIdentity = !last || parsed.nodeId !== last.nodeId || parsed.choice !== last.choice || parsed.purpose !== last.purpose
    const changed = newIdentity || parsed.kind !== last.kind || parsed.constraint !== last.constraint
    if (changed && parsed.choice && node) {
      const target = fieldsOf(tx, node) as NodeFields
      checkChoiceName(parsed.choice, parsed.kind, module.title, target.title, parsed.purpose, parsed.constraint, target.goal)
      if (newIdentity) {
        const others = headsOf(tx, p.id)
          .filter(h => h.type === 'card' && h.nodeId === node.id && h.id !== head?.id)
          .map(h => ({ id: h.id, fields: fieldsOf(tx, h) as CardFields }))
        checkDuplicateSelection(parsed, others)
      }
    }
    // 引用的题与轮在此钉住版本，读不到或不存在的引用让整张卡写不进去。
    // 放在节点、模块和轮次的定位之后：能沿用原请求编号修正的问题先暴露。
    const pinned = (): CardFields => ({ ...parsed, labRefs: pinLabRefs(tx, actor, parsed.labRefs), techRefs: pinTechRefs(tx, parsed.techRefs) })
    if (!head) {
      const fields = pinned()
      id = `${module.code}-${pad(nextCounter(tx, p.id, 'card:' + module.id))}`
      rev = putRecord(tx, { ...common, ...create, type, id, roundId, moduleId: module.id, nodeId: fields.nodeId, fields })
      text = `写入技术卡 ${id}「${fields.title}」`
    } else {
      const fields = pinned()
      rev = putRecord(tx, { ...common, ...append, type, id, nodeId: fields.nodeId, fields })
      text = `修订技术卡 ${id} 到第 ${rev.rev} 版：${reason}`
    }
    validation = computeFromRevision(tx, rev)
    refreshTrial(tx, p.id, id, rev.rev, validation, (level ?? head?.level ?? '普通') === '普通')
  } else if (type === 'idea') {
    const { fields: idea, decided } = ideaFields(input.fields, prevFields, head ?? null, actor)
    idea.link = pinLink(tx, p.id, idea.link)
    const source = idea.link.type === 'project' ? undefined : typedHead(tx, p.id, idea.link.id, idea.link.type)
    const nodeId = idea.link.type === 'node' ? idea.link.id : null
    if (!head) {
      const roundId = roundForNew(tx, p.id, input.roundId, source)
      id = 'I-' + pad(nextCounter(tx, p.id, 'idea'))
      rev = putRecord(tx, { ...common, ...create, type, id, roundId, nodeId, fields: idea })
      text = `提出想法 ${id}`
    } else {
      rev = putRecord(tx, { ...common, ...append, type, id, nodeId, fields: idea, decidedBy: decided ? ref(actor) : null })
      text = `想法 ${id} ${idea.step}：${idea.status}${idea.note ? '，' + idea.note.slice(0, 40) : ''}`
    }
  } else if (type === 'report') {
    const base = reportFields(input.fields, prevFields)
    const fields = { ...base, refs: base.refs.map(r => pinRef(tx, p.id, r.id, r.rev)) }
    if (!head) {
      const roundId = roundFor(tx, p.id, input.roundId)
      id = 'RP-' + pad(nextCounter(tx, p.id, 'report'))
      rev = putRecord(tx, { ...common, ...create, type, id, roundId, fields })
      text = `写入报告 ${id}「${fields.title}」`
    } else {
      rev = putRecord(tx, { ...common, ...append, type, id, fields })
      text = `修订报告 ${id} 到第 ${rev.rev} 版：${reason}`
    }
  } else {
    const fields = resultFields(input.fields)
    const card = typedHead(tx, p.id, fields.cardId, 'card')
    if (!card) throw new ServiceError('NOT_FOUND', `项目 ${p.id} 里没有技术卡 ${fields.cardId}。`, { next: '用 read {type:"card"} 核对卡号。' })
    const cardRev = revOf(tx, p.id, card.id, fields.cardRev)
    if (!cardRev) throw needs(['cardRev'], `技术卡 ${card.id} 没有第 ${fields.cardRev} 版，当前是第 ${card.rev} 版。`)
    const cases = (cardRev.fields as CardFields).cases ?? []
    const found = cases.find(c => c.key === fields.caseKey)
    if (!found) throw needs(['caseKey'], `技术卡 ${card.id} 第 ${fields.cardRev} 版没有场景 ${fields.caseKey}。可选：${cases.map(c => c.key).join('、') || '（没有场景）'}`)
    if (fields.outcome === 'pass' && !evidence.length) throw needs(['evidence'], '登记通过必须附证据。', '先用 attach 登记证据，再把附件编号放进 evidence，可以沿用同一个请求编号。')
    if (fields.outcome === 'insufficient' && !fields.note) throw needs(['note'], '证据不足要写明缺的是什么。')
    if (fields.outcome === 'fail' && !evidence.length && !fields.note) throw needs(['evidence'], '登记失败要附证据，或在 note 里写明现象。')
    id = 'V-' + pad(nextCounter(tx, p.id, 'result'))
    rev = putRecord(tx, { ...common, ...create, type, id, roundId: card.roundId, moduleId: card.moduleId, nodeId: card.nodeId, fields })
    text = `登记验证结果：${card.id} 第 ${fields.cardRev} 版「${found.name}」${OUTCOME_LABEL[fields.outcome]}`
    validation = computeFromRevision(tx, revOf(tx, p.id, card.id, card.rev) as Revision)
    refreshTrial(tx, p.id, card.id, card.rev, validation, card.level === '普通')
  }

  logEvent(tx, { projectId: p.id, at, eventTime, actor: ref(actor), kind: 'write', type, id, rev: rev.rev, text, requestId: input.requestId, code: ctx.code })
  return {
    ...receipt({ requestId: input.requestId, code: ctx.code, at, projectId: p.id }),
    id,
    type,
    rev: rev.rev,
    prevRev: rev.prevRev,
    eventTime,
    location: { projectId: p.id, id, rev: rev.rev },
    ...(validation ? { validation } : {}),
  }
}

// ── read ────────────────────────────────────────────────────
const RECORD_TYPES: readonly RecType[] = ['round', 'node', 'card', 'idea', 'report', 'result']
const EXTRA_TYPES: readonly string[] = ['module', 'attachment', 'event']
export function read(tx: Tx, actor: Actor, input: ReadInput, ctx: CallContext): ReadOutput {
  const p = resolveProject(tx, actor, input.projectId, ctx)
  const base = { endpoint: 'workbench' as const, project: { id: p.id, title: p.title }, rounds: roundSummaries(tx, p.id) }
  const evidenceOf = (ids: string[]) => [...new Set(ids)].map(id => findAttachment(tx, p.id, id)).filter((a): a is Attachment => !!a)
  const viewOf = (h: RecordHead, rev?: number): RecordView => {
    const r = revOf(tx, p.id, h.id, rev ?? h.rev) as Revision
    return { head: h, fields: r.fields, at: r.at, eventTime: r.eventTime, actor: r.actor, reason: r.reason, evidence: r.evidence, ...(h.type === 'card' ? { validation: computeFromRevision(tx, r) } : {}) }
  }

  if (given(input.id)) {
    const id = requireString(input.id, 'id', '记录编号')
    const head = headOf(tx, p.id, id)
    // 记录里查不到时转查附件，证据编号可以回查。
    const attachment = head ? undefined : findAttachment(tx, p.id, id)
    if (!head) {
      if (attachment) return { ...base, linked: { ideas: [], results: [], evidence: [attachment] }, items: [attachment], total: 1 }
      throw new ServiceError('NOT_FOUND', `项目 ${p.id} 里没有记录 ${id}。`, { next: '用 read 不带 id 列出清单，核对编号。' })
    }
    const rev = given(input.rev) ? Number(input.rev) : head.rev
    if (!Number.isInteger(rev) || rev < 1) throw needs(['rev'], 'rev 必须是不小于 1 的整数。')
    const revision = revOf(tx, p.id, id, rev)
    if (!revision) throw new ServiceError('NOT_FOUND', `${id} 没有第 ${rev} 版，当前是第 ${head.rev} 版。`)
    const heads = headsOf(tx, p.id)
    const results = head.type === 'card' ? outcomesOf(tx, revision).map(r => viewOf(headOf(tx, p.id, r.id) as RecordHead)) : []
    // 卡上引用的实验室题与技术储备卡：只给摘要，读不到的题不出现。
    const labRefs = head.type === 'card' ? ((revision.fields as CardFields).labRefs ?? []) : []
    const techRefs = head.type === 'card' ? ((revision.fields as CardFields).techRefs ?? []) : []
    return {
      ...base,
      record: head,
      revision,
      current: { rev: head.rev },
      ...(input.history
        ? { history: revisionsOf(tx, p.id, id).map(r => ({ rev: r.rev, at: r.at, eventTime: r.eventTime, actor: r.actor, reason: r.reason, requestId: r.requestId, code: r.code })) }
        : {}),
      linked: {
        ideas: heads.filter(h => h.type === 'idea' && (fieldsOf(tx, h) as IdeaFields).link?.id === id).map(h => viewOf(h)),
        results,
        evidence: evidenceOf([...revision.evidence, ...results.flatMap(r => r.evidence)]),
        ...(head.type === 'node' ? { cards: heads.filter(h => h.type === 'card' && h.nodeId === id).sort(byId).map(h => viewOf(h)) } : {}),
        ...(labRefs.length ? { lab: labRefViews(tx, actor, labRefs) } : {}),
        ...(techRefs.length ? { tech: techRefViews(tx, techRefs) } : {}),
      },
      ...(head.type === 'card' ? { validation: computeFromRevision(tx, revision) } : {}),
      items: [],
      total: 0,
    }
  }

  const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 1000)
  const q = optString(input.q, 'q', 200)?.toLowerCase()
  const match = (text: unknown) => !q || (typeof text === 'string' && text.toLowerCase().includes(q))
  const type = given(input.type) ? requireString(input.type, 'type', '类型') : undefined
  let items: ReadOutput['items']
  if (type === 'module') {
    items = modulesOf(tx, p.id).filter(m => !q || [m.id, m.code, m.title, m.key].some(match))
  } else if (type === 'attachment') {
    items = attachmentsOf(tx, p.id)
      .filter(a => !q || [a.id, a.name, a.sha256, a.note ?? ''].some(match))
      .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
  } else if (type === 'event') {
    items = tx.list<EventRow>(BUCKETS.events).filter(e => e.projectId === p.id && (!q || [e.text, e.id, e.code ?? ''].some(match))).sort((a, b) => b.seq - a.seq)
  } else {
    if (type && !RECORD_TYPES.includes(type as RecType)) throw needs(['type'], `read 的 type 只能是：${[...RECORD_TYPES, ...EXTRA_TYPES].join('、')}。`)
    items = headsOf(tx, p.id)
      .filter(h => (!type || h.type === type) && (!given(input.roundId) || h.roundId === input.roundId))
      .filter(h => {
        if (!q) return true
        const f = fieldsOf(tx, h) as Record<string, unknown>
        return [h.id, h.key ?? '', f.title, f.text, f.name, f.choice, f.purpose].some(match)
      })
      .sort((a, b) => RECORD_TYPES.indexOf(a.type) - RECORD_TYPES.indexOf(b.type) || byId(a, b))
      .map(h => viewOf(h))
  }
  return { ...base, items: items.slice(0, limit), total: items.length }
}

// ── result ──────────────────────────────────────────────────
export function result(tx: Tx, actor: Actor, input: ResultInput, _ctx: CallContext): ResultOutput {
  const requestId = requireString(input.requestId, 'requestId', '请求编号', 128)
  const entry = tx.get<RequestEntry>(BUCKETS.requests, key(actor.id, requestId))
  const base = { endpoint: 'workbench' as const, requestId }
  if (!entry) {
    return { ...base, status: 'not_written', retryable: true, next: '服务端没有这次请求的记录，这次没有写入。可以沿用原请求编号和原参数重发。' }
  }
  const common = { ...base, code: entry.code, tool: entry.tool, at: entry.at, ...(entry.projectId ? { projectId: entry.projectId } : {}) }
  if (entry.status === 'done') {
    return { ...common, status: 'done', receipt: entry.outcome, retryable: false, next: '已保存到本机数据库。同编号同内容重发会得到同一份回执，不会重复写入。' }
  }
  const error = entry.outcome as ServiceErrorJSON
  return { ...common, status: 'rejected', error, retryable: false, next: error.next ?? '按 error 的说明处理后，换一个新的请求编号重发。' }
}
