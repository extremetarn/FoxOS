// 思维实验室：跨项目的题与轮次。
// 负责人出题或从普通技术卡提炼。轮次由助手或负责人写。实验室视图不携带项目正文。
import { maturityOf, sameConditions, sourceOf, visibleSource } from './proposal.ts'
import { ServiceError } from './errors.ts'
import { actorRef, attachmentId, isObject, key, nextCounter, pad } from './ids.ts'
import { decodeAttachment, eventTimeOf, given, needs, optString, requireString } from './input.ts'
import { LEVELS, MAX, rejectUnknown, str, strList } from './schema.ts'
import {
  BUCKETS,
  LAB_SCOPE,
  type Actor,
  type AttachInput,
  type AttachOutput,
  type CallContext,
  type LabAttachment,
  type LabEvidenceRef,
  type LabReadInput,
  type LabReadOutput,
  type LabProposalInput,
  type LabSource,
  type LabRef,
  type LabRefInput,
  type LabRefView,
  type LabRound,
  type LabRoundFields,
  type LabRoundRevision,
  type LabRoundSummary,
  type LabRoundView,
  type LabSubject,
  type LabSubjectFields,
  type LabSubjectRevision,
  type LabSubjectView,
  type LabTier,
  type LabWriteInput,
  type LabWriteOutput,
  type Level,
  type Tx,
} from './types.ts'

const ref = actorRef
const ATTACHMENT_ID = /^a-[0-9a-f]{16}$/
const SHA256 = /^[0-9a-f]{64}$/
const RANK: Record<Level, number> = { 普通: 0, 内部: 1, 受限: 2 }
const digits = (id: string) => Number(id.slice(2))
const OWNER_NEXT = '请负责人在工作台出题或修改。助手可用 labPropose 从项目技术卡提炼新情景。'

// ── 查找 ────────────────────────────────────────────────────
const subjectOf = (tx: Tx, id: string) => tx.get<LabSubject>(BUCKETS.labSubjects, key(id))
const subjectRevisionOf = (tx: Tx, id: string, rev: number) => tx.get<LabSubjectRevision>(BUCKETS.labSubjectRevisions, key(id, rev))
const roundOf = (tx: Tx, id: string, round: number) => tx.get<LabRound>(BUCKETS.labRounds, key(id, round))
const roundRevisionOf = (tx: Tx, id: string, round: number, rev: number) =>
  tx.get<LabRoundRevision>(BUCKETS.labRoundRevisions, key(id, round, rev))
const subjectFieldsOf = (tx: Tx, s: LabSubject) => subjectRevisionOf(tx, s.id, s.rev)?.fields ?? null
// 不重写历史轮次或来源版本。对旧库也按作答当时的情景与目标判定，单次查题每版只读取一次。
function conditionsFor(tx: Tx, s: LabSubject, rev: number) {
  const statement = subjectRevisionOf(tx, s.id, rev)
  if (!statement) throw new ServiceError('NOT_FOUND', `题 ${s.id} 的题面没有第 ${rev} 版，当前是第 ${s.rev} 版。`, { next: '用 labRead 读这道题，核对版本号。' })
  const cache = new Map<number, boolean>([[rev, true]])
  function matches(version: number) {
    if (version > rev) return false
    const cached = cache.get(version)
    if (cached !== undefined) return cached
    const old = subjectRevisionOf(tx, s.id, version)
    const result = !!old && sameConditions(statement!.fields, old.fields)
    cache.set(version, result)
    return result
  }
  const source = s.source && matches(s.source.subjectRev) ? s.source : undefined
  return { statement, source, matches }
}
const attachmentOf = (tx: Tx, e: LabEvidenceRef) => tx.get<LabAttachment>(BUCKETS.labAttachments, key(e.by, e.sha256))

/** 范围受限的宿主只能读普通级别的题。 */
const canRead = (actor: Actor, level: Level) => actor.role === 'owner' || actor.projectIds === '*' || level === '普通'

