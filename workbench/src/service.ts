import {
  BUCKETS,
  type Actor,
  type RequestEntry,
  type ToolName,
  type ToolOutput,
  type ToolHandler,
  type RegisterOutput,
  type ReadOutput,
  type AttachOutput,
  type WriteOutput,
  type ResultOutput,
  type ContextOutput,
  type LabReadOutput,
  type LabWriteOutput,
  type TechReadOutput,
  type TechSearchOutput,
  type TechWriteOutput,
  type Storage,
  type Tx,
} from './service/types.ts'
import { ServiceError, errorFrom, isRecorded, type ServiceErrorJSON } from './service/errors.ts'
import { isObject, key, nextCounter, pad, stableStringify, sha256Hex } from './service/ids.ts'
import * as tools from './service/tools.ts'
import { labPropose, labRead, labWrite, attachLab } from './service/lab.ts'
import { techRead, techSearch } from './service/pool-read.ts'
import { techWrite } from './service/pool.ts'

export { ServiceError } from './service/errors.ts'
export type * from './service/types.ts'

const allowed: Record<ToolName, string[]> = {
  context: ['projectId'],
  read: ['projectId', 'id', 'rev', 'type', 'roundId', 'q', 'history', 'limit'],
  result: ['requestId'],
  techSearch: ['query', 'category', 'env', 'constraints', 'goals', 'limit', 'cursor', 'includePaused'],
  techRead: ['id', 'rev', 'op', 'section', 'cursor'],
  techWrite: [
    'requestId',
    'type',
    'id',
    'baseRev',
    'reason',
    'subject',
    'cardRev',
    'projectId',
    'projectCard',
    'op',
    'adoptionId',
    'resolves',
    'eventTime',
    'evidence',
    'fields',
  ],
  register: [
    'requestId',
    'type',
    'projectId',
    'roundId',
    'key',
    'title',
    'goal',
    'code',
    'done',
    'deps',
    'eventTime',
    'level',
  ],
  attach: [
    'requestId',
    'projectId',
    'lab',
    'name',
    'contentBase64',
    'sha256',
    'mediaType',
    'note',
    'eventTime',
  ],
  labRead: ['id', 'round', 'rev', 'history', 'q', 'limit'],
  labPropose: ['requestId', 'projectId', 'cardId', 'cardRev', 'fields', 'eventTime'],
  labWrite: [
    'requestId',
    'type',
    'id',
    'round',
    'baseRev',
    'key',
    'eventTime',
    'level',
    'reason',
    'evidence',
    'fields',
  ],
  write: [
    'requestId',
    'projectId',
    'type',
    'id',
    'baseRev',
    'roundId',
    'key',
    'eventTime',
    'level',
    'reason',
    'evidence',
    'fields',
  ],
}
type Outputs = {
  context: ContextOutput
  read: ReadOutput
  result: ResultOutput
  register: RegisterOutput
  attach: AttachOutput
  labRead: LabReadOutput
  labPropose: LabWriteOutput
  labWrite: LabWriteOutput
  techRead: TechReadOutput
  techSearch: TechSearchOutput
  techWrite: TechWriteOutput
  write: WriteOutput
}
type Options = { now?: () => string }
type Receipt = RegisterOutput | WriteOutput | AttachOutput | LabWriteOutput | TechWriteOutput
const handlers = { ...tools, labRead, labWrite, labPropose, techRead, techSearch, techWrite }
const readOnly = new Set(['context', 'read', 'result', 'labRead', 'techRead', 'techSearch'])
type OperationTx = Tx & { savepoint?<T>(fn: () => T): T }
const poolAccess = new Set(['context', 'result', 'techSearch', 'techRead', 'techWrite'])
export const canUseTool = (actor: Actor, tool: string) =>
  actor.projectIds === '*' || actor.projectIds.length > 0 || poolAccess.has(tool)

function validateKeys(name: ToolName, arg: Record<string, unknown>) {
  const fields = Object.keys(arg).filter((k) => !allowed[name].includes(k))
  if (fields.length)
    throw new ServiceError('FORBIDDEN_FIELD', '请求含未声明的字段。身份和权限由本机凭据确定。', { fields })
}
function checkScope(actor: Actor, projectId: unknown) {
  if (typeof projectId === 'string' && actor.projectIds !== '*' && !actor.projectIds.includes(projectId))
    throw new ServiceError('FORBIDDEN', '当前宿主无此项目权限。')
}

