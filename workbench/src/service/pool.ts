// 技术储备池的写入：从实验室入池、修订、记录、采用与回访，以及项目技术卡对储备卡的引用。
// 检索与按段展开在 pool-read.ts，两端交换在 pool-sync.ts。幂等账本由 call 处理。
import { ServiceError } from './errors.ts'
import { LAB_SUBJECT_ID, TECH_CARD_ID, TECH_OP, actorRef, isObject, key, randomHex } from './ids.ts'
import { eventTimeOf, given, needs, requireString } from './input.ts'
import { labRead } from './lab.ts'
import { MAX, rejectUnknown, str } from './schema.ts'
import {
  adoptionFields,
  assertBoundary,
  assertShareable,
  byOpOf,
  cardOf,
  clip,
  isRemote,
  isRestricted,
  pauseOf,
  poolIndex,
  projectMarks,
  recordFields,
  revisionsOf,
  settle,
  techFields,
  versionFor,
  visitFields,
  visibleMarks,
} from './pool-core.ts'
import { adoptionRow, refreshStatus, recordRow, revisionRow, visitRow } from './pool-sync.ts'
import {
  BUCKETS,
  type Actor,
  type CallContext,
  type CardFields,
  type LabAttachment,
  type LabReadOutput,
  type LabSubject,
  type Project,
  type RecordHead,
  type Revision,
  type TechAdoption,
  type TechPaused,
  type TechRef,
  type TechRefInput,
  type TechRefView,
  type TechRevision,
  type TechVisit,
  type TechWriteInput,
  type TechWriteOutput,
  type TechWriteType,
  type Tx,
} from './types.ts'

export { techExport, techImport } from './pool-sync.ts'

type Reader = Pick<Tx, 'get' | 'list'>
type Common = Pick<TechWriteOutput, 'ok' | 'endpoint' | 'onlyLocal' | 'requestId' | 'code' | 'at'>
type Meta = Pick<TechRevision, 'at' | 'eventTime' | 'timeSource' | 'actor' | 'endpoint' | 'requestId' | 'code'>

const poolOnly = (actor: Actor) => Array.isArray(actor.projectIds) && actor.projectIds.length === 0
const hasScope = (actor: Actor, projectId: string) => actor.projectIds === '*' || actor.projectIds.includes(projectId)
/** 请求编号只收这些字符：路径和凭据从非正文字段带不进池里。 */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/
const CREDENTIAL = /foxos_[\w-]{16,}/i
const ATTACHMENT_ID = /^a-[0-9a-f]{16}$/
const SHA256 = /^[0-9a-f]{64}$/
const WRITE_TYPES: readonly TechWriteType[] = ['card', 'record', 'adopt', 'visit']
const WHITELIST_OF: Record<TechWriteType, string> = { card: 'techCard', record: 'techRecord', adopt: 'techAdoption', visit: 'techVisit' }
function notFound(id: string): never {
  throw new ServiceError('NOT_FOUND', `本机没有储备卡 ${id}。`, { fields: ['id'], next: '用 techSearch 检索，或同步技术池后再试。' })
}

