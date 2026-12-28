// 各类型字段的白名单、校验与归一化。
// 输入形状不对抛 NEEDS_INPUT；写了不该写的字段抛 FORBIDDEN_FIELD；越权决定抛 NEEDS_OWNER。
import { ServiceError } from './errors.ts'
import { isDeepStrictEqual } from 'node:util'
import { checkSelection, choiceKey } from './selection.ts'
import { LAB_SUBJECT_ID, TECH_CARD_ID, TECH_OP, isObject } from './ids.ts'
import type {
  Actor,
  CardFields,
  IdeaFields,
  IdeaLink,
  IdeaStatus,
  IdeaStep,
  LabRefInput,
  Level,
  NodeFields,
  NodeStatus,
  Outcome,
  RecordHead,
  ReportFields,
  ResultFields,
  RoundFields,
  TechRefInput,
} from './types.ts'

export const MAX = { title: 200, text: 20000, key: 80, list: 200 }
export const CASE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const LEVELS: readonly Level[] = ['普通', '内部', '受限']
const NODE_STATUS: readonly NodeStatus[] = ['plan', 'doing', 'done']
const DECISIONS: readonly IdeaStatus[] = ['已采纳', '已落实', '不采纳', '暂缓']
const OWNER_NEXT = '请负责人在工作台确认。确认后回读该记录，再用新的请求编号重发。'

export const WHITELIST: Record<string, readonly string[]> = {
  node: ['title', 'goal', 'done', 'status', 'work', 'arts', 'gap', 'deps', 'dates', 'needsOwnerDecision'],
  card: ['moduleId', 'nodeId', 'title', 'kind', 'purpose', 'constraint', 'choice', 'decision', 'decide', 'options', 'noAlternativeReason', 'cost', 'recheck', 'impl', 'env', 'facts', 'algorithm', 'cases', 'paths', 'labRefs', 'techRefs', 'needsOwnerDecision'],
  idea: ['text', 'link', 'step', 'status', 'note', 'needsOwnerDecision'],
  report: ['title', 'goal', 'result', 'changes', 'gaps', 'decisionsNeeded', 'refs', 'needsOwnerDecision'],
  result: ['cardId', 'cardRev', 'caseKey', 'outcome', 'env', 'note'],
  // 思维实验室。档位 tier 由内容算出，题面版本 subjectRev 由服务端记，都不收。
  labSubject: ['title', 'scenario', 'goal'],
  labRound: ['title', 'scenario', 'criterion', 'excludes', 'verdict', 'limits', 'proposal', 'complexity', 'baselines', 'metrics', 'counterexamples', 'conclusion', 'applies', 'gaps', 'reasoning', 'literature', 'measurement'],
  // 技术储备池。状态、暂停与否、入池依据和版次都由服务端记，不收。
  techCard: ['title', 'problem', 'applies', 'excludes', 'env', 'preconditions', 'principle', 'metrics', 'comparison', 'recheck', 'note'],
  techRecord: ['kind', 'scenario', 'criterion', 'verdict', 'text'],
  techAdoption: ['summary', 'scenario', 'env', 'scale', 'why', 'expected'],
  techVisit: ['outcome', 'actual', 'difference', 'defect', 'reproduce'],
}

const needs = (fields: string[], message: string, next?: string) =>
  new ServiceError('NEEDS_INPUT', message, { fields, next: next ?? '补齐或更正列出的字段后重发，可以沿用同一个请求编号。' })

/** 不在白名单里的字段一律拒收，并说明它们为什么不能写。 */
export function rejectUnknown(type: string, fields: Record<string, unknown>): void {
  const allowed = WHITELIST[type] ?? []
  const extra = Object.keys(fields).filter(k => !allowed.includes(k))
  if (!extra.length) return
  throw new ServiceError('FORBIDDEN_FIELD', `这些字段不能写入：${extra.join('、')}。验证状态由结果计算；授权、删除和覆盖历史没有写入接口。`, {
    fields: extra,
    next: '去掉这些字段后，用新的请求编号重发。需要负责人决定的事，请负责人在工作台确认。',
  })
}

export function str(src: Record<string, unknown>, name: string, label: string, required = false, max = MAX.text): string | null {
  const v = src[name]
  if (v === undefined || v === null) {
    if (required) throw needs([name], `缺少${label}（${name}）。`)
    return null
  }
  if (typeof v !== 'string') throw needs([name], `${label}（${name}）必须是文字。`)
  const t = v.trim()
  if (!t) {
    if (required) throw needs([name], `缺少${label}（${name}）。`)
    return null
  }
  if (t.length > max) throw needs([name], `${label}（${name}）超过 ${max} 字。`)
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(t)) throw needs([name], `${label}（${name}）含有控制字符。`)
  return t
}