/** 取一道读得到的题。 */
function readable(tx: Tx, actor: Actor, id: string): LabSubject {
  const s = subjectOf(tx, id)
  if (!s) throw new ServiceError('NOT_FOUND', `没有题 ${id}。`, { next: '用 labRead 不带 id 列出读得到的题，核对题号。' })
  if (!canRead(actor, s.level)) {
    throw new ServiceError('FORBIDDEN', `当前身份没有题 ${id} 的权限。`, { next: '请负责人在工作台调整这道题的级别，或调整这个宿主的可写范围。' })
  }
  return s
}

/** 已经用在级别不高于 maxRank 的题的某一轮上的证据记录，按「上传者加内容摘要」认。
 *  同一份字节，别人只用在高等级题上的那条记录不跟着曝光。 */
function exposedEvidence(tx: Tx, maxRank: number): Set<string> {
  const out = new Set<string>()
  for (const r of tx.list<LabRoundRevision>(BUCKETS.labRoundRevisions)) {
    if (RANK[subjectOf(tx, r.id)?.level ?? '受限'] > maxRank) continue
    for (const e of r.evidence) out.add(key(e.by, e.sha256))
  }
  return out
}

/** 解析并授权一轮引用的证据。每个上传者对同一内容各有一条记录，名称和备注互不可见。
 *  自己登记的可以直接引用；别人登记的，只有这条记录已经用在级别不高于这道题的某一轮上才可以引用。 */
function resolveEvidence(tx: Tx, actor: Actor, s: LabSubject, refs: string[]): LabEvidenceRef[] {
  const records = tx.list<LabAttachment>(BUCKETS.labAttachments)
  let exposed: Set<string> | undefined
  const missing: string[] = []
  const out = refs.map(refId => {
    const id = refId.trim().toLowerCase()
    const hits = records.filter(a => (SHA256.test(id) ? a.sha256 === id : ATTACHMENT_ID.test(id) && a.id.toLowerCase() === id))
    if (!hits.length) {
      missing.push(refId)
      return null
    }
    const own = hits.find(a => a.actor.id === actor.id)
    if (own) return { sha256: own.sha256, by: actor.id }
    const visible = (exposed ??= exposedEvidence(tx, RANK[s.level]))
    const shared = hits.filter(a => visible.has(key(a.actor.id, a.sha256))).sort((a, b) => a.at.localeCompare(b.at))[0]
    if (!shared) {
      throw new ServiceError('FORBIDDEN', `证据 ${refId} 不是当前身份登记的，也没有用在级别不高于这道题的轮次上，不能引用。`, {
        fields: ['evidence'],
        next: '自己登记一份后再引用，或去掉这条引用，可以沿用同一个请求编号重发。',
      })
    }
    return { sha256: shared.sha256, by: shared.actor.id }
  })
  if (missing.length) {
    throw new ServiceError('MISSING_EVIDENCE', `证据 ${missing.join('、')} 没有在实验室里登记，这一版没有写入。`, {
      fields: ['evidence'],
      details: { missing },
      next: '先用 attach 带 lab:true 登记这些证据，再把附件编号放进 evidence，用新的请求编号重发。',
    })
  }
  return out as LabEvidenceRef[]
}

// ── 入参取值 ────────────────────────────────────────────────
function positive(value: unknown, name: string, label: string): number {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1) throw needs([name], `${label}（${name}）必须是不小于 1 的整数。`)
  return n
}
function levelOf(value: unknown): Level | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !LEVELS.includes(value as Level)) throw needs(['level'], `level 只能是：${LEVELS.join('、')}。`)
  return value as Level
}
function listOf(src: Record<string, unknown>, name: string, label: string): unknown[] | null {
  const v = src[name]
  if (v === undefined || v === null) return null
  if (!Array.isArray(v)) throw needs([name], `${label}（${name}）必须是数组。`)
  if (v.length > MAX.list) throw needs([name], `${label}（${name}）超过 ${MAX.list} 项。`)
  return v
}
function itemOf(v: unknown, name: string, label: string, i: number): Record<string, unknown> {
  if (!isObject(v)) throw needs([name], `${label}（${name}）第 ${i + 1} 项不是对象。`)
  return v
}

function subjectFields(raw: Record<string, unknown>, prev: LabSubjectFields | null): LabSubjectFields {
  const src = { ...(prev ?? {}), ...raw }
  return { title: str(src, 'title', '标题', true, MAX.title)!, scenario: str(src, 'scenario', '情景', true)!, goal: str(src, 'goal', '目标', true)! }
}

