import {
  BUCKETS,
  type Actor,
  type Tx,
  type TechReadInput,
  type TechReadOutput,
  type TechSearchInput,
  type TechSearchOutput,
  type TechRevision,
  type TechSection,
  type TechItem,
  type TechCard,
  type LabSubject,
  type LabSubjectRevision,
  type LabRoundRevision,
  type TechAdoption,
  type TechVisit,
  type RecordHead,
} from './types.ts'
import {
  cardOf,
  clip,
  versionFor,
  lineOf,
  revisionsOf,
  pauseOf,
  poolIndex,
  isRemote,
  TECH_LABEL,
  type TechField,
  type PoolIndex,
} from './pool-core.ts'
import { key, TECH_CARD_ID, TECH_OP, sha256Hex, stableStringify } from './ids.ts'
import { optString, requireString, needs } from './input.ts'
import { ServiceError } from './errors.ts'
import { tierOf } from './lab.ts'
import { categories, classifyWithReasons } from './pool-category.ts'

type Reader = Pick<Tx, 'get' | 'list'>
const endpoint = 'workbench' as const
// Count MCP content including JSON escaping and the continuation cursor.
const fits = (page: unknown, limit = 8192) =>
  Buffer.byteLength(
    JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(page) }], isError: false }),
  ) <= limit
const invalid = () => needs(['cursor'], '游标无效、已过期或数据已变化，请重新查询。')
const sizeError = () => needs(['section'], '本页元数据过长，请缩小查询范围。')
function pagination(raw: unknown, scope: unknown) {
  const k = sha256Hex(stableStringify(scope)).slice(0, 24)
  const now = Date.now()
  const encode = (i: number, f = 0, o = 0) =>
    Buffer.from(JSON.stringify({ v: 1, k, i, f, o, t: now })).toString('base64url')
  if (raw === undefined) return { encode, i: 0, f: 0, o: 0 }
  if (typeof raw !== 'string' || raw.length > 320 || !/^[\w-]+$/.test(raw)) throw invalid()
  try {
    const p = JSON.parse(Buffer.from(raw, 'base64url').toString())
    if (
      p.v !== 1 ||
      p.k !== k ||
      ![p.i, p.f, p.o, p.t].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      p.t > now ||
      now - p.t > 600000
    )
      throw invalid()
    return { encode, i: Number(p.i), f: Number(p.f), o: Number(p.o) }
  } catch {
    throw invalid()
  }
}

