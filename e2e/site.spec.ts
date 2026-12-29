import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import type { BuildState } from '../src/lib/data.ts'
import { latest, currentDownloads } from '../src/lib/releases.ts'
const { snapshot }: BuildState = JSON.parse(readFileSync('.origin/site.json', 'utf8'))
const projects = snapshot.projects
const pages = [
  '',
  'projects/',
  'downloads/',
  'releases/',
  'updates/',
  'builds/',
  'docs/',
  'graph/',
  'api/',
  'status/',
  'about/',
]
const route = (slug: string) => 'projects/' + slug + '/'
const origin = 'http://127.0.0.1:4341'
const problems = new WeakMap<Page, string[]>()
test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  problems.set(page, errors)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    // Firefox sometimes attributes a pre-style layout to Playwright's injected debugger on navigation.
    if (
      m.type() === 'warning' &&
      m.text().includes('Layout was forced') &&
      m.text().includes('debugger eval code')
    )
      return
    if (
      m.text().includes('Failed to load resource') &&
      m.location().url.startsWith('https://api.github.com/')
    )
      return
    if (['error', 'warning'].includes(m.type())) errors.push(m.type() + ': ' + m.text())
  })
  page.on('response', (r) => {
    if (r.url().startsWith(origin) && r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  // No request to a project owner or a third-party server is needed for a browser test.
  await page.route('**/*', (r) => {
    if (
      r
        .request()
        .url()
        .startsWith(origin + '/')
    )
      return r.continue()
    if (r.request().url().startsWith('https://api.github.com/'))
      return r.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, body: '{}' })
    return r.abort()
  })
})
test.afterEach(async ({ page }) => expect(problems.get(page)).toEqual([]))
test('首页可轮播、打开项目、搜索及切换外观，不提前下载搜索和图谱', async ({ page }) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await page.goto('./')
  await expect(page).toHaveTitle('Origin · Aren Vox')
  await expect(page.locator('main')).toContainText('全部项目')
  expect(requests.some((u) => u.includes('/api/v2/'))).toBe(false)
  const slides = page.locator('[data-slide]')
  if ((await slides.count()) > 1) {
    await page.locator('[data-next]').click()
    await expect(slides.nth(1)).toBeVisible()
    await page.locator('[data-slider]').press('ArrowLeft')
    await expect(slides.first()).toBeVisible()
  }
  await page.locator('#mode').click()
  const selected = await page.locator('html').getAttribute('data-theme')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', selected!)
  await page.keyboard.press('Control+k')
  await expect(page.locator('#finder')).toBeVisible()
  await page.locator('#finder input').fill('安装')
  await page.locator('#finder input').press('Enter')
  await expect(page).toHaveURL(/docs\/\?q=/)
  await expect(page.locator('#doc-search [name=q]')).toHaveValue('安装')
  await page.goto('./')
  if (await slides.count()) {
    const anchor = slides.first().locator('.primary')
    const target = await anchor.getAttribute('href')
    await anchor.click()
    await expect(page).toHaveURL(origin + target)
    await expect(page.locator('h1')).toBeVisible()
  }
})
test('移动端导航、项目筛选、画廊和锚点定位', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./')
  await page.locator('#menu').click()
  await expect(page.locator('#global-nav')).toBeVisible()
  await page.locator('#global-nav a').first().click()
  await expect(page).toHaveURL(/\/projects\/$/)
  const q = page.locator('[data-filters] input')
  await q.fill('origin-not-a-present-project-12345678901234567890')
  await expect(page.locator('[data-empty]')).toBeVisible()
  await page.locator('[data-filters] button[type="reset"]').click()
  await expect(page.locator('[data-row]:visible')).toHaveCount(projects.length)
  const multi = projects.find(
    (p) =>
      (p.metadata.screenshots?.length ?? 0) > 1 &&
      p.metadata.screenshots?.every((s) => s.url.startsWith('https://airanluo-dot.github.io/Origin/')),
  )
  if (multi) {
    await page.goto(route(multi.slug))
    await page.locator('[data-pick]').nth(1).click()
    await expect(page.locator('[data-shot]').nth(1)).toBeVisible()
    await page.locator('[data-shot]:visible a').click()
    await expect(page.locator('dialog.zoom')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.zoom')).not.toBeVisible()
    await page.locator('.jump a[href="#changes"]').click()
    await expect(page).toHaveURL(/#changes$/)
  }
})
test('正式版、预发行、网站及 CI 与公开证据一致', async ({ page }) => {
  await page.goto('downloads/')
  const input = page.locator('[data-filters] select[name="project"]')
  for (const p of projects) {
    await input.selectOption({ value: p.slug })
    const downloads = currentDownloads(p)
    await expect(page.locator('#packages [data-row]:visible')).toHaveCount(downloads.length)
    for (const g of downloads) {
      const row = page.locator('[data-row]:visible').filter({ hasText: g.release.tag })
      await expect(row.first()).toBeVisible()
      for (const file of g.assets.filter((a) => a.kind === 'installer')) {
        await expect(row.locator('[data-download="' + file.id + '"]').first()).toHaveAttribute(
          'href',
          file.url,
        )
      }
    }
  }
  for (const p of projects.slice(0, 12)) {
    await page.goto(route(p.slug))
    await expect(page.locator('h1')).toHaveText(p.name)
    const r = latest(p, 'stable')
    if (r) await expect(page.locator('.product-meta a').first()).toHaveAttribute('href', r.url)
    else await expect(page.locator('.channel-row>div:first-child')).toContainText('暂无')
    if (p.pulls.some((pr) => pr.draft)) await expect(page.locator('#changes')).toContainText('草稿 PR')
    const withdrawal = p.releases.find((r) => r.channel === 'withdrawn')
    if (withdrawal) {
      await page.goto('releases/' + p.slug + '/' + withdrawal.id + '/')
      await expect(page.locator('[data-download]')).toHaveCount(0)
      await expect(page.locator('.article-page')).toContainText('已撤回')
    }
  }
})
test('关键路由均可独立访问，窄屏深色不溢出，无框架报错', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 320, height: 800 })
  for (const path of [...pages, ...projects.slice(0, 12).map((p) => route(p.slug))]) {
    const response = await page.goto(path || './', { waitUntil: 'domcontentloaded' })
    expect(response?.status(), path).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('main')).not.toBeEmpty()
    await expect(page.locator('astro-error-overlay,vite-error-overlay')).toHaveCount(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      path,
    ).toBeLessThanOrEqual(1)
  }
})
test('公开状态页在外部接口不可用时标明未核实，不产生虚假心跳', async ({ page }) => {
  await page.goto('status/')
  await expect(page.locator('#headline')).toHaveText('暂时无法核实定时运行')
  await expect(page.locator('#scheduled')).toContainText('暂无可核实记录')
  await expect(page.locator('#deployment')).toContainText('暂时无法核实')
})
test('主要流程通过 WCAG 自动检查', async ({ page }) => {
  test.setTimeout(120000)
  for (const path of [
    '',
    'projects/',
    'downloads/',
    'graph/',
    'docs/',
    'status/',
    ...projects.slice(0, 3).map((p) => route(p.slug)),
  ]) {
    await page.goto(path || './')
    if (['graph/', 'docs/'].includes(path))
      await page.locator('[aria-busy="true"]').first().waitFor({ state: 'hidden' })
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const failures = results.violations.map((v) => [path, v.id, v.nodes.slice(0, 4).map((n) => n.target)])
    expect.soft(failures, path).toEqual([])
  }
})