function cardIdOf(value: unknown): string {
  const id = requireString(value, 'id', '储备卡编号', 40)
  if (!TECH_CARD_ID.test(id)) throw needs(['id'], '储备卡编号应形如 T-1a2b3c4d。')
  return id
}
function positiveInt(value: unknown, name: string, label: string): number {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(n) || n < 1) throw needs([name], `${label}（${name}）必须是不小于 1 的整数。`)
  return n
}
function opOf(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !TECH_OP.test(value)) throw needs([name], `${name} 应是 16 位十六进制的操作编号，或为空。`)
  return value
}
function listOf(value: unknown, name: string, label: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX.list) throw needs([name], `${label}（${name}）必须是文字数组，不超过 ${MAX.list} 项。`)
  const out = value.map(item => requireString(item, name, label, 80))
  if (new Set(out).size !== out.length) throw needs([name], `${label}（${name}）有重复项。`)
  return out
}
/** 这一类写入用不到的入参，给了就拒，免得调用方以为它们生效了。 */
function unused(input: TechWriteInput, names: string[]): void {
  const present = names.filter(name => input[name as keyof TechWriteInput] !== undefined && input[name as keyof TechWriteInput] !== null)
  if (present.length) throw needs(present, `这类写入不带 ${present.join('、')}。`)
}
const pauseFlag = (tx: Reader, revs: TechRevision[], at: TechRevision): { paused?: true } => (pauseOf(tx, revs, at).paused ? { paused: true } : {})
/** 储备卡的文字和变更理由都只能写可共享的内容：不留凭据、本机路径，也不抄本机读得到的项目名称和项目卡上的路径。 */
function shareable(tx: Reader, actor: Actor, fields: object, note: string | null, reason: string | null = null, linked?: ReturnType<typeof projectMarks>) {
  // 项目实践也会进入全池。关联卡的历史路径和附件名只补充核对范围，不能替代其他获授权项目的名称与路径。
  const marks = visibleMarks(tx, actor)
  if (linked) {
    marks.paths.push(...linked.paths)
    marks.names.push(...linked.names)
  }
  assertShareable(
    [...Object.entries(fields).map(([name, value]): [string, string | null] => [`fields.${name}`, value as string]), ['fields.note', note], ['reason', reason]],
    marks,
  )
}

/** 实验室证据只能引用本人登记的，或这张卡来源轮次上已经用过的。只存内容摘要。 */
function labEvidence(tx: Tx, actor: Actor, revs: TechRevision[], refs: string[]): string[] {
  const entry = revs.find(r => r.rev === 1)
  const used = new Set<string>()
  // 外端入池的卡，来源编号指另一端的题，本机同号的题与它无关，不查。
  if (entry && !isRemote(tx, entry.op))
    for (const ref of entry.origin.lab) {
      try {
        const view = labRead(tx, actor, { id: ref.id, round: ref.round, rev: ref.rev }) as LabReadOutput
        for (const hash of view.round?.evidence ?? []) used.add(hash.toLowerCase())
      } catch (err) {
        if (!(err instanceof ServiceError) || (err.code !== 'NOT_FOUND' && err.code !== 'FORBIDDEN')) throw err
      }
    }
  const all = tx.list<LabAttachment>(BUCKETS.labAttachments)
  const missing: string[] = []
  const out = refs.map(refId => {
    const want = refId.trim().toLowerCase()
    const hits = all.filter(a => (SHA256.test(want) ? a.sha256 === want : ATTACHMENT_ID.test(want) && a.id.toLowerCase() === want))
    if (!hits.length) {
      missing.push(refId)
      return ''
    }
    const own = hits.find(a => a.actor.id === actor.id)
    if (own) return own.sha256
    const shared = hits.find(a => used.has(a.sha256))
    if (!shared)
      throw new ServiceError('FORBIDDEN', `证据 ${refId} 不是当前身份登记的，也不在这张卡来源的轮次上，不能引用。`, {
        fields: ['evidence'],
        next: '自己登记一份后再引用，或去掉这条引用，可以沿用同一个请求编号重发。',
      })
    return shared.sha256
  })
  if (missing.length)
    throw new ServiceError('MISSING_EVIDENCE', `证据 ${missing.join('、')} 没有在实验室里登记，这条记录没有写入。`, {
      fields: ['evidence'],
      details: { missing },
      next: '先用 attach 带 lab:true 登记这些证据，再用新的请求编号重发。',
    })
  return [...new Set(out)]
}

