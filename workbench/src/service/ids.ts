// 键、编号与摘要。
import { createHash, randomBytes } from 'node:crypto'
import { BUCKETS, type ActorRef, type Tx } from './types.ts'

export const pad = (n: number) => String(n).padStart(2, '0')
export const key = (...parts: unknown[]) => JSON.stringify(parts)
export const attachmentId = (sha256: string) => 'A-' + sha256.slice(0, 16)
/** 留给固定编号的前缀，模块的卡片前缀不能用：RP 是报告编号。 */
export const RESERVED_MODULE_CODES: readonly string[] = ['RP']
/** 思维实验室的题号，如 S-01。 */
export const LAB_SUBJECT_ID = /^S-\d{2,}$/
/** 技术储备池的卡号、采用编号与操作编号。编号里带随机部分，两端各自写入也不会重号。 */
export const TECH_CARD_ID = /^T-[0-9a-f]{8}$/
export const TECH_ADOPTION_ID = /^U-[0-9a-f]{8}$/
export const TECH_OP = /^[0-9a-f]{16}$/
export const randomHex = (bytes: number) => randomBytes(bytes).toString('hex')
/** 记进修订里的操作者摘要。 */
export const actorRef = (a: { id: string; name: string; role: ActorRef['role'] }): ActorRef => ({ id: a.id, name: a.name, role: a.role })
export const sha256Hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

/** 键排序后的 JSON，同一内容无论书写顺序如何都得到同一串，用于比对请求。 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return '{' + Object.keys(obj).sort().filter(k => obj[k] !== undefined).map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

/** 取下一个流水号。项目编号和请求编号用 "_" 作范围。 */
export function nextCounter(tx: Tx, scope: string, name: string): number {
  const k = key(scope, name)
  const n = (tx.get<number>(BUCKETS.counters, k) ?? 0) + 1
  tx.put(BUCKETS.counters, k, n)
  return n
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const isPlainString = (v: unknown): v is string => typeof v === 'string'
