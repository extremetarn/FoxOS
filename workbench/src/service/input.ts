// 各工具共用的入参取值：字符串、事件时间、附件解码。
// 入参形状不对一律抛 NEEDS_INPUT，不入账，修正后可以沿用原请求编号。
import { ServiceError } from './errors.ts'
import { sha256Hex } from './ids.ts'
import { MAX_ATTACHMENT, type Revision } from './types.ts'

export const needs = (fields: string[], message: string, next?: string) => new ServiceError('NEEDS_INPUT', message, { fields, next })
/** 入参里给了有效值。空串按没给处理。 */
export const given = (v: unknown) => v !== undefined && v !== null && v !== ''

export function optString(value: unknown, name: string, max = 80): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw needs([name], `${name} 必须是文字。`)
  const t = value.trim()
  if (!t) return undefined
  if (t.length > max) throw needs([name], `${name} 超过 ${max} 字。`)
  if (/[\x00-\x1f\x7f]/.test(t)) throw needs([name], `${name} 含有控制字符。`)
  return t
}
export function requireString(value: unknown, name: string, label: string, max = 200): string {
  const t = optString(value, name, max)
  if (t === undefined) throw needs([name], `缺少${label}（${name}）。`)
  return t
}

const ISO_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/
/** 事件发生时间：省略表示就是现在，由本端记时；null 表示无法确认；给了就必须是带时区的 ISO 8601。 */
export function eventTimeOf(value: unknown, at: string): { eventTime: string | null; timeSource: Revision['timeSource'] } {
  if (value === undefined) return { eventTime: at, timeSource: 'server' }
  if (value === null || value === '') return { eventTime: null, timeSource: 'unknown' }
  if (typeof value !== 'string' || !ISO_TZ.test(value) || Number.isNaN(Date.parse(value))) {
    throw needs(['eventTime'], 'eventTime 必须是带时区的 ISO 8601 时间，如 2026-12-24T10:32:00+08:00。不确定就填 null，不要估一个。')
  }
  return { eventTime: new Date(value).toISOString(), timeSource: 'caller' }
}

// 只做字符集检查。重复分组的写法在 8 MiB 的输入上会耗尽正则栈，规范性靠解码后回编核对。
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
/** 把证据的入参解码成字节，并核对大小、编码和调用方给出的摘要。 */
export function decodeAttachment(input: { contentBase64?: unknown; sha256?: unknown }): { bytes: Uint8Array; digest: string } {
  const raw = input.contentBase64
  if (typeof raw !== 'string' || !raw.trim()) throw needs(['contentBase64'], '缺少文件内容（contentBase64，Base64 编码）。')
  // 标准 Base64，允许夹带换行和空格。
  const b64 = raw.replace(/[ \t\r\n]/g, '')
  const badEncoding = (message: string, next: string) => new ServiceError('BAD_ENCODING', message, { fields: ['contentBase64'], next })
  if (/^data:/i.test(b64)) throw badEncoding('contentBase64 只放 Base64 正文，不要带 data: 前缀。', '去掉前缀，媒体类型写在 mediaType，沿用原请求编号重发。')
  if (b64.length % 4 !== 0 || !BASE64.test(b64)) throw badEncoding('contentBase64 不是标准的 Base64。', '按标准 Base64 重新编码后，沿用原请求编号重发。')
  const size = (b64.length / 4) * 3 - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
  if (size > MAX_ATTACHMENT) {
    throw new ServiceError('ATTACHMENT_TOO_LARGE', `证据 ${size} 字节，超过单个附件 ${MAX_ATTACHMENT} 字节的上限，没有登记。`, {
      fields: ['contentBase64'],
      next: '拆分或压缩后分别登记，每个用新的请求编号。',
    })
  }
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'))
  // 解码器对不规范的输入很宽容，回编一遍确认它就是标准 Base64。
  if (Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') !== b64) {
    throw badEncoding('contentBase64 不是标准的 Base64。', '按标准 Base64 重新编码后，沿用原请求编号重发。')
  }
  const digest = sha256Hex(bytes)
  if (input.sha256 !== undefined && input.sha256 !== null && String(input.sha256).trim().toLowerCase() !== digest) {
    throw new ServiceError('CHECKSUM_MISMATCH', '内容与给出的 sha256 不一致，没有登记。', {
      fields: ['sha256'],
      next: '确认文件没有在传输中损坏，再沿用原请求编号重发。',
    })
  }
  return { bytes, digest }
}
