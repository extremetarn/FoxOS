import { ServiceError } from './errors.ts'
import { key, attachmentId, isObject } from './ids.ts'
import { needs, requireString } from './input.ts'
import { computeFromRevision } from './validation.ts'
import { rejectUnknown } from './schema.ts'
import {
  BUCKETS,
  type Actor,
  type Attachment,
  type Validation,
  type LabMaturity,
  type LabProposalInput,
  type LabRoundView,
  type LabSource,
  type LabSubject,
  type Project,
  type RecordHead,
  type Revision,
  type LabSubjectFields,
  type Tx,
} from './types.ts'

const visibleText = (s: string) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
const normalize = (s: string) => visibleText(s).toLowerCase().replace(/\s+/gu, '')
const prose = (s: string) => normalize(s).replace(/[。.]+$/u, '')

// 保留技术单位、大小写、数字与空格的含义。标题、级别和批注不改变实验条件。
const condition = (value: string) => value.normalize('NFC').trim().replace(/\r\n?/g, '\n')
export const sameConditions = (a: LabSubjectFields, b: LabSubjectFields) =>
  condition(a.scenario) === condition(b.scenario) && condition(a.goal) === condition(b.goal)
const forbidden = () =>
  new ServiceError('FORBIDDEN', '只能从已授权、未受限项目中的普通技术卡提炼可共享情景。', {
    next: '核对项目范围和资料级别。不能安全提炼时保留项目内记录。',
  })

const restricted = (tx: Tx, id: string) => tx.get<{ restricted: boolean }>('projectMarks', id)?.restricted

export function visibleSource(tx: Tx, actor: Actor, source: LabSource | undefined) {
  if (!source) return
  const { projectId, cardId, cardRev } = source
  if (actor.projectIds !== '*' && !actor.projectIds.includes(projectId)) return
  if (restricted(tx, projectId)) return
  const head = tx.get<RecordHead>(BUCKETS.records, key(projectId, cardId))
  if (head?.type === 'card' && head.level === '普通' && head.rev === cardRev)
    return { projectId, cardId, cardRev }
}

export function sourceOf(tx: Tx, actor: Actor, input: LabProposalInput): LabSource {
  const projectId = requireString(input.projectId, 'projectId', '项目编号')
  const cardId = requireString(input.cardId, 'cardId', '技术卡编号')
  const { cardRev, fields } = input
  if (actor.projectIds !== '*' && !actor.projectIds.includes(projectId)) throw forbidden()
  if (!Number.isSafeInteger(cardRev) || cardRev < 1) throw needs(['cardRev'], '请给出技术卡的正整数版次。')
  const project = tx.get<Project>(BUCKETS.projects, projectId)
  const head = tx.get<RecordHead>(BUCKETS.records, key(projectId, cardId))
  const revision = tx.get<Revision>(BUCKETS.revisions, key(projectId, cardId, cardRev))
  if (!project || head?.type !== 'card' || revision?.type !== 'card')
    throw new ServiceError('NOT_FOUND', '未找到指定项目下的技术卡及版次。')
  if (restricted(tx, projectId) || head.level !== '普通') throw forbidden()
  if (head.rev !== cardRev)
    throw new ServiceError('STALE_BASE', '技术卡已更新，请回读当前版再提炼。', {
      fields: ['cardRev'],
      details: { currentRev: head.rev },
    })
  if (!isObject(fields)) throw needs(['fields'], '请填写题名、情景与目标。')
  rejectUnknown('labSubject', fields)
  // 仅检查可识别的来源痕迹。能否共享业务语义仍须由提题者判断。
  const paths = ('paths' in revision.fields ? revision.fields.paths : []).map(normalize)
  const refs = new Set(revision.evidence.map((x) => x.toLowerCase()))
  const names = !refs.size
    ? []
    : tx
        .list<Attachment>(BUCKETS.attachments)
        .filter((a) => a.projectId === projectId && (refs.has(a.sha256) || refs.has(a.id.toLowerCase())))
        .map((a) => normalize(a.name))
        .filter(
          (name) => /\.[a-z0-9]{1,16}$/i.test(name) || name.length >= (/^[a-z0-9]+$/i.test(name) ? 8 : 4),
        )
  const title = normalize(project.title)
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string') continue
    const text = visibleText(value)
    const body = normalize(value)
    const reject = (kind: string, label: string): never => {
      throw new ServiceError(
        'NEEDS_INPUT',
        '提题的 ' + field + ' 含' + label + '，请改写为可共享的通用描述。',
        {
          fields: ['fields.' + field],
          details: { kind },
          next: '去掉该项中的来源痕迹后，可使用原请求编号重发。',
        },
      )
    }
    if (/foxos_[\w-]{16,}/i.test(body)) reject('credential', '凭据痕迹')
    if (title.length > 1 && body.includes(title)) reject('project', '项目名称')
    if (
      /(?<![a-z])[a-z]:[\\/]|\\\\[^\\]+\\|(?<![\w./-])\/(?:users|home|var|etc|tmp)\//i.test(text) ||
      paths.some((p) => p.length > 1 && body.replaceAll('\\', '/').includes(p.replaceAll('\\', '/')))
    )
      reject('path', '文件路径')
    if (names.some((name) => body.includes(name))) reject('attachment', '技术卡引用的附件名')
  }
  return { projectId, cardId, cardRev, subjectRev: 1, ...snapshot(computeFromRevision(tx, revision)) }
}

