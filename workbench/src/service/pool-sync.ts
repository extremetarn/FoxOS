// 技术储备池的交换：导出一份稳定的全量快照，导入时整包严格校验，再按操作编号合并。
// 包里只有池里的可共享内容。实验室与项目的原件不进包，来源只带受控引用；
// 请求编号、回执编号和经手人的编号与名称是本端的事，不进包。
import { ServiceError } from './errors.ts'
import { LAB_SUBJECT_ID, TECH_ADOPTION_ID, TECH_CARD_ID, TECH_OP, isObject, key, stableStringify } from './ids.ts'
import { ADOPTION_LABEL, TECH_LABEL, adoptionFields, assertBoundary, assertShareable, cardOf, isIssue, recordFields, settle, techFields, visitFields } from './pool-core.ts'
import {
  BUCKETS,
  type ActorRef,
  type PackActor,
  type Revision,
  type Role,
  type TechAdoption,
  type TechAdoptionStatus,
  type TechImportReport,
  type TechPack,
  type TechPackAdoption,
  type TechPackRecord,
  type TechPackRevision,
  type TechPackVisit,
  type TechRecord,
  type TechRevision,
  type TechVisit,
  type Tx,
} from './types.ts'

type Reader = Pick<Tx, 'get' | 'list'>
type WithMeta = { requestId: string; code: string; actor: ActorRef }
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const MAX_ENTRIES = 50000

// ── 规范形状 ────────────────────────────────────────────────
// 本端写入、导入落库和导出都用这一组函数排键序，同一份数据在两端导出逐字节相同。
const actorRow = (a: ActorRef): ActorRef => ({ id: a.id, name: a.name, role: a.role })
const projectRow = (p: NonNullable<TechRevision['origin']['project']>) => ({ projectId: p.projectId, cardId: p.cardId, cardRev: p.cardRev })
const fieldsRow = (f: TechRevision['fields']) => ({
  title: f.title,
  problem: f.problem,
  applies: f.applies,
  excludes: f.excludes,
  env: f.env,
  preconditions: f.preconditions,
  principle: f.principle,
  metrics: f.metrics,
  comparison: f.comparison,
  recheck: f.recheck,
})

export function revisionRow(r: TechRevision): TechRevision {
  return {
    id: r.id,
    rev: r.rev,
    prevRev: r.prevRev,
    parent: r.parent,
    op: r.op,
    at: r.at,
    eventTime: r.eventTime,
    timeSource: r.timeSource,
    actor: actorRow(r.actor),
    reason: r.reason,
    endpoint: 'workbench',
    requestId: r.requestId,
    code: r.code,
    fields: fieldsRow(r.fields),
    origin: {
      lab: r.origin.lab.map(x => ({ id: x.id, round: x.round, rev: x.rev })),
      project: r.origin.project ? projectRow(r.origin.project) : null,
      note: r.origin.note,
    },
    ...(r.rev === 1 && r.basis
      ? { basis: { subject: r.basis.subject, subjectRev: r.basis.subjectRev, count: r.basis.count, projectCount: r.basis.projectCount, rounds: [...r.basis.rounds] } }
      : {}),
    resolves: [...r.resolves],
  }
}
export function recordRow(r: TechRecord): TechRecord {
  return {
    id: r.id,
    cardId: r.cardId,
    cardRev: r.cardRev,
    revOp: r.revOp,
    kind: r.kind,
    scenario: r.scenario,
    criterion: r.criterion,
    verdict: r.verdict,
    text: r.text,
    evidence: [...r.evidence],
    resolves: [...r.resolves],
    at: r.at,
    eventTime: r.eventTime,
    timeSource: r.timeSource,
    actor: actorRow(r.actor),
    endpoint: 'workbench',
    requestId: r.requestId,
    code: r.code,
  }
}
export function adoptionRow(a: TechAdoption, status: TechAdoptionStatus = a.status): TechAdoption {
  return {
    id: a.id,
    op: a.op,
    cardId: a.cardId,
    cardRev: a.cardRev,
    revOp: a.revOp,
    project: { projectId: a.project.projectId, cardId: a.project.cardId, cardRev: a.project.cardRev },
    fields: {
      summary: a.fields.summary,
      scenario: a.fields.scenario,
      env: a.fields.env,
      scale: a.fields.scale,
      why: a.fields.why,
      expected: a.fields.expected,
    },
    status,
    at: a.at,
    eventTime: a.eventTime,
    timeSource: a.timeSource,
    actor: actorRow(a.actor),
    endpoint: 'workbench',
    requestId: a.requestId,
    code: a.code,
  }
}
export function visitRow(v: TechVisit): TechVisit {
  return {
    id: v.id,
    adoptionId: v.adoptionId,
    outcome: v.outcome,
    actual: v.actual,
    difference: v.difference,
    defect: v.defect,
    reproduce: v.reproduce,
    at: v.at,
    eventTime: v.eventTime,
    timeSource: v.timeSource,
    actor: actorRow(v.actor),
    endpoint: 'workbench',
    requestId: v.requestId,
    code: v.code,
  }
}

