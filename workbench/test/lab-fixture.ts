// 思维实验室测试共用的取值：出题、写轮次、读题、登记证据，以及几位用合成凭据签出的宿主。
import { authenticate, issue, owner } from '../src/auth.ts'
import { call, ServiceError } from '../src/service.ts'
import type { Actor, AttachInput, AttachOutput, LabReadInput, LabReadOutput, LabWriteInput, LabWriteOutput } from '../src/service/types.ts'
import type { Fixture } from './service-fixture.ts'

export const SUBJECT = { title: '海量日志去重', scenario: '每天两亿行日志，单机单线程处理，内存只有 4 GB', goal: '找出比哈希表更省内存的去重算法，并对照主流实现' }
export const IDEA = { proposal: '分块布隆过滤器加二次确认', complexity: '时间 O(n)，空间约为哈希表的三分之一', conclusion: '内存可以降到哈希表的三分之一，误判由二次确认兜底' }
export const SOURCED = {
  baselines: [{ name: '哈希表', summary: '精确去重，内存随数据量线性增长', source: 'Knuth, TAOCP 卷三 6.4 节' }],
  literature: [{ citation: 'Bloom, 1970', claim: '固定误判率时，所需位数随预计元素数线性增长' }],
}
/** 一轮完整的内容：实测档，带文献与主流基线。 */
export const MEASURED = {
  ...IDEA,
  ...SOURCED,
  metrics: [{ name: '一亿行时的内存', mainstream: '3.6 GB', ours: '1.2 GB' }],
  measurement: { env: 'Node 24，单线程，NVMe 固态盘', steps: ['生成一亿行随机日志', '两种实现各跑三遍取中位数'], data: '见附件', result: '1.2 GB 对 3.6 GB，耗时多百分之八' },
}

/** 再签一位宿主。凭据是现签的合成凭据，只写进这个测试自己的库。 */
export const host = (f: Fixture, name: string, scope: string[] | '*' = '*'): Actor => authenticate(f.db, issue(f.db, name, scope).token) as Actor

/** 把实验室的几个操作绑到一个测试库上。 */
export function labTools(f: Pick<Fixture, 'db' | 'options'>) {
  const write = (actor: Actor, input: LabWriteInput) => call(f.db, actor, 'labWrite', input, f.options) as LabWriteOutput
  return {
    /** 负责人出一道题。 */
    pose: (input: Partial<LabWriteInput> = {}) => write(owner, { type: 'subject', requestId: 'subject', fields: SUBJECT, ...input }),
    lab: write,
    labRead: (actor: Actor, input: LabReadInput = {}) => call(f.db, actor, 'labRead', input, f.options) as LabReadOutput,
    labAttach: (actor: Actor, input: AttachInput) => call(f.db, actor, 'attach', input, f.options) as AttachOutput,
    /** 期望这次写入被拒绝，返回那个拒绝。 */
    fails(actor: Actor, input: LabWriteInput): ServiceError {
      try {
        write(actor, input)
      } catch (err) {
        if (err instanceof ServiceError) return err
        throw err
      }
      throw new Error('labWrite 没有被拒绝')
    },
  }
}