function baselinesOf(src: Record<string, unknown>): LabRoundFields['baselines'] {
  const v = listOf(src, 'baselines', '主流方案')
  if (!v) return []
  return v.map((b, i) => {
    const o = itemOf(b, 'baselines', '主流方案', i)
    return { name: str(o, 'name', '方案名称', true, MAX.title)!, summary: str(o, 'summary', '方案要点', true)!, source: str(o, 'source', '出处'), complexity: str(o, 'complexity', '复杂度') }
  })
}
function metricsOf(src: Record<string, unknown>): LabRoundFields['metrics'] {
  const v = listOf(src, 'metrics', '指标对比')
  if (!v) return []
  return v.map((m, i) => {
    const o = itemOf(m, 'metrics', '指标对比', i)
    return { name: str(o, 'name', '指标名称', true, MAX.title)!, mainstream: str(o, 'mainstream', '主流方案的取值'), ours: str(o, 'ours', '我们的取值'), note: str(o, 'note', '说明') }
  })
}
function literatureOf(src: Record<string, unknown>): LabRoundFields['literature'] {
  const v = listOf(src, 'literature', '文献依据')
  if (!v) return []
  return v.map((l, i) => {
    const o = itemOf(l, 'literature', '文献依据', i)
    return { citation: str(o, 'citation', '文献出处', true)!, claim: str(o, 'claim', '支持的论点', true)! }
  })
}
function measurementOf(src: Record<string, unknown>): LabRoundFields['measurement'] {
  const v = src.measurement
  if (v === undefined || v === null) return null
  const o = itemOf(v, 'measurement', '实测依据', 0)
  if (o.steps !== undefined && !Array.isArray(o.steps)) throw needs(['measurement'], '复现步骤（measurement.steps）必须是文字数组。')
  const steps = strList(o, 'steps', '复现步骤')
  if (!steps.length) throw needs(['measurement'], '实测要写复现步骤（measurement.steps），至少一步。')
  return { env: str(o, 'env', '实测环境', true)!, steps, data: str(o, 'data', '实测数据', true)!, result: str(o, 'result', '实测结果', true)! }
}

/** 与上一版合并：没给的键沿用，数组整体替换。 */
function roundFields(raw: Record<string, unknown>, prev: LabRoundFields | null): LabRoundFields {
  const src = { ...(prev ?? {}), ...raw }
  const verdict = src.verdict ?? null
  if (verdict !== null && verdict !== 'pass' && verdict !== 'fail') throw needs(['verdict'], '判定只能为 pass 或 fail。')
  return {
    scenario: str(src, 'scenario', '本轮验证情景'),
    criterion: str(src, 'criterion', '实测判据'),
    excludes: str(src, 'excludes', '禁用情景'),
    verdict,
    title: str(src, 'title', '这一轮的标题', false, MAX.title),
    limits: str(src, 'limits', '限制与前提'),
    proposal: str(src, 'proposal', '我们的方案', true)!,
    complexity: str(src, 'complexity', '复杂度', true)!,
    baselines: baselinesOf(src),
    metrics: metricsOf(src),
    counterexamples: str(src, 'counterexamples', '反例与失败情形'),
    conclusion: str(src, 'conclusion', '结论', true)!,
    applies: str(src, 'applies', '适用范围'),
    gaps: str(src, 'gaps', '缺口'),
    reasoning: str(src, 'reasoning', '推演依据'),
    literature: literatureOf(src),
    measurement: measurementOf(src),
  }
}

/** 档位由内容算出：实测高于文献，文献高于推演。evidence 只看有没有。 */
export function tierOf(fields: LabRoundFields, evidence: readonly unknown[]): LabTier {
  if (fields.baselines.length && fields.metrics.some(m => m.mainstream && m.ours) && fields.measurement && evidence.length) return '实测'
  if (fields.literature.length && fields.baselines.every(b => b.source)) return '文献'
  return '推演'
}