/** 本端的一行变成包里的一行：去掉请求编号、回执编号，经手人只留角色。 */
function toPack<T extends WithMeta>(row: T): Omit<T, 'requestId' | 'code' | 'actor'> & { actor: PackActor } {
  const out: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) out[name] = name === 'requestId' || name === 'code' ? undefined : name === 'actor' ? { role: row.actor.role } : value
  for (const name of ['requestId', 'code']) delete out[name]
  return out as Omit<T, 'requestId' | 'code' | 'actor'> & { actor: PackActor }
}
const blank = (role: Role) => ({ requestId: '', code: '', actor: { id: '', name: '', role } })

// ── 导出 ────────────────────────────────────────────────────
/** 全量快照。按编号排序，键序固定；同一份数据在任何一端导出都逐字节相同，可以直接算摘要做确认。 */
export function techExport(tx: Reader): TechPack {
  return {
    format: 1,
    revisions: tx
      .list<TechRevision>(BUCKETS.techRevisions)
      .sort((a, b) => cmp(a.id, b.id) || a.rev - b.rev || cmp(a.op, b.op))
      .map(r => toPack(revisionRow(r)) as TechPackRevision),
    records: tx.list<TechRecord>(BUCKETS.techRecords).sort((a, b) => cmp(a.id, b.id)).map(r => toPack(recordRow(r)) as TechPackRecord),
    adoptions: tx.list<TechAdoption>(BUCKETS.techAdoptions).sort((a, b) => cmp(a.id, b.id)).map(a => toPack(adoptionRow(a)) as TechPackAdoption),
    visits: tx
      .list<TechVisit>(BUCKETS.techVisits)
      .sort((a, b) => cmp(a.adoptionId, b.adoptionId) || cmp(a.id, b.id))
      .map(v => toPack(visitRow(v)) as TechPackVisit),
  }
}

