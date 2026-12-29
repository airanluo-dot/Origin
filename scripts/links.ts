import { join } from 'node:path'
import type { LinkStatus, Snapshot } from '../src/lib/model.ts'
import { currentDownloads, latest } from '../src/lib/releases.ts'
import { atomicJSON, hash, HOUR, OWNER, readJSON } from './collect/client.ts'

const CDN = new Set([
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'objects.githubusercontent.com',
])
const CACHE_VERSION = 1
const TIMEOUT = 8_000
type Entry = { checked: number; status: LinkStatus; retry: boolean }
type Check = {
  key: string
  url: string
  active: boolean
  download: boolean
  previous?: LinkStatus
  apply: (status: LinkStatus) => void
}
type Options = {
  cacheDir?: string
  now?: Date
  fetch?: typeof fetch
  archiveBatch?: number
  force?: boolean
}

function trusted(url: URL, download: boolean, redirect: boolean) {
  // Never send a request to an arbitrary URL from a README, private IP,
  // untrusted redirect or custom domain. Those remain unverified.
  if (url.protocol !== 'https:' || url.port || url.password || url.username) return false
  if (download && redirect && CDN.has(url.hostname)) return true
  if (url.search) return false
  if (!download && url.hostname === 'raw.githubusercontent.com' && !redirect) {
    return (
      url.pathname.startsWith('/' + OWNER + '/') && /^\/[^/]+\/[^/]+\/[a-f\d]{40,64}\//i.test(url.pathname)
    )
  }
  if (url.hostname === OWNER + '.github.io') return !download
  if (url.hostname !== 'github.com' || !url.pathname.startsWith('/' + OWNER + '/')) return false
  return !download || /^\/[^/]+\/[^/]+\/releases\/download\/.+\/[^/]+$/.test(url.pathname)
}

/** Follow GitHub's temporary CDN URL in memory only. Neither it, request headers
 * nor exceptions containing signed query parameters are logged or cached. */
async function probe(check: Check, request: typeof fetch, throttle: () => void): Promise<LinkStatus> {
  try {
    let url = new URL(check.url)
    let moved = false
    let redirected = false
    let method = 'HEAD'
    const signal = AbortSignal.timeout(TIMEOUT)
    for (let hop = 0; hop < 6; hop++) {
      if (!trusted(url, check.download, redirected)) return 'unknown'
      const response = await request(url.href, {
        method,
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
        headers: method === 'GET' ? { Range: 'bytes=0-0' } : {},
      })
      await response.body?.cancel()
      const { status, headers } = response
      if (
        status === 429 ||
        (status === 403 && (headers.has('retry-after') || headers.get('x-ratelimit-remaining') === '0'))
      ) {
        throttle()
        return 'unknown'
      }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = headers.get('location')
        if (!location) return 'unknown'
        const to = new URL(location, url)
        if (!CDN.has(to.hostname) && to.href !== url.href) moved = true
        redirected = true
        url = to
        continue
      }
      if (method === 'HEAD' && [404, 405, 410, 501].includes(status)) {
        // Some origins reject HEAD. Confirm removal with a bounded GET.
        method = 'GET'
        continue
      }
      if (status === 404 || status === 410) return 'missing'
      if (status === 200 || status === 206) return moved ? 'moved' : 'ok'
      return 'unknown'
    }
  } catch {
    // A timeout or malformed redirect is not evidence of removal.
  }
  return 'unknown'
}

