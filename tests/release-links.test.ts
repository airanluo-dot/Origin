import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkLinks } from '../scripts/links.ts'
import { currentDownloads, normalizeReleases } from '../src/lib/releases.ts'
import type { Project, Snapshot } from '../src/lib/model.ts'

const url = 'https://github.com/airanluo-dot/Example'
const now = new Date('2026-02-03T00:00:00Z')
const later = new Date('2026-02-05T00:00:00Z')
function fixture(count = 1) {
  const raw = Array.from({ length: count }, (_, i) => {
    const tag = 'v1.0.' + i
    const name = 'Example-arm64.dmg'
    return {
      id: i + 1,
      name: tag,
      tag_name: tag,
      html_url: url + '/releases/tag/' + tag,
      published_at: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
      draft: false,
      prerelease: false,
      assets: [
        {
          name,
          id: i + 1,
          size: 3456,
          state: 'uploaded',
          browser_download_url: url + '/releases/download/' + tag + '/' + name,
        },
      ],
    }
  })
  return {
    schema: 2,
    owner: 'airanluo-dot',
    updatedAt: now.toISOString(),
    projects: [
      { id: 11, releases: normalizeReleases(raw, url), latestReleaseId: null, homepage: null } as Project,
    ],
  } satisfies Snapshot
}
async function dir(t: TestContext) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'origin-link-test-'))
  t.after(() => rm(cacheDir, { recursive: true, force: true }))
  return cacheDir
}

test('Public downloads follow trusted ephemeral redirects only, keeping signatures out of snapshots and caches', async (t) => {
  const cacheDir = await dir(t)
  const snapshot = fixture()
  const before = snapshot.projects[0].releases[0].assets[0].url
  const cdn = 'https://release-assets.githubusercontent.com/asset?signature=ephemeral-value'
  const requests: string[] = []
  const request: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, 'manual')
    assert.equal(init?.method, 'HEAD')
    assert.equal(init?.credentials, 'omit')
    assert(!new Headers(init?.headers).has('Authorization'))
    requests.push(String(input))
    return String(input) === before
      ? new Response(null, { status: 302, headers: { location: cdn } })
      : new Response()
  }
  const a = await checkLinks(snapshot, { now, cacheDir, fetch: request })
  assert.equal(a.checked, 1)
  assert.deepEqual(requests, [before, cdn])
  const asset = snapshot.projects[0].releases[0].assets[0]
  assert.equal(asset.linkStatus, 'ok')
  assert.equal(asset.url, before)
  assert(!JSON.stringify(snapshot).includes('ephemeral-value'))
  assert(!(await readFile(join(cacheDir, 'checks.json'), 'utf8')).includes('ephemeral-value'))
  const copy = fixture()
  const b = await checkLinks(copy, { now, cacheDir, fetch: request })
  assert.equal(b.cached, 1)
  assert.equal(b.checked, 0)
  assert.deepEqual(copy, snapshot)
  assert.equal(requests.length, 2)
})

test('Only a confirmed 404/410 removes a download and replacement at the same URL is rechecked', async (t) => {
  const cacheDir = await dir(t)
  const snapshot = fixture()
  const methods: string[] = []
  const missing: typeof fetch = async (_, init) => {
    methods.push(init?.method ?? '')
    if (init?.method === 'GET') assert.equal(new Headers(init.headers).get('range'), 'bytes=0-0')
    return new Response(null, { status: 404 })
  }
  assert.equal((await checkLinks(snapshot, { now, cacheDir, fetch: missing })).missing, 1)
  assert.deepEqual(methods, ['HEAD', 'GET'])
  assert.deepEqual(currentDownloads(snapshot.projects[0]), [])
  const p = snapshot.projects[0]
  p.releases[0].assets[0].id++
  const restored = await checkLinks(snapshot, { now, cacheDir, fetch: async () => new Response() })
  assert.equal(restored.checked, 1)
  assert.equal(restored.missing, 0)
  assert.equal(currentDownloads(p).length, 1)
  const old = structuredClone(snapshot)
  for (const request of [
    async () => new Response(null, { status: 429 }),
    async () => new Response(null, { status: 503 }),
    async () => {
      throw new Error('timeout')
    },
    async (_: unknown, init?: RequestInit) =>
      new Response(null, { status: init?.method === 'HEAD' ? 405 : 206 }),
  ]) {
    const copy = fixture()
    copy.projects[0].releases[0].assets[0].id++
    await checkLinks(copy, { now: later, cacheDir, force: true, fetch: request })
    assert.deepEqual(copy, old)
  }
})

test('Blocked hosts, cross-origin redirects, credentials and downgrades are never fetched', async (t) => {
  const cacheDir = await dir(t)
  for (const redirect of [
    'http://github.com/airanluo-dot/repo',
    'https://example.com/',
    'https://127.0.0.1/',
    'https://github.com.evil.example/',
    'https://user@github.com/airanluo-dot/repo',
    'https://github.com/login',
    'https://airanluo-dot.github.io:8888/',
  ]) {
    const snapshot = fixture()
    snapshot.projects[0].homepage = redirect
    const requests: string[] = []
    const options = {
      now,
      cacheDir,
      force: true,
      fetch: (async (input) => {
        requests.push(String(input))
        return new Response(null, { status: 301, headers: { location: redirect } })
      }) as typeof fetch,
    }
    assert.equal((await checkLinks(snapshot, options)).unknown, 2)
    assert.equal(requests.length, 1)
    assert(requests[0].startsWith(url))
    assert.equal(snapshot.projects[0].homepageStatus, 'unknown')
    assert.equal(snapshot.projects[0].releases[0].assets[0].available, true)
  }
})

test('First-party website migrations are distinguished from missing resources', async (t) => {
  const snapshot = fixture()
  const cacheDir = await dir(t)
  const homepage = 'https://airanluo-dot.github.io/Example/'
  snapshot.projects[0].homepage = homepage
  const options = {
    now,
    cacheDir,
    fetch: (async (input) =>
      String(input) === homepage
        ? new Response(null, { status: 308, headers: { location: '/Example/new/' } })
        : new Response()) as typeof fetch,
  }
  assert.equal((await checkLinks(snapshot, options)).moved, 1)
  assert.equal(snapshot.projects[0].homepageStatus, 'moved')
  assert.equal(snapshot.projects[0].homepage, homepage)
})

test('Historical link batches and corrupt caches do not change otherwise unchanged content', async (t) => {
  const cacheDir = await dir(t)
  const options = { now, cacheDir, archiveBatch: 1, fetch: async () => new Response() }
  await writeFile(join(cacheDir, 'checks.json'), '{"version":1')
  const snapshot = fixture(4)
  const a = await checkLinks(snapshot, options)
  assert.equal(a.deferred, 2)
  const before = JSON.stringify(snapshot)
  const second = fixture(4)
  const b = await checkLinks(second, options)
  assert.equal(b.cached, 2)
  assert.equal(b.deferred, 1)
  assert.equal(JSON.stringify(second), before)
  await checkLinks(fixture(4), options)
  const complete = await checkLinks(fixture(4), options)
  assert.equal(complete.checked, 0)
  assert.equal(complete.cached, 4)
  await checkLinks({ ...snapshot, projects: [] }, options)
  assert.deepEqual(JSON.parse(await readFile(join(cacheDir, 'checks.json'), 'utf8')).entries, [])
})
