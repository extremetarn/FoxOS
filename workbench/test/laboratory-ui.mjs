// End-to-end acceptance with a disposable home. No connection to an installed workbench.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { unzipSync, strFromU8 } from 'fflate'
import { Store } from '../src/store.ts'
import { issue } from '../src/auth.ts'
import { routes } from '../src/routes.ts'
import { listen } from '../src/http.ts'
import { call } from '../src/service.ts'

const home = mkdtempSync(join(tmpdir(), 'foxos-lab-ui-'))
process.env.FOXOS_HOME = home
const db = new Store(home)
const owner = routes(db, call)
const { server, url } = await listen(db, owner)
const client = new Client({ name: 'lab-ui', version: '1' })
const browser = await chromium.launch(
  process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' },
)
const page = await browser.newPage({ viewport: { width: 1360, height: 880 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(9000)
const shot = async (key) => {
  if (process.env.FOXOS_QA_OUTPUT)
    await page.screenshot({ path: join(process.env.FOXOS_QA_OUTPUT, 'lab-' + key + '.png') })
}
const visible = (text) => page.getByText(text, { exact: true }).first().waitFor()
const click = (name, where = page) => where.getByRole('button', { name, exact: true }).first().click()
const fill = (name, value) => page.locator('dialog [name=' + name + ']').fill(value)
const tool = async (name, args = {}, rejected = false) => {
  const r = await client.callTool({ name, arguments: args })
  assert.equal(!!r.isError, rejected, JSON.stringify(r.content).slice(0, 350))
  return r.structuredContent
}
const sample = ['A', 'B', 'B', 'C', 'A', 'D', 'E', 'D', 'A']
function run(input) {
  const sequential = []
  let scans = 0,
    probes = 0
  const seen = new Set()
  for (const text of input) {
    if (
      !sequential.some((x) => {
        scans++
        return x === text
      })
    )
      sequential.push(text)
    probes++
    seen.add(text)
  }
  return { input, sequential, unique: [...seen], scans, probes }
}
try {
  const { token } = issue(db, '实验宿主', '*')
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve('src/mcp.ts')],
      env: { FOXOS_HOME: home, FOXOS_TOKEN: token },
    }),
  )
  await page.goto(url)
  await click('思维实验室')
  await visible('从一个情景开始')
  await shot('first')
  await click('新建命题', page.locator('main'))
  await fill('title', '保序去重')
  await fill('scenario', '同一条事件可能重复出现。')
  await fill('goal', '按首次出现顺序保留每条事件。')
  await click('保存命题')
  await visible('去做 S-01 思维实验')
  const id = 'S-01'
  assert.equal((await tool('labRead', { id })).rounds.length, 0)
  assert.deepEqual((await tool('context')).projects, [])
  await tool('labWrite', { type: 'subject', requestId: 'no', fields: { title: '禁止代出题' } }, true)
  assert.equal((await tool('labRead')).total, 1)
  await shot('subject')
  const base = {
    type: 'round',
    id,
    requestId: 'first',
    fields: {
      title: '先比较两种保序去重策略',
      proposal: '用有序集合记录已见项，按插入顺序输出。',
      complexity: '平均耗时 O(n)，额外空间 O(k)，k 为不同事件数。',
      conclusion: '理论上能减少重复查找。',
      reasoning: '首次插入决定输出位置，重复项不改变次序。',
      counterexamples: '全部相同时，两种方法都只需线性时间。',
      gaps: '未核对输出顺序，未测时间与内存。',
    },
  }
  const first = await tool('labWrite', base)
  assert.deepEqual([first.round, first.rev, first.tier], [1, 1, '推演'])
  assert.equal((await tool('labWrite', base)).replayed, true)
  assert.equal((await tool('result', { requestId: base.requestId })).status, 'done')
  await visible(base.fields.conclusion)
  const result = run(sample)
  assert.deepEqual(result.sequential, result.unique)
  const proof = Buffer.from(JSON.stringify({ source: run.toString(), result }))
  const attachment = await tool('attach', {
    lab: true,
    requestId: 'test-file',
    name: '保序去重.json',
    contentBase64: proof.toString('base64'),
  })
  // A long identifier must wrap in both the actual round and the maturity explanation.
  const scenario = '按接收顺序处理并发写入的事件。示例标识为 ' + 'event42'.repeat(36) + '，末项重复。'
  const measured = await tool('labWrite', {
    type: 'round',
    id,
    round: 1,
    baseRev: 1,
    requestId: 'measured',
    reason: '补充最小实测',
    evidence: [attachment.attachmentId],
    fields: {
      scenario,
      criterion: '验证顺序和内容均与基线一致。\n保留每个标识第一次出现的位置。',
      limits: '同一组字符串，大小写敏感，输出顺序必须完全相同。',
      baselines: [
        {
          name: '线性查找',
          summary: '依次扫描已出现的项，未出现时加入结果。',
          complexity: '最坏耗时 O(n²)，空间 O(k)。',
        },
      ],
      metrics: [
        {
          name: '输出顺序',
          mainstream: result.sequential.join(' '),
          ours: result.unique.join(' '),
          note: '逐项一致',
        },
        {
          name: '操作次数',
          mainstream: result.scans + ' 次比较',
          ours: result.probes + ' 次插入',
          note: '不同操作不等价',
        },
      ],
      measurement: {
        env: 'Node.js ' + process.version,
        steps: ['使用附件的 input 调用 run', '逐项比较两组输出'],
        data: JSON.stringify(sample),
        result: '两种输出一致。',
      },
      conclusion: '样本顺序一致，不能用操作次数直接推断耗时。',
      applies: '可以保存已见项的有界输入。',
      gaps: '尚未比较真实耗时和峰值内存。',
    },
  })
  assert.deepEqual([measured.tier, measured.rev], ['实测', 2])
  await visible('两种输出一致。')
  await click('有实测')
  await page.locator('.labIndex strong').waitFor()
  await click('待实验')
  await visible('没有匹配的命题')
  await click('全部')
  if (process.env.FOXOS_QA_OUTPUT) {
    await page.setViewportSize({ width: 1360, height: 1640 })
    await page.mouse.move(0, 0)
    await shot('compare')
    await page.setViewportSize({ width: 1360, height: 880 })
  }
  const file = page.waitForEvent('download')
  await page.locator('.labLinkRow').filter({ hasText: '保序去重.json' }).click()
  assert.deepEqual(readFileSync(await (await file).path()), proof)
  await shot('round')
  await page.getByLabel('选择实验版本').selectOption('1')
  await visible(base.fields.conclusion)
  assert.equal(await page.getByText('保序去重.json').count(), 0)
  await click('修订命题')
  await fill('scenario', '事件数量上升到十万条。')
  await fill('reason', '增加输入规模')
  await click('保存命题')
  await visible('事件数量上升到十万条。')
  await page.getByText('查看当时的情景和目标').click()
  await page.locator('.labPage .summary').getByText('同一条事件可能重复出现。').waitFor()
  await tool('labWrite', {
    ...base,
    requestId: 'second',
    fields: { ...base.fields, conclusion: '新一轮只验证推演。' },
  })
  await visible('新一轮只验证推演。')
  await page.getByLabel('选择实验轮次').selectOption('1')
  await visible('两种输出一致。')
  await page.reload()
  await visible('两种输出一致。')
  await page.locator('.labBasis summary').click()
  await page.locator('.labBasis button span').filter({ hasText: scenario }).waitFor()
  for (const width of [1440, 1360, 980, 761, 760, 498, 421, 420, 375, 320]) {
    await page.setViewportSize({ width, height: 810 })
    const layout = await page.evaluate((scenario) => {
      const main = document.querySelector('.labMain')
      const details = main.querySelector('.labDetails')
      const rows = [...details.children]
      const value = rows[0].querySelector('dd')
      const basis = [...main.querySelectorAll('.labBasis button span')].find((s) => s.textContent.includes(scenario))
      const wraps = (el) => el.clientHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5 &&
        el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
      return {
        contained: [document.documentElement, main, details, main.querySelector('.labTable')].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
        fullRows: rows.every((row) => row.clientWidth >= details.clientWidth - 1),
        scenario: value.textContent === scenario && wraps(value),
        basis: !!basis && wraps(basis),
      }
    }, scenario)
    assert.deepEqual(layout, { contained: true, fullRows: true, scenario: true, basis: true }, 'lab layout ' + width)
    if (width === 375) await shot('narrow')
  }
  await page.locator('.labBasis summary').click()
  console.log('OK: long scenario, details, maturity explanations and metrics wrap at ten widths')
  await page.setViewportSize({ width: 1360, height: 880 })
  await page.getByLabel('搜索命题').fill('不存在')
  await visible('没有匹配的命题')
  await page.getByLabel('搜索命题').fill('s-01')
  await page.locator('.labIndex strong').waitFor()
  await click('返回工作台')
  await click('新建项目')
  await fill('name', '独立项目')
  await click('保存到本机')
  await visible('验证矩阵')
  await click('新增记录')
  await page.locator('dialog button').filter({ hasText: '登记技术卡' }).click()
  await click('先登记流程节点')
  await fill('name', '事件接入')
  await fill('goal', '合并重复事件')
  await fill('done', '按首次出现顺序输出')
  await click('保存到本机')
  await click('添加技术卡')
  for (const [name, val] of Object.entries({
    choice: '哈希集合判重',
    kind: '数据结构',
    options: '排序去重 | 需要额外恢复原顺序',
    module: '事件',
    prefix: 'EV',
    purpose: '测试引用',
    constraint: '保序',
    cost: '空间',
    recheck: '容量不足',
    paths: 'src/events.ts',
    cases: '去重',
    body: '保序处理',
  }))
    await fill(name, val)
  await page.locator('.labRefPicker summary').click()
  await page.locator('.labRefPicker label').filter({ hasText: '第 1 轮 · 第 2 版' }).locator('input').check()
  await click('保存到本机')
  await visible('保序处理')
  const card = await tool('read', { projectId: 'P01', id: 'EV-01' })
  assert.deepEqual(card.revision.fields.labRefs, [{ id, round: 1, rev: 2 }])
  assert.equal(card.linked.lab[0].rev, 2)
  await tool('labWrite', {
    type: 'round',
    id,
    round: 1,
    baseRev: 2,
    reason: '补充限制',
    fields: { conclusion: '后续修订不可覆盖原引用' },
    requestId: 'after-link',
  })
  const revised = await tool('labRead', { id, round: 1 })
  assert.equal(revised.round.subjectRev, 1)
  assert.equal(revised.round.rev, 3)
  assert.equal((await tool('read', { projectId: 'P01', id: 'EV-01' })).linked.lab[0].rev, 2)
  await page.locator('.labLinkRow').click()
  await visible('两种输出一致。')
  assert.equal(await page.getByText('后续修订不可覆盖原引用').count(), 0)
  await click('返回工作台')
  await visible('保序处理')
  await click('项目档案')
  const archive = page.waitForEvent('download')
  await page.locator('dialog button').filter({ hasText: '导出' }).first().click()
  const zip = unzipSync(readFileSync(await (await archive).path()))
  assert.match(strFromU8(zip['README.md']), /S-01/)
  for (const data of Object.values(zip))
    assert.doesNotMatch(strFromU8(data), /后续修订不可覆盖原引用|保序去重\.json|两种输出一致/)
  assert.deepEqual(errors, [])
  console.log(
    'OK: owner creates before projects, agent reads and records, live measurements, evidence bytes, pinned history, five widths, project export isolation',
  )
  const proposal = {
    projectId: 'P01',
    cardId: 'EV-01',
    cardRev: 1,
    requestId: 'ui-proposal',
    fields: {
      title: '批量事件的保序去重',
      scenario: '一批事件有大量重复，内存足以容纳所有不同的标识。',
      goal: '按首次出现顺序保留每个标识，并核对输出次序。',
    },
  }
  const { id: proposed } = await tool('labPropose', proposal)
  const maturity = async () => (await tool('labRead', { id: proposed })).maturity
  const render = async (count) => {
    await page.reload()
    await page.locator('.labMaturity [role=meter][aria-valuenow="' + count + '"]').waitFor()
  }
  await page.evaluate((s) => {
    location.hash = 'lab/' + s
  }, proposed)
  await visible('去做 S-02 思维实验')
  await page.locator('.labKicker').filter({ hasText: '项目提炼' }).waitFor()
  assert.equal((await maturity()).count, 0)
  const check = async (
    name,
    input,
    scenario,
    expected,
    excludes = '输入无上界且内存固定，需要分批落盘。',
  ) => {
    const output = run(input)
    assert.deepEqual(output.unique, output.sequential)
    const trial = await tool('attach', {
      lab: true,
      requestId: 'proof-' + name,
      name: name + '.json',
      contentBase64: Buffer.from(JSON.stringify({ run: run.toString(), output })).toString('base64'),
    })
    const write = await tool('labWrite', {
      type: 'round',
      id: proposed,
      requestId: 'trial-' + name,
      evidence: [trial.attachmentId],
      fields: {
        ...base.fields,
        title: scenario,
        scenario,
        criterion: '去重结果与线性查找逐项一致。',
        verdict: 'pass',
        baselines: [{ name: '线性查找', summary: '对照已保留的标识，未见过的才追加。' }],
        metrics: [
          { name: '输出顺序', mainstream: output.sequential.join(' '), ours: output.unique.join(' ') },
        ],
        applies: '不同标识数量有上限，允许保存集合。',
        excludes,
        measurement: {
          env: 'Node.js ' + process.version,
          steps: ['运行附件中的 run 函数', '逐项比较输出'],
          data: JSON.stringify(input),
          result: '逐项一致',
        },
        conclusion: '本轮两种算法的输出次序一致。',
        gaps: '未测大样本下的内存占用。',
      },
    })
    assert.equal((await maturity()).count, expected)
    return write
  }
  await check('uniform', ['A', 'A', 'A'], '全部事件相同', 1)
  await check('repeat', ['A', 'A', 'A'], '换名重放同一组数据', 1)
  await check('unique', ['D', 'B', 'C', 'A'], '全部标识各不相同', 2)
  const last = await check('mixed', sample, '重复事件分散到多个位置', 3, null)
  await render(3)
  await visible('补齐适用与禁用条件')
  await tool('labWrite', {
    id: proposed,
    type: 'round',
    round: last.round,
    baseRev: last.rev,
    fields: { excludes: '输入无上界且内存固定，需要分批落盘。' },
    reason: '补齐禁用情景',
    requestId: 'boundary',
  })
  await render(3)
  await visible('待入池复核')
  await page.locator('.labBasis summary').click()
  await visible('情景、样本或证据重复')
  for (const width of [1360, 980, 760, 498, 375]) {
    await page.setViewportSize({ width, height: 895 })
    assert.ok(
      await page.evaluate(() => {
        const el = document.querySelector('.labMain')
        return el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth
      }),
      'maturity overflow ' + width,
    )
    if (width === 1360 || width === 375) await shot('maturity-' + width)
  }
  await page.setViewportSize({ width: 1360, height: 880 })
  await page.locator('.labBasis button').first().click()
  await visible('全部事件相同')
  await tool('labWrite', {
    id: proposed,
    type: 'round',
    round: last.round,
    baseRev: 2,
    requestId: 'remove-proof',
    reason: '撤回证据',
    fields: { verdict: null, gaps: '待补证据' },
    evidence: [],
  })
  await render(2)
  await click('修订命题')
  await page.locator('dialog select[name=level]').selectOption('内部')
  await fill('reason', '只调整可见范围')
  await click('保存命题')
  await page.locator('.labKicker').filter({ hasText: '内部 · 题面第 2 版' }).waitFor()
  await render(2)
  await click('修订命题')
  await fill('title', '批量事件保序去重')
  await fill('reason', '精简标题')
  await click('保存命题')
  await page.locator('.labPage h1').filter({ hasText: '批量事件保序去重' }).waitFor()
  await render(2)
  const revisedSubject = await tool('labRead', { id: proposed })
  assert.equal(revisedSubject.subject.source.cardId, 'EV-01')
  assert.equal(revisedSubject.subject.rev, 3)
  assert.equal(revisedSubject.rounds[0].subjectRev, 1)
  await click('修订命题')
  await fill('goal', '改为以末次出现的顺序输出。')
  await fill('reason', '更换目标')
  await click('保存命题')
  await visible('改为以末次出现的顺序输出。')
  await render(0)
  assert.equal((await tool('labRead', { id: proposed })).subject.source, undefined)
  assert.equal((await tool('labRead', { id: proposed, rev: 3 })).maturity.count, 2)
  console.log(
    'OK: UI level change and title correction preserve count and source, changed goal resets count, old history still readable',
  )
  await tool('labWrite', { id: proposed, type: 'round', fields: { maturity: 3 }, requestId: 'pretend' }, true)
  assert.deepEqual(errors, [])
  console.log(
    'OK: MCP project proposal, real ordered dedup runs, 0/1/2/3 distinct scenarios, missing boundary, replay, evidence withdrawal, five widths',
  )
} catch (e) {
  console.error(
    errors,
    await page
      .locator('body')
      .innerText()
      .then((x) => x.slice(-550))
      .catch(() => ''),
  )
  throw e
} finally {
  await browser.close()
  await client.close()
  server.close()
  server.closeAllConnections()
  db.close()
  rmSync(home, { recursive: true, force: true })
}
