import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { OWNER } from '../../src/lib/paths.ts'

export { OWNER }
export const HOUR = 3_600_000
const API = 'https://api.github.com'
const API_VERSION = '2026-03-10'
const MAX_JSON = 24 * 1024 * 1024
const MAX_PAGES = 100
export const CACHE_VERSION = 'public-v2.2-' + API_VERSION
type Transport = typeof globalThis.fetch

export function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export async function atomicJSON(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + process.pid + '.' + crypto.randomUUID()
  await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
  await rename(temp, file)
}

export async function readJSON(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    // A partial, evicted or invalid cache always falls back to a cold fetch.
    return null
  }
}

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly reason: 'http' | 'network' | 'rate' | 'invalid' | 'pages' = 'http',
  ) {
    super(
      reason === 'network'
        ? '网络超时或暂时不可达'
        : reason === 'rate'
          ? 'GitHub API 限流'
          : reason === 'invalid'
            ? '响应不完整或格式异常'
            : reason === 'pages'
              ? '分页结果不完整'
              : 'HTTP ' + status,
    )
  }
}

function invalid(): never {
  throw new RequestError(0, 'invalid')
}

export interface ClientOptions {
  token?: string
  fetch?: Transport
  now?: Date
  force?: boolean
  timeoutMs?: number
  retries?: number
  sleep?: (ms: number) => Promise<void>
}

type Entry<T = unknown> = {
  id: number
  etag?: string
  savedAt: number
  next: boolean
  value: T
}
type Query = { id: number; ttl?: number; cache?: boolean; variant?: string }
type Decode<T> = (body: unknown) => T

/** The persisted cache contains projected public fields only, never raw REST objects or headers. */
export class GitHub {
  readonly stats = { requests: 0, cached: 0, remaining: undefined as number | undefined }
  private readonly entries = new Map<string, Entry>()
  private readonly touched = new Set<string>()
  private readonly now: number
  private readonly fetch: Transport
  private readonly sleep: (ms: number) => Promise<void>
  private readonly publicOnly = new Set<string>()
  private readonly blocked = new Set<boolean>()
  private readonly quota = new Map<boolean, number>()
  private inventoryPages = 1
  hitLimit = false

  get shouldRefresh() {
    return !!this.options.force
  }

  constructor(private readonly options: ClientOptions = {}) {
    this.now = (options.now ?? new Date()).getTime()
    this.fetch = options.fetch ?? globalThis.fetch
    this.sleep = options.sleep ?? ((ms) => delay(ms))
  }

