// 表单在登记模块之前预检。服务端在合并修订字段后按同一套规则校验。
import { ServiceError } from './errors.ts'
import type { CardFields } from './types.ts'

type Selection = Pick<CardFields, 'nodeId' | 'title' | 'choice' | 'kind' | 'purpose' | 'constraint' | 'decide' |
  'cost' | 'options' | 'noAlternativeReason' | 'recheck' | 'cases'>

const needs = (fields: string[], message: string, next = '补齐或更正列出的字段后重发，可以沿用同一个请求编号。') =>
  new ServiceError('NEEDS_INPUT', message, { fields, next })

/** 仅用于识别重复和占位，原文照存。保留 C++、.NET 等技术名中的符号。 */
export const choiceKey = (s: string) => s.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '').toLowerCase()
export const MAX_CHOICE_LENGTH = 80

/** 只比较同节点的其它当前版本。旧记录没有独立的技术名，不能凭标题判重。 */
type Identity = Pick<CardFields, 'choice' | 'purpose'>
export function checkDuplicateSelection(f: Identity, others: { id: string; fields: Identity }[]) {
  if (!f.choice) return
  const name = choiceKey(f.choice)
  const question = (text: string) => choiceKey(text).replace(/[。.!?]+$/u, '')
  const purpose = question(f.purpose)
  const same = others.find(({ fields }) =>
    fields.choice && choiceKey(fields.choice) === name && question(fields.purpose) === purpose,
  )
  if (same) throw needs(['choice', 'purpose'], '这个节点已有同一技术和问题的选型卡 ' + same.id + '。请回读后追加修订，或写明另一个独立问题。')
}

export function checkSelection(f: Selection) {
  const missing: string[] = []
  if (!f.nodeId) missing.push('nodeId')
  if (!f.choice) missing.push('choice')
  if (!f.cost) missing.push('cost')
  if (!f.recheck) missing.push('recheck')
  if (!f.cases.length) missing.push('cases')
  if (!f.options.length && !f.noAlternativeReason) missing.push('options', 'noAlternativeReason')
  if (missing.length) throw needs(missing, '每张技术卡须关联一个流程节点，只说明一项技术选择。缺少 ' + missing.join('、') + '。',
    '先用 read 核对节点。补上具体方案、代价、复评条件和验证场景。填写备选及未选原因，确无替代时只填 noAlternativeReason。')
  const name = f.choice ?? ''
  const choice = choiceKey(name)
  const placeholder = (s: string) => /^(?:无|暂无|待定|待补充?|不适用|未确定|[?？.。…-]+|tbd|todo|n\/?a|none)?$/u.test(choiceKey(s))
  // 拦常见的并列写法，保留 C++、HTTP/2、TCP/IP、B+ 树等名称。
  const list = /[\r\n\u2028\u2029、；;，·]|,\s*(?=\p{L})|\s\+\s|[a-z0-9]\s*\+\s*[a-z]|[a-z0-9+#]\s*(?:与|以及|和|及)\s*[a-z]/iu
  // 识别中文并列时保留“前缀和算法”“位与运算”等单个术语。
  const joined = /(?:[\p{L}\p{N}]{2,}(?:与|以及)|(?:法|协议|算法|模型|框架|数据库|引擎|分析|排序)(?:和|及))[\p{L}\p{N}]{2}/u
  const generic = (s: string) => /^(?:技术|架构决策|技术选型|选型方案|技术方案|功能模块|其他|其它)$/u.test(choiceKey(s))
  if (name.length > MAX_CHOICE_LENGTH) throw needs(['choice'], '技术名称最长 ' + MAX_CHOICE_LENGTH + ' 字，请将可以独立更换的技术分开记录。')
  if (list.test(name.normalize('NFKC')) || joined.test(choice) || generic(name) || !/[\p{L}\p{N}]/u.test(name)) {
    throw needs(['choice'], 'choice 只写一个具体技术名，例如 SQLite、Kahn 拓扑分层。能单独更换的技术请拆卡，备选方案写入 options。')
  }
  if (f.title !== name) throw needs(['title'], '请省略 title，标题只取技术名称。技术特性和理由写入 decide。')
  if (generic(f.kind)) throw needs(['kind'], '请把类别写到具体的技术方向，例如关系数据库、传输协议或图算法。')
  for (const key of ['choice', 'kind', 'purpose', 'constraint', 'decide', 'cost', 'recheck', 'noAlternativeReason'] as const) {
    if (f[key] != null && placeholder(f[key])) throw needs([key], key + ' 需要具体依据。尚未形成选型时，先在流程节点记录待解决的问题。')
  }
  if (choice === choiceKey(f.purpose)) throw needs(['purpose'], '请写明这个节点需要解决的工程问题。')
  if (choice === choiceKey(f.decide) || choiceKey(f.purpose) === choiceKey(f.decide)) {
    throw needs(['decide'], '请说明约束如何影响取舍，不能把方案名或原问题当作选择理由。')
  }
  if (f.options.length && f.noAlternativeReason) {
    throw needs(['options', 'noAlternativeReason'], '有备选时请清空 noAlternativeReason，确无替代时请清空 options 并写明依据。')
  }
  if (f.cases.some(c => placeholder(c.name))) throw needs(['cases'], '请填写能验证这次选择的场景。')
  const seen = new Set([choice])
  for (const option of f.options) {
    const key = choiceKey(option.name)
    if (seen.has(key) || placeholder(option.name) || placeholder(option.cost) || /^(?:不采用|不选|其他方案)$/u.test(key)) {
      throw needs(['options'], '每个备选都应与拟选方案及其他备选不同，并说明它在本节点的局限或未选原因。')
    }
    seen.add(key)
  }
}

export function checkChoiceName(name: string, kind: string, module: string, node: string, purpose: string, constraint: string, goal: string) {
  const key = choiceKey(name)
  if ([module, node, kind].some(label => choiceKey(label) === key)) {
    throw needs(['choice'], '请填写具体的技术或方法名，不能直接使用节点、类别或模块名。')
  }
  // 短目标可能本身就是硬约束（如时延上限）。只拦整段照搬且占正文至少一半的情形。
  const prose = (s: string) => choiceKey(s).replace(/[，。、,.;；:：!?！？]/gu, '')
  const target = prose(goal || '')
  if (target.length < 16) return
  for (const [field, value] of Object.entries({ purpose, constraint })) {
    const body = prose(value)
    if (body.length <= target.length * 2 && body.includes(target)) {
      throw needs([field], field === 'constraint'
        ? '约束大部分重复了节点目标。请写出直接影响本次选择的资源、兼容性或性能限制。'
        : '工程问题大部分重复了节点目标。请只写这项技术要解决的具体问题。')
    }
  }
}
