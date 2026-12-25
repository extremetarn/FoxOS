// 技术储备池的共用部分：字段校验、可共享文字的检查、版本主线与暂停状态。
// pool.ts 的工具与 pool-sync.ts 的交换都用这里；这里只认数据，不做工具级的判断。
import { ServiceError } from './errors.ts'
import { key } from './ids.ts'
import { needs } from './input.ts'
import { MAX, str } from './schema.ts'
import {
  BUCKETS,
  type Attachment,
  type Project,
  type RecordHead,
  type Revision,
  type TechAdoption,
  type TechAdoptionFields,
  type TechCard,
  type TechFields,
  type TechPaused,
  type TechRecord,
  type TechRecordKind,
  type TechRevision,
  type TechVisit,
  type TechVisitOutcome,
  type Tx,
} from './types.ts'

type Reader = Pick<Tx, 'get' | 'list'>

/** 按字符截短，不拆开代理对。 */
export const clip = (s: string, max: number): string => {
  const cps = [...s]
  return cps.length <= max ? s : cps.slice(0, Math.max(1, max - 1)).join('') + '…'
}

/** 类型字段里的毛病统一报成 fields.xxx，让调用方一眼看到该改哪一项。 */
function prefixed<T>(read: () => T): T {
  try {
    return read()
  } catch (err) {
    if (!(err instanceof ServiceError) || err.code !== 'NEEDS_INPUT' || !err.fields) throw err
    throw new ServiceError(err.code, err.message, { fields: err.fields.map(f => (f.startsWith('fields.') ? f : 'fields.' + f)), next: err.next, retryable: err.retryable, details: err.details })
  }
}
function choice<T extends string>(raw: Record<string, unknown>, name: string, label: string, values: readonly T[]): T {
  const v = raw[name]
  if (typeof v !== 'string' || !values.includes(v as T)) throw needs(['fields.' + name], `${label}（${name}）只能是：${values.join('、')}。`)
  return v as T
}

// ── 类型字段 ────────────────────────────────────────────────
export const TECH_LABEL = {
  title: '标题',
  problem: '要解决的问题',
  applies: '适用情景',
  excludes: '禁用情景',
  env: '环境要求',
  preconditions: '前置条件',
  principle: '实现原理',
  metrics: '性能指标',
  comparison: '横向对比',
  recheck: '重新评估条件',
} as const
export type TechField = keyof typeof TECH_LABEL

/** 十项都必填，没有结论的写「未测」和原因。修订时与上一版合并，没给的沿用。 */
export function techFields(raw: Record<string, unknown>, prev: TechFields | null): TechFields {
  return prefixed(() => {
    const src = { ...(prev ?? {}), ...raw }
    const out = {} as TechFields
    for (const name of Object.keys(TECH_LABEL) as TechField[]) out[name] = str(src, name, TECH_LABEL[name], true, name === 'title' ? MAX.title : MAX.text)!
    return out
  })
}

export interface RecordFields {
  kind: TechRecordKind
  scenario: string | null
  criterion: string | null
  verdict: 'pass' | 'fail' | null
  text: string
}
/** 实现记录不带判据；验证与失败记录都要写明情景、判据和判定，失败记录的判定只能是 fail。 */
export function recordFields(raw: Record<string, unknown>): RecordFields {
  return prefixed(() => recordFieldsOf(raw))
}
function recordFieldsOf(raw: Record<string, unknown>): RecordFields {
  const kind = choice(raw, 'kind', '记录类型', ['impl', 'verify', 'failure'] as const)
  const text = str(raw, 'text', '记录内容', true)!
  const scenario = str(raw, 'scenario', '验证情景')
  const criterion = str(raw, 'criterion', '判据')
  const verdict = raw.verdict === undefined || raw.verdict === null ? null : choice(raw, 'verdict', '判定', ['pass', 'fail'] as const)
  const fields = ['fields.scenario', 'fields.criterion', 'fields.verdict']
  if (kind === 'impl') {
    if (scenario || criterion || verdict) throw needs(fields, '实现记录（impl）不带 scenario、criterion、verdict。')
  } else if (!scenario || !criterion || !verdict) {
    throw needs(fields, '验证与失败记录要写明 scenario、criterion 和 verdict。')
  }
  if (kind === 'failure' && verdict !== 'fail') throw needs(['fields.verdict'], '失败记录（failure）的 verdict 只能是 fail。')
  return { kind, scenario, criterion, verdict, text }
}