// ── 导入时的校验 ────────────────────────────────────────────
// 写成带显式返回类型的函数声明，调用后 TypeScript 才会把后续代码里的类型收窄。
function refuse(where: string, message: string): never {
  throw new ServiceError('NEEDS_INPUT', `交换包里的 ${where} ${message}，整包没有导入。`, {
    details: { where },
    next: '请对端重新导出完整的交换包后再试。',
  })
}
function guard<T>(fn: () => T, where: string, message: string): T {
  try {
    return fn()
  } catch (err) {
    if (err instanceof ServiceError) refuse(where, message)
    throw err
  }
}
/** 键集必须精确：多一个键就拒，所以包里夹带不了原件或未约定的内容。 */
function exact(value: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!isObject(value)) refuse(where, '不是对象')
  const own = Object.keys(value).sort(cmp)
  const want = [...keys].sort(cmp)
  if (own.length !== want.length || own.some((k, i) => k !== want[i])) refuse(where, '的字段与约定的不一致')
  return value
}
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f]/
function text(v: unknown, max: number, where: string): string {
  if (typeof v !== 'string' || !v.length || v.length > max || CONTROL.test(v)) refuse(where, '的文字不合法')
  return v
}
const optional = (v: unknown, max: number, where: string) => (v === undefined || v === null ? null : text(v, max, where))
function positive(v: unknown, where: string): number {
  if (!Number.isSafeInteger(v) || (v as number) < 1) refuse(where, '的版次不是正整数')
  return v as number
}
const natural = (v: unknown, where: string) => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) refuse(where, '的计数不是非负整数')
  return v as number
}
function matches(v: unknown, re: RegExp, where: string): string {
  if (typeof v !== 'string' || !re.test(v)) refuse(where, '的编号不合法')
  return v
}
const opId = (v: unknown, where: string) => matches(v, TECH_OP, where)
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/
const iso = (v: unknown, where: string) => {
  if (typeof v !== 'string' || !ISO.test(v) || Number.isNaN(Date.parse(v))) refuse(where, '的时间不合法')
  return v
}
function list<T>(v: unknown, max: number, where: string, each: (item: unknown) => T): T[] {
  if (!Array.isArray(v) || v.length > max) refuse(where, '的清单不合法')
  const out = v.map(each)
  if (new Set(out).size !== out.length) refuse(where, '的清单有重复项')
  return out
}
function actorIn(v: unknown, where: string): PackActor {
  const a = exact(v, ['role'], where + '的经手人')
  if (a.role !== 'owner' && a.role !== 'agent') refuse(where, '的经手人角色不合法')
  return { role: a.role }
}
function metaIn(r: Record<string, unknown>, where: string) {
  if (r.endpoint !== 'workbench') refuse(where, '的来源端不合法')
  if (r.timeSource !== 'server' && r.timeSource !== 'caller' && r.timeSource !== 'unknown') refuse(where, '的时间来源不合法')
  return {
    at: iso(r.at, where),
    eventTime: r.eventTime === null ? null : iso(r.eventTime, where),
    timeSource: r.timeSource as Revision['timeSource'],
    actor: actorIn(r.actor, where),
    endpoint: 'workbench' as const,
  }
}
function sourceIn(v: unknown, where: string): TechRevision['origin'] {
  const o = exact(v, ['lab', 'project', 'note'], where + '的来源')
  const project = o.project === null ? null : exact(o.project, ['projectId', 'cardId', 'cardRev'], where + '的来源项目')
  const note = optional(o.note, 2000, where)
  guard(() => assertShareable([[where, note]]), where, '的来源说明含凭据或本机路径')
  return {
    lab: list(o.lab, 200, where + '的来源轮次', item => {
      const x = exact(item, ['id', 'round', 'rev'], where + '的来源轮次')
      return { id: matches(x.id, LAB_SUBJECT_ID, where), round: positive(x.round, where), rev: positive(x.rev, where) }
    }),
    project: project ? { projectId: text(project.projectId, 80, where), cardId: text(project.cardId, 80, where), cardRev: positive(project.cardRev, where) } : null,
    note,
  }
}

