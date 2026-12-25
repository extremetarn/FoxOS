// 写入服务抛出的错误。MCP 与界面都按 code 分流，message 给人读。
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NEEDS_INPUT'
  | 'NO_PROJECT'
  | 'AMBIGUOUS_PROJECT'
  | 'NOT_FOUND'
  | 'CYCLE'
  | 'STALE_BASE'
  | 'REQUEST_ID_REUSED'
  | 'MISSING_EVIDENCE'
  | 'BAD_REFERENCE'
  | 'FORBIDDEN_FIELD'
  | 'NEEDS_OWNER'
  | 'LEVEL_LOCKED'
  | 'ATTACHMENT_TOO_LARGE'
  | 'BAD_ENCODING'
  | 'CHECKSUM_MISMATCH'
  | 'UNKNOWN_TOOL'

// 这些拒绝是规则在处理一个形状正确的请求时作出的，记入幂等账本：同号同内容重发得到同样的拒绝，
// 修正后重发要换新的请求编号。
// 不在表里的错误不记账：入参形状不对、没有权限、定位不到项目或记录。修正后可以沿用原请求编号。
const RECORDED = new Set<ErrorCode>(['CYCLE', 'STALE_BASE', 'MISSING_EVIDENCE', 'BAD_REFERENCE', 'FORBIDDEN_FIELD', 'NEEDS_OWNER', 'LEVEL_LOCKED'])

/** 向负责人汇报时用的状态词。 */
export type WriteState = '待补充' | '未写入' | '待确认'

export interface ServiceErrorJSON {
  code: ErrorCode
  message: string
  state: WriteState
  /** 修正后沿用原请求编号重发是否有效。记入账本的拒绝为 false。 */
  retryable: boolean
  fields?: string[]
  next?: string
  details?: Record<string, unknown>
}

export interface ServiceErrorOptions {
  fields?: string[]
  next?: string
  retryable?: boolean
  details?: Record<string, unknown>
}

export class ServiceError extends Error {
  code: ErrorCode
  fields: string[] | undefined
  next: string | undefined
  /** 修正后沿用原请求编号重发是否有效。 */
  retryable: boolean
  details: Record<string, unknown> | undefined
  constructor(code: ErrorCode, message: string, options: ServiceErrorOptions = {}) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
    this.fields = options.fields
    this.next = options.next
    this.retryable = options.retryable ?? !RECORDED.has(code)
    this.details = options.details
  }
  toJSON(): ServiceErrorJSON {
    const out: ServiceErrorJSON = { code: this.code, message: this.message, state: stateOf(this.code), retryable: this.retryable }
    if (this.fields?.length) out.fields = [...this.fields]
    if (this.next) out.next = this.next
    if (this.details) out.details = this.details
    return out
  }
}

/** 账本里存的错误对象还原成 ServiceError。 */
export function errorFrom(json: ServiceErrorJSON): ServiceError {
  return new ServiceError(json.code, json.message, { fields: json.fields, next: json.next, retryable: json.retryable, details: json.details })
}

export const isRecorded = (code: ErrorCode) => RECORDED.has(code)

/** 状态词：待补充是条件不够，补齐后可以继续；待确认是要负责人决定；未写入是这次没有入库。 */
export function stateOf(code: ErrorCode): WriteState {
  if (code === 'NEEDS_OWNER') return '待确认'
  if (code === 'NEEDS_INPUT' || code === 'NO_PROJECT' || code === 'AMBIGUOUS_PROJECT' || code === 'NOT_FOUND') return '待补充'
  if (code === 'CYCLE' || code === 'MISSING_EVIDENCE' || code === 'BAD_REFERENCE' || code === 'UNKNOWN_TOOL') return '待补充'
  return '未写入'
}