  async restore(file: string): Promise<void> {
    if (this.options.force) return
    const state = await readJSON(file)
    if (
      !state ||
      typeof state !== 'object' ||
      !('version' in state) ||
      state.version !== CACHE_VERSION ||
      !('entries' in state) ||
      !Array.isArray(state.entries) ||
      !('sum' in state) ||
      state.sum !== hash(state.entries)
    )
      return
    for (const pair of state.entries) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'object' || !pair[1])
        continue
      const [key, entry] = pair as [string, Entry]
      if (
        !Number.isInteger(entry.id) ||
        !Number.isFinite(entry.savedAt) ||
        entry.savedAt > this.now ||
        this.now - entry.savedAt > 14 * 24 * HOUR ||
        typeof entry.next !== 'boolean' ||
        (entry.etag && (typeof entry.etag !== 'string' || /[\r\n]/.test(entry.etag)))
      )
        continue
      this.entries.set(key, entry)
    }
  }

  async save(file: string, visible: ReadonlySet<number>) {
    // id=0 (the owner listing) is revalidated on every run and contains only eligible repositories.
    // Old files, old pagination tails and disappeared repositories are discarded.
    const entries = [...this.entries].filter(([key, entry]) => {
      if (!this.touched.has(key)) return false
      if (entry.id !== 0) return visible.has(entry.id)
      // An inventory page may still mention a project whose own visibility probe failed.
      // Drop the whole page, including its ETag, so the next discovery cannot replay it.
      return Array.isArray(entry.value) && entry.value.every((row) => visible.has(row.id))
    })
    await atomicJSON(file, { version: CACHE_VERSION, entries, sum: hash(entries) })
  }

  async get<T>(path: string, decode: Decode<T>, query: Query): Promise<T> {
    return (await this.request(path, decode, query)).value
  }

  async pages<T>(path: string, decode: Decode<T[]>, query: Query): Promise<T[]> {
    const result: T[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      // Never follow a Link URL. Recreate it under the original repository and fixed origin.
      const { value, next } = await this.request(
        path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page,
        decode,
        query,
      )
      if (!Array.isArray(value)) invalid()
      result.push(...value)
      if (query.id === 0) this.inventoryPages = Math.max(this.inventoryPages, page)
      if (!next) return result
    }
    throw new RequestError(0, 'pages')
  }

  private async request<T>(path: string, decode: Decode<T>, query: Query): Promise<Entry<T>> {
    const url = new URL(path, API)
    if (
      url.origin !== API ||
      url.username ||
      url.password ||
      url.hash ||
      !(url.pathname === '/users/' + OWNER + '/repos' || url.pathname.startsWith('/repos/' + OWNER + '/'))
    )
      invalid()
    const key = hash([CACHE_VERSION, query.id, query.variant, url.href])
    const entry = this.entries.get(key) as Entry<T> | undefined
    this.touched.add(key)
    if (entry && query.ttl && this.now - entry.savedAt < query.ttl) {
      this.stats.cached++
      return entry
    }
    const token = this.options.token
    let authenticated = !!token && !this.publicOnly.has(url.pathname)
    let previous: RequestError = new RequestError(0, 'network')
    const retries = this.options.retries ?? 2
    for (let attempt = 0; attempt <= retries; attempt++) {
      // Reserve the second owner inventory. Never borrow an anonymous quota to bypass a rate limit.
      const remainingBefore = this.quota.get(authenticated)
      if (
        this.blocked.has(authenticated) ||
        remainingBefore === 0 ||
        (query.id !== 0 && remainingBefore !== undefined && remainingBefore <= this.inventoryPages + 2)
      ) {
        this.hitLimit = true
        throw new RequestError(0, 'rate')
      }
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Origin-public-project-publisher',
        'X-GitHub-Api-Version': API_VERSION,
      }
      if (authenticated) headers.Authorization = 'Bearer ' + token
      if (entry?.etag) headers['If-None-Match'] = entry.etag
      let wait = (1_000 + Math.floor(Math.random() * 500)) * 2 ** attempt
      try {
        this.stats.requests++
        const response = await this.fetch(url.href, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(this.options.timeoutMs ?? 18_000),
        })
        const { status, headers: responseHeaders } = response
        const remaining = responseHeaders.get('x-ratelimit-remaining')
        if (remaining !== null && /^\d+$/.test(remaining)) {
          this.stats.remaining = Number(remaining)
          this.quota.set(authenticated, Number(remaining))
        }
        if (status === 304 && entry?.etag) {
          this.stats.cached++
          entry.savedAt = this.now
          return entry
        }
        if (status === 200) {
          const body = await boundedJSON(response)
          const value = decode(body)
          const link = responseHeaders.get('link')
          const next = link
            ? /;\s*rel="?next\b/i.test(link)
            : url.searchParams.has('page') && pageSize(body) === 100
          const result = {
            value,
            next,
            etag: responseHeaders.get('etag') ?? undefined,
            id: query.id,
            savedAt: this.now,
          }
          if (query.cache !== false) this.entries.set(key, result)
          return result
        }
        const retryAfter = responseHeaders.get('retry-after')
        const reason = status === 403 ? await boundedText(response, 64 * 1024) : ''
        const rate =
          status === 429 ||
          (status === 403 &&
            (remaining === '0' || retryAfter !== null || /rate limit|abuse detection/i.test(reason)))
        if (status === 403 && authenticated && !rate) {
          // An installation token may lack access to the Actions API of a different public project.
          // Retry without credentials only for a public API permission error, never for a throttle.
          if (/resource not accessible by integration|insufficient permissions/i.test(reason)) {
            this.publicOnly.add(url.pathname)
            authenticated = false
            attempt--
            continue
          }
        } else if (status !== 403) {
          await response.body?.cancel()
        }
        if (rate) {
          const reset = Number(responseHeaders.get('x-ratelimit-reset')) * 1000 - Date.now()
          const after =
            retryAfter === null
              ? 0
              : /^\d+$/.test(retryAfter)
                ? Number(retryAfter) * 1_000
                : Date.parse(retryAfter) - Date.now()
          const resetKnown = remaining === '0' && Number.isFinite(reset) && reset > 0
          wait = Math.max(
            wait,
            after || 0,
            resetKnown ? reset + 1_000 : 0,
            !after && !resetKnown ? 60_000 : 0,
          )
          previous = new RequestError(status, 'rate')
          // Stop the run's API calls instead of retrying a whole account against a closed quota.
          if (wait > 20_000 || attempt >= retries) {
            this.hitLimit = true
            this.blocked.add(authenticated)
            // A secondary throttle applies to this operation as a whole.
            if (remaining !== '0') this.blocked.add(!authenticated)
            throw previous
          }
          this.quota.delete(authenticated)
        } else if (status >= 500 || status === 408) {
          previous = new RequestError(status)
        } else {
          throw new RequestError(status)
        }
      } catch (error) {
        if (error instanceof RequestError) throw error
        if (!(
          error instanceof TypeError ||
          error instanceof DOMException ||
          error instanceof SyntaxError ||
          (error instanceof Error && /network|timeout|fetch|ECONN/i.test(error.message))
        ))
          throw error
        previous = new RequestError(0, error instanceof SyntaxError ? 'invalid' : 'network')
      }
      if (attempt < retries) await this.sleep(wait)
    }
    throw previous
  }
}

function pageSize(body: unknown) {
  if (Array.isArray(body)) return body.length
  if (body && typeof body === 'object') {
    const rows = 'artifacts' in body ? body.artifacts : 'workflows' in body ? body.workflows : undefined
    if (Array.isArray(rows)) return rows.length
  }
  return 0
}

async function boundedJSON(response: Response): Promise<unknown> {
  return JSON.parse(await boundedText(response, MAX_JSON))
}

async function boundedText(response: Response, max: number): Promise<string> {
  if (!response.body) return ''
  if (Number(response.headers.get('content-length')) > max) {
    await response.body.cancel()
    invalid()
  }
  let size = 0
  const chunks: Uint8Array[] = []
  const reader = response.body.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      invalid()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}
