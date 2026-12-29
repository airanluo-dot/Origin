/** Public, unauthenticated deployment smoke check. Run independently of the build runner. */
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { absolute } from '../src/lib/paths.ts'
interface Expected {
  source?: string
  fingerprint?: string
  fetch?: typeof fetch
}
export async function verifyLive({ source, fingerprint, fetch: transport = fetch }: Expected = {}) {
  let requests = 0
  const nonce = Date.now()
  async function get(path: string) {
    requests++
    const res = await transport(absolute(path) + '?publication=' + nonce, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) throw new Error(path + ' HTTP ' + res.status)
    return res
  }
  const marker = (await (await get('origin-deployment.json')).json()) as {
    schema: number
    sourceSha: string
    fingerprint: string
    projects: { id: number; slug: string }[]
  }
  if (
    marker.schema !== 2 ||
    !Array.isArray(marker.projects) ||
    !marker.projects.length ||
    !/^[a-f0-9]{64}$/.test(marker.fingerprint)
  )
    throw new Error('Pages 尚未提供 2.0 发布清单')
  if ((source && marker.sourceSha !== source) || (fingerprint && marker.fingerprint !== fingerprint))
    throw new Error('线上版本与本次候选不符')
  const paths = [
    '',
    'projects/',
    'downloads/',
    'updates/',
    'releases/',
    'graph/',
    'docs/',
    'status/',
    'api/',
    'about/',
    'builds/',
  ]
  for (const p of marker.projects.slice(0, 12)) {
    if (!/^[a-z0-9_.-]+$/.test(p.slug) || p.slug === '..' || p.slug === '.')
      throw new Error('公开清单的路径无效')
    paths.push('projects/' + p.slug + '/')
  }
  for (const path of paths) {
    const text = await (await get(path)).text()
    if (
      !text.includes('<main') ||
      !text.includes('<h1') ||
      !text.includes('rel="canonical"') ||
      text.includes('astro-error-overlay')
    )
      throw new Error('线上页面不完整 ' + path)
    if (path === 'status/' && !text.includes('最近成功部署')) throw new Error('状态页内容异常')
  }
  const json = async (p: string) => (await (await get(p)).json()) as Record<string, any>
  const status = await json('api/v2/status.json')
  const listing = await json('api/v2/projects.json')
  const search = await json('api/v2/search.json')
  const graph = await json('api/v2/graph.json')
  const feed = await json('feed.json')
  if (
    status.fingerprint !== marker.fingerprint ||
    status.sourceSha !== marker.sourceSha ||
    search.projects?.length !== marker.projects.length ||
    graph.nodes?.length !== marker.projects.length ||
    listing.projects?.length !== marker.projects.length ||
    !Array.isArray(feed.items)
  )
    throw new Error('线上 JSON 数据不同步')
  for (const path of ['rss.xml', 'atom.xml', 'sitemap.xml', 'brand/origin-64.png']) {
    const res = await get(path)
    if (path.endsWith('.xml')) {
      if (!(await res.text()).includes('<?xml')) throw new Error('无效 XML')
    } else if (!res.headers.get('content-type')?.startsWith('image/')) throw new Error('图标不可用')
  }
  return {
    checkedAt: new Date().toISOString(),
    requests,
    source: marker.sourceSha,
    fingerprint: marker.fingerprint,
    projects: marker.projects.length,
    collection: status.collection,
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (let attempt = 0; ; attempt++) {
    try {
      console.log(
        JSON.stringify(
          await verifyLive({
            source: process.env.EXPECTED_SOURCE,
            fingerprint: process.env.EXPECTED_FINGERPRINT,
          }),
        ),
      )
      break
    } catch (error) {
      if (!process.env.EXPECTED_SOURCE || attempt === 6) throw error
      console.log('等待 Pages 节点刷新（' + (attempt + 1) + '/6）')
      await delay(Math.min(4000 * 2 ** attempt, 30000))
    }
  }
}