export const ADOPTION_LABEL = {
  summary: '项目概略',
  scenario: '实际场景',
  env: '运行环境',
  scale: '使用规模',
  why: '采用理由',
  expected: '预期效果',
} as const

/** 采用记录的六项必填，都是可共享的改写。 */
export function adoptionFields(raw: Record<string, unknown>): TechAdoptionFields {
  return prefixed(() => {
    const out = {} as TechAdoptionFields
    for (const name of Object.keys(ADOPTION_LABEL) as (keyof TechAdoptionFields)[]) out[name] = str(raw, name, ADOPTION_LABEL[name], true)!
    return out
  })
}

export interface VisitFields {
  outcome: TechVisitOutcome
  actual: string
  difference: string | null
  defect: string | null
  reproduce: string | null
}
/** 反例要写明缺陷表现，部分达标要写明差异。 */
export function visitFields(raw: Record<string, unknown>): VisitFields {
  return prefixed(() => visitFieldsOf(raw))
}
function visitFieldsOf(raw: Record<string, unknown>): VisitFields {
  const outcome = choice(raw, 'outcome', '回访结论', ['confirmed', 'partial', 'counterexample', 'dropped'] as const)
  const actual = str(raw, 'actual', '实际效果', true)!
  const difference = str(raw, 'difference', '与预期的差异')
  const defect = str(raw, 'defect', '缺陷表现')
  const reproduce = str(raw, 'reproduce', '复现条件')
  if (outcome === 'counterexample' && !defect) throw needs(['fields.defect'], '反例要写明缺陷表现（defect）。')
  if (outcome === 'partial' && !difference) throw needs(['fields.difference'], '部分达标要写明与预期的差异（difference）。')
  return { outcome, actual, difference, defect, reproduce }
}

// ── 可共享文字 ──────────────────────────────────────────────
const visibleText = (s: string) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
const flat = (s: string) => visibleText(s).toLowerCase().replace(/\s+/gu, '')
const prose = (s: string) => flat(s).replace(/[。.]+$/u, '')
const clausesOf = (s: string) => s.split(/[。；;！!？?\n]+/u).map(prose).filter(c => c.length > 1)

/** 适用与禁用两段的边界。改了其中任何一段，针对旧边界的复核就不再算数。 */
export const boundaryOf = (f: TechFields) => key(prose(f.applies), prose(f.excludes))

/** 适用与禁用不能是同一句：同一句既说适用又说禁用，边界自相矛盾。 */
export function assertBoundary(f: TechFields): void {
  const no = new Set(clausesOf(f.excludes))
  if (clausesOf(f.applies).some(c => no.has(c)))
    throw needs(['fields.applies', 'fields.excludes'], '适用情景与禁用情景里有同一句，边界自相矛盾，请改写其中一处。')
}

/** 写入时顺带核对来源痕迹用的本机信息。只取能识别的痕迹，是否可共享仍由写入者判断。 */
export interface PrivateMarks {
  titles: string[]
  paths: string[]
  names: string[]
}

const restricted = (tx: Reader, id: string) => tx.get<{ restricted: boolean }>('projectMarks', id)?.restricted === true

/** 这个身份读不读得到某个项目：范围是全部项目，或者项目在它的范围里。
 *  标记受限只决定项目要不要对外共享，不改变谁读得到它；读得到的人就可能把名称抄进池里，所以受限不会让这项核对放松。 */
export const canSeeProject = (actor: { projectIds: string[] | '*' }, projectId: string) => actor.projectIds === '*' || actor.projectIds.includes(projectId)