// Keep Latin words and numbers intact. Adjacent Han characters form overlapping bigrams.
function terms(text: string, indexing = false) {
  const tokens = new Set<string>()
  for (const word of text
    .normalize('NFKC')
    .toLowerCase()
    .match(
      /\p{Script=Han}+|[a-z]+(?:\+\+|#)(?:\d+(?:\.\d+)*)?|[a-z0-9]+(?:[.+#_-][a-z0-9]+)*|[\p{L}\p{N}]+/gu,
    ) ?? []) {
    if (!/^\p{Script=Han}/u.test(word)) {
      tokens.add(word)
      // C++ should find C++17, while a query for C++17 must not select a C++20-only card.
      const language = indexing && word.match(/^([a-z]+(?:\+\+|#))\d/)
      if (language) tokens.add(language[1])
      continue
    }
    const chars = Array.from(word)
    if (chars.length === 1) tokens.add(word)
    for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1] + chars[i])
  }
  return [...tokens]
}
const weights = {
  title: 6,
  problem: 3,
  applies: 3,
  env: 2,
  preconditions: 2,
  principle: 1,
  metrics: 1,
  comparison: 1,
  recheck: 1,
  excludes: 0,
}
const names = Object.keys(weights) as TechField[]
type Index = Map<string, Set<TechField>>
// Bounded, process-local cache of tokens. Never send queries or text to an index service.
const indexes = new Map<string, { idx: Index; labels: Map<string, string> }>()
let entries = 0
function tokenize(r: TechRevision) {
  const cacheKey = r.op + sha256Hex(JSON.stringify(r.fields))
  const hit = indexes.get(cacheKey)
  if (hit) return hit
  const idx: Index = new Map()
  for (const name of names)
    for (const term of terms(r.fields[name], true)) {
      if (!idx.has(term)) idx.set(term, new Set())
      idx.get(term)!.add(name)
    }
  const indexed = { idx, labels: classifyWithReasons(r.fields) }
  indexes.set(cacheKey, indexed)
  entries += idx.size
  while (entries > 120000 || indexes.size > 256) {
    const oldest = indexes.keys().next().value!
    entries -= indexes.get(oldest)!.idx.size
    indexes.delete(oldest)
  }
  return indexed
}
function criteria(raw: unknown, k: string) {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 20) throw needs([k], k + ' 最多 20 项。')
  return raw.map((t) => {
    const label = requireString(t, k, '检索条件')
    return { label, words: terms(label) }
  })
}
function evidence(index: PoolIndex, revs: TechRevision[], head: TechRevision) {
  const line = lineOf(revs, head.op)
  const ops = new Set(line.map((v) => v.op))
  const checks = index.records.filter((r) => ops.has(r.revOp) && r.kind !== 'impl')
  const adoptions = new Set(index.adoptions.filter((a) => ops.has(a.revOp)).map((a) => a.id))
  const visits = index.visits.filter((v) => adoptions.has(v.adoptionId))
  const measured = line.some((r) => r.basis?.rounds.length) || checks.some((r) => r.verdict === 'pass')
  const practice = visits.some((v) => v.outcome === 'confirmed' || v.outcome === 'partial')
  const checkedAt =
    [...checks, ...visits]
      .map((r) => r.at)
      .sort()
      .at(-1) ?? null
  return { evidence: (practice ? '实践' : measured ? '实测' : '推演') as TechItem['evidence'], checkedAt }
}
const evidenceRank = { 实践: 2, 实测: 1, 推演: 0 }
function byEvidence(a: TechItem, b: TechItem) {
  return (
    evidenceRank[b.evidence] - evidenceRank[a.evidence] ||
    (b.checkedAt ?? '').localeCompare(a.checkedAt ?? '')
  )
}
export function techSearch(tx: Reader, actor: Actor, input: TechSearchInput): TechSearchOutput {
  const category = optString(input.category, 'category', 40)
  if (category && category !== '全部' && !categories.includes(category))
    throw needs(['category'], '请用分类名筛选，或传「全部」查看分类计数。')
  const query = category
    ? (optString(input.query, 'query', 200) ?? '')
    : requireString(input.query, 'query', '要查找的问题')
  const env = optString(input.env, 'env', 500)
  const constraints = criteria(input.constraints, 'constraints')
  const goals = criteria(input.goals, 'goals')
  const includePaused = input.includePaused ?? false
  if (typeof includePaused !== 'boolean')
    throw needs(['includePaused'], '请用布尔值表示是否包含暂停推荐的卡。')
  const limit = Number.isSafeInteger(input.limit) && input.limit! > 0 ? Math.min(input.limit!, 10) : 3
  const words = terms(query),
    environment = terms(env || '')
  const index = poolIndex(tx)
  const versions = Map.groupBy(tx.list<TechRevision>(BUCKETS.techRevisions), (v) => v.id)
  const docs = tx.list<TechCard>(BUCKETS.techCards).flatMap((card) => {
    const revs = versions.get(card.id) ?? []
    const head = revs.find((v) => v.op === card.head)
    if (!head) return []
    const indexed = tokenize(head)
    return !category || category === '全部' || indexed.labels.has(category)
      ? [{ head, revs, ...indexed }]
      : []
  })
  const freq = new Map(
    words.map((word) => [
      word,
      Math.log1p(docs.length / Math.max(1, docs.filter((d) => d.idx.has(word)).length)),
    ]),
  )
  const matches: { score: number; item: TechItem; op: string }[] = []
  const counts: Record<string, number> = {}
  for (const { head, revs, idx, labels } of docs) {
    const { id, rev, fields } = head
    const hits = new Set<TechField>(),
      found: string[] = []
    const exact = id.toLowerCase() === query.toLowerCase()
    let score = exact ? 100000 : query ? 0 : 1
    for (const word of words) {
      const refs = idx.get(word)
      if (!refs) continue
      let positive = false
      for (const name of refs)
        if (weights[name]) {
          hits.add(name)
          positive = true
          score += weights[name] * freq.get(word)!
        }
      if (positive) found.push(word)
    }
    if (!score) continue
    if (
      [...constraints, ...goals].some(
        (c) => c.words.length && c.words.every((w) => idx.get(w)?.has('excludes')),
      )
    )
      continue
    const unknown = constraints
      .filter((c) => !c.words.length || !c.words.every((w) => idx.has(w)))
      .map((c) => clip(c.label, 40))
    for (const w of environment) if (idx.get(w)?.has('env') || idx.get(w)?.has('preconditions')) score += 2
    for (const goal of goals) for (const w of goal.words) if (idx.has(w)) score++
    const { paused } = pauseOf(index, revs, head)
    if (paused && !includePaused) continue
    const places = [...hits]
      .sort((a, b) => weights[b] - weights[a])
      .slice(0, 3)
      .map((n) => TECH_LABEL[n])
      .join('、')
    if (category === '全部') for (const name of labels.keys()) counts[name] = (counts[name] ?? 0) + 1
    const match = exact ? '卡号一致' : query ? places + '命中「' + found.slice(0, 8).join('、') + '」' : ''
    const label = category && category !== '全部' ? category : labels.keys().next().value
    const why = clip(
      [label && category ? label + ' · ' + labels.get(label) : '', match].filter(Boolean).join('，'),
      120,
    )
    const item: TechItem = {
      id,
      rev,
      op: head.op,
      categories: [...labels.keys()],
      title: clip(fields.title, 80),
      why,
      limit: clip(fields.excludes.split(/[。！？；\n]/u)[0] || fields.excludes, 100),
      ...evidence(index, revs, head),
      unknown,
      ...(paused ? { paused: true as const } : {}),
    }
    matches.push({ score, item, op: head.op })
  }
  matches.sort(
    (a, b) =>
      Number(!!a.item.paused) - Number(!!b.item.paused) ||
      b.score - a.score ||
      (!query && byEvidence(a.item, b.item)) ||
      a.item.id.localeCompare(b.item.id),
  )
  const total = matches.length
  const {
    i: start,
    f,
    o,
    encode,
  } = pagination(input.cursor, [
    'search',
    actor.id,
    query,
    category ?? null,
    env,
    constraints,
    goals,
    includePaused,
    matches.map((m) => m.op),
  ])
  if (input.cursor !== undefined && (start >= total || f || o)) throw invalid()
  const make = (items: TechItem[]): TechSearchOutput => ({
    endpoint,
    items,
    total,
    ...(category === '全部' && start === 0 ? { categoryCounts: counts } : {}),
    ...(!total ? { message: '没有符合当前检索条件的技术储备卡。' } : {}),
    ...(start + items.length < total ? { nextCursor: encode(start + items.length) } : {}),
  })
  const items: TechItem[] = []
  for (const { item } of matches.slice(start, start + limit)) {
    if (!fits(make([...items, item]), 4096)) {
      if (items.length) break
      item.why = clip(item.why, 50)
      item.limit = clip(item.limit || '', 40)
      item.unknown = item.unknown.map((s) => clip(s, 12))
      if (!fits(make([item]), 4096)) throw sizeError()
    }
    items.push(item)
  }
  return make(items)
}

// A logical row can cross pages. Offset counts Unicode code points, never UTF-16 half-pairs.
type Parts = Record<string, string>
type Row = { parts: Parts; [k: string]: unknown }
type Envelope = (data: unknown, nextCursor?: string) => TechReadOutput
function rowsPage(rows: Row[], page: ReturnType<typeof pagination>, wrap: Envelope, single = false) {
  const { i, f, o, encode } = page
  if ((i && i >= rows.length) || (!rows.length && (f || o))) throw invalid()
  const items: Row[] = []
  const pack = (row: Row | undefined, cursor?: string) =>
    wrap(single ? row : { total: rows.length, items: row ? [...items, row] : items }, cursor)
  for (let n = i; n < rows.length; n++) {
    const row = rows[n]
    const pairs = Object.entries(row.parts)
    const field = n === i ? f : 0,
      offset = n === i ? o : 0
    if (field >= pairs.length && (field || offset)) throw invalid()
    const rest = Object.fromEntries(pairs.slice(field))
    if (offset) {
      const [k, v] = pairs[field]
      const chars = Array.from(v)
      if (offset >= chars.length) throw invalid()
      rest[k] = chars.slice(offset).join('')
    }
    const full = { ...row, parts: rest }
    const next = n + 1 < rows.length ? encode(n + 1) : undefined
    if (fits(pack(full, next))) {
      if (single) return pack(full)
      items.push(full)
      continue
    }
    if (items.length) return pack(undefined, encode(n))
    const partial: Parts = {}
    for (let j = field; j < pairs.length; j++) {
      const k = pairs[j][0],
        chars = Array.from(rest[k])
      const start = j === field ? offset : 0
      const cut = (len: number) => {
        const used = len + start
        const done = len === chars.length
        const cursor = done ? (j + 1 < pairs.length ? encode(n, j + 1) : next) : encode(n, j, used)
        return pack(
          {
            ...row,
            parts: { ...partial, [k]: chars.slice(0, len).join('') },
            more: { field: k, offset: used },
          },
          cursor,
        )
      }
      if (fits(cut(chars.length))) {
        partial[k] = rest[k]
        continue
      }
      let lo = 0,
        hi = chars.length - 1
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (fits(cut(mid))) lo = mid
        else hi = mid - 1
      }
      if (lo) return cut(lo)
      if (Object.keys(partial).length) return pack({ ...row, parts: partial }, encode(n, j))
      throw sizeError()
    }
    throw sizeError()
  }
  return pack(undefined)
}
function visible(tx: Reader, actor: Actor, project: TechAdoption['project']) {
  const { projectId, cardId } = project
  if (actor.projectIds !== '*' && !actor.projectIds.includes(projectId)) return false
  if (tx.get<{ restricted: boolean }>('projectMarks', projectId)?.restricted) return false
  const head = tx.get<RecordHead>(BUCKETS.records, key(projectId, cardId))
  return head?.type === 'card' && head.level === '普通'
}
function sourcePage(
  tx: Reader,
  actor: Actor,
  first: TechRevision,
  target: TechRevision,
  page: ReturnType<typeof pagination>,
  wrap: Envelope,
) {
  const { i, f, o, encode } = page
  const remote = isRemote(tx, first.op)
  const basis = first.basis
  const origin = target.origin
  const project = origin.project
  const canReadLab = !remote && (actor.projectIds === '*' || actor.projectIds.length > 0)
  const subject =
    canReadLab && basis ? tx.get<LabSubject>(BUCKETS.labSubjects, key(basis.subject)) : undefined
  const authorized = subject && (actor.projectIds === '*' || subject.level === '普通')
  const prompt =
    authorized && basis
      ? tx.get<LabSubjectRevision>(BUCKETS.labSubjectRevisions, key(basis.subject, basis.subjectRev))
      : undefined
  const rows = origin.lab
  if ((i >= rows.length && i) || f) throw invalid()
  const info = {
    op: first.op,
    ...(remote ? { remote: true, next: '来源在其他设备，本机仅保留受控编号。' } : {}),
    ...(project && authorized && visible(tx, actor, project) ? { project } : {}),
    ...(basis ? { basis } : {}),
  }
  const lab: object[] = []
  const note = Array.from(origin.note || '')
  if (o > note.length || (i && o)) throw invalid()
  const data = (text: string | null) => ({ ...info, note: text, lab })
  let text = note.slice(o).join('') || null
  if (!i && text && !fits(wrap(data(text), encode(0, 0, note.length)))) {
    let end = o + 1
    while (end < note.length && fits(wrap(data(note.slice(o, end + 80).join('')), encode(0, 0, end + 80))))
      end += 80
    return wrap(data(note.slice(o, end).join('')), encode(0, 0, end))
  }
  if (i) text = null
  for (let n = i; n < rows.length; n++) {
    const r = rows[n]
    const experiment =
      prompt && n < 8 && r.id === basis?.subject
        ? tx.get<LabRoundRevision>(BUCKETS.labRoundRevisions, key(r.id, r.round, r.rev))
        : undefined
    const extra =
      experiment && prompt
        ? {
            title: clip(prompt.fields.title, 80),
            scenario: clip(experiment.fields.scenario || prompt.fields.scenario, 80),
            tier: tierOf(experiment.fields, experiment.evidence),
          }
        : {}
    lab.push({ ...r, ...extra })
    if (!fits(wrap(data(text), n + 1 < rows.length ? encode(n + 1) : undefined))) {
      lab.pop()
      if (!lab.length) {
        if (text) return wrap(data(text), encode(0, 0, note.length))
        lab.push(r)
        if (!fits(wrap(data(text), encode(n + 1)))) throw sizeError()
        return wrap(data(text), n + 1 < rows.length ? encode(n + 1) : undefined)
      }
      return wrap(data(text), encode(n))
    }
  }
  return wrap(data(text))
}