export function strList(src: Record<string, unknown>, name: string, label: string, max = MAX.list): string[] {
  const v = src[name]
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs([name], `${label}（${name}）必须是文字数组。`)
  const out: string[] = []
  v.forEach((item, i) => {
    if (typeof item !== 'string' || !item.trim()) throw needs([name], `${label}（${name}）第 ${i + 1} 项不是文字。`)
    const t = item.trim()
    if (t.length > MAX.text) throw needs([name], `${label}（${name}）第 ${i + 1} 项过长。`)
    if (!out.includes(t)) out.push(t)
  })
  if (out.length > max) throw needs([name], `${label}（${name}）超过 ${max} 项。`)
  return out
}

function oneOf<T extends string>(src: Record<string, unknown>, name: string, label: string, values: readonly T[], fallback?: T): T {
  const v = src[name]
  if (v === undefined || v === null || v === '') {
    if (fallback !== undefined) return fallback
    throw needs([name], `缺少${label}（${name}），可选：${values.join('、')}。`)
  }
  if (typeof v !== 'string' || !values.includes(v as T)) throw needs([name], `${label}（${name}）只能是：${values.join('、')}。`)
  return v as T
}

/** needsOwnerDecision：助手可以提请负责人决定，只有负责人能取消这个标记。 */
export function needsOwnerFlag(src: Record<string, unknown>, head: RecordHead | null, actor: Actor): boolean {
  const v = src.needsOwnerDecision
  const current = head?.needsOwnerDecision ?? false
  if (v === undefined) return current
  if (typeof v !== 'boolean') throw needs(['needsOwnerDecision'], 'needsOwnerDecision 只能是 true 或 false。')
  if (current && !v && actor.role !== 'owner') throw new ServiceError('NEEDS_OWNER', '这件事已标为需负责人决定，只有负责人能取消这个标记。', { next: '请负责人在工作台确认后，用新的请求编号重发。' })
  return v
}

const ownerOnly = (what: string) => new ServiceError('NEEDS_OWNER', `${what}需要负责人决定，助手不能直接写入。`, { next: OWNER_NEXT })

export function roundFields(raw: Record<string, unknown>, prev: Record<string, unknown> | null): RoundFields {
  const src = { ...(prev ?? {}), ...raw }
  return { title: str(src, 'title', '轮次标题', true, MAX.title)!, goal: str(src, 'goal', '本轮目标') }
}

export function nodeFields(raw: Record<string, unknown>, prev: Record<string, unknown> | null, actor: Actor): NodeFields {
  const src = { ...(prev ?? {}), ...raw }
  const status = oneOf(src, 'status', '节点状态', NODE_STATUS, 'plan')
  const before = (prev as NodeFields | null)?.status
  if (status === 'done' && before !== 'done' && actor.role !== 'owner') throw ownerOnly('把节点置为已完成')
  return {
    title: str(src, 'title', '标题', true, MAX.title)!,
    goal: str(src, 'goal', '目标') ?? '',
    done: str(src, 'done', '完成条件', true)!,
    status,
    work: str(src, 'work', '实际经过'),
    arts: strList(src, 'arts', '产物'),
    gap: str(src, 'gap', '待核实'),
    deps: strList(src, 'deps', '前置节点'),
    dates: str(src, 'dates', '实际起止', false, MAX.title),
  }
}

function optionsOf(src: Record<string, unknown>): CardFields['options'] {
  const v = src.options
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs(['options'], 'options 必须是数组，每项含 name 和 cost。')
  return v.map((o, i) => {
    if (!isObject(o)) throw needs(['options'], `options 第 ${i + 1} 项不是对象。`)
    return { name: str(o, 'name', '候选名称', true, MAX.title)!, cost: str(o, 'cost', '代价') ?? '' }
  })
}

function factsOf(src: Record<string, unknown>): CardFields['facts'] {
  const v = src.facts
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs(['facts'], 'facts 必须是数组，每项含 kind 和 text。')
  return v.map((f, i) => {
    if (!isObject(f)) throw needs(['facts'], `facts 第 ${i + 1} 项不是对象。`)
    return { kind: oneOf(f, 'kind', '依据类型', ['fact', 'guess', 'advice'] as const), text: str(f, 'text', '依据内容', true)! }
  })
}