// ── techWrite ───────────────────────────────────────────────
export function techWrite(tx: Tx, actor: Actor, input: TechWriteInput, ctx: CallContext): TechWriteOutput {
  const type = input.type
  if (!WRITE_TYPES.includes(type)) throw needs(['type'], `techWrite 的 type 只能是：${WRITE_TYPES.join('、')}。`)
  if (!isObject(input.fields)) throw needs(['fields'], '缺少类型字段（fields）。')
  rejectUnknown(WHITELIST_OF[type], input.fields)
  if (typeof input.requestId !== 'string' || !REQUEST_ID.test(input.requestId) || CREDENTIAL.test(input.requestId))
    throw needs(['requestId'], '技术池写入的 requestId 只用字母、数字、点、下划线、连字符和冒号，不超过 128 个字符。')
  const at = ctx.now()
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, at)
  const base: Common = { ok: true, endpoint: 'workbench', onlyLocal: true, requestId: input.requestId, code: ctx.code, at }
  const meta: Meta = { at, eventTime, timeSource, actor: actorRef(actor), endpoint: 'workbench', requestId: input.requestId, code: ctx.code }
  if (type === 'card') return given(input.id) ? reviseCard(tx, actor, input, base, meta) : enterCard(tx, actor, input, base, meta)
  if (type === 'record') return addRecord(tx, actor, input, base, meta)
  if (type === 'adopt') return addAdoption(tx, actor, input, ctx, base, meta)
  return addVisit(tx, actor, input, base, meta)
}

// ── 储备卡：入池 ────────────────────────────────────────────
function enterCard(tx: Tx, actor: Actor, input: TechWriteInput, base: Common, meta: Meta): TechWriteOutput {
  const subject = requireString(input.subject, 'subject', '实验室题号', 40)
  if (!LAB_SUBJECT_ID.test(subject)) throw needs(['subject'], '题号应形如 S-01。')
  unused(input, ['baseRev', 'reason', 'resolves', 'cardRev', 'op', 'projectId', 'projectCard', 'adoptionId', 'evidence'])
  if (poolOnly(actor))
    throw new ServiceError('FORBIDDEN', '当前凭据仅可访问技术储备池，不能凭实验室题入池。', {
      fields: ['subject'],
      next: '请有实验室权限的宿主入池。',
    })
  const fields = techFields(input.fields, null)
  assertBoundary(fields)
  const note = str(input.fields, 'note', '来源说明', false, 2000)
  shareable(tx, actor, fields, note)

  // 入池门槛：题要读得到，技术成熟度要达到待入池复核。差什么在这里说清，不写半张卡。
  const view = labRead(tx, actor, { id: subject }) as LabReadOutput
  const maturity = view.maturity
  if (!maturity || maturity.status !== '待入池复核')
    throw new ServiceError('NEEDS_INPUT', `题 ${subject} 还没有达到入池条件（${maturity?.status ?? '无法计算'}）：${maturity?.gaps.join('；') || '见 labRead 的技术成熟度'}。`, {
      fields: ['subject'],
      details: { status: maturity?.status, count: maturity?.count, required: maturity?.required, gaps: maturity?.gaps, excluded: maturity?.excluded },
      next: '在实验室补齐后用 labRead 核对技术成熟度，再沿用同一个请求编号重发。',
    })

  // 同一道题只收一张卡。只和本机入池的卡比题号：外端入池的卡，题号指另一端的题。
  const revisions = tx.list<TechRevision>(BUCKETS.techRevisions)
  const known = new Set(revisions.map(r => r.id))
  for (const first of revisions) {
    if (first.rev !== 1 || first.basis?.subject !== subject || isRemote(tx, first.op)) continue
    const card = cardOf(tx, first.id)
    if (!card) continue
    return {
      ...base,
      projectId: null,
      type: 'card',
      id: card.id,
      rev: card.rev,
      prevRev: null,
      created: false,
      hint: `题 ${subject} 已收录为储备卡 ${card.id}，没有重复建卡。`,
      location: { id: card.id, rev: card.rev },
    }
  }
  let id = 'T-' + randomHex(4)
  while (known.has(id) || cardOf(tx, id)) id = 'T-' + randomHex(4)
  const op = randomHex(8)
  const revOf = new Map((view.rounds ?? []).map(r => [r.round, r.rev]))
  // 来源按题自己记下的来源写，不看入池的宿主读不读得到那个项目：它是受控引用，读的时候再按权限给。
  const source = tx.get<LabSubject>(BUCKETS.labSubjects, key(subject))?.source
  tx.put(
    BUCKETS.techRevisions,
    key(id, op),
    revisionRow({
      id,
      rev: 1,
      prevRev: null,
      parent: null,
      op,
      reason: null,
      fields,
      origin: {
        lab: maturity.rounds.map(round => ({ id: subject, round, rev: revOf.get(round) ?? 1 })),
        project: source ? { projectId: source.projectId, cardId: source.cardId, cardRev: source.cardRev } : null,
        note,
      },
      basis: { subject, subjectRev: view.subject?.rev ?? 1, count: maturity.count, projectCount: maturity.projectCount, rounds: [...maturity.rounds] },
      resolves: [],
      ...meta,
    }),
  )
  const card = settle(tx, id)
  return { ...base, projectId: null, type: 'card', id, rev: 1, prevRev: null, created: true, pending: card.pending.length, location: { id, rev: 1 } }
}