const sha256s = (r: LabRoundRevision) => r.evidence.map(e => e.sha256)
const viewOf = (r: LabRoundRevision): LabRoundView => ({
  id: r.id,
  round: r.round,
  rev: r.rev,
  prevRev: r.prevRev,
  subjectRev: r.subjectRev,
  at: r.at,
  eventTime: r.eventTime,
  actor: r.actor,
  reason: r.reason,
  tier: tierOf(r.fields, r.evidence),
  requestId: r.requestId,
  code: r.code,
  fields: r.fields,
  evidence: sha256s(r),
})
const attachmentsFor = (tx: Tx, revisions: LabRoundRevision[]): LabAttachment[] => {
  const seen = new Set<string>()
  return revisions.flatMap(r => r.evidence).flatMap((e) => {
    const record = attachmentOf(tx, e)
    if (!record || seen.has(key(e.by, e.sha256))) return []
    seen.add(key(e.by, e.sha256))
    return [record]
  })
}

// ── labRead ─────────────────────────────────────────────────
// 精确读取一律按键取；只有列目录和 history 才扫集合。
export function labRead(tx: Tx, actor: Actor, input: LabReadInput): LabReadOutput {
  // 列题目：只列读得到的题，每一轮只给摘要。
  if (!given(input.id)) {
    const subjects = tx.list<LabSubject>(BUCKETS.labSubjects).filter(s => canRead(actor, s.level))
    const visible = new Set(subjects.map(s => s.id))
    const roundsOf = new Map<string, LabRoundSummary[]>()
    for (const h of tx.list<LabRound>(BUCKETS.labRounds)) {
      const r = visible.has(h.id) && roundRevisionOf(tx, h.id, h.round, h.rev)
      if (!r) continue
      roundsOf.set(h.id, [...(roundsOf.get(h.id) ?? []), { round: r.round, rev: r.rev, tier: tierOf(r.fields, r.evidence), at: r.at, actor: r.actor }])
    }
    const limit = Math.min(Math.max(Number(input.limit) || 200, 1), 1000)
    const q = optString(input.q, 'q', 200)?.toLowerCase()
    const items = subjects
      .sort((a, b) => digits(a.id) - digits(b.id))
      .flatMap(s => {
        const f = subjectFieldsOf(tx, s)
        if (!f) return []
        if (q && ![s.id, f.title, f.scenario, f.goal].some(t => t.toLowerCase().includes(q))) return []
        return [{ id: s.id, ...f, level: s.level, rev: s.rev, rounds: (roundsOf.get(s.id) ?? []).sort((a, b) => a.round - b.round) }]
      })
    return { endpoint: 'workbench', items: items.slice(0, limit), total: items.length, evidence: [] }
  }

  const s = readable(tx, actor, requireString(input.id, 'id', '题号'))
  // 提题请求号可含项目内部编号，只有提交者需要用它回查。
  const requestFor = (r: LabSubjectRevision) => s.source && r.rev === 1 && r.actor.id !== actor.id ? '' : r.requestId
  const subjectView = ({ statement: r, source }: ReturnType<typeof conditionsFor>): LabSubjectView => {
    return {
      id: s.id,
      key: s.key,
      fromProject: !!s.source,
      source: visibleSource(tx, actor, source),
      rev: r.rev,
      level: s.level,
      levelBy: s.levelBy,
      levelAt: s.levelAt,
      createdAt: s.createdAt,
      createdBy: s.createdBy,
      updatedAt: s.updatedAt,
      lastRound: s.lastRound,
      at: r.at,
      eventTime: r.eventTime,
      actor: r.actor,
      reason: r.reason,
      requestId: requestFor(r),
      code: r.code,
      ...r.fields,
    }
  }

  // 读一道题：题面默认当前版，每一轮给最新版。
  if (!given(input.round)) {
    const rev = given(input.rev) ? positive(input.rev, 'rev', '版本') : s.rev
    const conditions = conditionsFor(tx, s, rev)
    const latest = tx
      .list<LabRound>(BUCKETS.labRounds)
      .filter(h => h.id === s.id)
      .sort((a, b) => a.round - b.round)
      .flatMap(h => {
        const r = roundRevisionOf(tx, s.id, h.round, h.rev)
        return r ? [r] : []
      })
    const out: LabReadOutput = {
      endpoint: 'workbench',
      items: [],
      total: 0,
      subject: subjectView(conditions),
      rounds: latest.map(viewOf),
      evidence: attachmentsFor(tx, latest),
    }
    out.maturity = maturityOf(conditions.source, conditions.matches, conditions.statement.fields, out.rounds!)
    if (rev !== s.rev) out.current = { rev: s.rev }
    // 题面各版都带正文：题面改过之后，旧轮次仍能按它作答时的原题回看。
    if (input.history) {
      out.history = tx
        .list<LabSubjectRevision>(BUCKETS.labSubjectRevisions)
        .filter(r => r.id === s.id)
        .sort((a, b) => a.rev - b.rev)
        .map(r => ({ rev: r.rev, at: r.at, eventTime: r.eventTime, actor: r.actor, reason: r.reason, requestId: requestFor(r), code: r.code, fields: r.fields }))
    }
    return out
  }

  // 读某一轮：默认最新版。
  const round = positive(input.round, 'round', '轮次')
  const head = roundOf(tx, s.id, round)
  if (!head) throw new ServiceError('NOT_FOUND', `题 ${s.id} 目前到第 ${s.lastRound} 轮，没有第 ${round} 轮。`, { next: '用 labRead 读这道题，核对轮次。' })
  const rev = given(input.rev) ? positive(input.rev, 'rev', '版本') : head.rev
  const r = roundRevisionOf(tx, s.id, round, rev)
  if (!r) throw new ServiceError('NOT_FOUND', `题 ${s.id} 第 ${round} 轮没有第 ${rev} 版，当前是第 ${head.rev} 版。`, { next: '用 labRead 读这一轮，核对版本号。' })
  const out: LabReadOutput = {
    endpoint: 'workbench',
    items: [],
    total: 0,
    subject: subjectView(conditionsFor(tx, s, s.rev)),
    round: viewOf(r),
    current: { rev: head.rev },
    evidence: attachmentsFor(tx, [r]),
  }
  if (input.history) {
    out.history = tx
      .list<LabRoundRevision>(BUCKETS.labRoundRevisions)
      .filter(x => x.id === s.id && x.round === round)
      .sort((a, b) => a.rev - b.rev)
      .map(x => ({ rev: x.rev, at: x.at, eventTime: x.eventTime, actor: x.actor, reason: x.reason, tier: tierOf(x.fields, x.evidence), requestId: x.requestId, code: x.code }))
  }
  return out
}