function algorithmOf(src: Record<string, unknown>): CardFields['algorithm'] {
  const v = src.algorithm
  if (v === undefined || v === null) return null
  if (!isObject(v)) throw needs(['algorithm'], 'algorithm 必须是对象，含 io、steps、example、complexity、edge。')
  return {
    io: str(v, 'io', '输入输出', true)!,
    steps: strList(v, 'steps', '关键步骤'),
    example: str(v, 'example', '可复算的例子', true)!,
    complexity: str(v, 'complexity', '复杂度', true)!,
    edge: str(v, 'edge', '异常与边界', true)!,
  }
}

function casesOf(src: Record<string, unknown>): CardFields['cases'] {
  const v = src.cases
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs(['cases'], 'cases 必须是数组，每项含 key 和 name。')
  const out: { key: string; name: string }[] = []
  v.forEach((c, i) => {
    if (!isObject(c)) throw needs(['cases'], `cases 第 ${i + 1} 项不是对象。`)
    const ck = str(c, 'key', '场景标识', true, 64)!
    const name = str(c, 'name', '场景名称', true, MAX.title)!
    if (!CASE_KEY_RE.test(ck)) throw needs(['cases'], `场景标识（${ck}）只能用小写字母、数字、连字符和下划线，且以字母或数字开头。`)
    if (out.some(x => x.key === ck)) throw needs(['cases'], `场景标识重复：${ck}。`)
    out.push({ key: ck, name })
  })
  if (out.length > 200) throw needs(['cases'], 'cases 超过 200 项。')
  return out
}

/** 卡片对实验室的引用。这里只管形状；题和轮是否存在、读不读得到，由写入时钉版本的那一步校验。 */
function labRefsOf(src: Record<string, unknown>): LabRefInput[] {
  const v = src.labRefs
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs(['labRefs'], 'labRefs 必须是数组，每项含题号 id 和轮次 round，可带 rev。')
  const out: LabRefInput[] = []
  v.forEach((r, i) => {
    if (!isObject(r)) throw needs(['labRefs'], `labRefs 第 ${i + 1} 项不是对象。`)
    const id = str(r, 'id', '题号', true, MAX.key)!
    if (!LAB_SUBJECT_ID.test(id)) throw needs(['labRefs'], `题号（${id}）应形如 S-01。`)
    const round = Number(r.round)
    if (!Number.isInteger(round) || round < 1) throw needs(['labRefs'], 'labRefs 里的 round 必须是不小于 1 的整数。')
    const rev = r.rev === undefined || r.rev === null ? null : Number(r.rev)
    if (rev !== null && (!Number.isInteger(rev) || rev < 1)) throw needs(['labRefs'], 'labRefs 里的 rev 必须是不小于 1 的整数，或为空。')
    if (out.some(x => x.id === id && x.round === round)) throw needs(['labRefs'], `labRefs 重复引用了题 ${id} 的第 ${round} 轮。`)
    out.push({ id, round, rev })
  })
  if (out.length > MAX.list) throw needs(['labRefs'], `labRefs 超过 ${MAX.list} 项。`)
  return out
}

/** 卡片对技术储备池的引用。这里只管形状；储备卡与版次是否存在，由写入时钉版本的那一步校验。 */
export function techRefsOf(src: Record<string, unknown>): TechRefInput[] {
  const v = src.techRefs
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw needs(['techRefs'], 'techRefs 必须是数组，每项含储备卡编号 id 和版次 rev，可带 op。')
  const out: TechRefInput[] = []
  v.forEach((r, i) => {
    if (!isObject(r)) throw needs(['techRefs'], `techRefs 第 ${i + 1} 项不是对象。`)
    const id = str(r, 'id', '储备卡编号', true, MAX.key)!
    if (!TECH_CARD_ID.test(id)) throw needs(['techRefs'], `储备卡编号（${id}）应形如 T-1a2b3c4d。`)
    const rev = Number(r.rev)
    if (!Number.isInteger(rev) || rev < 1) throw needs(['techRefs'], 'techRefs 里的 rev 必须是不小于 1 的整数。')
    const op = r.op === undefined || r.op === null ? undefined : String(r.op)
    if (op !== undefined && !TECH_OP.test(op)) throw needs(['techRefs'], 'techRefs 里的 op 应是 16 位十六进制的操作编号，或为空。')
    if (out.some(x => x.id === id && x.rev === rev)) throw needs(['techRefs'], `techRefs 重复引用了 ${id} 的第 ${rev} 版。`)
    out.push(op === undefined ? { id, rev } : { id, rev, op })
  })
  if (out.length > MAX.list) throw needs(['techRefs'], `techRefs 超过 ${MAX.list} 项。`)
  return out
}