/** 项目有没有被负责人标记为受限。 */
export const isRestricted = (tx: Reader, projectId: string) => restricted(tx, projectId)

/** 这个身份读得到的项目名称。写记录时用它查有没有带出项目名称。 */
export function visibleTitles(tx: Reader, actor: { projectIds: string[] | '*' }): string[] {
  return tx
    .list<Project>(BUCKETS.projects)
    .filter(p => canSeeProject(actor, p.id))
    .map(p => flat(p.title))
    .filter(t => t.length > 1)
}

/** 这个身份读得到的项目名称，以及这些项目里技术卡当前版登记的路径。入池和修订时用它查有没有抄进来。 */
export function visibleMarks(tx: Reader, actor: { projectIds: string[] | '*' }): PrivateMarks {
  const out: PrivateMarks = { titles: visibleTitles(tx, actor), paths: [], names: [] }
  const projects = new Set(tx.list<Project>(BUCKETS.projects).filter(p => canSeeProject(actor, p.id)).map(p => p.id))
  if (!projects.size) return out
  for (const head of tx.list<RecordHead>(BUCKETS.records)) {
    if (head.type !== 'card' || !projects.has(head.projectId)) continue
    const revision = tx.get<Revision>(BUCKETS.revisions, key(head.projectId, head.id, head.rev))
    const paths = revision && 'paths' in revision.fields ? revision.fields.paths : []
    out.paths.push(...paths.map(flat))
  }
  return out
}

/** 项目名称、某张项目技术卡登记的路径和它引用的附件名。卡不给时就只有项目名称。 */
export function projectMarks(tx: Reader, projectId: string, card?: { id: string; rev: number }): PrivateMarks {
  const out: PrivateMarks = { titles: [], paths: [], names: [] }
  const title = flat(tx.get<Project>(BUCKETS.projects, projectId)?.title ?? '')
  if (title.length > 1) out.titles.push(title)
  if (!card) return out
  const revision = tx.get<Revision>(BUCKETS.revisions, key(projectId, card.id, card.rev))
  if (!revision) return out
  out.paths.push(...(('paths' in revision.fields ? revision.fields.paths : []) as string[]).map(flat))
  const refs = new Set(revision.evidence.map(x => x.toLowerCase()))
  if (refs.size)
    for (const a of tx.list<Attachment>(BUCKETS.attachments)) {
      if (a.projectId !== projectId || !(refs.has(a.sha256) || refs.has(a.id.toLowerCase()))) continue
      const name = flat(a.name)
      if (/\.[a-z0-9]{1,16}$/i.test(name) || name.length >= (/^[a-z0-9]+$/i.test(name) ? 8 : 4)) out.names.push(name)
    }
  return out
}

const KIND_LABEL = { credential: '凭据痕迹', project: '项目名称', path: '文件路径', attachment: '附件名' } as const
const CREDENTIAL = /foxos_[\w-]{16,}/i
const LOCAL_PATH = /(?<![a-z])[a-z]:[\\/]|\\\\[^\\]+\\|(?<![\w./-])\/(?:users|home|var|etc|tmp)\//i

/** 池里只能写可共享的文字：不留凭据、本机路径，以及给出的项目名称、路径和附件名。 */
export function assertShareable(texts: [field: string, value: string | null][], marks: PrivateMarks = { titles: [], paths: [], names: [] }): void {
  for (const [field, value] of texts) {
    if (!value) continue
    const text = visibleText(value)
    const body = flat(value)
    const reject = (kind: keyof typeof KIND_LABEL): never => {
      throw new ServiceError('NEEDS_INPUT', `${field} 含${KIND_LABEL[kind]}，请改写为可共享的通用描述。`, {
        fields: [field],
        details: { kind },
        next: '去掉该项中的来源痕迹后，可使用原请求编号重发。',
      })
    }
    if (CREDENTIAL.test(body)) reject('credential')
    if (marks.titles.some(t => body.includes(t))) reject('project')
    if (LOCAL_PATH.test(text) || marks.paths.some(p => p.length > 1 && body.replaceAll('\\', '/').includes(p.replaceAll('\\', '/')))) reject('path')
    if (marks.names.some(n => body.includes(n))) reject('attachment')
  }
}