// ── labWrite ────────────────────────────────────────────────
export function labWrite(tx: Tx, actor: Actor, input: LabWriteInput, ctx: CallContext): LabWriteOutput {
  return writeLab(tx, actor, input, ctx)
}

export function labPropose(tx: Tx, actor: Actor, input: LabProposalInput, ctx: CallContext): LabWriteOutput {
  const source = sourceOf(tx, actor, input)
  return writeLab(tx, actor, {
    requestId: input.requestId, type: 'subject', fields: input.fields, eventTime: input.eventTime,
  }, ctx, source)
}

function writeLab(tx: Tx, actor: Actor, input: LabWriteInput, ctx: CallContext, source?: LabSource): LabWriteOutput {
  const type = input.type
  if (type !== 'subject' && type !== 'round') throw needs(['type'], 'labWrite 的 type 只能是：subject、round。')
  if (!isObject(input.fields)) throw needs(['fields'], '缺少类型字段（fields）。')
  rejectUnknown(type === 'subject' ? 'labSubject' : 'labRound', input.fields)
  if (given(input.key) && (type !== 'subject' || given(input.id))) throw needs(['key'], 'key 只在新建题时使用。')
  const level = levelOf(input.level)
  if (level !== undefined && type !== 'subject') throw needs(['level'], '轮次跟随题的级别，去掉 level。')
  if (input.evidence !== undefined && input.evidence !== null && (!Array.isArray(input.evidence) || type !== 'round'))
    throw needs(['evidence'], type === 'round' ? 'evidence 必须是文字数组。' : '证据挂在轮次上，题面不收证据。')
  const at = ctx.now()
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, at)
  const done = (extra: Omit<LabWriteOutput, 'ok' | 'endpoint' | 'onlyLocal' | 'requestId' | 'code' | 'at' | 'projectId' | 'type' | 'replayed'>): LabWriteOutput => ({
    ok: true,
    endpoint: 'workbench',
    onlyLocal: true,
    requestId: input.requestId,
    code: ctx.code,
    at,
    projectId: null,
    type,
    ...extra,
  })

  // ── 题面：只有负责人能直接出题和修改 ──
  if (type === 'subject') {
    if (actor.role !== 'owner' && !source) throw new ServiceError('NEEDS_OWNER', '直接出题和修改题面需要负责人决定。', { next: OWNER_NEXT })
    if (given(input.round)) throw needs(['round'], '题面没有轮次，去掉 round。')

    // 不给 id 是出题；给了稳定标识且已有同标识的题时复用，不重复出题。
    if (!given(input.id)) {
      const businessKey = given(input.key) ? requireString(input.key, 'key', '稳定业务标识', MAX.key) : null
      const sourceKey = source && key(source.projectId, source.cardId)
      const sourceId = sourceKey && tx.get<string>(BUCKETS.labSources, sourceKey)
      const existing = sourceId ? readable(tx, actor, sourceId) : businessKey && tx.list<LabSubject>(BUCKETS.labSubjects).find(x => x.key === businessKey)
      const fields = subjectFields(input.fields, null)
      if (existing) {
        let hint: string | undefined
        if (source) {
          const { statement, source: linked } = conditionsFor(tx, existing, existing.rev)
          const current = statement.fields
          const refresh = !linked || linked.cardRev !== source.cardRev
          const different = current.title !== fields.title || current.scenario !== fields.scenario || current.goal !== fields.goal
          if (refresh && different) throw needs(['fields'], '关联已有题面或技术卡已修订，请核对现有题目和方法一致后，以现题面重新提炼。')
          if (different) hint = '已复用原题号，未覆盖已有题面。请用 labRead 核对，题面修订由负责人操作。'
          const subjectRev = refresh ? existing.rev : linked.subjectRev
          tx.put(BUCKETS.labSubjects, key(existing.id), { ...existing, source: { ...source, subjectRev }, updatedAt: at })
        }
        return done({ id: existing.id, round: null, rev: existing.rev, prevRev: null, created: false, ...(hint ? {hint} : {}), location: { id: existing.id, round: null, rev: existing.rev } })
      }
      const id = 'S-' + pad(nextCounter(tx, '_', 'lab'))
      if (sourceKey) tx.put(BUCKETS.labSources, sourceKey, id)
      const nextLevel = level ?? '普通'
      tx.put(BUCKETS.labSubjectRevisions, key(id, 1), {
        id,
        rev: 1,
        prevRev: null,
        at,
        eventTime,
        timeSource,
        actor: ref(actor),
        reason: null,
        level: nextLevel,
        endpoint: 'workbench',
        requestId: input.requestId,
        code: ctx.code,
        fields,
      } satisfies LabSubjectRevision)
      tx.put(BUCKETS.labSubjects, key(id), {
        id,
        ...(source ? { source } : {}),
        key: businessKey,
        rev: 1,
        level: nextLevel,
        levelBy: level === undefined ? null : ref(actor),
        levelAt: level === undefined ? null : at,
        createdAt: at,
        createdBy: ref(actor),
        updatedAt: at,
        lastRound: 0,
      } satisfies LabSubject)
      return done({ id, round: null, rev: 1, prevRev: null, created: true, location: { id, round: null, rev: 1 } })
    }

    // 给了 id 是在原题面上追加一版，旧版保留，旧轮次记下的 subjectRev 仍指得到它。
    // 不给 level 就沿用原级别，改题面不会顺带改动谁能读到它。
    const s = readable(tx, actor, requireString(input.id, 'id', '题号'))
    const nextLevel = level ?? s.level
    const base = positive(input.baseRev, 'baseRev', '题面版本')
    const reason = requireString(input.reason, 'reason', '变更理由', 2000)
    const fields = subjectFields(input.fields, subjectFieldsOf(tx, s))
    if (base !== s.rev) {
      throw new ServiceError('STALE_BASE', `题 ${s.id} 的题面当前是第 ${s.rev} 版，与给出的 baseRev（${base}）不一致，没有写入。`, {
        fields: ['baseRev'],
        details: { id: s.id, currentRev: s.rev },
        next: '回读当前题面，基于它修改，并换一个新的请求编号。',
      })
    }
    const rev = s.rev + 1
    const relabel = nextLevel !== s.level
    tx.put(BUCKETS.labSubjectRevisions, key(s.id, rev), {
      id: s.id,
      rev,
      prevRev: s.rev,
      at,
      eventTime,
      timeSource,
      actor: ref(actor),
      reason,
      level: nextLevel,
      endpoint: 'workbench',
      requestId: input.requestId,
      code: ctx.code,
      fields,
    } satisfies LabSubjectRevision)
    tx.put(BUCKETS.labSubjects, key(s.id), { ...s, rev, level: nextLevel, levelBy: relabel ? ref(actor) : s.levelBy, levelAt: relabel ? at : s.levelAt, updatedAt: at } satisfies LabSubject)
    return done({ id: s.id, round: null, rev, prevRev: s.rev, created: false, location: { id: s.id, round: null, rev } })
  }

  // ── 轮次：不给 round 是新开一轮，给了是给这一轮追加一版 ──
  const s = readable(tx, actor, requireString(input.id, 'id', '题号'))
  const revise = given(input.round)
  if (!revise && given(input.baseRev)) throw needs(['round'], '修订某一轮要给出 round；新开一轮去掉 baseRev。')
  if (!revise && given(input.reason)) throw needs(['reason'], '新开一轮不带 reason；修订某一轮才要写变更理由。')
  const head = revise ? roundOf(tx, s.id, positive(input.round, 'round', '轮次')) : undefined
  if (revise && !head) throw new ServiceError('NOT_FOUND', `题 ${s.id} 目前到第 ${s.lastRound} 轮，没有第 ${input.round} 轮。`, { next: '用 labRead 读这道题，核对轮次。' })
  const prev = head ? roundRevisionOf(tx, s.id, head.round, head.rev) : undefined
  const base = head ? positive(input.baseRev, 'baseRev', '这一轮的版本') : 0
  const reason = head ? requireString(input.reason, 'reason', '变更理由', 2000) : null
  const fields = roundFields(input.fields, prev?.fields ?? null)
  // 修订时不给 evidence 表示沿用上一版已授权的引用，给了就整体替换并逐条授权。
  const evidence =
    input.evidence === undefined || input.evidence === null
      ? (prev?.evidence ?? [])
      : resolveEvidence(tx, actor, s, [...new Set(input.evidence.map(e => requireString(e, 'evidence', '证据编号')))])
  const tier = tierOf(fields, evidence)
  if (tier !== '实测' && !fields.gaps) {
    throw needs(['gaps'], `这一轮的档位是${tier}，还没有做到实测，请在 gaps 里写明缺的是什么。`, '补齐 gaps 后重发，可以沿用同一个请求编号。')
  }
  // 入参形状和内容的毛病都排除之后才比对基准，让能沿用原请求编号修正的问题先暴露出来。
  if (head && base !== head.rev) {
    throw new ServiceError('STALE_BASE', `题 ${s.id} 第 ${head.round} 轮的当前版本是第 ${head.rev} 版，与给出的 baseRev（${base}）不一致，没有写入。`, {
      fields: ['baseRev'],
      details: { id: s.id, round: head.round, currentRev: head.rev },
      next: '回读这一轮的当前版本，基于它修改，并换一个新的请求编号。如有分歧，请先确认修订内容。',
    })
  }
  const round = head?.round ?? s.lastRound + 1
  const rev = (head?.rev ?? 0) + 1
  tx.put(BUCKETS.labRoundRevisions, key(s.id, round, rev), {
    id: s.id,
    round,
    rev,
    prevRev: head?.rev ?? null,
    at,
    eventTime,
    timeSource,
    actor: ref(actor),
    reason,
    // 修订旧轮仍指向它作答时的题面版本；题面改过之后要按新题做，就新开一轮。
    subjectRev: prev?.subjectRev ?? s.rev,
    endpoint: 'workbench',
    requestId: input.requestId,
    code: ctx.code,
    fields,
    evidence,
  } satisfies LabRoundRevision)
  tx.put(BUCKETS.labRounds, key(s.id, round), { id: s.id, round, rev } satisfies LabRound)
  tx.put(BUCKETS.labSubjects, key(s.id), { ...s, updatedAt: at, lastRound: Math.max(s.lastRound, round) } satisfies LabSubject)
  return done({ id: s.id, round, rev, prevRev: head?.rev ?? null, created: !head, tier, location: { id: s.id, round, rev } })
}