export function call<K extends ToolName>(
  db: Storage,
  actor: Actor,
  name: K,
  input: unknown,
  options?: Options,
): Outputs[K]
export function call(db: Storage, actor: Actor, name: string, input: unknown, options?: Options): ToolOutput
export function call(
  db: Storage,
  actor: Actor,
  name: string,
  input: unknown,
  options: Options = {},
): ToolOutput {
  if (
    !actor?.id ||
    !['agent', 'owner'].includes(actor.role) ||
    (!Array.isArray(actor.projectIds) && actor.projectIds !== '*')
  )
    throw new ServiceError('UNAUTHENTICATED', '需要有效的本机身份。')
  if (!Object.hasOwn(allowed, name)) throw new ServiceError('UNKNOWN_TOOL', '工作台没有此工具。')
  if (!canUseTool(actor, name)) {
    throw new ServiceError('FORBIDDEN', '当前凭据仅可访问技术储备池，不能访问项目或实验室。')
  }
  if (!isObject(input)) throw new ServiceError('NEEDS_INPUT', '请输入对象参数。')
  const tool = name as ToolName
  const handler = (tool === 'attach' && input.lab === true ? attachLab : handlers[tool]) as ToolHandler<
    unknown,
    ToolOutput
  >
  if (readOnly.has(tool)) {
    validateKeys(tool, input)
    checkScope(actor, input.projectId)
    const query = (tx: Pick<Tx, 'get' | 'list' | 'getBlob'>) => {
      const ctx = { now: options.now ?? (() => new Date().toISOString()), code: '', projectId: null }
      const result = handler(tx as Tx, actor, input, ctx)
      if ('projectId' in result) checkScope(actor, result.projectId)
      return result
    }
    return db.read ? db.read(query) : db.transact(query)
  }

  const requestId = input.requestId
  if (
    typeof requestId !== 'string' ||
    requestId.trim() !== requestId ||
    requestId.length < 1 ||
    requestId.length > 128
  )
    throw new ServiceError('NEEDS_INPUT', '写入须提供 1 到 128 字符的 requestId。', { fields: ['requestId'] })
  const ledgerKey = key(actor.id, requestId)
  const hash = sha256Hex(stableStringify({ tool, input }))
  const outcome = db.transact((tx: OperationTx) => {
    const previous = tx.get<RequestEntry>(BUCKETS.requests, ledgerKey)
    if (previous) {
      checkScope(actor, previous.projectId)
      if (previous.hash !== hash || previous.tool !== tool)
        throw new ServiceError('REQUEST_ID_REUSED', '该编号已用于其他内容，请查询原回执。', {
          fields: ['requestId'],
          details: { code: previous.code, tool: previous.tool, at: previous.at, status: previous.status },
          retryable: false,
          next: '内容不同就换一个新的请求编号。原请求的结果用 result 查询。',
        })
      if (previous.status === 'rejected') throw errorFrom(previous.outcome as ServiceErrorJSON)
      return { ...(previous.outcome as Receipt), replayed: true }
    }
    checkScope(actor, input.projectId)
    const at = options.now?.() ?? new Date().toISOString()
    const code = 'W-' + pad(nextCounter(tx, '_', 'request'))
    const entry = { actorId: actor.id, requestId, tool, hash, code, at }
    const ctx = {
      now: () => at,
      code,
      projectId: typeof input.projectId === 'string' ? input.projectId : null,
    }
    const perform = () => {
      validateKeys(tool, input)
      if (tool === 'attach' && input.lab !== undefined && typeof input.lab !== 'boolean')
        throw new ServiceError('NEEDS_INPUT', 'lab 必须是布尔值。实验室证据请传 true。', { fields: ['lab'] })
      return handler(tx, actor, input, ctx) as Receipt
    }
    try {
      const result = tx.savepoint ? tx.savepoint(perform) : perform()
      tx.put(BUCKETS.requests, ledgerKey, {
        ...entry,
        projectId: tool === 'labPropose' ? ctx.projectId : result.projectId,
        status: 'done',
        outcome: result,
      } satisfies RequestEntry)
      return result
    } catch (err) {
      // Roll back any partial writes before storing the refusal. Adapters without
      // savepoints must roll back the entire transaction instead.
      if (!(err instanceof ServiceError) || !isRecorded(err.code) || !tx.savepoint) throw err
      tx.put(BUCKETS.requests, ledgerKey, {
        ...entry,
        projectId: ctx.projectId,
        status: 'rejected',
        outcome: err.toJSON(),
      } satisfies RequestEntry)
      return err
    }
  })
  if (outcome instanceof ServiceError) throw outcome
  return outcome
}
