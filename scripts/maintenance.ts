/**
 * Monthly evidence of scheduled publishing. Invoked after a successful sync in
 * a separate job. No third-party packages run with contents:write permission.
 *
 * node scripts/maintenance.ts          Read-only preview
 * node scripts/maintenance.ts --write  Only from Origin's scheduled workflow
 */
import { pathToFileURL } from 'node:url'

const repository = 'airanluo-dot/Origin'
const workflow = 'publish.yml'
const branch = 'origin-health'
const root = 'https://api.github.com/repos/' + repository
const runsPath = '/actions/workflows/' + workflow + '/runs'
const HOUR = 3_600_000
type Json = Record<string, unknown>
type Options = { write?: boolean; env?: NodeJS.ProcessEnv; now?: Date; fetch?: typeof fetch }
type Request = (path: string, method?: 'GET' | 'POST' | 'PATCH', body?: Json) => Promise<Json>

class GitHubError extends Error {
  status: number
  constructor(status: number) {
    super('GitHub API request unsuccessful (HTTP ' + status + ')')
    this.status = status
  }
}

function object(data: unknown): Json {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Expected a GitHub JSON object')
  return data as Json
}

function sha(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) throw new Error('Invalid Git object ID')
  return value
}

function timestamp(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new Error('Invalid workflow timestamp')
  return value
}

function client(options: Options): Request {
  const env = options.env ?? process.env
  if (
    options.write &&
    (!env.GITHUB_TOKEN ||
      env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_REPOSITORY !== repository ||
      env.GITHUB_EVENT_NAME !== 'schedule' ||
      env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_WORKFLOW_REF !== repository + '/.github/workflows/' + workflow + '@refs/heads/main')
  ) {
    throw new Error('Write mode requires the scheduled Origin publishing workflow on main')
  }
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'Origin-monthly-health',
    'X-GitHub-Api-Version': '2026-03-10',
  }
  if (env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + env.GITHUB_TOKEN
  return async (path, method = 'GET', body) => {
    if (!options.write && method !== 'GET') throw new Error('Dry run cannot modify GitHub')
    const response = await (options.fetch ?? fetch)(root + path, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => {
      throw new Error('GitHub request unavailable')
    })
    if (!response.ok) throw new GitHubError(response.status)
    const data: unknown = await response.json().catch(() => {
      throw new Error('Invalid GitHub response')
    })
    return object(data)
  }
}

async function optional(api: Request, path: string) {
  try {
    return await api(path)
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return null
    throw error
  }
}

async function prior(api: Request) {
  const file = await optional(api, '/contents/health.json?ref=' + branch)
  if (!file) return null
  if (file.encoding !== 'base64' || typeof file.content !== 'string' || file.content.length > 16_384) {
    throw new Error('Existing health file is not a compact GitHub JSON record')
  }
  let content: Json
  try {
    content = object(JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')))
  } catch {
    throw new Error('Unrecognized existing health file')
  }
  if (
    content.schema !== 1 ||
    content.repository !== repository ||
    content.workflow !== workflow ||
    content.event !== 'schedule' ||
    typeof content.month !== 'string' ||
    !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(content.month)
  ) {
    throw new Error('Refusing to overwrite an unrecognized health file')
  }
  return { month: content.month, blob: sha(file.sha) }
}

function iso(time: number) {
  return new Date(time).toISOString().replace('.000Z', 'Z')
}

function query(from: number, until: number) {
  // GitHub uses inclusive search boundaries. Publish [from, until) in our JSON.
  const created = iso(from) + '..' + iso(until - 1000)
  return runsPath + '?' + new URLSearchParams({ event: 'schedule', branch: 'main', created, per_page: '100' })
}

interface Observation {
  id: number
  status: string
  conclusion: string | null
  createdAt: string
  startedAt: string | null
  updatedAt: string
}

function observe(data: unknown, from: number, until: number): Observation {
  const run = object(data)
  const createdAt = timestamp(run.created_at)
  if (
    run.event !== 'schedule' ||
    run.head_branch !== 'main' ||
    typeof run.id !== 'number' ||
    !Number.isSafeInteger(run.id) ||
    run.id <= 0 ||
    typeof run.status !== 'string' ||
    (run.conclusion !== null && typeof run.conclusion !== 'string') ||
    Date.parse(createdAt) < from ||
    Date.parse(createdAt) >= until
  ) {
    throw new Error('Unexpected workflow run outside requested scope')
  }
  // Explicit projection. Actor, head commit, input and job metadata are discarded.
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    createdAt,
    startedAt: run.run_started_at ? timestamp(run.run_started_at) : null,
    updatedAt: timestamp(run.updated_at),
  }
}

async function observations(api: Request, from: number, until: number): Promise<Observation[]> {
  const path = query(from, until)
  const entries = new Map<number, Observation>()
  let total = 0
  for (let page = 1; page === 1 || entries.size < total; page++) {
    const data = await api(path + '&page=' + page)
    const count = data.total_count
    if (
      typeof count !== 'number' ||
      count < 0 ||
      !Number.isSafeInteger(count) ||
      !Array.isArray(data.workflow_runs) ||
      (page > 1 && count !== total)
    ) {
      throw new Error('Incomplete workflow run listing')
    }
    total = count
    // GitHub caps filtered searches at 1,000 runs. Split larger UTC windows
    // instead of silently recording a truncated month.
    if (total > 1000) {
      if (until - from <= HOUR) throw new Error('Workflow search limit reached')
      const middle = from + Math.floor((until - from) / (2 * HOUR)) * HOUR
      return [...(await observations(api, from, middle)), ...(await observations(api, middle, until))]
    }
    for (const raw of data.workflow_runs) {
      const item = observe(raw, from, until)
      entries.set(item.id, item)
    }
    if (entries.size > total || (page * 100 >= total && entries.size !== total)) {
      throw new Error('Missing or duplicate workflow run records')
    }
  }
  return [...entries.values()]
}

