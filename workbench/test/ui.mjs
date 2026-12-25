// Local integration run. Use only a newly created, isolated directory.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { unzipSync } from 'fflate'
import { Store } from '../src/store.ts'
import { listen } from '../src/http.ts'
import { routes } from '../src/routes.ts'
import { call } from '../src/service.ts'

const browser = await chromium.launch(
  process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'msedge' },
)
const temp = mkdtempSync(join(tmpdir(), 'foxos-ui-'))
process.env.FOXOS_HOME = temp
let db, server, url
const start = async () => {
  db = new Store(temp)
  ;({ url, server } = await listen(db, routes(db, call)))
}
const stop = async () => {
  if (server?.listening) {
    const done = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await done
  }
  db?.close()
  db = null
}
const errors = []
const tab = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('request', (r) => {
    if (new URL(r.url()).hostname !== '127.0.0.1' && !r.url().startsWith('blob:'))
      errors.push('External request')
  })
  await page.goto(url)
  return page
}
let p
const button = (name) => p.getByRole('button', { name, exact: true }).first().click()
const navigation = () => p.getByRole('button', { name: 'FoxOS 导航' })
const links = () => p.getByRole('navigation', { name: '快捷导航' })
const entry = (name) => links().getByRole('button', { name, exact: true })
const see = (t) => p.getByText(t, { exact: false }).first().waitFor({ state: 'visible' })
const fill = (k, v) => p.locator('dialog [name=' + k + ']').fill(v)
const shot = async (key) => {
  if (process.env.FOXOS_QA_OUTPUT)
    await p.screenshot({ path: join(process.env.FOXOS_QA_OUTPUT, 'foxos-' + key + '.png') })
}
const saved = async () => {
  await button('保存到本机')
  await p.locator('dialog').waitFor({ state: 'hidden' })
}
try {
  await start()
  p = await tab()
  await see('建立第一个项目')
  assert.equal(await p.locator('.windowControls').count(), 0)
  await navigation().click()
  await entry('管理宿主').waitFor()
  await navigation().click()
  await links().waitFor({ state: 'hidden' })
  await p.setViewportSize({ width: 390, height: 750 })
  await navigation().click()
  await entry('管理宿主').click()
  await p.locator('dialog').waitFor()
  await button('关闭')
  await p.setViewportSize({ width: 1440, height: 900 })
  await button('新建项目')
  await fill('name', '离线记录')
  await saved()
  await see('验证矩阵')
  assert.equal(await p.locator('.windowControls').count(), 0)
  await p.locator('main .heading .write').click()
  await fill('body', '整个项目离线时能记录吗？')
  await saved()
  await see('原始想法')
  await p.locator('main .linkRow').filter({ hasText: '离线记录' }).click()
  await see('验证矩阵')
  assert.equal(await p.locator('.metrics button').nth(2).locator('strong').textContent(), '01')
  await p.locator('nav').getByText('项目流程').click()
  await button('登记节点')
  await fill('name', '存储验证')
  await fill('goal', '附件断网可读')
  await fill('done', '校验内容相同')
  await p.locator('select[name=timeMode]').selectOption('custom')
  await fill('eventTime', '2026-12-01T08:00')
  await saved()
  await see('添加技术卡')
  await button('添加技术卡')
  const fields = {
    name: 'SQLite 本机验证',
    module: '本地存储',
    prefix: 'DB',
    purpose: '重启回读',
    constraint: '仅在本机运行',
    cost: '单写入方',
    recheck: '高并发',
    paths: 'src/store.ts',
    cases: '重启后回读',
    body: '第一版选择依据',
  }
  for (const [k, v] of Object.entries(fields)) await fill(k, v)
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: '证据.txt', mimeType: 'text/plain', buffer: Buffer.from('original evidence') })
  await saved()
  await see('第一版选择依据')
  await button('追问此版')
  await fill('body', '如果写到一半中断呢？')
  await saved()
  await see('原始想法')
  await button('追加回应')
  await fill('body', '补充回滚验证')
  await saved()
  await see('补充回滚验证')
  await p.locator('.left .leaf').filter({ hasText: 'SQLite 本机验证' }).click()
  await button('追加修订')
  await fill('body', '第二版说明回滚')
  await fill('reason', '明确中断恢复')
  await saved()
  await see('第二版说明回滚')
  await button('版本对比')
  await see('第一版选择依据')
  await see('第二版说明回滚')
  await shot('diff')
  await p.close()
  await stop()
  await start()
  p = await tab()
  await p.locator('.left .leaf').filter({ hasText: '如果写到' }).click()
  await p.locator('main .linkRow').filter({ hasText: 'DB-01' }).first().click()
  await see('第一版选择依据')
  const file = p.waitForEvent('download')
  await p.locator('main .option').filter({ hasText: '证据.txt' }).click()
  assert.equal(readFileSync(await (await file).path(), 'utf8'), 'original evidence')
  await button('查看最新版')
  await see('第二版说明回滚')
  await p.locator('main .option').filter({ hasText: '重启后回读' }).click()
  await button('登记验证结果')
  await p.locator('select[name=outcome]').selectOption('pass')
  await fill('env', 'Windows / Node 24')
  await fill('body', '附件内容一致')
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: '证据.txt', mimeType: 'text/plain', buffer: Buffer.from('original evidence') })
  await saved()
  await p.locator('main .status', { hasText: '验证通过' }).waitFor()
  await button('项目档案')
  await see('ZIP 含全部轮次')
  const exported = p.waitForEvent('download')
  await button('导出项目档案')
  const zip = unzipSync(readFileSync(await (await exported).path()))
  const json = JSON.parse(Buffer.from(zip['manifest.json']).toString())
  assert.equal(json.attachments.length, 1)
  assert.equal(json.revisions.filter((v) => v.id === 'DB-01').length, 2)
  const reading = Buffer.from(zip['README.md']).toString()
  for (const text of ['第一版选择依据', '第二版说明回滚', '补充回滚验证', '整个项目离线时能记录吗？']) {
    assert.ok(reading.includes(text))
  }
  assert.equal(Buffer.from(zip['evidence/' + json.attachments[0].sha256]).toString(), 'original evidence')
  await button('关闭')
  const original = p.url()
  for (const [name, back] of [['思维实验室', '返回工作台'], ['技术储备池', '返回']]) {
    await navigation().click()
    await entry(name).click()
    await button(back)
    await p.locator('main .status', { hasText: '验证通过' }).waitFor()
    assert.equal(p.url(), original)
    assert.equal(await navigation().getAttribute('aria-expanded'), 'false')
  }
  await navigation().press('ArrowUp')
  assert.ok(await entry('项目设置').evaluate((el) => el.matches(':focus')))
  await p.keyboard.press('ArrowDown')
  assert.ok(await entry('思维实验室').evaluate((el) => el.matches(':focus')))
  await p.keyboard.press('n')
  assert.equal(await p.locator('dialog').count(), 0)
  await p.keyboard.press('Escape')
  assert.ok(await navigation().evaluate((el) => el.matches(':focus')))
  await navigation().press('Enter')
  await p.keyboard.press('End')
  await p.keyboard.press('Enter')
  await links().waitFor({ state: 'hidden' })
  await p.locator('dialog summary').filter({ hasText: '登记文件变化' }).click()
  await fill('paths', 'src/store.ts')
  await button('登记变化')
  await p.locator('nav').getByText('项目总览').click()
  await see('验证矩阵')
  assert.equal(await p.locator('.metrics button').nth(1).locator('strong').textContent(), '01')
  console.log('OK: UI writes, attachment reuse, history, restart, review and readable ZIP')
  await p.locator('.project').click()
  await button('新建项目')
  await fill('name', '隔离项目')
  await saved()
  await p.locator('.project', { hasText: '隔离项目' }).waitFor()
  await see('尚无技术卡')
  assert.equal(await p.locator('.left .leaf', { hasText: '存储验证' }).count(), 0)
  await p.locator('.project').click()
  await p.locator('dialog .option', { hasText: '离线记录' }).click()
  await p.locator('main .entry', { hasText: 'SQLite 本机验证' }).waitFor()
  await p.locator('.round').selectOption('+')
  await fill('name', '第二轮')
  await saved()
  await see('尚无技术卡')
  await p.locator('.round').selectOption('R01')
  await p.locator('main .entry', { hasText: 'SQLite 本机验证' }).waitFor()
  console.log('OK: changing projects and rounds does not mix records')
  await p.locator('nav').getByText('项目流程').click()
  for (const [name, mode] of [
    ['时间待核实', 'unknown'],
    ['并行验证', 'custom'],
  ]) {
    await button('登记节点')
    await fill('name', name)
    await fill('goal', '核对时间')
    await fill('done', '无虚构的发生时间')
    await p.locator('select[name=timeMode]').selectOption(mode)
    if (mode === 'custom') await fill('eventTime', '2026-12-08T08:00')
    await saved()
  }
  await button('实际经过')
  const chronology = p.locator('.chronology button')
  await chronology.nth(2).waitFor()
  assert.deepEqual(await chronology.locator('b').allTextContents(), ['存储验证', '并行验证', '时间待核实'])
  assert.equal(await chronology.nth(1).locator('.interval').textContent(), '相隔 7 天')
  assert.equal(await chronology.nth(2).locator('small').textContent(), '时间未知')
  console.log('OK: elapsed time for two parallel nodes and an unknown timestamp')
  await p.close()
  await stop()
  process.env.FOXOS_HOME = join(temp, 'replay')
  db = new Store()
  ;({ url, server } = await listen(db, routes(db, call)))
  p = await tab()
  await button('查看 FoxOS 规划示例')
  await button('建立回放项目')
  await see('验证矩阵')
  assert.equal(await p.locator('main .entry').count(), 4)
  await p.mouse.move(0, 0)
  assert.equal(await p.locator('.left button', { hasText: /项目设置|思维实验室|技术储备池/ }).count(), 0)
  for (const [width, height] of [
    [1440, 900],
    [1100, 768],
    [820, 900],
    [600, 430],
    [390, 844],
    [375, 667],
  ]) {
    await p.setViewportSize({ width, height })
    await shot('home-' + width)
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    const before = await p.locator('main').boundingBox()
    await navigation().click()
    await p.mouse.move(0, 0)
    const entries = await links().getByRole('button').allTextContents()
    assert.deepEqual(entries.map((s) => s.trim()), ['思维实验室', '技术储备池', '项目设置'])
    assert.deepEqual(await p.locator('main').boundingBox(), before)
    assert.ok(await p.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth))
    const box = await links().boundingBox()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height)
    for (const item of await links().getByRole('button').all()) await item.click({ trial: true })
    await entry('思维实验室').hover()
    await shot('navigation-' + width)
    await p.mouse.click(width - 2, 2)
    await links().waitFor({ state: 'hidden' })
  }
  await navigation().click()
  await entry('项目设置').click()
  await p.locator('dialog summary').filter({ hasText: '登记文件变化' }).waitFor()
  await button('关闭')
  await button('项目目录')
  await button('新增记录')
  await p.locator('dialog').waitFor()
  await button('关闭')
  await p.keyboard.press('Escape')
  console.log('OK: FoxOS navigation, project return, settings, keyboard, narrow directory and six widths')
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.locator('.metrics button').first().click()
  await button('将这些决定标为已读')
  await p.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal(await p.locator('.metrics button').first().locator('strong').textContent(), '00')
  await p.locator('nav').getByText('项目流程').click()
  await p.locator('main .node').first().waitFor()
  assert.equal(await p.locator('main .node').count(), 5)
  await shot('nodes')
  await p.locator('.left .leaf').filter({ hasText: 'Kahn' }).click()
  await see('时间与辅助空间')
  await shot('algo')
  assert.deepEqual(errors, [])
  console.log('OK: planning replay, flow graph and algorithm card')
} catch (e) {
  if (p && !p.isClosed()) {
    console.error('Dialog:', await p.locator('dialog [role=alert]').allTextContents())
    console.error((await p.locator('body').innerText()).slice(0, 700))
    await shot('error')
  }
  throw e
} finally {
  await browser.close()
  await stop()
  rmSync(temp, { recursive: true, force: true })
}