const segments = {
  overview: ['title', 'problem', 'applies', 'excludes', 'recheck'],
  env: ['env', 'preconditions'],
  principle: ['principle'],
  comparison: ['comparison'],
  metrics: ['metrics'],
} as const
const sections = new Set<TechSection>([
  'overview',
  'env',
  'principle',
  'comparison',
  'metrics',
  'records',
  'feedback',
  'history',
  'source',
])
const newest = (a: { at: string; id: string }, b: { at: string; id: string }) =>
  b.at.localeCompare(a.at) || b.id.localeCompare(a.id)
export function techRead(tx: Reader, actor: Actor, input: TechReadInput): TechReadOutput {
  const { id, rev, op, section, cursor } = input
  if (typeof id !== 'string' || !TECH_CARD_ID.test(id)) throw needs(['id'], '请核对技术储备卡编号。')
  if (!Number.isSafeInteger(rev) || rev < 1) throw needs(['rev'], '请指定要读的版本。')
  if (op !== undefined && (typeof op !== 'string' || !TECH_OP.test(op)))
    throw needs(['op'], '请核对操作编号。')
  if (!sections.has(section)) throw needs(['section'], '请指定要展开的段落。')
  const card = cardOf(tx, id)
  if (!card) throw new ServiceError('NOT_FOUND', '本机未找到这张技术储备卡。')
  const revisions = revisionsOf(tx, id)
  const target = versionFor(revisions, card.head, rev, op, 'rev')
  const line = lineOf(revisions, target.op)
  const onLine = new Set(line.map((r) => r.op))
  const wrap: Envelope = (data, nextCursor) => ({
    endpoint,
    id,
    rev,
    op: target.op,
    section,
    ...(card.head !== target.op ? { current: { rev: card.rev } } : {}),
    data,
    ...(nextCursor ? { nextCursor } : {}),
  })
  const scope = ['read', actor.id, id, rev, target.op, section]
  const page = (snapshot?: unknown) => pagination(cursor, [...scope, snapshot])
  if (section === 'source') return sourcePage(tx, actor, line[0], target, page(), wrap)
  if (section === 'history') {
    const main = new Set(lineOf(revisions, card.head).map((v) => v.op))
    const resolved = new Map(revisions.flatMap((v) => v.resolves.map((op) => [op, v.op] as const)))
    const rows = revisions
      .sort((a, b) => b.rev - a.rev || b.op.localeCompare(a.op))
      .map((r) => ({
        rev: r.rev,
        op: r.op,
        at: r.at,
        actor: r.actor.name,
        line: main.has(r.op),
        ...(card.pending.includes(r.op) ? { pending: true } : {}),
        ...(resolved.has(r.op) ? { resolvedBy: resolved.get(r.op) } : {}),
        parts: { reason: r.reason || '首次收录' },
      }))
    return rowsPage(rows, page(rows.map((r) => r.op)), wrap)
  }
  if (section === 'feedback') {
    const rows: Row[] = []
    const visits = Map.groupBy(tx.list<TechVisit>(BUCKETS.techVisits), (v) => v.adoptionId)
    for (const a of tx
      .list<TechAdoption>(BUCKETS.techAdoptions)
      .filter((a) => a.cardId === id && onLine.has(a.revOp))
      .sort(newest)) {
      const remote = isRemote(tx, a.op)
      const permitted = !remote && visible(tx, actor, a.project)
      if (
        !remote &&
        !permitted &&
        tx.get<{ restricted: boolean }>('projectMarks', a.project.projectId)?.restricted
      )
        continue
      rows.push({
        kind: 'adopt',
        id: a.id,
        rev: a.cardRev,
        at: a.at,
        status: a.status,
        actor: a.actor.name,
        ...(permitted ? { project: a.project } : {}),
        ...(remote ? { remote: true } : {}),
        parts: { ...a.fields },
      })
      for (const v of (visits.get(a.id) || []).sort((a, b) => newest(b, a))) {
        rows.push({
          kind: 'visit',
          id: v.id,
          adoption: a.id,
          outcome: v.outcome,
          at: v.at,
          actor: v.actor.name,
          parts: {
            actual: v.actual,
            ...(v.difference ? { difference: v.difference } : {}),
            ...(v.defect ? { defect: v.defect } : {}),
            ...(v.reproduce ? { reproduce: v.reproduce } : {}),
          },
        })
      }
    }
    return rowsPage(rows, page(rows.map((r) => r.id)), wrap)
  }
  if (section === 'records') {
    const index = poolIndex(tx)
    const issues = new Set(pauseOf(index, revisions, target).open.map((r) => r.id))
    const rows = index.records
      .filter((r) => r.cardId === id && onLine.has(r.revOp))
      .sort(newest)
      .map((r) => ({
        id: r.id,
        rev: r.cardRev,
        kind: r.kind,
        verdict: r.verdict,
        at: r.at,
        actor: r.actor.name,
        evidence: r.evidence.length,
        resolves: r.resolves.slice(0, 10),
        ...(issues.has(r.id) ? { issue: true } : {}),
        parts: {
          ...(r.scenario ? { scenario: r.scenario } : {}),
          ...(r.criterion ? { criterion: r.criterion } : {}),
          text: r.text,
        },
      }))
    return rowsPage(rows, page(rows.map((r) => r.id)), wrap)
  }
  const parts = Object.fromEntries(segments[section].map((k) => [k, target.fields[k]]))
  const row: Row = { parts }
  if (section === 'overview' && !cursor) {
    const { paused, open } = pauseOf(tx, revisions, target)
    row.pending = revisions
      .filter((r) => card.pending.includes(r.op))
      .slice(0, 10)
      .map(({ op, rev, at }) => ({ op, rev, at }))
    row.paused = paused
    // A restricted project may have reported a counterexample. Never copy its description to the overview.
    row.open = open.slice(0, 10).map(({ id, kind, rev, scenario }) => ({
      id,
      kind,
      rev,
      scenario: kind === 'visit' ? null : clip(scenario || '', 40),
    }))
    if (paused) row.next = '在当前适用边界上复测通过后，附实验室证据，用 resolves 指明已关闭的反例。'
  }
  return rowsPage([row], page(), wrap, true)
}