function summarize(entries: Observation[], from: number, until: number, now: Date) {
  const runs = {
    total: entries.length,
    success: 0,
    failure: 0,
    cancelled: 0,
    timedOut: 0,
    skipped: 0,
    other: 0,
  }
  const hours = new Set<number>()
  const successful = new Set<number>()
  let last: Observation | undefined
  for (const item of entries) {
    const hour = Math.floor(Date.parse(item.createdAt) / HOUR)
    hours.add(hour)
    switch (item.conclusion) {
      case 'success':
        runs.success++
        successful.add(hour)
        if (!last || Date.parse(item.updatedAt) > Date.parse(last.updatedAt)) last = item
        break
      case 'failure':
        runs.failure++
        break
      case 'cancelled':
        runs.cancelled++
        break
      case 'timed_out':
        runs.timedOut++
        break
      case 'skipped':
        runs.skipped++
        break
      default:
        runs.other++
    }
  }
  return {
    schema: 1,
    repository,
    workflow,
    event: 'schedule',
    month: iso(from).slice(0, 7),
    window: { from: iso(from), until: iso(until) },
    recordedAt: now.toISOString(),
    source: root + query(from, until),
    runs,
    // Observed workflow results, not a claim of website uptime. Missing hours
    // can reflect scheduling delays, a disabled workflow or a partial first month.
    successRate: runs.success / runs.total,
    hours: { inMonth: (until - from) / HOUR, observed: hours.size, withSuccess: successful.size },
    lastSuccess: last
      ? {
          id: last.id,
          url: 'https://github.com/' + repository + '/actions/runs/' + last.id,
          startedAt: last.startedAt,
          updatedAt: last.updatedAt,
        }
      : null,
  }
}

async function publish(api: Request, summary: ReturnType<typeof summarize>, blob?: string) {
  const ref = 'heads/' + branch
  const head = await optional(api, '/git/ref/' + ref)
  if (Boolean(head) !== Boolean(blob)) throw new Error('Health branch changed or contains unrelated work')
  const parents: string[] = []
  if (head) {
    const parent = sha(object(head.object).sha)
    const commit = await api('/git/commits/' + parent)
    const tree = await api('/git/trees/' + sha(object(commit.tree).sha))
    if (
      tree.truncated !== false ||
      !Array.isArray(tree.tree) ||
      tree.tree.length !== 1 ||
      tree.tree[0].path !== 'health.json' ||
      tree.tree[0].mode !== '100644' ||
      tree.tree[0].type !== 'blob' ||
      tree.tree[0].sha !== blob
    ) {
      throw new Error('Refusing to replace unexpected files or a newer health record')
    }
    parents.push(parent)
  }
  const content = JSON.stringify(summary, null, 2) + '\n'
  const tree = await api('/git/trees', 'POST', {
    tree: [{ path: 'health.json', mode: '100644', type: 'blob', content }],
  })
  const commit = await api('/git/commits', 'POST', {
    message: 'Record Origin scheduled publishing results for ' + summary.month,
    parents,
    tree: sha(tree.sha),
  })
  const next = sha(commit.sha)
  // The initial commit is orphaned. Later updates can only fast-forward the
  // isolated branch. A concurrent writer can never be force-overwritten.
  const written = head
    ? await api('/git/refs/' + ref, 'PATCH', { sha: next, force: false })
    : await api('/git/refs', 'POST', { sha: next, ref: 'refs/' + ref })
  if (object(written.object).sha !== next) throw new Error('Health branch update could not be verified')
}

export async function runMaintenance(options: Options = {}) {
  const api = client(options)
  const now = options.now ?? new Date()
  const year = now.getUTCFullYear()
  const from = Date.UTC(year, now.getUTCMonth() - 1, 1)
  const until = Date.UTC(year, now.getUTCMonth(), 1)
  const month = iso(from).slice(0, 7)
  const previous = await prior(api)
  if (previous && previous.month >= month) return { status: 'recorded', month }
  let entries: Observation[]
  try {
    entries = await observations(api, from, until)
  } catch (error) {
    // A new checkout can be tested before the workflow has ever been
    // installed. In write mode a missing workflow remains a hard failure.
    if (!options.write && error instanceof GitHubError && error.status === 404) {
      return { status: 'unavailable', month, source: root + query(from, until), http: 404 }
    }
    throw error
  }
  if (!entries.length) return { status: 'empty', month }
  if (entries.some((r) => r.status !== 'completed' || !r.conclusion)) return { status: 'pending', month }
  const summary = summarize(entries, from, until, now)
  if (!options.write) return { status: 'preview', month, summary }
  await publish(api, summary, previous?.blob)
  return { status: 'published', month, summary }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length > 1 || (args.length === 1 && args[0] !== '--write'))
      throw new Error('Supported option: --write')
    console.log(JSON.stringify(await runMaintenance({ write: args[0] === '--write' }), null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Monthly health summary unavailable')
    process.exitCode = 1
  }
}
