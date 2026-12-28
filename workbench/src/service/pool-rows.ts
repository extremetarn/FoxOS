// Canonical rows for local revisions, evidence and practice records.
import { key } from './ids.ts'
import { BUCKETS, type ActorRef, type TechAdoption, type TechAdoptionStatus, type TechRecord, type TechRevision, type TechVisit, type Tx } from './types.ts'

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const actorRow = (a: ActorRef): ActorRef => ({ id: a.id, name: a.name, role: a.role })
const projectRow = (p: NonNullable<TechRevision['origin']['project']>) => ({ projectId: p.projectId, cardId: p.cardId, cardRev: p.cardRev })
const fieldsRow = (f: TechRevision['fields']) => ({
  title: f.title,
  problem: f.problem,
  applies: f.applies,
  excludes: f.excludes,
  env: f.env,
  preconditions: f.preconditions,
  principle: f.principle,
  metrics: f.metrics,
  comparison: f.comparison,
  recheck: f.recheck,
})

export function revisionRow(r: TechRevision): TechRevision {
  return {
    id: r.id,
    rev: r.rev,
    prevRev: r.prevRev,
    parent: r.parent,
    op: r.op,
    at: r.at,
    eventTime: r.eventTime,
    timeSource: r.timeSource,
    actor: actorRow(r.actor),
    reason: r.reason,
    endpoint: 'workbench',
    requestId: r.requestId,
    code: r.code,
    fields: fieldsRow(r.fields),
    origin: {
      lab: r.origin.lab.map(x => ({ id: x.id, round: x.round, rev: x.rev })),
      project: r.origin.project ? projectRow(r.origin.project) : null,
      note: r.origin.note,
    },
    ...(r.rev === 1 && r.basis
      ? { basis: { subject: r.basis.subject, subjectRev: r.basis.subjectRev, count: r.basis.count, projectCount: r.basis.projectCount, rounds: [...r.basis.rounds] } }
      : {}),
    resolves: [...r.resolves],
  }
}
export function recordRow(r: TechRecord): TechRecord {
  return {
    id: r.id,
    cardId: r.cardId,
    cardRev: r.cardRev,
    revOp: r.revOp,
    kind: r.kind,
    scenario: r.scenario,
    criterion: r.criterion,
    verdict: r.verdict,
    text: r.text,
    evidence: [...r.evidence],
    resolves: [...r.resolves],
    at: r.at,
    eventTime: r.eventTime,
    timeSource: r.timeSource,
    actor: actorRow(r.actor),
    endpoint: 'workbench',
    requestId: r.requestId,
    code: r.code,
  }
}
export function adoptionRow(a: TechAdoption, status: TechAdoptionStatus = a.status): TechAdoption {
  return {
    id: a.id,
    op: a.op,
    cardId: a.cardId,
    cardRev: a.cardRev,
    revOp: a.revOp,
    project: { projectId: a.project.projectId, cardId: a.project.cardId, cardRev: a.project.cardRev },
    fields: {
      summary: a.fields.summary,
      scenario: a.fields.scenario,
      env: a.fields.env,
      scale: a.fields.scale,
      why: a.fields.why,
      expected: a.fields.expected,
    },
    status,
    at: a.at,
    eventTime: a.eventTime,
    timeSource: a.timeSource,
    actor: actorRow(a.actor),
    endpoint: 'workbench',
    requestId: a.requestId,
    code: a.code,
  }
}
export function visitRow(v: TechVisit): TechVisit {
  return {
    id: v.id,
    adoptionId: v.adoptionId,
    outcome: v.outcome,
    actual: v.actual,
    difference: v.difference,
    defect: v.defect,
    reproduce: v.reproduce,
    at: v.at,
    eventTime: v.eventTime,
    timeSource: v.timeSource,
    actor: actorRow(v.actor),
    endpoint: 'workbench',
    requestId: v.requestId,
    code: v.code,
  }
}

export function refreshStatus(tx: Tx, adoptionId: string, visits = tx.list<TechVisit>(BUCKETS.techVisits)): void {
  const a = tx.get<TechAdoption>(BUCKETS.techAdoptions, key(adoptionId))
  if (!a) return
  const latest = visits
    .filter(v => v.adoptionId === adoptionId)
    .sort((x, y) => cmp(x.at, y.at) || cmp(x.id, y.id))
    .at(-1)
  const status: TechAdoptionStatus = latest?.outcome ?? 'pending'
  if (a.status !== status) tx.put(BUCKETS.techAdoptions, key(adoptionId), { ...a, status })
}