// 只留下去重所需的证据摘要和验证状态，无需复制项目正文。
function snapshot(validation: Validation) {
  const verified = validation.status === '验证通过'
  return {
    verified,
    failed: validation.failed > 0,
    proofs: verified
      ? [
          ...new Set(
            validation.cases
              .flatMap((c) => c.evidence)
              .map((ref) => (ref.length === 64 ? attachmentId(ref) : ref).toLowerCase()),
          ),
        ]
      : [],
  }
}

function setTrial(tx: Tx, subject: LabSubject, validation?: Validation) {
  if (!subject.source) return
  const next = validation ? snapshot(validation) : { verified: false, failed: false, proofs: [] }
  tx.put(BUCKETS.labSubjects, key(subject.id), { ...subject, source: { ...subject.source, ...next } })
}

export function withdrawProjectTrials(tx: Tx, projectId: string) {
  for (const s of tx.list<LabSubject>(BUCKETS.labSubjects)) {
    if (s.source?.projectId === projectId) setTrial(tx, s)
  }
}

// 写项目结果时在同一事务更新该题来源摘要，避免每次读题都扫描项目验证记录。
export function refreshTrial(
  tx: Tx,
  projectId: string,
  cardId: string,
  rev: number,
  validation: Validation,
  ordinary: boolean,
) {
  const id = tx.get<string>(BUCKETS.labSources, key(projectId, cardId))
  if (!id) return
  const subject = tx.get<LabSubject>(BUCKETS.labSubjects, key(id))
  if (!subject?.source) return
  const active = ordinary && !restricted(tx, projectId) && subject.source.cardRev === rev
  setTrial(tx, subject, active ? validation : undefined)
}

export function maturityOf(
  source: LabSource | undefined,
  matches: (rev: number) => boolean,
  fields: LabSubjectFields,
  latest: LabRoundView[],
): LabMaturity {
  const required = 3
  const projectCount = source?.verified ? 1 : 0
  const proofs = new Set(source?.proofs ?? [])
  const scenarios = new Set(projectCount || source?.failed ? [normalize(fields.scenario)] : [])
  const rounds: number[] = []
  const excluded: LabMaturity['excluded'] = []
  const samples = new Set<string>()
  const boundaries = new Set<string>()
  const approaches = new Set<string>()
  let incomplete = false
  let conflict = !!source?.failed
  for (const r of latest) {
    const f = r.fields
    const skip = (reason: string) => excluded.push({ round: r.round, reason })
    if (!matches(r.subjectRev)) {
      skip('情景或目标已变化，或本轮依据后续题面')
      continue
    }
    if (r.tier !== '实测' || !f.measurement) {
      skip('缺少对照实测或证据')
      continue
    }
    if (f.verdict === 'fail') {
      conflict = true
      skip('未达到判据，需复核边界')
      continue
    }
    if (!f.criterion || f.verdict !== 'pass') {
      skip('缺判据或判定结果')
      continue
    }
    const scenario = normalize(f.scenario || fields.scenario)
    const sample = normalize(f.measurement.data)
    const ids = r.evidence.map((hash) => attachmentId(hash).toLowerCase())
    if (scenarios.has(scenario) || samples.has(sample) || ids.some((id) => proofs.has(id))) {
      skip('情景、样本或证据重复')
      continue
    }
    scenarios.add(scenario)
    samples.add(sample)
    for (const id of ids) proofs.add(id)
    rounds.push(r.round)
    approaches.add(prose(f.proposal))
    if (!f.applies || !f.excludes) incomplete = true
    else {
      const yes = prose(f.applies),
        no = prose(f.excludes)
      boundaries.add(key(yes, no))
      if (yes === no) conflict = true
    }
  }
  const count = rounds.length + projectCount
  const gaps: string[] = []
  if (count < required) gaps.push('还需 ' + (required - count) + ' 个不同情景的实测')
  if (!rounds.length) gaps.push('待完成实验室对照验证')
  if (incomplete) gaps.push('补齐适用与禁用条件')
  if (boundaries.size > 1 || approaches.size > 1) conflict = true
  if (conflict) gaps.push('复核失败记录、方案与适用边界')
  const status = conflict ? '需复核' : !gaps.length ? '待入池复核' : count ? '验证中' : '待验证'
  return { count, required, status, gaps, projectCount, rounds, excluded }
}