function revisionIn(v: unknown, i: number): TechPackRevision {
  const where = `第 ${i + 1} 份修订`
  const withBasis = isObject(v) && v.basis !== undefined
  const r = exact(
    v,
    ['id', 'rev', 'prevRev', 'parent', 'op', 'at', 'eventTime', 'timeSource', 'actor', 'reason', 'endpoint', 'fields', 'origin', 'resolves', 'basis'].filter(
      name => name !== 'basis' || withBasis,
    ),
    where,
  )
  const rev = positive(r.rev, where)
  if (rev === 1 ? r.parent !== null || r.prevRev !== null : r.prevRev !== rev - 1) refuse(where, '的版次与上一版对不上')
  if (withBasis !== (rev === 1)) refuse(where, '的入池依据只应出现在第 1 版')
  if (!isObject(r.fields)) refuse(where, '的字段不是对象')
  exact(r.fields, [...Object.keys(TECH_LABEL)], where + '的字段')
  const fields = guard(() => techFields(r.fields as Record<string, unknown>, null), where, '的十项字段不齐或不合法')
  guard(() => assertBoundary(fields), where, '的适用与禁用情景自相矛盾')
  guard(() => assertShareable((Object.keys(fields) as (keyof typeof fields)[]).map(name => [where, fields[name]])), where, '含凭据或本机路径')
  const basis = withBasis ? exact(r.basis, ['subject', 'subjectRev', 'count', 'projectCount', 'rounds'], where + '的入池依据') : null
  const origin = sourceIn(r.origin, where)
  if (basis) entryBasis(basis, origin, where)
  // 变更理由与本端写入一致：第 1 版没有，之后每一版都必须有。
  const stated = optional(r.reason, 2000, where)
  if (rev === 1 ? stated !== null : !stated) refuse(where, '的变更理由与版次对不上')
  const reason = rev === 1 ? null : stated
  guard(() => assertShareable([[where, reason]]), where, '的变更理由含凭据或本机路径')
  const resolves = list(r.resolves, 200, where + '收拢的操作', item => opId(item, where))
  if (resolves.includes(r.op as string)) refuse(where, '收拢了自己')
  return toPack(
    revisionRow({
      id: matches(r.id, TECH_CARD_ID, where),
      rev,
      prevRev: rev === 1 ? null : rev - 1,
      parent: rev === 1 ? null : opId(r.parent, where),
      op: opId(r.op, where),
      reason,
      fields,
      origin,
      ...(basis
        ? {
            basis: {
              subject: matches(basis.subject, LAB_SUBJECT_ID, where),
              subjectRev: positive(basis.subjectRev, where),
              count: natural(basis.count, where),
              projectCount: natural(basis.projectCount, where),
              rounds: list(basis.rounds, 200, where + '计入的轮次', item => positive(item, where)),
            },
          }
        : {}),
      resolves,
      ...metaIn(r, where),
      ...blank(actorIn(r.actor, where).role),
    } as TechRevision),
  ) as TechPackRevision
}
/** 第 1 版的入池依据按入池那一端的约束核对：至少三个情景，项目情景至多一个，来源轮次就是计入的轮次。 */
function entryBasis(basis: Record<string, unknown>, origin: TechRevision['origin'], where: string): void {
  const subject = matches(basis.subject, LAB_SUBJECT_ID, where)
  const count = natural(basis.count, where)
  const projectCount = natural(basis.projectCount, where)
  const rounds = list(basis.rounds, 200, where + '计入的轮次', item => positive(item, where))
  if (count < 3) refuse(where, '的入池依据不足三个情景')
  if (projectCount > 1) refuse(where, '的入池依据计了一个以上的项目情景')
  if (count !== rounds.length + projectCount) refuse(where, '的情景数与轮次数、项目数对不上')
  if (origin.lab.length !== rounds.length || origin.lab.some(x => x.id !== subject) || rounds.some(n => !origin.lab.some(x => x.round === n)))
    refuse(where, '的来源轮次与入池依据对不上')
  if (projectCount > 0 && !origin.project) refuse(where, '计了项目情景却没有来源项目')
}
function recordIn(v: unknown, i: number): TechPackRecord {
  const where = `第 ${i + 1} 条记录`
  const r = exact(v, ['id', 'cardId', 'cardRev', 'revOp', 'kind', 'scenario', 'criterion', 'verdict', 'text', 'evidence', 'resolves', 'at', 'eventTime', 'timeSource', 'actor', 'endpoint'], where)
  const f = guard(() => recordFields(r as Record<string, unknown>), where, '的记录类型、情景、判据或判定不合法')
  guard(() => assertShareable([[where, f.text], [where, f.scenario], [where, f.criterion]]), where, '的记录内容含凭据或本机路径')
  // 只认内容摘要：名称、备注和原件都不在包里。
  const evidence = list(r.evidence, 50, where + '的证据', item => matches(item, /^[0-9a-f]{64}$/, where))
  const resolves = list(r.resolves, 200, where + '收拢的暂停项', item => opId(item, where))
  // 与本端写入是同一条规矩：只有复核通过的验证记录可以点名关闭暂停项，而复核通过必须附实验室证据。
  // 各端的实验室不同，证据不在本机解析，只核对有没有。
  const review = f.kind === 'verify' && f.verdict === 'pass'
  if (!review && resolves.length) refuse(where, '只有复核通过的验证记录可以带 resolves')
  if (review && !evidence.length) refuse(where, '复核通过却没有附实验室证据')
  return toPack(
    recordRow({
      id: opId(r.id, where),
      cardId: matches(r.cardId, TECH_CARD_ID, where),
      cardRev: positive(r.cardRev, where),
      revOp: opId(r.revOp, where),
      ...f,
      evidence,
      resolves,
      ...metaIn(r, where),
      ...blank(actorIn(r.actor, where).role),
    } as TechRecord),
  ) as TechPackRecord
}
function adoptionIn(v: unknown, i: number): TechPackAdoption {
  const where = `第 ${i + 1} 条采用`
  const r = exact(v, ['id', 'op', 'cardId', 'cardRev', 'revOp', 'project', 'fields', 'status', 'at', 'eventTime', 'timeSource', 'actor', 'endpoint'], where)
  const project = exact(r.project, ['projectId', 'cardId', 'cardRev'], where + '的项目引用')
  if (!isObject(r.fields)) refuse(where, '的字段不是对象')
  exact(r.fields, [...Object.keys(ADOPTION_LABEL)], where + '的字段')
  const fields = guard(() => adoptionFields(r.fields as Record<string, unknown>), where, '的六项字段不齐或不合法')
  guard(() => assertShareable((Object.keys(fields) as (keyof typeof fields)[]).map(name => [where, fields[name]])), where, '的概略含凭据或本机路径')
  if (!['pending', 'confirmed', 'partial', 'counterexample', 'dropped'].includes(r.status as string)) refuse(where, '的状态不合法')
  return toPack(
    adoptionRow({
      id: matches(r.id, TECH_ADOPTION_ID, where),
      op: opId(r.op, where),
      cardId: matches(r.cardId, TECH_CARD_ID, where),
      cardRev: positive(r.cardRev, where),
      revOp: opId(r.revOp, where),
      project: { projectId: text(project.projectId, 80, where), cardId: text(project.cardId, 80, where), cardRev: positive(project.cardRev, where) },
      fields,
      status: r.status as TechAdoption['status'],
      ...metaIn(r, where),
      ...blank(actorIn(r.actor, where).role),
    } as TechAdoption),
  ) as TechPackAdoption
}
function visitIn(v: unknown, i: number): TechPackVisit {
  const where = `第 ${i + 1} 条回访`
  const r = exact(v, ['id', 'adoptionId', 'outcome', 'actual', 'difference', 'defect', 'reproduce', 'at', 'eventTime', 'timeSource', 'actor', 'endpoint'], where)
  const f = guard(() => visitFields(r as Record<string, unknown>), where, '的结论、实际效果、差异或缺陷不合法')
  guard(() => assertShareable([[where, f.actual], [where, f.difference], [where, f.defect], [where, f.reproduce]]), where, '的回访内容含凭据或本机路径')
  return toPack(
    visitRow({ id: opId(r.id, where), adoptionId: matches(r.adoptionId, TECH_ADOPTION_ID, where), ...f, ...metaIn(r, where), ...blank(actorIn(r.actor, where).role) } as TechVisit),
  ) as TechPackVisit
}

