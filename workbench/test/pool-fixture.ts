// 技术池写侧与交换测试共用的现场：一个库、几位现签凭据的宿主、入池、写入与暂停状态的取值。
import type { TestContext } from 'node:test'
import { authenticate, issue, owner } from '../src/auth.ts'
import { call, ServiceError } from '../src/service.ts'
import { key } from '../src/service/ids.ts'
import { techPaused } from '../src/service/pool.ts'
import { BUCKETS, type Actor, type TechCard, type TechWriteInput, type TechWriteOutput } from '../src/service/types.ts'
import { fixture } from './service-fixture.ts'
import { fields, measured } from './tech-sample.ts'

/** 一张储备卡的十项字段样例，取自 tech-sample。 */
export const CARD = fields
/** 采用记录的六项字段样例。 */
export const ADOPT = { summary: '单机批处理工具', scenario: '合并重复任务', env: 'Node.js 24', scale: '每批 12 个任务', why: '需要保序', expected: '每个标识只保留第一次出现的位置' }
/** 一条通过的验证记录的字段。 */
export const PASS = { kind: 'verify', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'pass', text: '加锁以后输出与串行一致' }
/** 测试里按需给字段的技术池写入入参。 */
export type PoolInput = Pick<TechWriteInput, 'type' | 'requestId'> & Partial<TechWriteInput>

let serial = 0
/** 同一宿主下，内容不同的请求各用一个新编号。 */
export const rid = (prefix = 'r') => `${prefix}-${++serial}`

export function pool(t: TestContext) {
  const f = fixture(t)
  /** 再签一位宿主。凭据是现签的合成凭据，只写进这个测试自己的库。 */
  const host = (name: string, scope: string[] | '*' = '*') => authenticate(f.db, issue(f.db, name, scope).token) as Actor
  const tech = (actor: Actor, input: PoolInput) => call(f.db, actor, 'techWrite', input, f.options) as TechWriteOutput
  const fails = (actor: Actor, input: PoolInput): ServiceError => {
    try {
      tech(actor, input)
    } catch (err) {
      if (err instanceof ServiceError) return err
      throw err
    }
    throw new Error('techWrite 没有被拒绝')
  }
  const paused = (id: string, rev?: number) => f.db.read(tx => techPaused(tx, id, rev))
  const card = (id: string) => f.db.read(tx => tx.get<TechCard>(BUCKETS.techCards, key(id)))
  const cards = () => f.db.read(tx => tx.list<TechCard>(BUCKETS.techCards).length)
  /** 一道三个情景都实测过的题。 */
  const subject = (name = 'demo') => measured(f.db, name)
  /** 从这道题入池一张卡。 */
  const enter = (actor: Actor = f.agent, name = 'demo', extra: Partial<TechWriteInput> = {}) => tech(actor, { type: 'card', requestId: rid('enter'), subject: subject(name), fields: CARD, ...extra })
  /** 一条针对某一版的失败记录。 */
  const fail = (actor: Actor, id: string, cardRev = 1) =>
    tech(actor, { type: 'record', requestId: rid('fail'), id, cardRev, fields: { kind: 'failure', scenario: '并发写入', criterion: '输出与串行一致', verdict: 'fail', text: '并发写入时输出错乱' } })
  /** 某一轮上登记的证据，由负责人登记，用在来源轮次上。 */
  const proof = (subject: string, round = 1) => call(f.db, owner, 'labRead', { id: subject, round }, f.options).evidence[0]
  // 项目一侧的写入与拒绝另起名字，免得和技术池的写入混用。
  const projectWrite = f.write
  const projectFails = f.fails
  return { ...f, host, tech, fails, projectWrite, projectFails, paused, card, cards, subject, enter, fail, proof }
}
export type Pool = ReturnType<typeof pool>