function candidates(snapshot: Snapshot): Check[] {
  const jobs: Check[] = []
  for (const p of snapshot.projects) {
    if (p.homepage)
      jobs.push({
        key: hash([p.id, p.homepage]),
        url: p.homepage,
        active: true,
        download: false,
        previous: p.homepageStatus,
        apply: (status) => {
          p.homepageStatus = status
        },
      })
    // Only probe revision-pinned images in this public project. A missing optional
    // asset must not break the project or cause a request to an arbitrary host.
    const media = [p.metadata?.logo, p.metadata?.cover, ...(p.metadata?.screenshots ?? []).map((s) => s.url)]
    const root = 'https://raw.githubusercontent.com/' + OWNER + '/' + p.name + '/'
    for (const url of new Set(media)) {
      if (!url?.startsWith(root)) continue
      jobs.push({
        key: hash(['media', p.id, url]),
        url,
        active: false,
        download: false,
        apply(status) {
          if (status !== 'missing') return
          if (p.metadata.logo === url) delete p.metadata.logo
          if (p.metadata.cover === url) delete p.metadata.cover
          if (p.metadata.screenshots)
            p.metadata.screenshots = p.metadata.screenshots.filter((s) => s.url !== url)
        },
      })
    }
    const active = new Set([
      latest(p, 'stable')?.id,
      latest(p, 'preview')?.id,
      ...currentDownloads(p).map((group) => group.release.id),
    ])
    for (const r of p.releases) {
      if (r.channel === 'withdrawn') continue
      for (const a of r.assets) {
        const current = active.has(r.id)
        jobs.push({
          key: hash([p.id, r.id, a.id, a.updatedAt, a.url, a.size, a.digest]),
          url: a.url,
          active: current,
          download: true,
          previous: a.linkStatus,
          apply(status) {
            a.available = status !== 'missing'
            // Successful background checks of old downloads must not change
            // the visible snapshot or cause a production deployment.
            if (current || status === 'missing' || status === 'moved') a.linkStatus = status
            else delete a.linkStatus
          },
        })
      }
    }
  }
  return jobs
}

async function cache(file: string, now: number) {
  const result = new Map<string, Entry>()
  const raw = await readJSON(file)
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('version' in raw) ||
    raw.version !== CACHE_VERSION ||
    !('entries' in raw) ||
    !Array.isArray(raw.entries) ||
    !('sum' in raw) ||
    hash(raw.entries) !== raw.sum
  )
    return result
  for (const pair of raw.entries) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !pair[1]) continue
    const [key, entry] = pair as [string, Entry]
    if (
      !Number.isFinite(entry.checked) ||
      entry.checked > now ||
      typeof entry.retry !== 'boolean' ||
      !['ok', 'missing', 'moved', 'unknown'].includes(entry.status)
    )
      continue
    result.set(key, entry)
  }
  return result
}

/** Check current assets before historical ones. Mutate public status only, and
 * keep times and transient failures out of the site's content fingerprint. */
export async function checkLinks(snapshot: Snapshot, options: Options = {}) {
  const now = (options.now ?? new Date()).getTime()
  const file = join(options.cacheDir ?? '.origin/links', 'checks.json')
  const old = await cache(file, now)
  const records = new Map<string, Entry>()
  const report = { checked: 0, cached: 0, missing: 0, moved: 0, unknown: 0, deferred: 0 }
  const queue: Check[] = []
  const use = (job: Check, entry: Entry) => {
    job.apply(entry.status)
    records.set(job.key, entry)
    if (entry.status !== 'ok') report[entry.status]++
  }
  const jobs = candidates(snapshot)
  for (const job of jobs) {
    const previous = old.get(job.key)
    const hours = previous?.retry ? 1 : previous?.status === 'missing' ? 3 : job.active ? 24 : 24 * 14
    if (!options.force && previous && now - previous.checked < hours * HOUR) {
      report.cached++
      use(job, previous)
    } else queue.push(job)
  }
  // Old links progress in bounded batches. Each cache key binds a particular
  // asset revision, so a same-tag replacement is checked immediately.
  queue.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) || (old.get(a.key)?.checked ?? 0) - (old.get(b.key)?.checked ?? 0),
  )
  let archiveBudget = options.archiveBatch ?? 24
  let index = 0
  let limited = false
  let failures = 0
  const worker = async () => {
    while (index < queue.length) {
      const job = queue[index++]
      const previous = old.get(job.key)
      if (limited || failures >= 6 || (!job.active && archiveBudget-- <= 0)) {
        report.deferred++
        if (previous) use(job, previous)
        else if (job.active) job.apply(job.previous ?? 'unknown')
        continue
      }
      const result = await probe(job, options.fetch ?? globalThis.fetch, () => {
        limited = true
      })
      report.checked++
      const retry = result === 'unknown'
      failures = retry ? failures + 1 : 0
      use(job, {
        checked: now,
        retry,
        status: retry ? (previous?.status ?? job.previous ?? 'unknown') : result,
      })
    }
  }
  await Promise.all([worker(), worker()])
  // Prune disappeared repositories and assets. No URL or private token enters
  // this file. The content keys cannot be used as signed download URLs.
  const entries = [...records.entries()].sort(([a], [b]) => a.localeCompare(b))
  await atomicJSON(file, { version: CACHE_VERSION, entries, sum: hash(entries) })
  return report
}