// ── 实验室证据 ──────────────────────────────────────────────
export function attachLab(tx: Tx, actor: Actor, input: AttachInput, ctx: CallContext): AttachOutput {
  if (given(input.projectId)) throw needs(['projectId'], '证据登记到实验室时不带 projectId。')
  const name = requireString(input.name, 'name', '证据名称', 255)
  const { bytes, digest } = decodeAttachment(input)
  const at = ctx.now()
  const { eventTime } = eventTimeOf(input.eventTime, at)
  const base = { ok: true as const, endpoint: 'workbench' as const, onlyLocal: true as const, requestId: input.requestId, code: ctx.code, at, projectId: null, lab: true as const }
  // 每个上传者对同一内容各记一条，名称和备注互不可见；字节按内容只存一份。
  const existing = tx.get<LabAttachment>(BUCKETS.labAttachments, key(actor.id, digest))
  if (existing) return { ...base, attachmentId: existing.id, sha256: digest, name: existing.name, size: existing.size, duplicate: true }
  tx.putBlob(LAB_SCOPE, bytes)
  const meta: LabAttachment = {
    id: attachmentId(digest),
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
  tx.put(BUCKETS.labAttachments, key(actor.id, digest), meta)
  return { ...base, attachmentId: meta.id, sha256: digest, name, size: bytes.byteLength, duplicate: false }
}

// ── 卡片对实验室的引用 ──────────────────────────────────────
/** 题和轮必须存在且读得到。rev 省略时钉住那一轮当时的最新版，之后轮次再改也不影响这张卡指向。 */
export function pinLabRefs(tx: Tx, actor: Actor, refs: LabRefInput[]): LabRef[] {
  return refs.map(r => {
    const s = subjectOf(tx, r.id)
    if (!s) {
      throw new ServiceError('BAD_REFERENCE', `技术卡引用的题 ${r.id} 不存在，技术卡没有写入。`, {
        fields: ['labRefs'],
        details: { id: r.id },
        next: '用 labRead 核对题号，或去掉这条引用，再用新的请求编号重发。',
      })
    }
    if (!canRead(actor, s.level)) {
      throw new ServiceError('FORBIDDEN', `当前身份读不到题 ${r.id}，不能在技术卡上引用它。`, {
        fields: ['labRefs'],
        next: '去掉这条引用后重发，可以沿用同一个请求编号。确需引用请负责人调整这道题的级别或这个宿主的可写范围。',
      })
    }
    const head = roundOf(tx, r.id, r.round)
    if (!head) {
      throw new ServiceError('BAD_REFERENCE', `题 ${r.id} 目前到第 ${s.lastRound} 轮，没有第 ${r.round} 轮，技术卡没有写入。`, {
        fields: ['labRefs'],
        details: { id: r.id, round: r.round, lastRound: s.lastRound },
        next: '改引用已有的轮次，再用新的请求编号重发。',
      })
    }
    const rev = r.rev ?? head.rev
    if (!roundRevisionOf(tx, r.id, r.round, rev)) {
      throw new ServiceError('BAD_REFERENCE', `题 ${r.id} 第 ${r.round} 轮没有第 ${rev} 版，当前是第 ${head.rev} 版。`, {
        fields: ['labRefs'],
        details: { id: r.id, round: r.round, currentRev: head.rev },
        next: '改引用已存在的版本，再用新的请求编号重发。',
      })
    }
    return { id: r.id, round: r.round, rev }
  })
}

/** 读卡时给出的引用摘要。读不到的题不出现，也不带正文。 */
export function labRefViews(tx: Tx, actor: Actor, refs: LabRef[]): LabRefView[] {
  return refs.flatMap(r => {
    const s = subjectOf(tx, r.id)
    const revision = s && roundRevisionOf(tx, r.id, r.round, r.rev)
    const fields = s && subjectFieldsOf(tx, s)
    if (!s || !revision || !fields || !canRead(actor, s.level)) return []
    return [{ id: r.id, title: fields.title, round: r.round, rev: r.rev, tier: tierOf(revision.fields, revision.evidence) }]
  })
}