// ── 版本与主线 ──────────────────────────────────────────────
export const cardOf = (tx: Reader, id: string) => tx.get<TechCard>(BUCKETS.techCards, key(id))
export const revisionsOf = (tx: Reader, id: string) => tx.list<TechRevision>(BUCKETS.techRevisions).filter(r => r.id === id)
export const byOpOf = (revs: TechRevision[]) => new Map(revs.map(r => [r.op, r]))

/** 从某一版沿 parent 回到第 1 版的主线，按版次升序。parent 指不到时到此为止。 */
export function lineOf(revs: TechRevision[], head: string): TechRevision[] {
  const by = byOpOf(revs)
  const line: TechRevision[] = []
  const seen = new Set<string>()
  for (let cur = by.get(head); cur && !seen.has(cur.op); cur = cur.parent ? by.get(cur.parent) : undefined) {
    seen.add(cur.op)
    line.push(cur)
  }
  return line.reverse()
}

/** 这个操作是不是在交换时从别的端来的。 */
export const isRemote = (tx: Reader, op: string) => tx.get<unknown>(BUCKETS.exchange, 'remote:' + op) === true

const byVersion = (a: TechRevision, b: TechRevision) => a.rev - b.rev || a.at.localeCompare(b.at) || a.op.localeCompare(b.op)

/** 重新认定卡头。当前版只沿主线往前走：先走唯一的后继，再走点名收拢了当前版的那一版。
 *  被某一版的 resolves 点过名的版本已经收拢，不再算后继，所以整包导进空库也能走到收拢后的那一版。
 *  主线之外的版本要么已被主线上的某一版收拢，要么并存待裁决。 */
export function settle(tx: Tx, id: string, revs: TechRevision[] = revisionsOf(tx, id)): TechCard {
  const by = byOpOf(revs)
  const current = cardOf(tx, id)
  const start = (current && by.get(current.head)) || revs.find(r => r.rev === 1)
  if (!start) throw new ServiceError('NOT_FOUND', `储备卡 ${id} 没有任何版本。`)
  let head: TechRevision = start
  const absorbed = new Set(revs.flatMap(r => r.resolves))
  const seen = new Set<string>()
  while (!seen.has(head.op)) {
    seen.add(head.op)
    const children = revs.filter(r => r.parent === head.op && !absorbed.has(r.op))
    if (children.length === 1) {
      head = children[0]
      continue
    }
    if (children.length > 1) break
    const takers = revs.filter(r => r.op !== head.op && r.resolves.includes(head.op)).sort(byVersion)
    if (!takers.length) break
    head = takers[0]
  }
  const line = lineOf(revs, head.op)
  const first = line[0]
  const onLine = new Set(line.map(r => r.op))
  const pending = revs.filter(r => !onLine.has(r.op) && !absorbed.has(r.op)).sort(byVersion)
  const card: TechCard = {
    id,
    rev: head.rev,
    head: head.op,
    title: head.fields.title,
    createdAt: first?.at ?? head.at,
    createdBy: first?.actor ?? head.actor,
    updatedAt: line.reduce((latest, r) => (r.at > latest ? r.at : latest), first?.at ?? head.at),
    pending: pending.map(r => r.op),
  }
  tx.put(BUCKETS.techCards, key(id), card)
  return card
}

