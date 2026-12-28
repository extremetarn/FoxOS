import assert from 'node:assert/strict'
import { owner } from '../src/auth.ts'
import { call } from '../src/service.ts'
import type { Store } from '../src/store.ts'

export const fields = {
  title: '按首次出现顺序去重',
  problem: '同一批事件里存在重复标识，需要保留各标识第一次出现的次序。',
  applies: '输入是有限的字符串序列，区分大小写，内存可以容纳全部不同标识。',
  excludes: '无限事件流、无法保存全部标识，或跨设备持久化去重。',
  env: 'Node.js 24，单进程，使用 ECMAScript Set。',
  preconditions: '标识已经规范化，按字符串全等比较。',
  principle: '依次将标识写入 Set，按插入顺序取出。平均时间 O(n)，额外空间 O(k)，k 是不同标识数。',
  metrics: '三个小样本逐项核对输出，均一致。没有比较峰值内存与吞吐量。',
  comparison: '线性查找最多需要二次量级比较。Set 提供平均常数时间查找，需额外内存。',
  recheck: '输入规模接近可用内存上限，或需要多进程共享结果时重新验证。',
}
export const practice = {
  summary: '单机批处理工具',
  scenario: '合并重复任务',
  env: 'Node.js 24',
  scale: '每批 12 个任务',
  why: '需要保序',
  expected: '每个标识只保留第一次出现的位置',
}
export function measured(db: Store, key = 'qa', count = 3, proposed?: string) {
  const id =
    proposed ??
    call(db, owner, 'labWrite', {
      type: 'subject',
      requestId: key + '-subject',
      key,
      fields: { title: '私有题面标记' + key, scenario: '给定一批重复的字符串', goal: '有序去重' },
    }).id
  const tests: [string, string[]][] = [
    ['多次交错出现', ['a', 'b', 'b', 'c', 'a']],
    ['全部相同', ['甲', '甲', '甲']],
    ['全部不同', ['c', 'A', 'a', 'b']],
  ]
  for (const [scenario, input] of tests.slice(0, count)) {
    const ours = [...new Set(input)]
    const baseline = input.filter((s, i) => input.indexOf(s) === i)
    assert.deepEqual(ours, baseline)
    const proof = call(db, owner, 'attach', {
      requestId: key + '-attach-' + scenario,
      lab: true,
      name: '仅实验室可见.json',
      contentBase64: Buffer.from(JSON.stringify({ input, ours, baseline })).toString('base64'),
    })
    call(db, owner, 'labWrite', {
      type: 'round',
      requestId: key + '-round-' + scenario,
      id,
      evidence: [proof.attachmentId],
      fields: {
        proposal: fields.principle,
        complexity: '平均 O(n)，额外空间 O(k)',
        conclusion: '输出逐项一致。',
        scenario,
        criterion: '顺序和内容都相等',
        verdict: 'pass',
        applies: fields.applies,
        excludes: fields.excludes,
        baselines: [{ name: '线性查找', summary: '保留每项首次出现的位置。' }],
        metrics: [{ name: '输出', mainstream: JSON.stringify(baseline), ours: JSON.stringify(ours) }],
        measurement: {
          env: fields.env,
          steps: ['比较 indexOf 过滤和 Set 迭代的结果'],
          data: JSON.stringify(input),
          result: JSON.stringify(ours),
        },
      },
    })
  }
  assert.equal(call(db, owner, 'labRead', { id }).maturity?.count, count + (proposed ? 1 : 0))
  return id
}

export function project(db: Store) {
  const { id: projectId } = call(db, owner, 'register', {
    type: 'project',
    requestId: 'p',
    key: 'demo',
    title: '不公开的项目名称',
  })
  const { id: roundId } = call(db, owner, 'register', {
    projectId,
    type: 'round',
    requestId: 'r',
    key: 'one',
    title: '第一轮',
  })
  const { id: moduleId } = call(db, owner, 'register', {
    projectId,
    type: 'module',
    requestId: 'm',
    key: 'mod',
    title: '批处理',
    code: 'JOB',
  })
  const { id: nodeId } = call(db, owner, 'register', {
    projectId,
    roundId,
    type: 'node',
    requestId: 'dedup-node',
    key: 'dedup',
    title: '合并批内重复任务',
    done: '按标识首次出现的顺序输出，重复标识只保留一项。',
  })
  const card = {
    title: 'ECMAScript Set',
    kind: '集合数据结构',
    moduleId,
    nodeId,
    choice: 'ECMAScript Set',
    purpose: '合并同批任务时如何保留标识首次出现的顺序？',
    constraint: '单进程处理有限批次，输入为已规范化的字符串标识。',
    decision: 'adopted',
    decide: 'Set 按插入顺序迭代，重复插入不会改变首次出现的位置。',
    options: [{ name: 'indexOf 线性查找', cost: '全不相同时比较次数随输入规模呈平方增长。' }],
    cost: '保存集合需要 O(k) 的额外空间，k 为不同标识数。',
    recheck: '单批标识数接近内存上限，或需要跨进程去重时复核。',
    cases: [{ key: 'qa', name: '次序保持' }],
  }
  return { projectId, roundId, card }
}
