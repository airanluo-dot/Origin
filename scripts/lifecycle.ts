/**
 * Full, offline publication rehearsal. No requests to GitHub, no repository edits
 * and no writes to the working checkout's .origin, .generated, or dist.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { SyntaxValidator } from 'fast-xml-validator'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { syntheticGitHub } from '../tests/collect-fixture.ts'
import type { BuildState } from '../src/lib/data.ts'
import { BASE, ORIGIN } from '../src/lib/paths.ts'
import { createSearch, type SearchIndex } from '../src/lib/search.ts'
import { collect, CollectionError, assertSnapshot, fingerprint } from './collect/index.ts'
import { HOUR } from './collect/client.ts'
import { enrich } from './enrich.ts'
import { atomic, jsonFile, writeJson } from './files.ts'
import { checkLinks } from './links.ts'
import { aliasesFor, manifest, parseManifest, plan } from './plan.ts'
import { validate } from './validate.ts'

const command = promisify(execFile)
const root = resolve(import.meta.dirname, '..')
const inputs = [
  'src',
  'scripts',
  'resources',
  'tests/collect-fixture.ts',
  'package.json',
  'package-lock.json',
  'astro.config.ts',
  'tsconfig.json',
]
const withBrowser = process.argv.includes('--browser')
const output = resolve(
  process.argv.find((a) => a.startsWith('--output='))?.slice('--output='.length) ||
    'test-results/lifecycle.json',
)
const submitted = Date.now()
const stable = 'v1.0.0'
const preview = 'v2.0.0-beta.1'
const original = 'OrbitFixture'
const renamed = 'AuroraFixture'
const firstSlug = original.toLowerCase()
const nextSlug = renamed.toLowerCase()
const artifactName = 'SyntheticCI-macOS-arm64'
const canary = 'IsolatedPublicationMarker'
const stableBody = 'NebulaBeacon'
const previewBody = 'AuroraCandidate'

type ProjectApi = {
  id: number
  slug: string
  name: string
  stable: string | null
  preview: string | null
  archived: boolean
  aliases: string[]
  stale: string[]
}
type Policy = 'publish' | 'unchanged' | 'discovery-failure' | 'build-failure' | 'deployment-failure'
type Check = {
  scenario: string
  outcome: Policy
  checks: string[]
  requests?: number
  cacheHits?: number
  status?: string
  plan?: string
  projects?: number
  releases?: number
  digest?: string
  publicTree?: string
  elapsedMs?: number
  pages?: number
  internalReferences?: number
  searchRecords?: number
}
const events: Check[] = []

async function filesIn(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((f) => f.isFile())
    .map((f) => relative(dir, join(f.parentPath, f.name)))
    .sort()
}

async function treeHash(dir: string, files?: string[]) {
  const hash = createHash('sha256')
  for (const path of files ?? (await filesIn(dir))) {
    const data = await readFile(join(dir, path))
    hash.update(JSON.stringify([path, data.length])).update(data)
  }
  return hash.digest('hex')
}

async function isolatedWorkspace() {
  const scratch = existsSync(join(root, '../scratch'))
    ? join(root, '../scratch')
    : process.env.RUNNER_TEMP || tmpdir()
  const dir = await mkdtemp(join(scratch, 'origin-lifecycle-'))
  try {
    await Promise.all(inputs.map((path) => cp(join(root, path), join(dir, path), { recursive: true })))
    await mkdir(join(dir, 'node_modules'))
    // Keep .astro/.vite caches inside this copy. Package code alone is shared read-only.
    for (const name of await readdir(join(root, 'node_modules'))) {
      if (name.startsWith('.')) continue
      await symlink(join(root, 'node_modules', name), join(dir, 'node_modules', name), 'dir')
    }
    await mkdir(join(dir, 'deployments'))
    await mkdir(join(dir, 'home'))
    return dir
  } catch (e) {
    await rm(dir, { recursive: true, force: true })
    throw e
  }
}

async function sourceDigest(dir: string) {
  const paths = (await filesIn(dir)).filter((path) =>
    inputs.some((key) => path === key || path.startsWith(key + sep)),
  )
  return treeHash(dir, paths)
}

function parsePage(markup: string) {
  const contents: string[] = []
  const anchors = new Set<string>()
  const canonicals = new Set<string>()
  let refresh = ''
  function walk(node: DefaultTreeAdapterMap['node']) {
    if ('value' in node) contents.push(node.value)
    if ('tagName' in node) {
      if (node.tagName === 'script' || node.tagName === 'style') return
      const attr = Object.fromEntries(node.attrs.map((a) => [a.name, a.value]))
      if (node.tagName === 'a' && attr.href) anchors.add(attr.href)
      if (node.tagName === 'link' && attr.rel === 'canonical') canonicals.add(attr.href)
      if (node.tagName === 'meta' && attr['http-equiv'] === 'refresh') refresh = attr.content
    }
    if ('childNodes' in node) for (const child of node.childNodes) walk(child)
  }
  walk(parse(markup))
  return { text: contents.join(' ').replace(/\s+/g, ' '), anchors, canonicals, refresh, markup }
}

function artifactsAt(dir: string) {
  const text = (path: string) => readFile(join(dir, path), 'utf8')
  const page = async (path: string) => parsePage(await text(path + 'index.html'))
  const json = async <T>(path: string): Promise<T> => JSON.parse(await text(path))
  const missing = (path: string) =>
    assert.equal(existsSync(join(dir, path)), false, 'Unexpected retained file ' + path)
  const redirect = async (from: string, to: string) => {
    const result = await page(from)
    assert.ok(result.anchors.has(BASE + to), from + ' fallback link')
    assert.equal(result.refresh, '0;url=' + BASE + to)
    assert.ok(result.canonicals.has(ORIGIN + BASE + to), from + ' canonical')
  }
  return { dir, text, page, json, missing, redirect }
}
type Published = ReturnType<typeof artifactsAt>
type Verify = (site: Published, state: BuildState) => Promise<string[]>

async function verifyCollection(site: Published, state: BuildState) {
  const { projects } = state.snapshot
  const api = await site.json<{ projects: ProjectApi[] }>('api/v2/projects.json')
  const graph = await site.json<{ nodes: { id: number }[] }>('api/v2/graph.json')
  const search = await site.json<SearchIndex>('api/v2/search.json')
  const all = await site.json<{ releases: { id: number }[] }>('api/v2/releases.json')
  const feed = await site.json<{ items: { id: string }[] }>('feed.json')
  const receipt = parseManifest(await site.json<unknown>('origin-deployment.json'))
  assert.equal(receipt?.fingerprint, state.fingerprint)
  assert.deepEqual(
    api.projects.map((p) => p.id),
    projects.map((p) => p.id),
  )
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    projects.map((p) => p.id),
  )
  assert.deepEqual(
    search.projects.map((p) => p.slug),
    projects.map((p) => p.slug),
  )
  const ids = projects.flatMap((p) => p.releases.map((r) => r.id)).sort()
  assert.deepEqual(all.releases.map((r) => r.id).sort(), ids)
  assert.deepEqual(feed.items.map((i) => i.id).sort(), ids.map((i) => 'origin-release-' + i).sort())
  for (const path of ['rss.xml', 'atom.xml', 'sitemap.xml'])
    assert.equal(SyntaxValidator.validate(await site.text(path)), true)
  const sitemap = await site.text('sitemap.xml')
  const hub = await site.page('projects/')
  for (const project of projects) {
    assert.ok(sitemap.includes('<loc>' + ORIGIN + BASE + 'projects/' + project.slug + '/</loc>'))
    for (const alias of project.aliases) {
      assert.equal(sitemap.includes('<loc>' + ORIGIN + BASE + 'projects/' + alias + '/</loc>'), false)
    }
    assert.ok(hub.anchors.has(BASE + 'projects/' + project.slug + '/'))
    const product = await site.page('projects/' + project.slug + '/')
    assert.ok(product.text.includes(project.name))
    assert.ok(product.anchors.has(project.repository))
    await site.redirect('p/' + project.id + '/', 'projects/' + project.slug + '/')
    for (const doc of project.docs) {
      const path = 'docs/' + project.slug + '/' + doc.key + '/'
      assert.ok(product.anchors.has(BASE + path))
      assert.ok((await site.page(path)).anchors.has(doc.url))
    }
  }
}

async function verifyVersion(
  site: Published,
  slug: string,
  version: string,
  channel: 'stable' | 'preview',
  releaseId: number,
  term: string,
) {
  const projectURL = 'projects/' + slug + '/'
  const releaseURL = 'releases/' + slug + '/' + releaseId + '/'
  for (const path of ['', projectURL, 'downloads/', 'updates/', 'releases/', releaseURL]) {
    const result = await site.page(path)
    assert.ok(result.text.includes(version), path + ' lacks ' + version)
    if (!['downloads/', releaseURL].includes(path))
      assert.ok(result.anchors.has(BASE + releaseURL), path + ' release link')
  }
  const api = await site.json<{ project: ProjectApi }>('api/v2/projects/' + slug + '.json')
  assert.equal(api.project[channel], version)
  const downloads = await site.json<{
    downloads: { tag: string; channel: string; assets: { url: string; arch: string }[] }[]
  }>('api/v2/downloads.json')
  const selection = downloads.downloads.find((d) => d.channel === channel)
  assert.ok(selection && selection.tag === version)
  const expected =
    'https://github.com/airanluo-dot/' + api.project.name + '/releases/download/' + version + '/App-arm64.dmg'
  assert.equal(selection.assets[0].arch, 'arm64')
  assert.equal(selection.assets[0].url, expected)
  for (const path of ['downloads/', projectURL, releaseURL])
    assert.ok((await site.page(path)).anchors.has(expected), path + ' download')
  const search = createSearch(await site.json<SearchIndex>('api/v2/search.json'))
  assert.ok(
    search({ q: term, project: slug, version }).some(
      (hit) => hit.record.href.startsWith(releaseURL) && hit.record.channel === channel,
    ),
  )
  for (const path of ['rss.xml', 'atom.xml', 'feed.json']) {
    const feed = await site.text(path)
    assert.ok(
      feed.includes(version) && feed.includes(ORIGIN + BASE + releaseURL),
      path + ' release reference',
    )
    assert.ok(feed.includes(term), path + ' release notes')
  }
}

async function verifyEmpty(site: Published) {
  site.missing('projects/' + firstSlug)
  site.missing('projects/' + nextSlug)
  site.missing('p/55')
  for (const path of await filesIn(site.dir)) {
    if (!/\.(?:html|js|json|xml|txt)$/.test(path)) continue
    const body = await site.text(path)
    for (const marker of [original, renamed, canary, stableBody, previewBody, artifactName]) {
      assert.equal(
        (path + ' ' + body).toLowerCase().includes(marker.toLowerCase()),
        false,
        'Public residue in ' + path,
      )
    }
  }
  return ['No project directory, alias, artifact, feed entry or content marker in public files']
}

async function browserChecks(site: Published, redirect: boolean) {
  if (!withBrowser) return []
  const { chromium } = await import('@playwright/test')
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync(chromium.executablePath())
      ? undefined
      : existsSync('/usr/bin/chromium')
        ? '/usr/bin/chromium'
        : undefined)
  const browser = await chromium.launch({ headless: true, executablePath })
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 390, height: 844 },
    })
    const page = await context.newPage()
    const errors: string[] = []
    let failedImage = false
    page.on('pageerror', (err) => errors.push(err.message))
    // Fulfill every navigation and subresource from the temporary candidate, even for absolute URLs.
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url())
      if (u.origin === ORIGIN && u.pathname.startsWith(BASE)) {
        const target = decodeURIComponent(u.pathname.slice(BASE.length))
        const file = resolve(site.dir, target, u.pathname.endsWith('/') ? 'index.html' : '')
        if (file.startsWith(site.dir + sep) && existsSync(file)) {
          await route.fulfill({ path: file })
          return
        }
      }
      if (u.pathname.endsWith('/missing.png')) failedImage = true
      await route.fulfill({ status: 404, body: '' })
    })
    page.setDefaultTimeout(8_000)
    if (redirect) {
      await page.goto(ORIGIN + BASE + 'projects/' + firstSlug + '/?origin=old#downloads')
      await page.waitForURL(ORIGIN + BASE + 'projects/' + nextSlug + '/?origin=old#downloads')
      await page.goto(ORIGIN + BASE + 'releases/' + firstSlug + '/1/?origin=old#downloads')
      await page.waitForURL(ORIGIN + BASE + 'releases/' + nextSlug + '/1/?origin=old#downloads')
    } else {
      await page.clock.install({ time: new Date() })
      await page.goto(ORIGIN + BASE + 'projects/' + firstSlug + '/')
      await page.locator('#readme').scrollIntoViewIfNeeded()
      await page
        .locator('#readme')
        .getByText(/图片暂不可用/)
        .waitFor()
      assert.equal(failedImage, true)
      assert.ok(await page.getByRole('heading', { level: 1, name: original }).isVisible())
      await page.goto(ORIGIN + BASE + 'builds/')
      const temporary = page.locator('[data-expires]').filter({ hasText: artifactName })
      await temporary.waitFor()
      const expires = Date.parse((await temporary.getAttribute('data-expires'))!)
      const milliseconds = expires - (await page.evaluate(() => Date.now()))
      assert.ok(milliseconds > 0)
      await page.clock.fastForward(milliseconds + 1_000)
      await temporary.waitFor({ state: 'detached' })
      await page.locator('[data-no-artifacts]').waitFor()
    }
    assert.deepEqual(errors, [])
    return [
      'Chromium ' +
        browser.version() +
        ' offline · ' +
        (redirect
          ? 'project and release redirect retained query and hash'
          : 'broken README image fell back to visible text; expired CI artifact vanished without a reload'),
    ]
  } finally {
    await browser.close()
  }
}

async function exercise(dir: string) {
  const sourceSha = await sourceDigest(dir)
  const gh = syntheticGitHub()
  const simTime = () => new Date(submitted + events.length * HOUR)
  const stateDir = join(dir, '.origin/collect')
  const driver = {
    cwd: dir,
    timeout: 120_000,
    maxBuffer: 4_000_000,
    env: {
      PATH: process.env.PATH,
      HOME: join(dir, 'home'),
      CI: 'true',
      ASTRO_TELEMETRY_DISABLED: '1',
      NO_COLOR: '1',
    },
  }
  const current = async () => {
    const pointer = (await jsonFile(join(dir, 'active.json'))) as { folder: string } | undefined
    if (!pointer) return undefined
    const live = join(dir, 'deployments', pointer.folder)
    const receipt = parseManifest(await jsonFile(join(live, 'origin-deployment.json')))
    assert.ok(receipt)
    return { receipt, digest: await treeHash(live) }
  }
  let unavailable = ''
  let compiled = 0
  let published = 0
  async function round(scenario: string, outcome: Policy, verify?: Verify) {
    const start = Date.now()
    const before = await current()
    const event: Check = { scenario, outcome, checks: [] }
    events.push(event)
    const previousBuildCount = compiled
    const now = simTime()
    const retained = async () => {
      const after = await current()
      assert.ok(before && after)
      assert.equal(after.digest, before.digest)
      assert.deepEqual(after.receipt, before.receipt)
      event.publicTree = after.digest
      event.checks.push('Public tree and deployment receipt unchanged')
    }
    const finish = () => {
      event.elapsedMs = Date.now() - start
      console.log(
        '[lifecycle] ' + events.length + ' · ' + scenario + ' · ' + outcome + ' · ' + event.elapsedMs + ' ms',
      )
    }

    let result
    try {
      result = await collect({
        stateDir,
        aliases: aliasesFor(before?.receipt),
        fetch: gh.fetch,
        now,
        retries: 1,
        sleep: async () => {},
      })
    } catch (e) {
      if (outcome !== 'discovery-failure') throw e
      assert.ok(e instanceof CollectionError)
      assert.equal(e.report.status, 'failed')
      event.requests = e.report.requests
      event.status = e.report.status
      event.checks.push('Unverified discovery did not start Astro')
      assert.equal(compiled, previousBuildCount)
      await retained()
      finish()
      return
    }
    assert.notEqual(outcome, 'discovery-failure')
    const snapshot = enrich(result.snapshot)
    const brokenRequests: string[] = []
    const links = await checkLinks(snapshot, {
      cacheDir: join(dir, '.origin/links'),
      now,
      force: !!unavailable,
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        assert.equal(url.hostname, 'github.com')
        assert.equal(new Headers(init?.headers).has('authorization'), false)
        if (unavailable && url.pathname.includes(unavailable)) {
          brokenRequests.push(init?.method ?? 'GET')
          if (init?.method === 'GET') assert.equal(new Headers(init.headers).get('range'), 'bytes=0-0')
          return new Response(null, { status: 404 })
        }
        return new Response(null, { status: 200 })
      },
    })
    if (unavailable) assert.deepEqual(brokenRequests, ['HEAD', 'GET'])
    assertSnapshot(snapshot)
    const digest = fingerprint(snapshot)
    if (before?.receipt.fingerprint === digest) snapshot.updatedAt = before.receipt.updatedAt
    else snapshot.updatedAt = result.report.checkedAt
    const decision = plan(manifest(snapshot, sourceSha, digest), before?.receipt)
    Object.assign(event, {
      requests: result.report.requests,
      cacheHits: result.report.cached,
      status: result.report.status,
      plan: decision.reason,
      digest,
      projects: snapshot.projects.length,
      releases: snapshot.projects.reduce((s, p) => s + p.releases.length, 0),
    })
    if (outcome === 'unchanged') {
      assert.equal(decision.publish, false)
      assert.equal(decision.reason, 'unchanged')
      assert.equal(compiled, previousBuildCount)
      event.checks.push('Production plan skipped build and publication')
      await retained()
      finish()
      return
    }
    assert.equal(decision.publish, true, scenario + ' should produce a new candidate')
    const state: BuildState = { snapshot, report: result.report, links, fingerprint: digest, sourceSha }
    await writeJson(join(dir, '.origin/site.json'), state)
    await command(process.execPath, ['--import', 'tsx', 'scripts/generate.ts'], driver)
    const build = () => command(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], driver)
    compiled++
    if (outcome === 'build-failure') {
      // Simulate a partially written candidate in the isolated build directory.
      await writeFile(join(dir, '.origin/site.json'), '{broken-json')
      await assert.rejects(build(), (error: unknown) => {
        if (!(error instanceof Error)) return false
        const failure = error as Error & { stderr?: string; stdout?: string }
        return /JSON|SyntaxError/i.test([failure.message, failure.stderr, failure.stdout].join(' '))
      })
      event.checks.push('Astro rejected corrupted build input')
      await retained()
      finish()
      return
    }
    await build()
    const site = artifactsAt(join(dir, 'dist'))
    const metrics = await validate(state, site.dir)
    await verifyCollection(site, state)
    event.checks.push('Validated generated HTML, sitemap, API, graph, search, RSS, Atom and JSON Feed')
    event.pages = metrics.pages
    event.internalReferences = metrics.internal
    event.searchRecords = metrics.searchRecords
    if (verify) event.checks.push(...(await verify(site, state)))
    const folder = String(events.length)
    await rename(site.dir, join(dir, 'deployments', folder))
    const pending = join(dir, 'pending-' + folder + '.json')
    await atomic(pending, JSON.stringify({ folder }))
    const activate = () => rename(pending, join(dir, 'active.json'))
    if (outcome === 'deployment-failure') {
      // Exercise a real failure of the local atomic switch after all files were verified.
      await rm(pending)
      await assert.rejects(activate(), { code: 'ENOENT' })
      event.checks.push('Local activation failed with ENOENT after candidate verification')
      await retained()
      finish()
      return
    }
    await activate()
    const after = await current()
    assert.equal(after?.receipt.fingerprint, digest)
    event.publicTree = after!.digest
    published++
    finish()
  }

  gh.repo.name = original
  gh.files.clear()
  gh.intercept = (u) => (u.pathname.startsWith('/users/') ? Response.json([]) : undefined)
  await round('empty account', 'publish', verifyEmpty)

  gh.repo.size = 0
  gh.intercept = (u) =>
    u.pathname.endsWith('/commits')
      ? Response.json({ message: 'Git Repository is empty.' }, { status: 409 })
      : undefined
  await round(
    'new public project without README, metadata, icon or release',
    'publish',
    async (site, state) => {
      assert.equal(state.report.status, 'success')
      const product = await site.page('projects/' + firstSlug + '/')
      assert.match(product.text, /暂无公开 README/)
      assert.match(product.text, /暂无正式版/)
      assert.equal((await site.page('downloads/')).markup.includes('data-download='), false)
      assert.ok((await site.page('')).anchors.has(BASE + 'projects/' + firstSlug + '/'))
      return ['Empty repository received a homepage link and detail page without a download']
    },
  )

  gh.intercept = undefined
  gh.repo.size = 12
  gh.head = 'published-readme'
  gh.files.set(
    'README.md',
    '# ' + original + '\n\n' + canary + '\n\n[手册](docs/guide.md#usage)\n\n![损坏图片](images/missing.png)',
  )
  gh.files.set('docs/guide.md', '# Guide\n\n## Usage\n\n使用指南 AtlasGuide')
  gh.releases = [{ ...gh.release(1, stable), body: '正式发布 ' + stableBody }]
  gh.tags = [stable, 'branch-only-tag']
  const expiration = new Date(submitted + 5 * HOUR).toISOString()
  gh.artifacts = [
    {
      id: 444,
      name: artifactName,
      size_in_bytes: 625,
      expired: false,
      expires_at: expiration,
      created_at: new Date(submitted).toISOString(),
      workflow_run: { id: 818 },
    },
  ]
  let oldDocument = ''
  await round('stable release and documentation', 'publish', async (site, state) => {
    await verifyVersion(site, firstSlug, stable, 'stable', 1, stableBody)
    const doc = state.snapshot.projects[0].docs[0]
    oldDocument = 'docs/' + firstSlug + '/' + doc.key + '/'
    const product = await site.page('projects/' + firstSlug + '/')
    assert.ok(product.anchors.has(BASE + oldDocument + '#h-usage'))
    assert.ok((await site.page(oldDocument)).markup.includes('id="h-usage"'))
    assert.ok(product.markup.includes('/images/missing.png'))
    const builds = await site.page('builds/')
    assert.ok(
      builds.text.includes(artifactName) &&
        builds.text.includes('登录') &&
        builds.markup.includes(expiration),
    )
    assert.equal((await site.page('downloads/')).text.includes(artifactName), false)
    assert.ok((await site.page('releases/')).text.includes('branch-only-tag'))
    return [
      'Stable version, direct asset, document anchor, isolated tag and expiring test artifact verified',
      ...(await browserChecks(site, false)),
    ]
  })

  gh.releases.push({ ...gh.release(2, preview, true), body: '预发行 ' + previewBody })
  await round('Beta does not replace stable', 'publish', async (site) => {
    await verifyVersion(site, firstSlug, stable, 'stable', 1, stableBody)
    await verifyVersion(site, firstSlug, preview, 'preview', 2, previewBody)
    assert.ok((await site.page('releases/' + firstSlug + '/2/')).text.includes(stable))
    return ['Stable and preview channels separately searchable and downloadable']
  })

  gh.repo.name = renamed
  gh.repo.archived = true
  gh.head = 'renamed'
  gh.releases = [
    { ...gh.release(1, stable), body: '正式发布 ' + stableBody },
    { ...gh.release(2, preview, true), body: '预发行 ' + previewBody },
  ]
  await round('renamed and archived; CI expired', 'publish', async (site, state) => {
    const record = state.snapshot.projects[0]
    assert.equal(record.id, 55)
    assert.equal(record.archived, true)
    assert.ok((await site.page('projects/' + nextSlug + '/')).text.includes('归档'))
    await site.redirect('projects/' + firstSlug + '/', 'projects/' + nextSlug + '/')
    await site.redirect('releases/' + firstSlug + '/1/', 'releases/' + nextSlug + '/1/')
    await site.redirect(oldDocument, oldDocument.replace(firstSlug, nextSlug))
    const alias = await site.json<{ project: ProjectApi }>('api/v2/projects/' + firstSlug + '.json')
    assert.equal(alias.project.slug, nextSlug)
    assert.equal(alias.project.id, 55)
    assert.equal((await site.page('builds/')).text.includes(artifactName), false)
    assert.equal(record.artifacts.length, 0)
    return [
      'Old project, release, document and API paths resolved to the same ID; expired artifact removed',
      ...(await browserChecks(site, true)),
    ]
  })

  gh.repo.private = true
  gh.repo.visibility = 'private'
  gh.requests.length = 0
  await round('private repository removed everywhere', 'publish', async (site) => {
    assert.ok(gh.requests.every((path) => path.startsWith('/users/')))
    for (const path of ['state.json', 'http.json']) {
      const cache = await readFile(join(stateDir, path), 'utf8')
      assert.ok(!cache.includes(canary) && !cache.includes(renamed))
    }
    assert.deepEqual(
      (await filesIn(join(dir, '.origin/search'))).filter((n) => n.endsWith('.json')),
      [],
    )
    return [...(await verifyEmpty(site)), 'No private repository call or current cache residue']
  })

  gh.repo.private = false
  gh.repo.visibility = 'public'
  gh.repo.archived = false
  await round('public again', 'publish', async (site) => {
    await verifyVersion(site, nextSlug, stable, 'stable', 1, stableBody)
    return ['Automatic rediscovery restored a real release and project detail']
  })
  gh.repo.stargazers_count++
  gh.repo.pushed_at = simTime().toISOString()
  gh.releases[0].assets[0].download_count++
  await round('no change A; counters and push time only', 'unchanged')
  await round('no change B', 'unchanged')
  await writeFile(join(stateDir, 'http.json'), '{corrupt')
  await writeFile(join(stateDir, 'state.json'), '{corrupt')
  await round('cache corruption; recover against live receipt', 'unchanged')

  gh.intercept = (url) => {
    if (url.pathname.startsWith('/users/')) throw new DOMException('delayed fixture', 'TimeoutError')
    return undefined
  }
  await round('owner discovery timeout', 'discovery-failure')
  gh.intercept = (url) =>
    url.pathname.startsWith('/users/')
      ? new Response(null, { status: 429, headers: { 'retry-after': '180' } })
      : undefined
  await round('owner API rate limit', 'discovery-failure')
  gh.intercept = (url) => {
    if (url.pathname.endsWith('/releases')) throw new DOMException('delayed release endpoint', 'TimeoutError')
    return undefined
  }
  await round('one project endpoint temporarily unavailable', 'publish', async (site, state) => {
    assert.equal(state.report.status, 'partial')
    assert.ok((await site.page('projects/' + nextSlug + '/')).text.includes('暂未刷新'))
    await verifyVersion(site, nextSlug, stable, 'stable', 1, stableBody)
    return ['Partial refresh retained prior verified release with a stale-data label']
  })
  gh.intercept = undefined
  unavailable = '/download/' + stable + '/'
  await round('broken release asset confirmed by HTTP 404', 'publish', async (site, state) => {
    assert.equal(state.links.missing, 1)
    const broken = state.snapshot.projects[0].releases.find((r) => r.tag === stable)?.assets[0]
    assert.ok(broken && !broken.available)
    for (const path of ['projects/' + nextSlug + '/', 'downloads/', 'releases/' + nextSlug + '/1/']) {
      assert.equal((await site.page(path)).anchors.has(broken.url), false)
    }
    return ['Missing asset lost all direct download anchors']
  })
  unavailable = ''
  gh.files.delete('docs/guide.md')
  gh.files.set('docs/guide-2026.md', '# Guide\n\n## Usage\n\n手册已改名 RenamedGuide')
  gh.files.delete('README.md')
  gh.head = 'docs-renamed'
  gh.releases[0].assets = []
  gh.releases[1].name = preview + ' 已撤回'
  await round(
    'removed asset, withdrawn preview, missing README, renamed document',
    'publish',
    async (site, state) => {
      site.missing(oldDocument.replace(firstSlug, nextSlug))
      const product = await site.page('projects/' + nextSlug + '/')
      assert.match(product.text, /暂无公开 README/)
      assert.equal(product.markup.includes('data-download='), false)
      assert.equal((await site.page('downloads/')).markup.includes('data-download='), false)
      const retired = await site.page('releases/' + nextSlug + '/2/')
      assert.ok(retired.text.includes('撤回') && !retired.markup.includes('data-download='))
      const index = await site.json<SearchIndex>('api/v2/search.json')
      const search = createSearch(index)
      assert.equal(search({ q: 'AtlasGuide' }).length, 0)
      const key = state.snapshot.projects[0].docs[0].key
      assert.ok(search({ q: 'RenamedGuide' }).some((row) => row.record.href.includes(key)))
      return ['No inaccessible download; withdrawn preview visible only as history; search location replaced']
    },
  )

  gh.releases = []
  await round('deleted releases; only a tag remains', 'publish', async (site) => {
    site.missing('releases/' + nextSlug + '/1')
    site.missing('releases/' + nextSlug + '/2')
    assert.ok((await site.page('releases/')).text.includes('仅有 Git 标签'))
    for (const path of ['rss.xml', 'atom.xml', 'feed.json', 'api/v2/search.json']) {
      const out = await site.text(path)
      assert.ok(!out.includes(stableBody) && !out.includes(previewBody))
    }
    return ['Old release pages and feed entries gone; a tag supplies no package']
  })
  gh.releases = [{ ...gh.release(3, 'v1.0.1'), body: 'ReissuedBeacon' }]
  await round('corrupt candidate rejected by Astro', 'build-failure')
  await round('simulated publisher failed after valid build', 'deployment-failure', async (site) => {
    await verifyVersion(site, nextSlug, 'v1.0.1', 'stable', 3, 'ReissuedBeacon')
    return ['Candidate itself was valid before failure injection']
  })
  await round('retry successful against unchanged live receipt', 'publish', async (site) => {
    await verifyVersion(site, nextSlug, 'v1.0.1', 'stable', 3, 'ReissuedBeacon')
    return ['Candidate from the failed round was not mistaken for deployed content']
  })
  await round('final unchanged round', 'unchanged')
  assert.equal(await sourceDigest(dir), sourceSha)
  return { sourceSha, compiled, published }
}

const dir = await isolatedWorkspace()
try {
  const result = await exercise(dir)
  const report = {
    schema: 1,
    status: 'passed',
    origin: 'isolated-synthetic-github',
    productionDeployment: false,
    browser: withBrowser,
    node: process.version,
    startedAt: new Date(submitted).toISOString(),
    finishedAt: new Date().toISOString(),
    ...result,
    events,
  }
  await writeJson(output, report)
  console.log(
    '[lifecycle] ' +
      events.length +
      ' scenarios passed. ' +
      result.compiled +
      ' Astro invocations, ' +
      result.published +
      ' isolated publications.',
  )
  console.log('[lifecycle] ' + output)
} catch (error) {
  await writeJson(output, {
    schema: 1,
    status: 'failed',
    origin: 'isolated-synthetic-github',
    productionDeployment: false,
    startedAt: new Date(submitted).toISOString(),
    finishedAt: new Date().toISOString(),
    scenario: events.at(-1)?.scenario,
  })
  throw error
} finally {
  await rm(dir, { recursive: true, force: true })
}
