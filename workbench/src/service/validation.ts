// 验证状态由各场景的结果计算。卡上不存汇总，也不能直接写。
import { ServiceError } from './errors.ts'
import { key } from './ids.ts'
import { BUCKETS, type CardFields, type CaseState, type RecordHead, type ResultFields, type Revision, type Tx, type Validation, type ValidationStatus } from './types.ts'

export type ReadTx = Pick<Tx, 'get' | 'list'>
type CaseDef = { key: string; name: string }
type ResultLike = { fields: ResultFields; at: string; evidence: string[] }

/**
 * 纯函数。results 按登记先后给出，同一场景以最后一次为准。
 * stale：当前修订没有结果而旧修订有，改动后需要复核。
 */
export function computeValidation(cases: ReadonlyArray<CaseDef>, results: ReadonlyArray<ResultLike>, stale: boolean): Validation {
  const states: CaseState[] = cases.map(c => ({ key: c.key, name: c.name, outcome: null, evidence: [], at: null }))
  for (const r of results) {
    const s = states.find(x => x.key === r.fields.caseKey)
    if (!s) continue
    s.outcome = r.fields.outcome
    s.evidence = [...r.evidence]
    s.at = r.at
  }
  const count = (o: NonNullable<CaseState['outcome']>) => states.filter(s => s.outcome === o).length
  const passed = count('pass')
  const failed = count('fail')
  const untested = count('untested') + states.filter(s => s.outcome === null).length
  const insufficient = count('insufficient')
  const total = cases.length
  let status: ValidationStatus
  if (total === 0) status = '未测'
  else if (failed > 0) status = '验证不通过'
  else if (passed === total) status = '验证通过'
  else status = '待验证'
  return { status, stale, passed, failed, untested, insufficient, total, cases: states }
}

/** 针对某张卡某一版的结果。结果只新建，所以只看第 1 版的修订；cardRev 为 null 时不限版本。 */
function resultsOf(tx: ReadTx, projectId: string, cardId: string, cardRev: number | null): Revision[] {
  return tx
    .list<Revision>(BUCKETS.revisions)
    .filter(r => r.projectId === projectId && r.type === 'result' && r.rev === 1)
    .filter(r => {
      const f = r.fields as ResultFields
      return f.cardId === cardId && (cardRev === null || f.cardRev === cardRev)
    })
}

/** 在调用方的读事务里，按卡的指定修订计算；不给 rev 用当前版本。卡不存在时抛 NOT_FOUND。 */
export function validationFor(tx: ReadTx, projectId: string, cardId: string, rev?: number): Validation {
  const head = tx.get<RecordHead>(BUCKETS.records, key(projectId, cardId))
  if (!head || head.type !== 'card') throw new ServiceError('NOT_FOUND', `项目 ${projectId} 里没有技术卡 ${cardId}。`)
  const r = rev ?? head.rev
  const revision = tx.get<Revision>(BUCKETS.revisions, key(projectId, cardId, r))
  if (!revision) throw new ServiceError('NOT_FOUND', `技术卡 ${cardId} 没有第 ${r} 版。`)
  return computeFromRevision(tx, revision)
}

export function computeFromRevision(tx: ReadTx, revision: Revision): Validation {
  const cases = (revision.fields as CardFields).cases ?? []
  const mine = resultsOf(tx, revision.projectId, revision.id, revision.rev).map(r => ({ fields: r.fields as ResultFields, at: r.at, evidence: r.evidence }))
  const earlier = revision.rev > 1 && resultsOf(tx, revision.projectId, revision.id, null).some(r => (r.fields as ResultFields).cardRev < revision.rev)
  return computeValidation(cases, mine, mine.length === 0 && earlier)
}

/** 针对某张卡某一版的全部结果修订，按登记先后。 */
export function outcomesOf(tx: ReadTx, revision: Revision): Revision[] {
  return resultsOf(tx, revision.projectId, revision.id, revision.rev)
}
