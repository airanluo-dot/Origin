import { createHash } from 'node:crypto'
import { readdir, readFile, lstat } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { SyntaxValidator } from 'fast-xml-validator'
import sharp from 'sharp'
import type { BuildState } from '../src/lib/data.ts'
import type { SearchIndex } from '../src/lib/search.ts'
import type { GraphData } from '../src/lib/graph.ts'
import { absolute, BASE, ORIGIN, openURL, projectUrl, docUrl, releaseUrl, site } from '../src/lib/paths.ts'
import { currentDownloads, activeArtifacts } from '../src/lib/releases.ts'
import { assertSnapshot, fingerprint, hasSecret } from './collect/validation.ts'
import { manifest, parseManifest } from './plan.ts'
import { atomic, sha256, writeJson } from './files.ts'
import { xml } from './feeds.ts'

function ensure(test: unknown, message: string): asserts test {
  if (!test) throw new Error(message)
}
export async function allFiles(root: string, folder = root): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const child = join(folder, entry.name)
    ensure(!entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()), '不允许链接或特殊文件')
    ensure(!entry.name.startsWith('.') || entry.name === '.nojekyll', '产物含隐藏文件')
    if (entry.isDirectory()) files.push(...(await allFiles(root, child)))
    else files.push(relative(root, child).replaceAll('\\', '/'))
  }
  return files.sort()
}
export interface Page {
  ids: Set<string>
  links: string[]
  download: Map<number, string>
  canonical: string
  redirect: boolean
  noindex: boolean
  h1: number
  scripts: number
  project?: number
  og?: string
}

function inspect(input: string, file: string) {
  const page: Page = {
    ids: new Set(),
    links: [],
    download: new Map(),
    canonical: '',
    redirect: false,
    noindex: false,
    h1: 0,
    scripts: 0,
  }
  function visit(node: Tree.Node, inProse = false) {
    if ('tagName' in node) {
      const tag = node.tagName
      const attr = Object.fromEntries(node.attrs.map((a) => [a.name, a.value]))
      if (tag === 'h1') page.h1++
      if (attr.id) {
        ensure(!page.ids.has(attr.id), '重复 ID ' + file + '#' + attr.id)
        page.ids.add(attr.id)
      }
      if (tag === 'link' && attr.rel === 'canonical') page.canonical = attr.href
      if (tag === 'meta' && attr['http-equiv'] === 'refresh') page.redirect = true
      if (tag === 'meta' && attr.name === 'robots' && attr.content.includes('noindex')) page.noindex = true
      if (tag === 'meta' && attr.property === 'og:image') {
        page.og = attr.content
        page.links.push(attr.content)
      }
      if (attr['data-project-id']) page.project = Number(attr['data-project-id'])
      if (attr['data-download']) page.download.set(Number(attr['data-download']), attr.href)
      if (tag === 'img') ensure('alt' in attr && !!attr.src, '图片缺少替代文本或来源 ' + file)
      if (tag === 'script') page.scripts++
      inProse = inProse || attr.class?.split(' ').includes('prose') === true
      ensure(!Object.keys(attr).some((a) => /^on[a-z]/i.test(a)), '禁止内联事件 ' + file)
      ensure(
        !inProse ||
          ![
            'script',
            'style',
            'iframe',
            'object',
            'form',
            'input',
            'svg',
            'embed',
            'video',
            'math',
            'base',
          ].includes(tag),
        '不安全文档内容 ' + file,
      )
      for (const key of ['href', 'src', 'action', 'poster']) {
        if (attr[key]) page.links.push(attr[key])
      }
      if (attr.srcset)
        for (const entry of attr.srcset.split(',')) page.links.push(entry.trim().split(/\s+/)[0])
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, inProse)
  }
  visit(parse(input))
  return page
}
function pathFromURL(url: URL) {
  const path = decodeURIComponent(url.pathname.slice(BASE.length))
  ensure(!path.includes('\\') && !path.split('/').some((s) => s === '..' || s === '.'), '站内路径无效')
  return path.endsWith('/') || !path ? path + 'index.html' : path
}

