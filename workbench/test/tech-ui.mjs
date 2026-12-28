// Exercise local owner controls with a fresh SQLite database. No fixtures enter a user's library.
import assert from 'node:assert/strict'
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
const category = page.getByRole('combobox', { name: '技术分类' })
const cards = page.locator('.poolList > button')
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
  assert.equal(await category.count(), 0)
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
  assert.ok(item.categories.includes('校验与去重'))
  assert.equal(await cards.locator('.poolTags').getAttribute('title'), item.categories.join('、'))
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
  // Simulate a legacy revision without touching the stored card or exchange pack.
  await page.route('**/api/poolCard', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    if (json.revision.rev === 1) json.revision.fields.recheck = '检查样本。，比较结果。。按需复测。'
    await route.fulfill({ response, json })
  })
  await page.getByLabel('储备卡版本').selectOption({ index: 1 })
  await see(fields.title, page.locator('main'))
  await page.reload()
  await see('正在查看历史版本')
  await see('检查样本。比较结果。按需复测。')
  await page.unroute('**/api/poolCard')
  await click('查看当前第 2 版')
  await click('追加记录')
  await dialog.locator('[name=kind]').selectOption('impl')
  await fill({ text: '验证样本由内存生成。' })
  await click('追加记录', dialog)
  await see('验证样本由内存生成。')
  await page.getByLabel('检索储备卡').fill('去重')
  await page.getByLabel('检索储备卡').press('Enter')
  await page.locator('.poolList button strong').first().waitFor()
  assert.equal(await page.getByRole('button', { name: /交换技术储备池|手动交换|双向同步/ }).count(), 0)
  assert.equal(api('poolCard', { id: item.id }).records.length, 1)
  await click('返回')
  await click('新建项目')
  await fill({ name: '不公开的项目名称' })
  await click('保存到本机')
  await see('验证矩阵')
  await click('新增记录')
  await dialog.locator('button').filter({ hasText: '登记节点' }).click()
  await fill({ name: '任务处理', goal: '合并任务', done: '确保事件顺序一致' })
  await click('保存到本机')
  await see('添加技术卡')
  await click('新增记录')
  await dialog.locator('button').filter({ hasText: '登记技术卡' }).click()
  await dialog.locator('[name=node]').selectOption({ index: 1 })
  await fill({
    choice: '哈希集合判重',
    kind: '数据结构',
    options: '线性扫描 | 大量数据时逐次查重耗时较高',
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
  await category.selectOption('校验与去重')
  await click('待回访')
  await see('有界输入的保序去重', cards)
  await click('追加回访')
  await dialog.locator('[name=outcome]').selectOption('counterexample')
  await fill({
    actual: '顺序出现偏差',
    defect: '并发合并导致顺序改变',
    reproduce: '以两个来源同时投递相同标识',
  })
  await click('追加回访', dialog)
  await see('暂停推荐', page.locator('main'))
  await see('没有匹配的技术储备卡')
  await click('暂停推荐')
  await see('有界输入的保序去重', cards)
  assert.equal(await category.inputValue(), '校验与去重')
  await shot('counterexample')
  const card = api('poolCard', { id: item.id })
  assert.equal(card.adoptions.length, 1)
  assert.equal(card.adoptions[0].visits.length, 1)
  assert.equal(api('techSearch', { query: '去重' }).total, 0)
  assert.equal(api('techSearch', { query: '去重', includePaused: true }).total, 1)
  // The sole frontend result ranks below the first ten hits. Category selection
  // must search the whole pool, even when changing it from a later page.
  const frontend = '前端表单的文件上传与网络权限校验'
  for (let i = 0; i < 11; i++) {
    const key = 'filter-' + i
    api('techWrite', {
      type: 'card',
      requestId: key,
      subject: measured(db, key),
      fields: {
        ...fields,
        title: i ? '数据库事件去重 ' + i : frontend,
        problem: '重复事件需要去重。',
      },
    })
  }
  await page.reload()
  await category.waitFor()
  const options = await category.locator('option').allTextContents()
  for (const text of ['全部分类 · 12', '数据库 · 10', '前端 · 1', '校验与去重 · 12'])
    assert.ok(options.includes(text), text)
  const tags = api('poolIndex', {}).items.find((x) => x.title === frontend).categories
  assert.ok(tags.length > 3)
  const target = cards.filter({ hasText: frontend })
  await see('+' + (tags.length - 3), target)
  await category.selectOption(tags.at(-1))
  assert.equal(await target.locator('.poolTagActive').textContent(), tags.at(-1))
  await category.selectOption('前端')
  await see(frontend, cards)
  assert.equal(await cards.count(), 1)
  assert.deepEqual(await cards.locator('.poolTagActive').allTextContents(), ['前端'])
  await page.setViewportSize({ width: 375, height: 812 })
  assert.equal(await page.locator('.poolFinder').evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  await shot('category')
  await page.setViewportSize({ width: 768, height: 560 })
  await category.selectOption('')
  assert.equal(await cards.count(), 12)
  await click('检索条件')
  await page.getByLabel('运行环境').fill('Node.js')
  await click('检索条件')
  await page.getByLabel('检索储备卡').fill('去重')
  await page.getByLabel('检索储备卡').press('Enter')
  await page.getByRole('button', { name: '下一页' }).waitFor()
  assert.equal(await cards.filter({ hasText: frontend }).count(), 0)
  await category.selectOption('前端')
  await see(frontend, cards)
  assert.equal(await cards.count(), 1)
  await category.selectOption('')
  await click('下一页')
  await page.getByRole('button', { name: '上一页' }).waitFor()
  const request = page.waitForRequest('**/api/techSearch')
  await category.selectOption('数据库')
  const body = (await request).postDataJSON()
  assert.equal(body.category, '数据库')
  assert.equal(body.cursor, undefined)
  await see('数据库事件去重', page.locator('.poolList'))
  assert.equal(await page.getByRole('button', { name: '上一页' }).count(), 0)
  assert.equal(body.env, 'Node.js')
  const heading = await page.getByRole('heading', { name: '储备卡', exact: true }).boundingBox()
  const dropdown = await category.boundingBox()
  assert.ok(Math.abs(heading.y + heading.height / 2 - dropdown.y - dropdown.height / 2) < 2)
  await shot('category-search')
  assert.deepEqual(errors, [])
  console.log(
    'OK: lab to pool, ten fields, five widths, history, adoption, suspension, categories and paging',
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