/** 按版次取一份版本。给了 op 就按 op；否则先取当前版，其次主线上的那一份，再次唯一的那一份。并存两份又不指明时不猜。 */
export function versionFor(revs: TechRevision[], head: string, rev: number, op: string | undefined, field: 'rev' | 'cardRev'): TechRevision {
  const by = byOpOf(revs)
  if (op) {
    const hit = by.get(op)
    if (!hit) throw new ServiceError('NOT_FOUND', `这张卡没有操作编号 ${op} 的版本。`, { fields: ['op'], next: '用 techRead 的 history 段列出各版的操作编号。' })
    if (hit.rev !== rev) throw needs(['op', field], `操作编号 ${op} 是第 ${hit.rev} 版，与给出的版次 ${rev} 不一致。`)
    return hit
  }
  const same = revs.filter(r => r.rev === rev)
  if (!same.length)
    throw new ServiceError('NOT_FOUND', `这张卡没有第 ${rev} 版，当前是第 ${by.get(head)?.rev} 版。`, {
      fields: [field],
      next: '用 techSearch 或 techRead 核对版次。',
    })
  const onLine = new Set(lineOf(revs, head).map(r => r.op))
  const pick = same.find(r => r.op === head) ?? same.find(r => onLine.has(r.op)) ?? (same.length === 1 ? same[0] : undefined)
  if (!pick)
    throw new ServiceError('NEEDS_INPUT', `第 ${rev} 版有两份并存的版本，请带 op 指明是哪一份。`, {
      fields: ['op'],
      details: { versions: same.map(r => ({ op: r.op, at: r.at, actor: r.actor.name })) },
      next: '用 techRead 的 history 段核对后重发，可以沿用同一个请求编号。',
    })
  return pick
}

// ── 暂停与恢复 ──────────────────────────────────────────────
/** 会让卡暂停的记录：失败记录，和未通过的验证记录。反例回访另算。 */
export const isIssue = (r: Pick<TechRecord, 'kind' | 'verdict'>) => r.kind === 'failure' || (r.kind === 'verify' && r.verdict === 'fail')

/** 计算暂停状态要读的三张表。检索时整池只读一次，逐卡复用。 */
export interface PoolIndex {
  records: TechRecord[]
  adoptions: TechAdoption[]
  visits: TechVisit[]
}
export const poolIndex = (tx: Reader): PoolIndex => ({
  records: tx.list<TechRecord>(BUCKETS.techRecords),
  adoptions: tx.list<TechAdoption>(BUCKETS.techAdoptions),
  visits: tx.list<TechVisit>(BUCKETS.techVisits),
})

/** 某一版上的暂停状态。暂停项是失败记录、未通过的验证记录和反例回访，只看主线到这一版为止的部分。
 *  关闭暂停项只有一种办法：在这一版之后（含本版）的主线上，针对与这一版相同的适用与禁用边界，
 *  追加一条通过的验证记录，并在 resolves 里点名它。所以改标题、改正文、追加修订都不会让卡恢复推荐。 */
export function pauseOf(source: Reader | PoolIndex, revs: TechRevision[], at: TechRevision): TechPaused {
  const { records, adoptions, visits } = 'records' in source ? source : poolIndex(source)
  const onLine = new Set(lineOf(revs, at.op).map(r => r.op))
  const by = byOpOf(revs)
  const fence = boundaryOf(at.fields)
  const issues: TechPaused['open'] = []
  const closes: TechRecord[] = []
  for (const r of records) {
    if (r.cardId !== at.id || !onLine.has(r.revOp)) continue
    if (isIssue(r)) issues.push({ id: r.id, kind: r.kind, rev: r.cardRev, scenario: r.scenario ? clip(r.scenario, 120) : null, at: r.at })
    else if (r.kind === 'verify' && r.verdict === 'pass' && r.resolves.length) closes.push(r)
  }
  for (const a of adoptions) {
    if (a.cardId !== at.id || !onLine.has(a.revOp)) continue
    for (const v of visits)
      if (v.adoptionId === a.id && v.outcome === 'counterexample')
        issues.push({ id: v.id, kind: 'visit', rev: a.cardRev, scenario: clip(v.defect ?? v.actual, 120), at: v.at })
  }
  const open = issues.filter(
    i => !closes.some(c => c.resolves.includes(i.id) && c.cardRev >= i.rev && by.get(c.revOp) && boundaryOf(by.get(c.revOp)!.fields) === fence),
  )
  return { paused: open.length > 0, open }
}