export async function validate(state: BuildState, dir = 'dist') {
  const { snapshot, sourceSha } = state
  assertSnapshot(snapshot)
  ensure(fingerprint(snapshot) === state.fingerprint, '快照已被修改')
  ensure(state.report.status !== 'failed', '采集未成功')
  const read = (file: string) => readFile(join(dir, file), 'utf8')
  const json = async (file: string) => JSON.parse(await read(file))
  const live = parseManifest(await json('origin-deployment.json'))
  ensure(
    JSON.stringify(live) === JSON.stringify(manifest(snapshot, sourceSha, state.fingerprint)),
    '发布标识与快照不一致',
  )
  const files = new Set(await allFiles(dir))
  const pages = new Map<string, Page>()
  const references: { from: string; link: string }[] = []
  let totalBytes = 0
  let images = 0
  const proofs: string[] = []
  for (const file of files) {
    if (file === 'sitemap.xml') continue
    ensure(!/\.(?:map|env|log|tsx?|pem|key|ya?ml|bak|lock|zip)$/i.test(file), '不应发布的文件 ' + file)
    const data = await readFile(join(dir, file))
    ensure(data.length > 0 || file === '.nojekyll', '空文件 ' + file)
    ensure(data.length < 50_000_000, '静态文件过大 ' + file)
    const status = await lstat(join(dir, file))
    ensure(status.nlink === 1, '不允许硬链接')
    totalBytes += data.length
    proofs.push(file + ' ' + sha256(data))
    if (/\.(?:jpg|jpeg|png|avif|webp|svg|gif)$/i.test(file)) {
      const { width, height } = await sharp(data, { limitInputPixels: 60_000_000 }).metadata()
      ensure(width && height, '图片无法解码 ' + file)
      if (file.endsWith('.svg'))
        ensure(!/<script\b|\bon\w+=|<foreignObject/i.test(data.toString()), '不安全图标')
      images++
      continue
    }
    if (!/\.(?:js|html|xml|css|txt|json)$/i.test(file)) continue
    const contents = data.toString()
    ensure(!hasSecret(contents), '检测到疑似凭据，阻止发布 ' + file)
    if (file.endsWith('.json')) JSON.parse(contents)
    if (file.endsWith('.xml')) SyntaxValidator.validate(contents, { multipleRoots: false })
    if (file.endsWith('.css'))
      for (const m of contents.matchAll(/url\(["']?([^"'()]+)["']?\)/g)) {
        if (!m[1].startsWith('data:')) references.push({ from: file, link: m[1] })
      }
    if (!file.endsWith('.html')) continue
    const policy = contents.match(/<meta http-equiv="content-security-policy" content="([^"]+)"/i)?.[1]
    ensure(policy && !/script-src[^;]*unsafe-inline/.test(policy), '脚本策略无效 ' + file)
    for (const [, attrs, body] of contents.matchAll(/<script([^>]*)>([^]*?)<\/script>/gi)) {
      if (/\bsrc=/.test(attrs)) continue
      ensure(
        policy.includes('sha256-' + createHash('sha256').update(body).digest('base64')),
        '内联脚本摘要不匹配 ' + file,
      )
    }
    const page = inspect(contents, file)
    pages.set(file, page)
    for (const link of page.links) references.push({ from: file, link })
    ensure(
      contents.includes('<main') && contents.includes('<title>') && !!page.canonical,
      '缺少页面结构 ' + file,
    )
    if (!page.redirect) {
      ensure(page.h1 === 1 && page.og && page.ids.has('main'), '缺少标题、分享图或主内容 ' + file)
      if (file !== '404.html')
        ensure(page.canonical === absolute(file.replace(/index\.html$/, '')), '错误规范地址 ' + file)
    } else ensure(page.noindex && page.canonical.startsWith(absolute()), '无效重定向 ' + file)
  }
  ensure(totalBytes < 900_000_000, '接近 GitHub Pages 站点容量上限')
  const canonical = [...pages.values()]
    .filter((page) => !page.redirect && !page.noindex)
    .map((page) => page.canonical)
    .sort()
  ensure(
    canonical.length === new Set(canonical).size && canonical.length < 50_000,
    '站点地图条目重复或超过容量',
  )
  const sitemap =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    canonical.map((url) => '<url><loc>' + xml(url) + '</loc></url>').join('\n') +
    '\n</urlset>\n'
  SyntaxValidator.validate(sitemap)
  await atomic(join(dir, 'sitemap.xml'), sitemap)
  files.add('sitemap.xml')
  totalBytes += Buffer.byteLength(sitemap)
  proofs.push('sitemap.xml ' + sha256(sitemap))
  for (const must of [
    'index.html',
    'projects/index.html',
    'downloads/index.html',
    'releases/index.html',
    'builds/index.html',
    'updates/index.html',
    'graph/index.html',
    'docs/index.html',
    'status/index.html',
    'api/index.html',
    'about/index.html',
    '404.html',
    'robots.txt',
    'rss.xml',
    'atom.xml',
    'feed.json',
    'api/v1/projects.json',
    'api/v2/status.json',
    'api/v2/projects.json',
    'api/v2/downloads.json',
    'api/v2/releases.json',
    'api/v2/activity.json',
  ])
    ensure(files.has(must), '缺少关键文件 ' + must)
  const { projects } = snapshot
  const search: SearchIndex = await json('api/v2/search.json')
  const graph: GraphData = await json('api/v2/graph.json')
  const slugs = new Set(projects.map((p) => p.slug))
  ensure(
    search.schema === 2 &&
      search.projects.length === projects.length &&
      graph.nodes.length === projects.length,
    '索引数量不符',
  )
  ensure(
    graph.nodes.every((n) => projects.some((p) => p.id === n.id && n.slug === p.slug)),
    '图谱存在范围外项目',
  )
  const catalog = await json('api/v2/projects.json')
  ensure(catalog.projects.length === projects.length, 'API 目录数量不符')
  const downloads = pages.get('downloads/index.html')!.download
  const matching = new Set<number>()
  let assetCount = 0
  for (const p of projects) {
    const page = pages.get(pathFromURL(new URL(absolute(projectUrl(p)))))
    ensure(page?.project === p.id, '项目页身份不匹配 ' + p.slug)
    ensure(
      search.records.some((s) => s.project === p.slug && s.kind === 'project'),
      '搜索缺少项目 ' + p.slug,
    )
    const detail = await json('api/v2/projects/' + p.slug + '.json')
    ensure(
      detail.project.id === p.id && detail.project.releases.length === p.releases.length,
      'API 项目记录不符',
    )
    for (const alias of [...p.aliases.map((slug) => projectUrl({ slug })), site('p/' + p.id + '/')]) {
      ensure(
        pages.get(pathFromURL(new URL(absolute(alias))))?.canonical === absolute(projectUrl(p)),
        '历史路径失效',
      )
    }
    for (const doc of p.docs) {
      const href = docUrl(p, doc)
      ensure(files.has(href.slice(BASE.length) + 'index.html'), '文档页面缺失 ' + href)
    }
    for (const r of p.releases) {
      const page = pages.get(releaseUrl(p, r).slice(BASE.length) + 'index.html')
      ensure(page, '发行详情缺失')
      ensure(
        search.records.some((s) => s.kind === 'release' && s.project === p.slug && s.version === r.tag),
        '缺少发行索引',
      )
      if (r.channel === 'withdrawn') ensure(!r.assets.length && !page.download.size, '撤回版本仍能下载')
      for (const a of r.assets) {
        if (!a.available) {
          ensure(!page.download.has(a.id) && !downloads.has(a.id), '失效下载未移除')
          continue
        }
        ensure(page.download.get(a.id) === a.url, '发行资产链接不匹配 ' + r.id + '-' + a.id)
        ensure(a.url.startsWith(p.repository + '/releases/download/'), '发行资产不属于项目')
        assetCount++
      }
    }
    for (const g of currentDownloads(p))
      for (const a of g.assets) {
        if (['document', 'metadata', 'other', 'source'].includes(a.kind) && !a.name.endsWith('.exe')) continue
        ensure(downloads.get(a.id) === a.url, '下载中心遗漏有效文件 ' + a.name)
        matching.add(a.id)
      }
    ensure(
      activeArtifacts(p.artifacts).length === p.artifacts.length &&
        p.artifacts.every((a) => a.requiresLogin === true),
      '测试产物过期或登录信息缺失',
    )
  }
  ensure(
    [...downloads.keys()].every((id) => matching.has(id)),
    '下载中心存在未验证条目',
  )
  for (const hit of search.records) {
    ensure(slugs.has(hit.project) && !!hit.source, '索引出处不完整')
    references.push({ from: 'index.html', link: hit.href })
  }
  let internal = 0
  const remote = new Set<string>()
  const errors = new Set<string>()
  for (const { from, link } of references) {
    const address = new URL(link, absolute(from.replace(/index\.html$/, '')))
    ensure(openURL(address.href), '不安全链接 ' + from)
    if (address.origin !== ORIGIN || !address.pathname.startsWith(BASE)) {
      if (link.startsWith('/') || !/^https?:\/\//.test(link)) errors.add(from + ' → ' + link)
      remote.add(address.href)
      continue
    }
    internal++
    const file = pathFromURL(address)
    if (!files.has(file)) errors.add(from + ' → ' + file)
    else if (address.hash && pages.has(file)) {
      const id = decodeURIComponent(address.hash.slice(1))
      if (id && !pages.get(file)?.ids.has(id)) errors.add(from + ' → ' + file + '#' + id)
    }
  }
  ensure(errors.size === 0, '站内资源或锚点失效 ' + errors.size + '\n' + [...errors].slice(0, 18).join('\n'))
  const home = await read('index.html')
  const gzip = (s: string) => gzipSync(s, { level: 9 }).byteLength
  ensure(!home.includes('api/v2/search.json') && !home.includes('api/v2/graph.json'), '首页包含额外索引请求')
  ensure(gzip(home) < 65_536, '首页压缩 HTML 超出 64 KiB 预算')
  const metrics = {
    pages: pages.size,
    canonical: canonical.length,
    files: files.size,
    bytes: totalBytes,
    images,
    internal,
    externalURLCount: remote.size,
    projects: projects.length,
    docs: projects.reduce((n, p) => n + p.docs.length + Number(!!p.readme), 0),
    releases: projects.reduce((n, p) => n + p.releases.length, 0),
    assets: assetCount,
    downloadButtons: downloads.size,
    searchRecords: search.records.length,
    gzipBytes: { home: gzip(home), search: gzip(JSON.stringify(search)), graph: gzip(JSON.stringify(graph)) },
    artifactSha256: sha256(proofs.sort().join('\n')),
  }
  return metrics
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const state: BuildState = JSON.parse(await readFile('.origin/site.json', 'utf8'))
  const result = await validate(state)
  await writeJson('.origin/quality.json', result)
  if (!process.env.GITHUB_ACTIONS)
    await writeJson('.origin/local.json', manifest(state.snapshot, state.sourceSha, state.fingerprint))
  console.log(JSON.stringify(result, null, 2))
}
