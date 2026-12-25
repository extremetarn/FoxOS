import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Store, home, type Tx } from './store.ts'
import { owner } from './auth.ts'
import { techOwner } from './tech-owner.ts'
import { computeValidation } from './service/validation.ts'
import { LAB_SCOPE } from './service/types.ts'
import { withdrawProjectTrials } from './service/proposal.ts'
import type {
  Project,
  RecordHead,
  Revision,
  Attachment,
  EventRow,
  Module,
  ResultFields,
  CardFields,
  ToolName,
} from './service/types.ts'
import type { Api } from './owner.ts'

type Read = Pick<Tx, 'list' | 'listInProject' | 'get' | 'getBlob'>
type Mark = { projectId: string; by: string; at: string; restricted: boolean; previous: boolean }
type Change = { projectId: string; by: string; at: string; paths: string[] }

function snapshot(tx: Read, selected: unknown) {
  const projects = tx
    .list<Project>('projects')
    .map((x) => ({ ...x, restricted: tx.get<Mark>('projectMarks', x.id)?.restricted ?? false }))
  const project = projects.find((x) => x.id === selected) || projects[0]
  if (!project) return { projects }
  const key = project.id
  const list = <T extends { projectId: string }>(table: string) => tx.listInProject<T>(table, key)
  const records = list<RecordHead>('records')
  const revisions = list<Revision>('revisions')
  const results = new Map<string, Map<number, { at: string; fields: ResultFields; evidence: string[] }[]>>()
  const active = new Map(records.map((x) => [x.id, x.rev]))
  for (const row of revisions) {
    if (row.type !== 'result' || row.rev !== active.get(row.id)) continue
    const fields = row.fields as unknown as ResultFields
    if (!results.has(fields.cardId)) results.set(fields.cardId, new Map())
    const card = results.get(fields.cardId)!
    if (!card.has(fields.cardRev)) card.set(fields.cardRev, [])
    card.get(fields.cardRev)!.push({ at: row.at, fields, evidence: row.evidence })
  }
  const versions = revisions.map((row) => {
    if (row.type !== 'card') return row
    const groups = results.get(row.id),
      relevant = groups?.get(row.rev) || []
    const stale = !relevant.length && [...(groups?.keys() || [])].some((r) => r < row.rev)
    const cases = (row.fields as unknown as CardFields).cases || []
    return { ...row, validation: computeValidation(cases, relevant, stale) }
  })
  const seen = tx.get<Record<string, number>>('seen', key) ?? {}
  return {
    projects,
    key,
    seen,
    records,
    revisions: versions,
    attachments: list<Attachment>('attachments'),
    modules: list<Module>('modules'),
    events: list<EventRow>('events'),
    marks: list<Mark>('projectMarkHistory'),
    changes: list<Change>('pathChanges'),
  }
}

const allowed = new Set([
  'register',
  'write',
  'attach',
  'read',
  'context',
  'result',
  'labRead',
  'labWrite',
  'techSearch',
  'techRead',
  'techWrite',
])
type Command = (db: Store, actor: typeof owner, tool: ToolName, input: Record<string, unknown>) => unknown
export function routes(db: Store, call: Command, mcp = new URL('./mcp.ts', import.meta.url)): Api {
  return (route, arg) => {
    if (route === 'version') return db.version()
    if (route.startsWith('pool')) return techOwner(db, route, arg)
    if (route === 'snapshot') {
      const version = db.version()
      return db.read((tx) => ({ version, ...snapshot(tx, arg.projectId) }))
    }
    if (route === 'config')
      return {
        command: process.execPath,
        args: [fileURLToPath(mcp)],
        env: { FOXOS_HOME: home() },
      }
    if (
      route === 'evidence' &&
      arg.lab === true &&
      arg.projectId === undefined &&
      typeof arg.sha256 === 'string'
    ) {
      const { sha256 } = arg
      if (!/^[a-f0-9]{64}$/.test(sha256)) return
      // This endpoint is owner-only. Metadata is scoped by uploader in labRead.
      return db.read((tx) => {
        const blob = tx.getBlob(LAB_SCOPE, sha256)
        if (blob) return { base64: Buffer.from(blob).toString('base64') }
      })
    }
    if (
      route === 'evidence' &&
      arg.lab === undefined &&
      typeof arg.projectId === 'string' &&
      typeof arg.sha256 === 'string'
    ) {
      const { projectId, sha256 } = arg
      return db.read((tx) => {
        const meta = tx.get<Attachment>('attachments', JSON.stringify([projectId, sha256]))
        if (!meta) return
        const blob = tx.getBlob(projectId, sha256)
        if (blob) return { base64: Buffer.from(blob).toString('base64') }
      })
    }
    if (route === 'mark' || route === 'paths' || route === 'seen') {
      const id = String(arg.projectId)
      return db.transact((tx) => {
        if (!tx.get('projects', id)) return
        const audit = { projectId: id, at: new Date().toISOString(), by: owner.name }
        if (route === 'seen' && Array.isArray(arg.items)) {
          const seen = tx.get<Record<string, number>>('seen', id) ?? {}
          for (const item of arg.items) {
            if (!item || typeof item.id !== 'string') continue
            const head = tx.get<RecordHead>('records', JSON.stringify([id, item.id]))
            if (head?.type === 'card' && head.rev === item.rev) seen[item.id] = item.rev
          }
          tx.put('seen', id, seen)
          return { ok: true }
        }
        if (route === 'mark' && typeof arg.restricted === 'boolean') {
          const mark = {
            ...audit,
            restricted: arg.restricted,
            previous: tx.get<Mark>('projectMarks', id)?.restricted ?? false,
          }
          tx.put('projectMarks', id, mark)
          tx.put('projectMarkHistory', randomUUID(), mark)
          if (mark.restricted && !mark.previous) withdrawProjectTrials(tx, id)
          return mark
        }
        if (
          route === 'paths' &&
          Array.isArray(arg.paths) &&
          arg.paths.length &&
          arg.paths.every((p) => typeof p === 'string' && p.trim())
        ) {
          const change = { ...audit, paths: arg.paths }
          tx.put('pathChanges', randomUUID(), change)
          return change
        }
      })
    }
    if (allowed.has(route)) {
      try {
        return call(db, owner, route as ToolName, arg)
      } catch (e) {
        if (e instanceof Error && e.name === 'ServiceError') {
          const error = e as Error & { code: string; fields?: string[]; next?: string }
          return { error: error.message, code: error.code, fields: error.fields, next: error.next }
        }
        throw e
      }
    }
  }
}