/** labRefs 与 techRefs 此时只校验了形状；写入时由服务端钉住版本。 */
export function cardFields(
  raw: Record<string, unknown>,
  prev: Record<string, unknown> | null,
  head: RecordHead | null,
  actor: Actor,
): Omit<CardFields, 'labRefs' | 'techRefs'> & { labRefs: LabRefInput[]; techRefs: TechRefInput[] } {
  const src = { ...(prev ?? {}), ...raw }
  const decision = oneOf(src, 'decision', '设计决定', ['adopted', 'candidate'] as const)
  const before = (prev as CardFields | null)?.decision
  if (decision === 'adopted' && before !== 'adopted' && head?.needsOwnerDecision && actor.role !== 'owner') throw ownerOnly('把标为需负责人决定的卡改为已采用')
  const selection = str(src, 'choice', '拟选或已选的具体技术名称', false, MAX.title)
  const previous = (prev as CardFields | null)?.choice
  if (selection && prev && (!previous || choiceKey(previous) !== choiceKey(selection))) {
    const missing = ['decision', 'decide', 'cost', 'recheck', 'cases'].filter(k => raw[k] === undefined)
    if (!previous) missing.push(...['nodeId', 'kind', 'purpose', 'constraint'].filter(k => raw[k] === undefined))
    if (raw.options === undefined && !raw.noAlternativeReason) missing.push('options', 'noAlternativeReason')
    if (missing.length) throw needs(missing, '补录旧卡或更换技术时，请核实并明确提交选型字段，不可只改名称。缺少 ' + missing.join('、') + '。')
  }
  if (selection && previous && choiceKey(previous) !== choiceKey(selection)) {
    // 避免把上一方案的实现、对照和外部依据默认算给新方案。原修订完整保留。
    for (const key of ['options', 'noAlternativeReason', 'impl', 'env', 'facts', 'algorithm', 'paths', 'labRefs', 'techRefs']) {
      if (raw[key] === undefined) delete src[key]
    }
  }
  // 老版本可能使用副标题。只补资料时保留原文，修订选型时标题与技术名同步。
  const editsSelection = ['title', 'kind', 'purpose', 'constraint', 'choice', 'decision', 'decide', 'cost', 'recheck', 'options', 'noAlternativeReason', 'algorithm']
  if (previous) editsSelection.push('nodeId', 'cases')
  const validate = !prev || editsSelection.some(key => key in raw && !isDeepStrictEqual(prev[key], raw[key]))
  if (validate && raw.title === undefined && selection) src.title = selection
  const fields = {
    moduleId: str(src, 'moduleId', '所属模块', true, MAX.key)!,
    nodeId: str(src, 'nodeId', '关联节点', false, MAX.key),
    title: str(src, 'title', '技术卡标题', false, MAX.title) ?? '',
    choice: selection ?? undefined,
    noAlternativeReason: str(src, 'noAlternativeReason', '没有可行替代的客观依据'),
    kind: str(src, 'kind', '技术类别', true, MAX.title)!,
    purpose: str(src, 'purpose', '回答的工程问题', true)!,
    constraint: str(src, 'constraint', '当时的约束', true)!,
    decision,
    decide: str(src, 'decide', '选型依据', true)!,
    options: optionsOf(src),
    cost: str(src, 'cost', '付出的代价') ?? '',
    recheck: str(src, 'recheck', '重新评估条件') ?? '',
    impl: str(src, 'impl', '实现状态'),
    env: str(src, 'env', '验证环境'),
    deploy: 'unknown' as const,
    facts: factsOf(src),
    algorithm: algorithmOf(src),
    cases: casesOf(src),
    paths: strList(src, 'paths', '关联文件'),
    labRefs: labRefsOf(src),
    techRefs: techRefsOf(src),
  }
  if (validate) checkSelection(fields)
  if (prev?.nodeId && !fields.nodeId) throw needs(['nodeId'], '技术卡不能取消节点关联，请选择本轮的流程节点。')
  return fields
}

