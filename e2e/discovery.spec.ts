import { test, expect } from '@playwright/test'
import type { GraphData } from '../src/lib/graph.ts'
import type { SearchIndex } from '../src/lib/search.ts'

test('图谱可按真实条目聚焦、缩放、筛选，并在移动列表查看证据', async ({ page, request }) => {
  const response = await request.get('api/v2/graph.json')
  expect(response.ok()).toBeTruthy()
  const graph: GraphData = await response.json()
  expect(graph.schema).toBe(2)
  await page.setViewportSize({ width: 1350, height: 900 })
  await page.goto('graph/')
  const board = page.locator('.graph-board')
  const nodes = page.locator('.graph-node')
  await expect(board).toHaveAttribute('aria-busy', 'false')
  await expect(nodes).toHaveCount(graph.nodes.length)
  if (!graph.nodes.length) {
    await expect(page.locator('.graph-note')).toContainText('暂无公开项目')
    return
  }
  const point = graph.nodes.at(-1)!
  const chosen = nodes.and(page.locator('[data-id="' + point.id + '"]'))
  await chosen.press('Enter')
  await expect(chosen).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.graph-focal h2')).toHaveText(point.name)
  await expect(page.locator('.graph-facts a')).toHaveAttribute('href', '/Origin/projects/' + point.slug + '/')
  const world = page.locator('.graph-world')
  const transform = await world.getAttribute('style')
  await page.locator('[data-zoom=in]').click()
  await expect(world).not.toHaveAttribute('style', transform!)
  await page.locator('[data-zoom=fit]').click()
  await expect(world).toHaveAttribute('style', transform!)

  const platform = graph.nodes.flatMap((n) => n.platforms)[0]
  if (platform) {
    const selector = page.locator('#project-graph [name=platform]')
    await selector.selectOption({ value: platform })
    await expect(nodes).toHaveCount(graph.nodes.filter((n) => n.platforms.includes(platform)).length)
    await selector.selectOption('')
  }
  const group = graph.groups.findIndex((g) => g.kind === 'shared' && g.members.length > 1)
  if (group >= 0 || graph.links.length || graph.groups.some((g) => g.members.length > 1)) {
    const filter = page.locator('#project-graph [name=relation]')
    const value = group >= 0 ? 'group:' + group : (graph.links[0]?.kind ?? 'similar')
    await filter.selectOption({ value })
    await expect(page.locator('.graph-lines path').first()).toBeAttached()
    await page.locator('.graph-connections summary').first().click()
    await expect(page.locator('.graph-evidence a:visible').first()).toHaveAttribute('href', /^https:\/\//)
    await filter.selectOption('')
  }
  const query = page.locator('#project-graph [name=q]')
  await query.fill(point.name)
  await query.press('Enter')
  await chosen.press('Enter')
  await expect(page.locator('.graph-focal h2')).toHaveText(point.name)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('graph/')
  const rows = page.locator('.graph-list .graph-pick')
  await expect(rows).toHaveCount(graph.nodes.length)
  await rows.first().click()
  await expect(page.locator('.graph-focal h2')).toBeVisible()
  await page.locator('[data-view=map]').click()
  await expect(nodes.first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('文档支持本地匹配、项目及版本筛选、分享 URL 和章节定位', async ({ page, request }) => {
  const response = await request.get('api/v2/search.json')
  expect(response.ok()).toBeTruthy()
  const index: SearchIndex = await response.json()
  expect(index.schema).toBe(2)
  await page.goto('docs/')
  const root = page.locator('#doc-search')
  const results = root.locator('.doc-result')
  const query = root.locator('[name=q]')
  await expect(root.locator('#search-results')).toHaveAttribute('aria-busy', 'false')
  if (!index.records.length) {
    await expect(root.getByRole('status')).toContainText('没有匹配')
    return
  }
  await expect(results.first()).toBeVisible()
  const project = index.projects.find((p) => /[\p{L}\p{N}]/u.test(p.name))
  if (project) {
    await root.locator('[name=project]').selectOption({ value: project.slug })
    await query.fill(project.name)
    await expect(root.locator('mark').first()).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBe(project.name)
    await expect(results.first().locator('[data-project]')).toHaveText(project.name)
  }
  await query.fill('nomatch24380912205document32559992')
  await expect(root.getByRole('status')).toContainText('没有匹配')
  await root.locator('[type=reset]').click()
  await expect(query).toHaveValue('')
  await expect(results.first()).toBeVisible()

  const versioned = index.records.find((r) => r.kind === 'release') || index.records[0]
  await root.locator('[name=project]').selectOption({ value: versioned.project })
  await root.locator('[name=version]').selectOption({ value: versioned.version })
  await expect(results.first().locator('[data-version]')).toHaveText(versioned.version)
  const shared = new URL(page.url())
  expect(shared.searchParams.get('project')).toEqual(versioned.project)
  expect(shared.searchParams.get('version')).toEqual(versioned.version)
  await page.reload()
  await expect(root.locator('[name=version]')).toHaveValue(versioned.version)

  const section = index.records.find(
    (r) =>
      r.section &&
      r.kind !== 'link' &&
      r.href.includes('#h-') &&
      /[\p{L}\p{N}]/u.test(r.section) &&
      r.section.length <= 90,
  )
  if (!section) return
  const search = new URLSearchParams({
    project: section.project,
    version: section.version,
    q: section.section!,
  })
  await page.goto('docs/?' + search)
  const target = root.locator('.doc-title[href^="/Origin/"][href*="#h-"]').first()
  await expect(target).toBeVisible()
  const url = new URL((await target.getAttribute('href'))!, page.url())
  expect(url.origin).toBe(new URL(page.url()).origin)
  await target.click()
  await expect(page).toHaveURL(url.toString())
  await expect
    .poll(() =>
      page.evaluate(() => {
        const anchor = document.getElementById(decodeURIComponent(location.hash.slice(1)))
        return !!anchor?.getClientRects().length
      }),
    )
    .toBeTruthy()
})

test('损坏的静态数据不会留下空白视图，重试可恢复', async ({ page }) => {
  for (const [path, api, selector] of [
    ['docs/', 'search', '#doc-search'],
    ['graph/', 'graph', '#project-graph'],
  ]) {
    await page.route('**/api/v2/' + api + '.json', (route) => route.fulfill({ json: { schema: 0 } }), {
      times: 1,
    })
    await page.goto(path)
    const root = page.locator(selector)
    const retry = root.locator('[data-retry]')
    await expect(retry).toBeVisible()
    await retry.click()
    await expect(root.locator('[aria-busy]')).toHaveAttribute('aria-busy', 'false')
    await expect(root.getByRole('status')).not.toContainText('无法加载')
  }
})

test.describe('无脚本环境', () => {
  test.use({ javaScriptEnabled: false })
  test('保留项目和文档链接，并隐藏依赖脚本的控件', async ({ page, request }) => {
    const data: GraphData = await (await request.get('api/v2/graph.json')).json()
    for (const route of ['graph/', 'docs/']) {
      await page.goto(route)
      await expect(page.locator('main .discovery-tools')).toBeHidden()
      await expect(page.locator('main noscript .notice')).toBeVisible()
      await expect(page.locator('main noscript li a')).toHaveCount(data.nodes.length)
    }
  })
})