/** 包里的一行落成本端的一行：请求编号、回执编号留空，经手人只留角色。 */
function toLocal<T extends { actor: PackActor }>(row: T, blank_: { requestId: string; code: string; actor: ActorRef }): T & WithMeta {
  return { ...row, ...blank_ }
}

/** 整包校验。任何一项不合格都抛出拒绝，调用方的事务回滚，整包不落。 */
function readPack(tx: Reader, pack: unknown): TechPack {
  const root = exact(pack, ['format', 'revisions', 'records', 'adoptions', 'visits'], '包')
  if (root.format !== 1) refuse('包', '的格式版本不是 1')
  for (const name of ['revisions', 'records', 'adoptions', 'visits'])
    if (!Array.isArray(root[name]) || root[name].length > MAX_ENTRIES) refuse('包', `的 ${name} 不是清单或条目过多`)
  const revisions = (root.revisions as unknown[]).map(revisionIn)
  const records = (root.records as unknown[]).map(recordIn)
  const adoptions = (root.adoptions as unknown[]).map(adoptionIn)
  const visits = (root.visits as unknown[]).map(visitIn)

  // 包内不能有同号不同内容的操作。
  for (const [kind, rows] of [['修订', revisions], ['记录', records], ['采用', adoptions], ['回访', visits]] as const) {
    const ids = new Map<string, string>()
    for (const row of rows) {
      const id = kind === '修订' ? (row as TechPackRevision).op : (row as { id: string }).id
      const body = stableStringify(row)
      const before = ids.get(id)
      if (before !== undefined && before !== body) refuse(`${kind} ${id}`, '在包里出现了两次且内容不同')
      ids.set(id, body)
    }
  }

  // 引用只认本包与本库里已有的操作。本机同号的题和项目与外端无关，这里一律不查。
  const known = new Map<string, TechRevision>()
  for (const r of tx.list<TechRevision>(BUCKETS.techRevisions)) known.set(r.op, r)
  for (const r of revisions) {
    const local = known.get(r.op)
    if (local && local.id !== r.id) refuse(`操作 ${r.op}`, '在本机属于另一张储备卡')
  }
  for (const r of revisions) known.set(r.op, toLocal(r, blank(r.actor.role)) as TechRevision)
  for (const r of revisions) {
    const walked = new Set<string>()
    let cur: TechRevision | undefined = toLocal(r, blank(r.actor.role)) as TechRevision
    while (cur && cur.parent !== null) {
      if (walked.has(cur.op)) refuse(`操作 ${r.op}`, '的上一版形成了环')
      walked.add(cur.op)
      const up = known.get(cur.parent)
      if (!up || up.id !== cur.id || up.rev !== cur.rev - 1) refuse(`操作 ${r.op}`, '的上一版在本包和本机里都找不到')
      cur = up
    }
    if (!cur || cur.rev !== 1) refuse(`操作 ${r.op}`, '的主线回不到第 1 版')
    walked.add(cur.op)
    // 收拢的只能是同卡主线之外的并存版本，不能是自己的上一版。
    for (const op of r.resolves) {
      const target = known.get(op)
      if (!target || target.id !== r.id || walked.has(op)) refuse(`操作 ${r.op}`, '收拢的操作编号指不到同卡的并存版本')
    }
  }
  const version = (cardId: string, cardRev: number, revOp: string, where: string) => {
    const v = known.get(revOp)
    if (!v || v.id !== cardId || v.rev !== cardRev) refuse(where, '针对的储备卡版本在本包和本机里都找不到')
  }
  for (const r of records) version(r.cardId, r.cardRev, r.revOp, `记录 ${r.id}`)
  for (const a of adoptions) version(a.cardId, a.cardRev, a.revOp, `采用 ${a.id}`)
  const cardOfAdoption = new Map<string, string>(tx.list<TechAdoption>(BUCKETS.techAdoptions).map(a => [a.id, a.cardId]))
  for (const a of adoptions) cardOfAdoption.set(a.id, a.cardId)
  for (const v of visits) if (!cardOfAdoption.has(v.adoptionId)) refuse(`回访 ${v.id}`, '对应的采用记录在本包和本机里都找不到')

  // 复核点名关闭的，只能是同一张储备卡上的暂停项：失败或未通过的验证记录，或反例回访。包里的和本机已有的都算。
  const issueOf = new Map<string, string>([
    ...tx.list<TechRecord>(BUCKETS.techRecords).filter(isIssue).map(r => [r.id, r.cardId] as const),
    ...records.filter(isIssue).map(r => [r.id, r.cardId] as const),
  ])
  for (const v of [...tx.list<TechVisit>(BUCKETS.techVisits), ...visits]) {
    if (v.outcome !== 'counterexample') continue
    const cardId = cardOfAdoption.get(v.adoptionId)
    if (cardId) issueOf.set(v.id, cardId)
  }
  for (const r of records)
    for (const op of r.resolves) if (issueOf.get(op) !== r.cardId) refuse(`记录 ${r.id}`, '点名关闭的不是同一张储备卡上的暂停项')

  // 本机已有同一操作编号时内容必须一致。采用的状态按回访重算，不参与比较。
  for (const r of records) same(tx.get<TechRecord>(BUCKETS.techRecords, key(r.id)) && toPack(recordRow(tx.get<TechRecord>(BUCKETS.techRecords, key(r.id))!)), r, `记录 ${r.id}`)
  for (const a of adoptions) {
    const local = tx.get<TechAdoption>(BUCKETS.techAdoptions, key(a.id))
    if (local) same(toPack(adoptionRow(local, 'pending')), toPack(adoptionRow(toLocal(a, blank(a.actor.role)) as TechAdoption, 'pending')), `采用 ${a.id}`)
  }
  for (const v of visits)
    same(tx.get<TechVisit>(BUCKETS.techVisits, key(v.adoptionId, v.id)) && toPack(visitRow(tx.get<TechVisit>(BUCKETS.techVisits, key(v.adoptionId, v.id))!)), v, `回访 ${v.id}`)
  return { format: 1, revisions, records, adoptions, visits }
}
function same(local: unknown, incoming: unknown, where: string): void {
  if (local && stableStringify(local) !== stableStringify(incoming)) refuse(where, '与本机同一编号的内容不一致')
}