function linkOf(src: Record<string, unknown>): IdeaLink | null {
  const v = src.link
  if (v === undefined || v === null) return null
  if (!isObject(v)) throw needs(['link'], 'link 必须是对象，含 type、id，可带 rev。')
  const type = oneOf(v, 'type', '来源类型', ['project', 'node', 'card', 'report'] as const)
  const id = str(v, 'id', '来源编号', true, MAX.key)!
  const rev = v.rev === undefined || v.rev === null ? null : Number(v.rev)
  if (rev !== null && (!Number.isInteger(rev) || rev < 1)) throw needs(['link'], 'link.rev 必须是不小于 1 的整数，或为空。')
  return { type, id, rev }
}

export function ideaFields(raw: Record<string, unknown>, prev: Record<string, unknown> | null, head: RecordHead | null, actor: Actor): { fields: IdeaFields; decided: boolean } {
  const before = prev as IdeaFields | null
  if (before && raw.text !== undefined && raw.text !== null && str({ text: raw.text }, 'text', '想法原话') !== before.text) {
    throw new ServiceError('FORBIDDEN_FIELD', '想法原话不能改写。要补充就追加一步，把内容写在 note 里。', {
      fields: ['text'],
      next: '去掉 text，在 note 里写补充内容，用新的请求编号重发。',
    })
  }
  const src = { ...(prev ?? {}), ...raw }
  const step = oneOf(src, 'step', '环节', ['提出', '分析', '处理', '落实', '复用', '重开'] as const, '提出')
  let status = oneOf(src, 'status', '想法状态', ['待答', '试验中', '已采纳', '已落实', '暂缓', '不采纳'] as const, '待答')
  if (step === '重开') status = '待答'
  if (DECISIONS.includes(status) && before?.status !== status && head?.needsOwnerDecision && actor.role !== 'owner') throw ownerOnly('改变这条想法的采纳结论')
  return {
    fields: { text: before?.text ?? str(src, 'text', '想法原话', true)!, link: linkOf(src), step, status, note: str(src, 'note', '说明') },
    decided: DECISIONS.includes(status) && before?.status !== status,
  }
}

export function reportFields(raw: Record<string, unknown>, prev: Record<string, unknown> | null): ReportFields {
  const src = { ...(prev ?? {}), ...raw }
  const refs = src.refs
  let out: { id: string; rev: number | null }[] = []
  if (refs !== undefined && refs !== null) {
    if (!Array.isArray(refs)) throw needs(['refs'], 'refs 必须是数组，每项含 id，可带 rev。')
    out = refs.map((r, i) => {
      if (!isObject(r)) throw needs(['refs'], `refs 第 ${i + 1} 项不是对象。`)
      const rev = r.rev === undefined || r.rev === null ? null : Number(r.rev)
      if (rev !== null && (!Number.isInteger(rev) || rev < 1)) throw needs(['refs'], 'refs 里的 rev 必须是不小于 1 的整数，或为空。')
      return { id: str(r, 'id', '引用的编号', true, MAX.key)!, rev }
    })
  }
  return {
    title: str(src, 'title', '报告标题', true, MAX.title)!,
    goal: str(src, 'goal', '本轮目标', true)!,
    result: str(src, 'result', '实际结果', true)!,
    changes: str(src, 'changes', '变更理由', true)!,
    gaps: str(src, 'gaps', '缺口与未测项', true)!,
    decisionsNeeded: str(src, 'decisionsNeeded', '待负责人决定的事项', true)!,
    refs: out,
  }
}

/** 验证结果只新建，不追加。 */
export function resultFields(raw: Record<string, unknown>): ResultFields {
  const rev = raw.cardRev === undefined || raw.cardRev === null ? NaN : Number(raw.cardRev)
  if (!Number.isInteger(rev) || rev < 1) throw needs(['cardRev'], 'cardRev 必须是不小于 1 的整数，指明针对技术卡的第几版。')
  return {
    cardId: str(raw, 'cardId', '技术卡编号', true, MAX.key)!,
    cardRev: rev,
    caseKey: str(raw, 'caseKey', '场景标识', true, 64)!,
    outcome: oneOf(raw, 'outcome', '结果', ['pass', 'fail', 'untested', 'insufficient'] as const),
    env: str(raw, 'env', '验证环境'),
    note: str(raw, 'note', '说明'),
  }
}

export const OUTCOME_LABEL: Record<Outcome, string> = { pass: '通过', fail: '失败', untested: '未测', insufficient: '证据不足' }
export const NODE_STATUS_LABEL: Record<NodeStatus, string> = { plan: '计划中', doing: '进行中', done: '已完成' }
export const IDEA_STEP_LABEL: Record<IdeaStep, string> = { 提出: '提出', 分析: '分析', 处理: '处理', 落实: '落实', 复用: '复用', 重开: '重开' }
