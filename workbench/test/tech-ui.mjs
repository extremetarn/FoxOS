// Exercise local owner controls with a fresh SQLite database. No fixtures enter a user's library.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { Store } from '../src/store.ts'
import { routes } from '../src/routes.ts'
import { listen } from '../src/http.ts'
import { call } from '../src/service.ts'
import { fields, practice, measured } from './tech-sample.ts'

const db = new Store(':memory:')
const api = routes(db, call)
const { server, url } = await listen(db, api)
const browser = await chromium.launch(
  process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' },
)
const page = await browser.newPage({ viewport: { width: 1360, height: 880 }, reducedMotion: 'reduce' })
const errors = []
page.setDefaultTimeout(5500)
page.on('pageerror', (e) => errors.push(e.message))
const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
const see = (text, root = page) => root.getByText(text, { exact: false }).first().waitFor()
const dialog = page.locator('dialog[open]')
const fill = async (values) => {
  for (const [key, value] of Object.entries(values)) await dialog.locator('[name=' + key + ']').fill(value)
}
const shot = async (name) => {
  if (process.env.FOXOS_QA_OUTPUT)
    await page.screenshot({ path: join(process.env.FOXOS_QA_OUTPUT, 'pool-' + name + '.png') })
}
try {
  await page.goto(url)
  await click('技术储备池')
  await see('把验证过的方法')
  await shot('empty')
  await click('收录技术')
  await see('至少 3 个不同情景', dialog)
  assert.ok(await dialog.getByRole('button', { name: '收录技术' }).isDisabled())
  await click('取消', dialog)
  const subject = measured(db)
  await click('思维实验室')
  await click('复核并收录技术')
  await see('待入池复核', dialog)
  await fill(fields)
  await click('收录技术', dialog)
  await see(fields.title, page.locator('main'))
  const [item] = api('poolIndex', {}).items
  assert.equal(item.title, fields.title)
  await page.mouse.move(0, 0)
  if (process.env.FOXOS_QA_OUTPUT) await page.locator('.poolToast').waitFor({ state: 'hidden' })
  await shot('overview')
  for (const [width, height] of [
    [1360, 880],
    [980, 700],
    [768, 560],
    [600, 427],
    [375, 812],
  ]) {
    await page.setViewportSize({ width, height })
    assert.equal(
      await page.evaluate(
        () =>
          [...document.querySelectorAll('header,main,.poolArticle,aside')].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ) && document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      'overflow at ' + width,
    )
    if (width === 375) await shot('narrow')
  }
  await page.setViewportSize({ width: 1360, height: 880 })
  await click('原理与环境')
  await see(fields.principle)
  await click('性能对比')
  await see(fields.metrics)
  await click('来源与版本')
  await see('3 个情景通过实测')
  await click('修订')
  await fill({ title: '有界输入的保序去重', reason: '说明规模限制' })
  await click('修订储备卡', dialog)
  await see('有界输入的保序去重', page.locator('main'))
  await page.getByLabel('储备卡版本').selectOption({ index: 1 })
  await see(fields.title, page.locator('main'))
  await page.reload()
  await see('正在查看历史版本')
  await click('查看当前第 2 版')
  await click('追加记录')
  await dialog.locator('[name=kind]').selectOption('impl')
  await fill({ text: '验证样本由内存生成。' })
  await click('追加记录', dialog)
  await see('验证样本由内存生成。')
  await page.getByLabel('检索储备卡').fill('去重')
  await page.getByLabel('检索储备卡').press('Enter')
  await page.locator('.poolList button strong').first().waitFor()
  await click('交换技术储备池')
  const download = page.waitForEvent('download')
  await click('导出交换包', dialog)
  const path = await (await download).path()
  const payload = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(payload.pool.revisions.length, 2)
  assert.equal(payload.pool.records.length, 1)
  await dialog.locator('input[type=file]').setInputFiles(path)
  await see('本机生成的文件', dialog)
  await click('关闭', dialog)
  await click('返回')
  await click('新建项目')
  await fill({ name: '不公开的项目名称' })
  await click('保存到本机')
  await see('验证矩阵')
  await click('新增记录')
  await dialog.locator('button').filter({ hasText: '登记技术卡' }).click()
  await fill({
    name: '事件归并',
    module: '批处理',
    prefix: 'JOB',
    purpose: '合并任务',
    constraint: '保序',
    cost: '内存',
    recheck: '输入扩大',
    cases: '顺序',
    body: '保留首个标识',
  })
  await dialog.locator('[name=decision]').selectOption('adopted')
  await dialog.locator('.poolPicker summary').click()
  await dialog.locator('.poolChoices button').first().click()
  await click('保存到本机')
  await see('保留首个标识')
  assert.equal(api('poolCard', { id: item.id }).adoptions.length, 0)
  await click('登记实际采用')
  await fill(practice)
  await click('登记实际采用', dialog)
  await see('待回访', page.locator('main'))
  await click('追加回访')
  await dialog.locator('[name=outcome]').selectOption('counterexample')
  await fill({
    actual: '顺序出现偏差',
    defect: '并发合并导致顺序改变',
    reproduce: '以两个来源同时投递相同标识',
  })
  await click('追加回访', dialog)
  await see('暂停推荐', page.locator('main'))
  await shot('counterexample')
  const card = api('poolCard', { id: item.id })
  assert.equal(card.adoptions.length, 1)
  assert.equal(card.adoptions[0].visits.length, 1)
  assert.equal(api('techSearch', { query: '去重' }).total, 0)
  assert.equal(api('techSearch', { query: '去重', includePaused: true }).total, 1)
  // Carry a real return package through the browser file input, including a second device's note.
  const peer = new Store(':memory:')
  try {
    const remote = routes(peer, call)
    remote('poolImport', { pack: api('poolExport', {}) })
    remote('techWrite', {
      type: 'record',
      requestId: 'remote-note',
      id: item.id,
      cardRev: item.rev + 1,
      fields: { kind: 'impl', text: '另一台设备补充的实现说明' },
    })
    const packet = {
      name: '另一端的交换包.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(remote('poolExport', {}))),
    }
    await click('交换技术储备池')
    for (const n of [1, 0]) {
      await dialog.locator('input[type=file]').setInputFiles(packet)
      await see('合并完成，新增 ' + n + ' 项操作，待对端确认 0 项', dialog)
    }
    await click('关闭', dialog)
    await page.locator('main button').filter({ hasText: '验证记录' }).first().click()
    await see('另一台设备补充的实现说明')
    assert.equal(api('poolCard', { id: item.id }).records.length, 2)
  } finally {
    peer.close()
  }
  assert.deepEqual(errors, [])
  console.log(
    'OK: lab to pool, ten fields, five widths, history, exchange, adoption, counterexample and suspension',
  )
} catch (e) {
  await shot('failed')
  console.error('UI issues:', errors, await page.locator('[role=alert]').allTextContents())
  throw e
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
  db.close()
}