// ── 储备卡：修订 ────────────────────────────────────────────
function reviseCard(tx: Tx, actor: Actor, input: TechWriteInput, base: Common, meta: Meta): TechWriteOutput {
  const id = cardIdOf(input.id)
  const card = cardOf(tx, id)
  if (!card) notFound(id)
  unused(input, ['subject', 'cardRev', 'op', 'projectId', 'projectCard', 'adoptionId', 'evidence'])
  const reason = requireString(input.reason, 'reason', '变更理由', 2000)
  const before = revisionsOf(tx, id)
  const head = byOpOf(before).get(card.head)
  if (!head) throw new ServiceError('NOT_FOUND', `储备卡 ${id} 的当前版找不到。`, { next: '请负责人在工作台核对技术池。' })
  const fields = techFields(input.fields, head.fields)
  assertBoundary(fields)
  const note = given(input.fields.note) ? str(input.fields, 'note', '来源说明', false, 2000) : head.origin.note
  shareable(tx, actor, fields, note, reason)
  const baseRev = Number(input.baseRev)
  if (!given(input.baseRev) || !Number.isInteger(baseRev)) throw needs(['baseRev'], '修订储备卡必须带 baseRev，填回读到的当前版本号。')
  if (baseRev !== card.rev)
    throw new ServiceError('STALE_BASE', `储备卡 ${id} 的当前版本是第 ${card.rev} 版，与给出的 baseRev（${baseRev}）不一致，没有写入。`, {
      fields: ['baseRev'],
      details: { id, currentRev: card.rev },
      next: '回读当前版本，基于它修改，并换一个新的请求编号。如有分歧，请先确认修订内容。',
    })
  // 收拢的只能是这张卡待裁决的并存版本。
  const resolves = listOf(input.resolves, 'resolves', '并存版本的操作编号')
  const strays = resolves.filter(op => !card.pending.includes(op))
  if (strays.length)
    throw new ServiceError('NEEDS_INPUT', `resolves 里的 ${strays.join('、')} 不是储备卡 ${id} 待裁决的并存版本。`, {
      fields: ['resolves'],
      details: { pending: [...card.pending] },
      next: '去掉它们，可以沿用同一个请求编号重发。',
    })
  const op = randomHex(8)
  tx.put(
    BUCKETS.techRevisions,
    key(id, op),
    revisionRow({ id, rev: head.rev + 1, prevRev: head.rev, parent: head.op, op, reason, fields, origin: { lab: head.origin.lab, project: head.origin.project, note }, resolves, ...meta }),
  )
  const after = settle(tx, id)
  const revs = revisionsOf(tx, id)
  return {
    ...base,
    projectId: null,
    type: 'card',
    id,
    rev: head.rev + 1,
    prevRev: head.rev,
    created: false,
    pending: after.pending.length,
    ...pauseFlag(tx, revs, byOpOf(revs).get(after.head)!),
    location: { id, rev: head.rev + 1 },
  }
}

