import { randomUUID } from 'node:crypto'
import { Invalid } from './owner.ts'
import type { Store, Tx } from './store.ts'
import { key, isObject, sha256Hex, stableStringify } from './service/ids.ts'
import { techImport, techExport } from './service/pool-sync.ts'
import { isRemote, lineOf, pauseOf } from './service/pool-core.ts'
import { BUCKETS } from './service/types.ts'
import type {
  TechCard,
  TechRevision,
  TechVisit,
  TechAdoption,
  TechRecord,
  TechPack,
} from './service/types.ts'

// Only the authenticated owner may use these routes. Never expose exchange operations on stdio.
const journal = BUCKETS.exchange
const tag = 'foxos-pool-v1'
const maxBytes = 11 * 1024 * 1024
type Reader = Pick<Tx, 'get' | 'list'>
// A cache lasts for one SQLite read transaction. Avoid parsing all versions once per card.
function cached(tx: Reader): Reader {
  const rows = new Map<string, unknown[]>()
  return {
    get: tx.get,
    list<T>(bucket: string) {
      if (!rows.has(bucket)) rows.set(bucket, tx.list(bucket))
      return rows.get(bucket) as T[]
    },
  }
}
function poolIndex(tx: Reader, version: string, picker: boolean) {
  const waiting = Map.groupBy(
    tx.list<TechAdoption>('techAdoptions').filter((a) => a.status === 'pending'),
    (a) => a.cardId,
  )
  const versions = Map.groupBy(tx.list<TechRevision>('techRevisions'), (v) => v.id)
  const items = tx
    .list<TechCard>('techCards')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((card) => {
      const all = versions.get(card.id) || []
      const head = all.find((v) => v.op === card.head)
      const pending = waiting.get(card.id) || []
      return {
        id: card.id,
        rev: card.rev,
        op: card.head,
        title: card.title,
        ...(picker
          ? {
              versions: all
                .map((v) => ({ op: v.op, rev: v.rev, title: v.fields.title, current: v.op === card.head }))
                .sort((a, b) => b.rev - a.rev),
            }
          : {}),
        paused: !head || pauseOf(tx, all, head).paused,
        waiting: pending.length,
        followups: [...new Map(pending.map((a) => [a.revOp, { rev: a.cardRev, op: a.revOp }])).values()],
      }
    })
  return { version, items }
}
function poolCard(tx: Reader, arg: Record<string, unknown>) {
  const card = tx.get<TechCard>('techCards', key(arg.id))
  if (!card) return { error: '本机找不到这张储备卡，请核对卡号或同步后重试。' }
  const all = tx.list<TechRevision>('techRevisions').filter((v) => v.id === card.id)
  const branches = all.filter((v) => card.pending.includes(v.op))
  const line = new Set(lineOf(all, card.head).map((v) => v.op))
  const history = all.sort((a, b) => b.rev - a.rev || Number(line.has(b.op)) - Number(line.has(a.op)))
  const revision = history.find(
    (v) =>
      (arg.op ? v.op === arg.op : line.has(v.op)) &&
      (arg.rev === undefined ? v.op === card.head : v.rev === arg.rev),
  )
  if (!revision) return { error: '找不到指定版次，请核对储备卡的版本。' }
  const original = history.find((v) => v.basis)
  const versions = history.map(({ op, rev, at, reason, resolves }) => ({
    op,
    rev,
    at,
    reason,
    resolves,
    branch: !line.has(op),
  }))
  const selected = (row: { cardId: string; revOp: string }) =>
    row.cardId === card.id && row.revOp === revision.op
  // Exchange packs are ordered by operation ID. Insertion order on the receiving device
  // therefore says nothing about when a visit or validation took place.
  const newest = (a: { at: string; id: string }, b: { at: string; id: string }) =>
    b.at.localeCompare(a.at) || b.id.localeCompare(a.id)
  const records = tx.list<TechRecord>('techRecords').filter(selected).sort(newest)
  const visits = new Map<string, TechVisit[]>()
  for (const v of tx.list<TechVisit>('techVisits').sort(newest)) {
    if (!visits.has(v.adoptionId)) visits.set(v.adoptionId, [])
    visits.get(v.adoptionId)!.push(v)
  }
  const adoptions = tx
    .list<TechAdoption>('techAdoptions')
    .filter(selected)
    .sort(newest)
    .map((a) => ({ ...a, local: !isRemote(tx, a.op), visits: visits.get(a.id) || [] }))
  return {
    card,
    revision,
    versions,
    branches,
    records,
    adoptions,
    basis: original?.basis,
    localOrigin: !!original && !isRemote(tx, original.op),
    ...pauseOf(tx, all, revision),
  }
}

