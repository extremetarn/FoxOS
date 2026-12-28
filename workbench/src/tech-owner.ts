import type { Store, Tx } from './store.ts'
import { key } from './service/ids.ts'
import { classify } from './service/pool-category.ts'
import { isRemote, lineOf, pauseOf } from './service/pool-core.ts'
import type { TechCard, TechRevision, TechVisit, TechAdoption, TechRecord } from './service/types.ts'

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
        categories: head ? classify(head.fields) : [],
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
  if (!card) return { error: '本机找不到这张储备卡，请核对卡号。' }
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
  // Historical rows may have been inserted out of chronological order.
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

export function techOwner(db: Store, route: string, arg: Record<string, unknown>) {
  if (route === 'poolIndex') return db.read((tx) => poolIndex(cached(tx), db.version(), arg.picker === true))
  if (route === 'poolCard') return db.read((tx) => poolCard(cached(tx), arg))
}