// ── 记录：实现、验证、失败 ──────────────────────────────────
function addRecord(tx: Tx, actor: Actor, input: TechWriteInput, base: Common, meta: Meta): TechWriteOutput {
  const id = cardIdOf(input.id)
  const card = cardOf(tx, id)
  if (!card) notFound(id)
  unused(input, ['subject', 'baseRev', 'reason', 'projectId', 'projectCard', 'adoptionId'])
  const revs = revisionsOf(tx, id)
  // 记录钉到确切的一份版本：版次号在两端各改时会重号，存的是操作编号。
  const version = versionFor(revs, card.head, positiveInt(input.cardRev, 'cardRev', '针对储备卡的哪一版'), opOf(input.op, 'op'), 'cardRev')
  const f = recordFields(input.fields)
  if (given(input.resolves) && !(f.kind === 'verify' && f.verdict === 'pass')) throw needs(['resolves'], '只有复核通过的验证记录可以带 resolves。')
  const refs = listOf(input.evidence, 'evidence', '实验室证据')
  if (refs.length && poolOnly(actor))
    throw new ServiceError('FORBIDDEN', '当前凭据仅可访问技术储备池，不能引用实验室证据。', {
      fields: ['evidence'],
      next: '去掉 evidence，或请有实验室权限的宿主写入。',
    })
  if (f.kind === 'verify' && f.verdict === 'pass' && !refs.length)
    throw needs(['evidence'], '复核通过必须附实验室证据。', '先用 attach 带 lab:true 登记证据，再把附件编号放进 evidence，可以沿用同一个请求编号重发。')
  const evidence = refs.length ? labEvidence(tx, actor, revs, refs) : []
  shareable(tx, actor, { text: f.text, scenario: f.scenario ?? '', criterion: f.criterion ?? '' }, null)
  // 恢复复核：resolves 点名要关闭的暂停项，只能列这一版上还开着的。
  const resolves = listOf(input.resolves, 'resolves', '要关闭的暂停项编号')
  if (resolves.length) {
    const open = pauseOf(tx, revs, version).open.map(o => o.id)
    const strays = resolves.filter(x => !open.includes(x))
    if (strays.length)
      throw new ServiceError('NEEDS_INPUT', `resolves 里的 ${strays.join('、')} 不是储备卡 ${id} 第 ${version.rev} 版上待关闭的暂停项。`, {
        fields: ['resolves'],
        details: { open },
        next: '只列 techRead 的 overview 段 open 里的编号，可以沿用同一个请求编号重发。',
      })
  }
  const op = randomHex(8)
  tx.put(BUCKETS.techRecords, key(op), recordRow({ id: op, cardId: id, cardRev: version.rev, revOp: version.op, ...f, evidence, resolves, ...meta }))
  return {
    ...base,
    projectId: null,
    type: 'record',
    id: op,
    rev: version.rev,
    prevRev: null,
    created: true,
    ...pauseFlag(tx, revisionsOf(tx, id), version),
    location: { id: op, rev: version.rev },
  }
}