/** 采用的状态按最近一次回访得出。两端合并后各自重算，不依赖回访到达的先后。 */
export function refreshStatus(tx: Tx, adoptionId: string, visits = tx.list<TechVisit>(BUCKETS.techVisits)): void {
  const a = tx.get<TechAdoption>(BUCKETS.techAdoptions, key(adoptionId))
  if (!a) return
  const latest = visits
    .filter(v => v.adoptionId === adoptionId)
    .sort((x, y) => cmp(x.at, y.at) || cmp(x.id, y.id))
    .at(-1)
  const status: TechAdoptionStatus = latest?.outcome ?? 'pending'
  if (a.status !== status) tx.put(BUCKETS.techAdoptions, key(adoptionId), { ...a, status })
}

const groupBy = <T>(rows: T[], by: (row: T) => string) => {
  const out = new Map<string, T[]>()
  for (const row of rows) out.set(by(row), [...(out.get(by(row)) ?? []), row])
  return out
}

/** 在调用方的事务里跑。按操作编号合并：已有的同一操作跳过，没有的落库并记下来自别的端。
 *  两端在同一版上各改各的，两份同号版本都留着，当前版只沿主线往前走。 */
export function techImport(tx: Tx, pack: unknown): TechImportReport {
  const clean = readPack(tx, pack)
  const report: TechImportReport = {
    format: 1,
    added: { revisions: 0, records: 0, adoptions: 0, visits: 0 },
    known: { revisions: 0, records: 0, adoptions: 0, visits: 0 },
    heads: [],
    pending: [],
  }
  const touched = new Set<string>()
  const adopted = new Set<string>()
  const land = (bucket: string, k: string, row: unknown, op: string, cardId: string) => {
    tx.put(bucket, k, row)
    tx.put(BUCKETS.exchange, 'remote:' + op, true)
    touched.add(cardId)
  }
  for (const r of clean.revisions) {
    const local = tx.get<TechRevision>(BUCKETS.techRevisions, key(r.id, r.op))
    if (local) {
      if (stableStringify(toPack(revisionRow(local))) !== stableStringify(r)) refuse(`操作 ${r.op}`, '与本机同一编号的内容不一致')
      report.known.revisions++
      continue
    }
    land(BUCKETS.techRevisions, key(r.id, r.op), toLocal(r, blank(r.actor.role)), r.op, r.id)
    report.added.revisions++
  }
  for (const r of clean.records) {
    const local = tx.get<TechRecord>(BUCKETS.techRecords, key(r.id))
    if (local) {
      if (stableStringify(toPack(recordRow(local))) !== stableStringify(r)) refuse(`记录 ${r.id}`, '与本机同一编号的内容不一致')
      report.known.records++
      continue
    }
    land(BUCKETS.techRecords, key(r.id), toLocal(r, blank(r.actor.role)), r.id, r.cardId)
    report.added.records++
  }
  for (const a of clean.adoptions) {
    const local = tx.get<TechAdoption>(BUCKETS.techAdoptions, key(a.id))
    if (local) {
      if (stableStringify(toPack(adoptionRow(local, 'pending'))) !== stableStringify(toPack(adoptionRow(toLocal(a, blank(a.actor.role)) as TechAdoption, 'pending'))))
        refuse(`采用 ${a.id}`, '与本机同一编号的内容不一致')
      report.known.adoptions++
    } else {
      land(BUCKETS.techAdoptions, key(a.id), toLocal(a, blank(a.actor.role)), a.op, a.cardId)
      report.added.adoptions++
    }
    adopted.add(a.id)
  }
  for (const v of clean.visits) {
    const local = tx.get<TechVisit>(BUCKETS.techVisits, key(v.adoptionId, v.id))
    if (local) {
      if (stableStringify(toPack(visitRow(local))) !== stableStringify(v)) refuse(`回访 ${v.id}`, '与本机同一编号的内容不一致')
      report.known.visits++
      continue
    }
    tx.put(BUCKETS.techVisits, key(v.adoptionId, v.id), toLocal(v, blank(v.actor.role)))
    tx.put(BUCKETS.exchange, 'remote:' + v.id, true)
    report.added.visits++
    adopted.add(v.adoptionId)
  }
  // 整表只读一次，按卡号和采用编号分好组再逐个认定，不在循环里扫表。
  const revisions = groupBy(tx.list<TechRevision>(BUCKETS.techRevisions), r => r.id)
  for (const id of [...touched].sort(cmp)) {
    const before = cardOf(tx, id)
    const after = settle(tx, id, revisions.get(id))
    if (!before || after.rev !== before.rev) report.heads.push({ id, from: before?.rev ?? 0, to: after.rev })
    if (after.pending.length) report.pending.push({ id, rev: after.rev, ops: [...after.pending] })
  }
  // 回访只改采用的状态，卡头不变；状态按合并后的全部回访重算。
  const visits = groupBy(tx.list<TechVisit>(BUCKETS.techVisits), v => v.adoptionId)
  for (const id of [...adopted].sort(cmp)) refreshStatus(tx, id, visits.get(id) ?? [])
  return report
}
