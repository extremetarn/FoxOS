import { cardProse } from '../src/service/card-prose.mjs'
import { strToU8, zipSync } from 'fflate'
import { checkChoiceName, checkDuplicateSelection, checkSelection, choiceKey } from '../src/service/selection.ts'
export { choiceKey }
import { decision, status, title } from './model.mjs'
import { example } from './example.mjs'
import { desktop, requestDesktop } from './desktop.mjs'

const sessionName = 'foxos.browser'
if (!desktop && location.hash.startsWith('#session=')) {
  sessionStorage.setItem(sessionName, location.hash.slice(9))
  history.replaceState(null, '', '/')
}
async function requestBrowser(route, body) {
  const response = await fetch('/api/' + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + sessionStorage.getItem(sessionName),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  return { status: response.status, data: await response.json() }
}
export async function api(route, body = {}) {
  const response = await (desktop ? requestDesktop : requestBrowser)(route, body)
  const { data } = response
  if (response.status !== 200 || typeof data?.error === 'string') {
    const err = new Error(
      [data?.error || '本机工作台未响应', data?.fields?.join('、'), data?.next].filter(Boolean).join(' · '),
    )
    err.confirmed = response.status < 500
    throw err
  }
  return data
}

export async function getState(projectId) {
  const s = await api('snapshot', { projectId })
  s.projects = s.projects.map((x) => ({ ...x, code: x.id, name: x.title }))
  return s
}
const format = (at) => (at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '未知')
const page = { card: 'cards', node: 'flow', idea: 'ideas', report: 'reports', result: 'reports' }
function nodeTitles(s) {
  return new Map(s.revisions.filter((v) => v.type === 'node').map((v) => [v.id, v.fields.title]))
}
function view(h, v, s, titles) {
  const f = h.type === 'card' ? cardProse(v.fields) : v.fields
  const x = {
    id: h.id,
    code: h.id,
    page: page[h.type],
    type: h.type,
    roundId: h.roundId,
    rev: v.rev,
    level: v.level || h.level,
    reason: v.reason,
    by: v.actor.name,
    at: format(v.at),
    occurredAt: v.eventTime,
    received: v.at,
    sequence: v.sequence,
    raw: v.fields,
    refs: [],
    fields: {},
    evidence: s.attachments.filter((a) =>
      v.evidence.some((ref) => [a.id.toLowerCase(), a.sha256].includes(ref.toLowerCase())),
    ),
  }
  if (h.type === 'card') {
    const a = f.algorithm
    const node = 'nodeId' in f ? f.nodeId : v.rev === h.rev ? h.nodeId : null
    const mod = s.modules.find((m) => m.id === h.moduleId)?.title
    const results = s.revisions.filter(
      (r) => r.type === 'result' && r.fields.cardId === h.id && r.fields.cardRev === v.rev,
    )
    Object.assign(x, {
      title: f.title,
      node,
      nodeLabel: node ? [node, titles.get(node)].filter(Boolean).join(' · ') : '待关联节点',
      kind: f.kind,
      mod,
      choice: f.choice,
      dec: f.decision,
      purpose: f.purpose,
      category: a ? '算法' : '技术',
      body: f.decide,
      cases: v.validation.cases.map((c) => {
        const r = results.findLast((z) => z.fields.caseKey === c.key)
        return [
          c.name,
          c.outcome || 'untested',
          r ? [r.fields.env, r.fields.note, r.actor.name, format(r.at)].filter(Boolean).join(' · ') : '',
          c.key,
          r?.id,
        ]
      }),
      validation: v.validation,
      fields: {
        技术类别: f.kind,
        选型决定: decision({ dec: f.decision }),
        节点问题: f.purpose,
        当时约束: f.constraint,
        选型依据: f.decide,
        备选与代价: f.options?.map((o) => o.name + ' · ' + o.cost).join('\n'),
        无备选原因: f.noAlternativeReason,
        采用代价: f.cost,
        重新评估: f.recheck,
        归档模块: mod,
        实现情况: f.impl,
        验证环境: f.env,
        依据: f.facts
          ?.map((o) => (({ fact: '事实', guess: '推断', advice: '建议' })[o.kind] || o.kind) + ' · ' + o.text)
          .join('\n'),
        输入与输出: a?.io,
        算法步骤: a?.steps?.join('\n'),
        示例: a?.example,
        复杂度: a?.complexity,
        边界: a?.edge,
        关联文件: f.paths?.join('\n') || '覆盖未知',
        思维实验: f.labRefs?.map((r) => r.id + ' · 第 ' + r.round + ' 轮 · 第 ' + r.rev + ' 版').join('\n'),
        技术储备卡: f.techRefs?.map((r) => r.id + ' · 第 ' + r.rev + ' 版').join('\n'),
      },
    })
    if (x.node) x.refs.push({ id: x.node })
  } else if (h.type === 'node') {
    Object.assign(x, {
      t: f.title,
      goal: f.goal,
      st: f.status,
      refs: (f.deps || []).map((id) => ({ id })),
      fields: {
        目标: f.goal,
        完成条件: f.done,
        实际经过: f.work,
        产物: f.arts?.join('、'),
        缺口: f.gap,
        发生时间: format(v.eventTime),
      },
    })
  } else if (h.type === 'idea') {
    Object.assign(x, {
      text: f.text,
      st: f.status,
      fields: { 原始想法: f.text, 当前进展: f.status },
      refs: f.link ? [f.link] : [],
    })
  } else if (h.type === 'report') {
    Object.assign(x, {
      title: f.title,
      body: f.result,
      purpose: f.goal,
      refs: f.refs || [],
      fields: {
        本轮目标: f.goal,
        实际结果: f.result,
        变更理由: f.changes,
        未完成项: f.gaps,
        待决定事项: f.decisionsNeeded,
      },
    })
  } else if (h.type === 'result') {
    Object.assign(x, {
      title: f.cardId + ' · ' + f.caseKey,
      refs: [{ id: f.cardId, rev: f.cardRev }],
      fields: { 场景: f.caseKey, 验证结果: status[f.outcome], 环境与版本: f.env, 说明: f.note },
    })
  }
  return x
}
const pathKey = (s) => s.replaceAll('\\', '/').replace(/\/$/, '')
export function getProject(s, route) {
  if (!s?.key) return { local: [], nodes: [], rounds: [] }
  const project = s.projects.find((x) => x.id === s.key)
  const titles = nodeTitles(s)
  const history = new Map()
  // Snapshot revisions follow the store's insertion order, including ties in received timestamps.
  for (const [sequence, v] of s.revisions.entries()) {
    if (!history.has(v.id)) history.set(v.id, [])
    history.get(v.id).push({ ...v, sequence })
  }
  const rounds = s.records
    .filter((x) => x.type === 'round')
    .map((x) => ({ id: x.id, name: history.get(x.id).at(-1).fields.title }))
  const roundId = rounds.find((x) => x.id === route.round)?.id || rounds.at(-1)?.id
  const local = s.records
    .filter((x) => page[x.type])
    .map((h) => {
      let level = '普通'
      const versions = history.get(h.id).map((v) => {
        level = v.level || level
        return view(h, { ...v, level }, s, titles)
      })
      const item = { ...versions.at(-1), versions }
      if (h.type === 'card') item.unread = item.dec === 'adopted' && s.seen?.[h.id] !== item.rev
      if (h.type === 'idea') {
        item.replies = versions
          .slice(1)
          .map((v) => ({ by: v.by, at: v.at, text: v.raw.step + ' · ' + (v.raw.note || v.st) }))
      }
      return item
    })
  const current = local.filter((x) => x.roundId === roundId)
  const nodes = current.filter((x) => x.type === 'node'),
    cards = current.filter((x) => x.type === 'card')
  const review = cards
    .filter(
      (c) =>
        c.validation.stale ||
        s.changes.some(
          (ch) =>
            ch.at > c.received &&
            ch.paths.some((p) =>
              c.raw.paths?.some((q) => pathKey(p) === pathKey(q) || pathKey(p).startsWith(pathKey(q) + '/')),
            ),
        ),
    )
    .map((x) => x.id)
  return {
    ...project,
    key: s.key,
    roundId,
    rounds,
    round: rounds.find((x) => x.id === roundId)?.name,
    local,
    nodes,
    cards,
    review,
    modules: s.modules,
    attachments: s.attachments,
    ideas: current.filter((x) => x.type === 'idea'),
    reports: current.filter((x) => x.type === 'report'),
    edges: nodes.flatMap((n) =>
      n.refs.filter((r) => nodes.some((x) => x.id === r.id)).map((r) => [r.id, n.id]),
    ),
    logs: s.events.map((e) => [
      e.eventTime,
      e.at,
      {
        node: '流程',
        idea: '想法',
        card: '技术卡',
        report: '报告',
        attachment: '附件',
        result: '验证',
        module: '模块',
        round: '轮次',
      }[e.type] || '项目',
      e.text,
      local.some((x) => x.id === e.id) ? e.id : null,
      e.actor.name,
      e.rev,
    ]),
  }
}

export async function send(tool, arg) {
  try {
    return await api(tool, arg)
  } catch (e) {
    if (e.confirmed) throw e
    const result = await api('result', { requestId: arg.requestId }).catch(() => null)
    if (result?.status === 'done') return result.receipt
    if (result?.status === 'rejected') throw Error(result.error?.message || '写入被拒绝')
    if (result?.status === 'not_written') throw Error('本机未收到请求。可以保持内容不变再试。')
    throw Error('写入待确认 · ' + arg.requestId + '。请保持内容不变再试，或在项目设置中查回执。')
  }
}
const lines = (text) =>
  (text || '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
const encode = async (file) => {
  if (file.size > 8388608) throw Error('单附件上限 8 MiB')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let raw = ''
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(raw)
}

export async function save(p, m, f, id) {
  const t = m.type,
    x = m.record,
    val = (k) => String(f.get(k) || '').trim()
  const projectId = p.key,
    roundId = p.roundId,
    title = val('name')
  const base = { projectId, roundId, requestId: id }
  if (val('timeMode') === 'unknown') base.eventTime = null
  if (val('timeMode') === 'custom') base.eventTime = new Date(val('eventTime')).toISOString()
  if (t === 'project' || t === 'round') {
    const key =
      t === 'project'
        ? (await send('register', { requestId: id, type: 'project', key: id, title })).projectId
        : projectId
    const r = await send('register', {
      projectId: key,
      type: 'round',
      requestId: id + '-round',
      key: id + '-round',
      title: t === 'project' ? val('round') : title,
    })
    return { key, roundId: r.id }
  }
  if (t === 'node' && !x) {
    const r = await send('register', {
      ...base,
      type: 'node',
      key: id,
      title,
      goal: val('goal'),
      done: val('done'),
      deps: f.getAll('deps'),
      ...(val('level') !== '普通' ? { level: val('level') } : {}),
    })
    return { page: 'flow', id: r.id }
  }
  const args = { ...base, type: t === 'answer' ? 'idea' : t }
  if (x) Object.assign(args, { id: x.id, baseRev: x.rev, reason: val('reason') || val('step') || '回应想法' })
  const fields = {}
  if (t === 'supplement') {
    if (x?.type !== 'card' || x.choice) throw Error('请从旧版技术卡的最新版本补充资料。')
    if (!val('reason')) throw Error('请填写补充资料的原因。')
    if (!val('impl') && !f.get('file')?.name && (!val('level') || val('level') === x.level))
      throw Error('请补充实现情况、上传证据或调整资料级别。')
    args.type = 'card'
    if (val('impl')) fields.impl = [x.raw.impl, val('impl')].filter(Boolean).join('\n')
  } else if (t === 'card') {
    const nodeId = val('node')
    const node = p.nodes.find((n) => n.id === nodeId)
    if (!node) throw Error('请选择本轮的流程节点。')
    const choice = val('choice')
    const kind = val('kind')
    const options = lines(val('options')).map((row, i) => {
      const [first, ...rest] = row.split('|')
      const name = first.trim(), cost = rest.join('|').trim()
      if (!name || !cost) throw Error('请补全第 ' + (i + 1) + ' 项备选方案的名称和代价，用 | 分隔。')
      return { name, cost }
    })
    const noAlternativeReason = val('noAlternativeReason')
    const names = lines(val('cases'))
    if (new Set(names).size !== names.length) throw Error('场景名称不能重复')
    const cases = names.map((name, i) => ({
      name,
      key: x?.raw.cases?.find((a) => a.name === name)?.key || 'r' + ((x?.rev || 0) + 1) + '-' + (i + 1),
    }))
    Object.assign(fields, {
      nodeId,
      choice,
      options,
      ...(noAlternativeReason || x?.raw.noAlternativeReason ? { noAlternativeReason: noAlternativeReason || null } : {}),
      kind,
      purpose: val('purpose'),
      constraint: val('constraint'),
      decision: val('decision'),
      decide: val('body'),
      cost: val('cost'),
      recheck: val('recheck'),
      cases,
      paths: lines(val('paths')),
    })
    checkChoiceName(choice, kind, val('module'), node.t, fields.purpose, fields.constraint, node.raw.goal)
    checkSelection({ ...fields, title: choice })
    checkDuplicateSelection(
      fields,
      p.cards.filter((c) => c.id !== x?.id && c.node === nodeId).map((c) => ({ id: c.id, fields: c.raw })),
    )
    let mod = p.modules.find((a) => a.title === val('module'))
    if (!mod)
      mod = await send('register', {
        type: 'module',
        projectId,
        requestId: id + '-module',
        key: id + '-module',
        title: val('module'),
        code: val('prefix').toUpperCase(),
      })
    fields.moduleId = mod.id
    const labRefs = f.getAll('labRefs').map((value) => JSON.parse(value))
    if (labRefs.length || x?.raw.labRefs?.length) fields.labRefs = labRefs
    const techRefs = f.getAll('techRefs').map((value) => JSON.parse(value))
    if (techRefs.length || x?.raw.techRefs?.length) fields.techRefs = techRefs
    if (val('category') === '算法')
      fields.algorithm = {
        io: val('io'),
        steps: lines(val('steps')),
        example: val('example'),
        complexity: val('complexity'),
        edge: val('edge'),
      }
    else if (x?.raw.algorithm) fields.algorithm = null
  } else if (t === 'idea') {
    fields.text = val('body')
    fields.link = m.link
      ? { type: m.link.type, id: m.link.id, rev: m.revision }
      : { type: 'project', id: projectId }
  } else if (t === 'answer')
    Object.assign(fields, { note: val('body'), step: val('step'), status: val('status') })
  else if (t === 'node')
    Object.assign(fields, {
      title,
      goal: val('goal'),
      done: val('done'),
      work: val('work'),
      status: val('status'),
    })
  else if (t === 'report')
    Object.assign(fields, {
      title,
      goal: val('goal'),
      result: val('body'),
      changes: val('changes'),
      gaps: val('gaps'),
      decisionsNeeded: val('decisionsNeeded'),
      refs: f.getAll('refs').map((key) => JSON.parse(key)),
    })
  else if (t === 'test') {
    args.type = 'result'
    Object.assign(fields, {
      cardId: m.target.id,
      cardRev: m.target.rev,
      caseKey: m.caseKey,
      outcome: val('outcome'),
      env: val('env'),
      note: val('body'),
    })
  }
  if (val('level') && val('level') !== x?.level && (x || val('level') !== '普通')) args.level = val('level')
  const changed = t === 'card' && x?.raw.choice && choiceKey(x.raw.choice) !== choiceKey(fields.choice)
  if (x?.evidence?.length && !changed) args.evidence = x.evidence.map((a) => a.sha256)
  const file = f.get('file')
  if (file?.name) {
    const result = await send('attach', {
      projectId,
      requestId: id + '-file',
      name: file.name,
      contentBase64: await encode(file),
    })
    args.evidence = [...new Set([...(args.evidence || []), result.sha256])]
  }
  const record = await send('write', { ...args, fields })
  if (t === 'test') return { page: 'cards', id: m.target.id, rev: m.target.rev }
  return { page: page[args.type], id: record.id, rev: record.rev }
}
export const installExample = () => example(send)

export function saveFile(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[\\/:*?"<>|]/g, '_')
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
async function evidence(projectId, sha256) {
  const { base64 } = await api('evidence', { projectId, sha256 })
  return Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
}
export async function download(key, meta) {
  saveFile(await evidence(key, meta.sha256), meta.name)
}
export async function downloadLab(meta) {
  const { base64 } = await api('evidence', { lab: true, sha256: meta.sha256 })
  saveFile(
    Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0)),
    meta.name,
  )
}
// Treat all authored content as text, including attachment names and Markdown image syntax.
function md(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_\[\]#|~]/g, '\\$&')
    .replace(/\r?\n/g, '  \n  ')
}
function readingCopy(project, data) {
  const headings = {
    round: '开发轮次',
    node: '项目流程',
    card: '技术档案',
    idea: '想法记录',
    result: '验证记录',
    report: '阶段报告',
  }
  const heads = new Map(data.records.map((h) => [h.id, h]))
  const lines = [
    '# ' + md(project.title),
    [project.id, project.restricted ? '受限项目' : '', '本地档案', '导出于 ' + new Date().toISOString()]
      .filter(Boolean)
      .join(' · '),
    '按接收顺序列出各版记录。完整字段、事件和附件摘要见 [项目清单](manifest.json)。',
  ]
  const titles = nodeTitles(data)
  const levels = new Map()
  for (const row of data.revisions) {
    const head = heads.get(row.id)
    const level = row.level || levels.get(row.id) || '普通'
    levels.set(row.id, level)
    const item = view(head, { ...row, level }, data, titles)
    const name = row.type === 'round' ? row.fields.title : title(item)
    lines.push(
      '## ' + headings[row.type] + ' · ' + row.id + ' r' + row.rev + '　' + md(name),
      [md(row.actor.name), level, '发生于 ' + (row.eventTime || '未知'), '接收于 ' + row.at, row.code]
        .filter(Boolean)
        .join(' · '),
    )
    const fields = { 流程节点: item.nodeLabel, ...item.fields }
    if (row.reason) fields['修订原因'] = row.reason
    if (row.type === 'idea' && item.raw.note) fields[item.raw.step] = item.raw.note
    if (row.type === 'node') fields['状态'] = status[item.st]
    if (row.type === 'card') {
      fields['验证汇总'] = row.validation.status
      fields['应测场景'] = item.cases.map(([name, outcome]) => name + ' · ' + status[outcome]).join('\n')
    }
    if (item.refs.length)
      fields['关联记录'] = item.refs.map((r) => r.id + (r.rev ? ' r' + r.rev : '')).join('、')
    const list = Object.entries(fields)
      .filter(([, v]) => v)
      .map(([key, value]) => '- **' + md(key) + '**　' + md(value))
    for (const a of item.evidence) list.push('- **证据**　[' + md(a.name) + '](evidence/' + a.sha256 + ')')
    if (list.length) lines.push(list.join('\n'))
  }
  if (data.attachments.length)
    lines.push(
      '## 附件索引',
      data.attachments
        .map((a) => '- ' + a.id + '　[' + md(a.name) + '](evidence/' + a.sha256 + ') · ' + a.size + ' B')
        .join('\n'),
    )
  return lines.join('\n\n') + '\n'
}
export async function exportProject(key) {
  const { projects, version, ...data } = await api('snapshot', { projectId: key })
  if (data.key !== key) throw Error('项目不可用')
  const project = projects.find((x) => x.id === key)
  const total = data.attachments.reduce((sum, a) => sum + a.size, 0)
  if (total > 64 * 1024 * 1024) throw Error('本机导出目前限 64 MiB 附件总量，原始记录未变。')
  const files = {
    'manifest.json': strToU8(JSON.stringify({ project, ...data }, null, 2)),
    'README.md': strToU8(readingCopy(project, data)),
  }
  for (const a of data.attachments) {
    files['evidence/' + a.sha256] = await evidence(key, a.sha256)
  }
  saveFile(zipSync(files, { level: 0 }), 'FoxOS-' + key + '.zip')
}