// ── 采用与回访 ──────────────────────────────────────────────
function addAdoption(tx: Tx, actor: Actor, input: TechWriteInput, ctx: CallContext, base: Common, meta: Meta): TechWriteOutput {
  const id = cardIdOf(input.id)
  const card = cardOf(tx, id)
  if (!card) notFound(id)
  unused(input, ['subject', 'baseRev', 'reason', 'resolves', 'adoptionId', 'evidence'])
  const projectId = requireString(input.projectId, 'projectId', '项目编号', MAX.key)
  if (!hasScope(actor, projectId)) throw new ServiceError('FORBIDDEN', '当前宿主无此项目权限。')
  if (!tx.get<Project>(BUCKETS.projects, projectId))
    throw new ServiceError('NOT_FOUND', `没有项目 ${projectId}。`, { fields: ['projectId'], next: '先用 context 查看可用的项目编号。' })
  if (isRestricted(tx, projectId))
    throw new ServiceError('FORBIDDEN', `项目 ${projectId} 已标记受限，受限项目的材料不进技术池。`, {
      fields: ['projectId'],
      next: '受限项目不登记采用。',
    })
  const version = versionFor(revisionsOf(tx, id), card.head, positiveInt(input.cardRev, 'cardRev', '采用的储备卡版次'), opOf(input.op, 'op'), 'cardRev')
  const fields = adoptionFields(input.fields)
  // 候选是项目里当前版引用了这一份储备卡的技术卡。只检索、打开或列为候选不算采用。
  const candidates = tx
    .list<RecordHead>(BUCKETS.records)
    .filter(h => h.projectId === projectId && h.type === 'card')
    .flatMap(head => {
      const revision = tx.get<Revision>(BUCKETS.revisions, key(projectId, head.id, head.rev))
      if (!revision) return []
      const f = revision.fields as CardFields
      return (f.techRefs ?? []).some(r => r.id === id && r.rev === version.rev && r.op === version.op)
        ? [{ head, revision, adopted: f.decision === 'adopted' }]
        : []
    })
  if (!candidates.length)
    throw needs(['projectId'], `项目 ${projectId} 里没有技术卡在当前版引用储备卡 ${id} 第 ${version.rev} 版。`, '先在项目技术卡的 techRefs 里引用这一版，再登记采用；可以沿用同一个请求编号重发。')
  const candidate = (c: (typeof candidates)[number]) => ({ id: c.head.id, rev: c.head.rev, title: (c.revision.fields as CardFields).title })
  let pick = candidates[0]
  if (given(input.projectCard)) {
    // 同一项目里两张卡都引用时不猜：指明了就按指明的，没指明就停下来问。
    if (!isObject(input.projectCard)) throw needs(['projectCard'], 'projectCard 须是 { id, rev }。')
    const cid = requireString(input.projectCard.id, 'projectCard.id', '项目技术卡编号', MAX.key)
    const crev = Number(input.projectCard.rev)
    if (!Number.isInteger(crev) || crev < 1) throw needs(['projectCard.rev'], 'projectCard.rev 必须是不小于 1 的整数。')
    const hit = candidates.find(c => c.head.id === cid)
    if (!hit)
      throw needs(['projectCard'], `项目 ${projectId} 的技术卡 ${cid} 当前版没有引用储备卡 ${id} 第 ${version.rev} 版。`, '改指引用了这一版的那张项目技术卡，可以沿用同一个请求编号重发。')
    if (crev !== hit.head.rev)
      throw new ServiceError('NEEDS_INPUT', `项目技术卡 ${cid} 已更新到第 ${hit.head.rev} 版，与给出的第 ${crev} 版不一致。`, {
        fields: ['projectCard.rev'],
        details: { currentRev: hit.head.rev },
        next: '回读项目技术卡后重发，可以沿用同一个请求编号。',
      })
    pick = hit
  } else {
    const usable = candidates.filter(c => c.adopted)
    if (usable.length > 1)
      throw new ServiceError('NEEDS_INPUT', `项目 ${projectId} 里有 ${usable.length} 张技术卡都引用了储备卡 ${id} 第 ${version.rev} 版，请带 projectCard 指明实际采用的是哪一张。`, {
        fields: ['projectCard'],
        details: { candidates: usable.map(candidate) },
        next: '指明后重发，可以沿用同一个请求编号。',
      })
    pick = usable[0]
  }
  if (!pick?.adopted)
    throw needs(
      ['projectCard'],
      `引用这一版的项目技术卡（${candidates.map(c => c.head.id).join('、')}）的决定还是 candidate，实际采用后再登记采用。`,
      '等负责人把项目技术卡的决定改为已采用，回读后再登记；可以沿用同一个请求编号重发。',
    )
  shareable(tx, actor, fields, null, null, projectMarks(tx, projectId, { id: pick.head.id, rev: pick.head.rev }))
  // 同一张项目技术卡对同一份储备卡版本只记一条采用。补测和重试走回访，不增加采用次数。
  // 外端的采用指另一端的项目，同号也不算同一条。
  const existing = tx
    .list<TechAdoption>(BUCKETS.techAdoptions)
    .find(a => !isRemote(tx, a.op) && a.cardId === id && a.revOp === version.op && a.project.projectId === projectId && a.project.cardId === pick.head.id)
  ctx.projectId = projectId
  if (existing)
    return {
      ...base,
      projectId,
      type: 'adopt',
      id: existing.id,
      rev: version.rev,
      prevRev: null,
      created: false,
      hint: `这张项目技术卡已登记过采用（${existing.id}），没有重复登记；回访请用 visit。`,
      location: { id: existing.id, rev: version.rev },
    }
  const aid = freshAdoptionId(tx)
  tx.put(
    BUCKETS.techAdoptions,
    key(aid),
    adoptionRow({ id: aid, op: randomHex(8), cardId: id, cardRev: version.rev, revOp: version.op, project: { projectId, cardId: pick.head.id, cardRev: pick.head.rev }, fields, status: 'pending', ...meta }),
  )
  return { ...base, projectId, type: 'adopt', id: aid, rev: version.rev, prevRev: null, created: true, location: { id: aid, rev: version.rev } }
}
function freshAdoptionId(tx: Reader): string {
  let id = 'U-' + randomHex(4)
  while (tx.get(BUCKETS.techAdoptions, key(id))) id = 'U-' + randomHex(4)
  return id
}