function operations(pack: TechPack) {
  return new Set([
    ...pack.revisions.map((x) => x.op),
    ...pack.records.map((x) => x.id),
    ...pack.adoptions.map((x) => x.op),
    ...pack.visits.map((x) => x.id),
  ])
}
function status(tx: Reader, all: Set<string>) {
  const confirmed = new Set(tx.get<string[]>(journal, 'confirmed') || [])
  return { total: all.size, pending: [...all].filter((id) => !confirmed.has(id)).length }
}
function serialize(tx: Tx) {
  let source = tx.get<string>(journal, 'device')
  if (!source) {
    source = randomUUID()
    tx.put(journal, 'device', source)
  }
  const data = { tag, source, pool: techExport(tx) }
  const result = { ...data, digest: sha256Hex(stableStringify(data)) }
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes)
    throw new Invalid('技术池超过 11 MiB，当前手动交换不支持此大小。')
  return result
}
function merge(tx: Tx, pack: unknown) {
  if (
    !isObject(pack) ||
    pack.tag !== tag ||
    typeof pack.source !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(pack.source) ||
    !isObject(pack.pool) ||
    typeof pack.digest !== 'string' ||
    Object.keys(pack).length !== 4
  )
    throw new Invalid('请选择完整的 FoxOS 技术池交换包。')
  if (Buffer.byteLength(JSON.stringify(pack)) > maxBytes)
    throw new Invalid('交换包过大，本机暂支持 11 MiB 以内的文件。')
  const { digest, ...data } = pack
  if (sha256Hex(stableStringify(data)) !== digest)
    throw new Invalid('交换包校验失败，未写入。请重新传输完整文件。')
  if (pack.source === tx.get(journal, 'device')) throw new Invalid('这是本机生成的文件，请导入对端的交换包。')
  const before = operations(techExport(tx))
  const remote = pack.pool as unknown as TechPack
  techImport(tx, remote)
  const after = operations(techExport(tx))
  const confirmed = new Set(tx.get<string[]>(journal, 'confirmed') || [])
  for (const op of operations(remote)) {
    if (!after.has(op)) throw new Invalid('未能完整合并交换包，已撤销本次导入。')
    confirmed.add(op)
  }
  if (confirmed.size !== (tx.get<string[]>(journal, 'confirmed') || []).length)
    tx.put(journal, 'confirmed', [...confirmed])
  return { added: after.size - before.size, ...status(tx, after) }
}
export function techOwner(db: Store, route: string, arg: Record<string, unknown>) {
  if (route === 'poolIndex') return db.read((tx) => poolIndex(cached(tx), db.version(), arg.picker === true))
  if (route === 'poolCard') return db.read((tx) => poolCard(cached(tx), arg))
  if (route === 'poolStatus') return db.read((tx) => status(tx, operations(techExport(tx))))
  if (route === 'poolExport') return db.transact(serialize)
  if (route === 'poolImport') {
    try {
      return db.transact((tx) => merge(tx, arg.pack))
    } catch (e) {
      if (e instanceof Invalid) throw e
      throw new Invalid('交换包包含不完整、冲突或不受支持的记录，已撤销本次导入。')
    }
  }
}
