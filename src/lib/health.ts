import { API, SOURCE } from './paths.ts'

export const PUBLISH = 'publish.yml'
export const INTERVAL = 3600000
export function nextCheck(after: string) {
  const instant = Date.parse(after)
  if (!Number.isFinite(instant)) return null
  const next = new Date(instant)
  next.setUTCMinutes(23, 0, 0)
  if (next.getTime() <= instant) next.setTime(next.getTime() + INTERVAL)
  return next.toISOString()
}
export function overdue(at?: string | null, now = Date.now()) {
  return !at || !Number.isFinite(Date.parse(at)) || now - Date.parse(at) > 3 * INTERVAL
}
type Fetcher = typeof globalThis.fetch
interface Evidence {
  at: string
  url: string
}
interface Run {
  id: number
  created_at: string
  updated_at: string
  event: string
  status: string
  conclusion: string | null
}
interface Job {
  name: string
  id: number
  conclusion: string | null
  steps?: { name: string; conclusion: string | null; completed_at: string | null }[]
}
export interface LiveCheck {
  latest: Evidence
  lastSuccess?: Evidence
  lastScheduled?: Evidence
  activationRequired?: boolean
  failure?: Evidence & { label: string }
  status: 'partial' | 'running' | 'failed' | 'success' | 'unknown'
}
const validDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))
async function readAPI<T>(path: string, fetcher: Fetcher): Promise<T> {
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(), 7500)
  try {
    const result = await fetcher(API + '/' + path, {
      credentials: 'omit',
      redirect: 'error',
      signal: abort.signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!result.ok) throw new Error('HTTP ' + result.status)
    return (await result.json()) as T
  } finally {
    clearTimeout(timeout)
  }
}
export async function workflowEvidence(fetcher: Fetcher = fetch): Promise<LiveCheck | null> {
  const data = await readAPI<{ workflow_runs: Run[] }>(
    'actions/workflows/' + PUBLISH + '/runs?branch=main&per_page=30',
    fetcher,
  )
  const runs = data.workflow_runs.filter(
    (r) => Number.isSafeInteger(r.id) && validDate(r.created_at) && validDate(r.updated_at),
  )
  const newest = runs[0]
  if (!newest) return null
  const evidence = (r: Run, at = r.updated_at) => ({ at, url: SOURCE + '/actions/runs/' + r.id })
  const scheduled = runs.find((r) => r.event === 'schedule')
  const result: LiveCheck = {
    latest: evidence(newest, newest.created_at),
    lastScheduled: scheduled ? evidence(scheduled, scheduled.created_at) : undefined,
    status:
      newest.status !== 'completed' ? 'running' : newest.conclusion === 'success' ? 'unknown' : 'failed',
  }
  for (const r of [
    newest,
    ...runs
      .slice(1)
      .filter((r) => r.conclusion === 'success')
      .slice(0, 2),
  ]) {
    const data = await readAPI<{ jobs: Job[] }>('actions/runs/' + r.id + '/jobs?per_page=20', fetcher)
    const jobs = data.jobs
    const job = jobs.find((j) => j.name === 'Sync and validate')
    const steps = job?.steps ?? []
    const sync = steps.find((s) => s.name === 'Collect public projects' && s.conclusion === 'success')
    const partial = steps.some((s) => s.name === 'Partial collection' && s.conclusion === 'success')
    const complete = steps.some((s) => s.name === 'Complete collection' && s.conclusion === 'success')
    if (r.id === newest.id) {
      result.activationRequired = steps.some(
        (s) => s.name === 'Pages activation required' && s.conclusion === 'success',
      )
      if (validDate(sync?.completed_at)) result.latest = evidence(r, sync.completed_at)
      if (result.status === 'failed') {
        const failed = jobs.find((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')
        const step = failed?.steps?.find((s) => s.conclusion === 'failure')
        result.failure = {
          ...evidence(r),
          label: step?.name || failed?.name || newest.conclusion || '运行未成功',
        }
      }
      if (result.status === 'unknown') result.status = partial ? 'partial' : complete ? 'success' : 'unknown'
    }
    if (complete && !partial && validDate(sync?.completed_at)) {
      result.lastSuccess = evidence(r, sync.completed_at)
      break
    }
  }
  return result
}
export async function deploymentEvidence(fetcher: Fetcher = fetch): Promise<Evidence | null> {
  const deployments = await readAPI<{ id: number }[]>(
    'deployments?environment=github-pages&per_page=4',
    fetcher,
  )
  for (const d of deployments) {
    if (!Number.isSafeInteger(d.id)) continue
    const statuses = await readAPI<{ state: string; created_at: string; log_url: string | null }[]>(
      'deployments/' + d.id + '/statuses?per_page=10',
      fetcher,
    )
    const ok = statuses.find((s) => s.state === 'success' && validDate(s.created_at))
    if (ok)
      return {
        at: ok.created_at,
        url: ok.log_url?.startsWith(SOURCE + '/actions/runs/')
          ? ok.log_url
          : SOURCE + '/deployments/github-pages',
      }
  }
  return null
}