function addVisit(tx: Tx, actor: Actor, input: TechWriteInput, base: Common, meta: Meta): TechWriteOutput {
  const aid = requireString(input.adoptionId, 'adoptionId', '采用编号', 40)
  const adoption = tx.get<TechAdoption>(BUCKETS.techAdoptions, key(aid))
  if (!adoption) throw new ServiceError('NOT_FOUND', `本机没有采用记录 ${aid}。`, { fields: ['adoptionId'], next: '用 techRead 的 feedback 段核对采用编号，或同步技术池后再试。' })
  unused(input, ['id', 'subject', 'baseRev', 'reason', 'cardRev', 'op', 'projectId', 'projectCard', 'resolves', 'evidence'])
  // 外端的采用指另一端的项目：本机恰好同号的项目与它无关，回访要在写入采用的那一端登记。
  if (isRemote(tx, adoption.op))
    throw new ServiceError('FORBIDDEN', `采用记录 ${aid} 来自另一端，回访要在登记它的那一端写。`, {
      fields: ['adoptionId'],
      next: '本机项目真的用了这张卡，就在项目技术卡上引用后在本机登记采用。',
    })
  // 回访是项目一侧的事：写的人要读得到这条采用所属的项目，项目后来标了受限也不能再写。
  const projectId = adoption.project.projectId
  if (!hasScope(actor, projectId)) throw new ServiceError('FORBIDDEN', '当前宿主没有这条采用所属项目的权限。')
  if (isRestricted(tx, projectId) || !tx.get<Project>(BUCKETS.projects, projectId))
    throw new ServiceError('FORBIDDEN', `这条采用所属的项目已标记受限，受限项目的材料不进技术池。`, {
      fields: ['adoptionId'],
      next: '受限项目不再回访。',
    })
  const f = visitFields(input.fields)
  shareable(tx, actor, { actual: f.actual, difference: f.difference ?? '', defect: f.defect ?? '', reproduce: f.reproduce ?? '' }, null, null, projectMarks(tx, projectId, { id: adoption.project.cardId, rev: adoption.project.cardRev }))
  // 回访只在登记采用的那一端写，所以同一条采用的接收时间可以保持单调：状态取最近一条，
  // 同一毫秒里连写两条时不能靠随机的操作编号分先后。调用方给了事件时间就照原样记。
  const visits = tx.list<TechVisit>(BUCKETS.techVisits).filter(v => v.adoptionId === aid)
  const last = Math.max(...visits.map(v => Date.parse(v.at)))
  const stamped = Number.isFinite(last) && last >= Date.parse(meta.at) ? new Date(last + 1).toISOString() : meta.at
  const { eventTime, timeSource } = eventTimeOf(input.eventTime, stamped)
  const op = randomHex(8)
  tx.put(BUCKETS.techVisits, key(aid, op), visitRow({ id: op, adoptionId: aid, ...f, ...meta, at: stamped, eventTime, timeSource }))
  refreshStatus(tx, aid)
  const revs = revisionsOf(tx, adoption.cardId)
  const head = byOpOf(revs).get(cardOf(tx, adoption.cardId)?.head ?? '')
  return {
    ...base,
    at: stamped,
    projectId,
    type: 'visit',
    id: op,
    rev: null,
    prevRev: null,
    created: true,
    ...(head ? pauseFlag(tx, revs, head) : {}),
    location: { id: op, rev: null },
  }
}

// ── 暂停状态与项目卡的引用 ──────────────────────────────────
/** 卡的暂停状态。rev 省略取当前版；给了就按那一版当时的主线和边界算。 */
export function techPaused(tx: Reader, id: string, rev?: number): TechPaused {
  const card = cardOf(tx, id)
  if (!card) notFound(id)
  const revs = revisionsOf(tx, id)
  const at = rev === undefined ? byOpOf(revs).get(card.head)! : versionFor(revs, card.head, rev, undefined, 'rev')
  return pauseOf(tx, revs, at)
}

/** 项目技术卡对储备卡的引用必须指到确切的一份版本。卡或版次不存在、读不到的引用让整张卡写不进去。 */
export function pinTechRefs(tx: Tx, refs: TechRefInput[]): TechRef[] {
  return refs.map(r => {
    const card = cardOf(tx, r.id)
    const bad = (message: string, details: Record<string, unknown>) =>
      new ServiceError('BAD_REFERENCE', message, { fields: ['techRefs'], details, next: '用 techSearch 或 techRead 核对储备卡与版次，再用新的请求编号重发。' })
    if (!card) throw bad(`技术卡引用的储备卡 ${r.id} 本机没有，技术卡没有写入。`, { id: r.id })
    const same = revisionsOf(tx, r.id).filter(v => v.rev === r.rev)
    if (!same.length) throw bad(`储备卡 ${r.id} 目前是第 ${card.rev} 版，没有第 ${r.rev} 版，技术卡没有写入。`, { id: r.id, currentRev: card.rev })
    const pick = r.op ? same.find(v => v.op === r.op) : same.length === 1 ? same[0] : undefined
    if (!pick)
      throw bad(`储备卡 ${r.id} 第 ${r.rev} 版有两份并存的版本，引用时要带 op 指明是哪一份。`, {
        id: r.id,
        versions: same.map(v => ({ op: v.op, at: v.at })),
      })
    return { id: r.id, rev: r.rev, op: pick.op }
  })
}

/** 读项目技术卡时给出的引用摘要：编号、版次、操作编号和标题，不带储备卡正文。 */
export function techRefViews(tx: Reader, refs: TechRef[]): TechRefView[] {
  const index = poolIndex(tx)
  return refs.flatMap(r => {
    const version = tx.get<TechRevision>(BUCKETS.techRevisions, key(r.id, r.op))
    if (!version) return []
    return [{ id: r.id, rev: r.rev, op: r.op, title: clip(version.fields.title, 200), ...(pauseOf(index, revisionsOf(tx, r.id), version).paused ? { paused: true } : {}) }]
  })
}
