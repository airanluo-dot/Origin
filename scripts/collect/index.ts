import { join } from 'node:path'
import type { Collection, Project, Snapshot, SyncReport } from '../../src/lib/model.ts'
import { activeArtifacts } from '../../src/lib/releases.ts'
import {
  atomicJSON,
  CACHE_VERSION,
  type ClientOptions,
  GitHub,
  hash,
  OWNER,
  readJSON,
  RequestError,
} from './client.ts'
import { discover, emptyProject, projectJob, verifyRepo } from './project.ts'
import { assertSnapshot, fingerprint, isEligible, sensitive, SLUG } from './validation.ts'

export { assertSnapshot, fingerprint, isEligible }

export interface CollectOptions extends ClientOptions {
  stateDir?: string
  /** Append-only public path history, keyed by immutable GitHub repository ID. */
  aliases?: Record<string, string[]>
}

export class CollectionError extends Error {
  constructor(readonly report: SyncReport) {
    super(report.warnings.join(' · '))
  }
}

type State = { version?: string; snapshot: Snapshot; sum: string; lastSuccess?: string }

async function restore(file: string): Promise<State | null> {
  const state = (await readJSON(file)) as State | null
  if (!state?.snapshot || hash(state.snapshot) !== state.sum) return null
  try {
    assertSnapshot(state.snapshot)
    return state
  } catch {
    return null
  }
}

function routes(
  repos: Awaited<ReturnType<typeof discover>>,
  prior: Map<number, Project>,
  aliases: CollectOptions['aliases'],
) {
  const reserved = new Map<string, number>()
  const previous = new Map<number, string[]>()
  const sorted = [...repos.keys()].sort((a, b) => a - b)
  for (const id of sorted) {
    const old = prior.get(id)
    const seed = Array.isArray(aliases?.[id]) ? aliases[id] : []
    const paths = new Set([...seed, ...(old?.aliases ?? []), ...(old ? [old.slug] : [])])
    for (const path of paths) {
      if (typeof path !== 'string' || !SLUG.test(path) || sensitive(path) || reserved.has(path)) continue
      reserved.set(path, id)
      const list = previous.get(id) ?? []
      list.push(path)
      previous.set(id, list)
    }
  }
  const result = new Map<number, { slug: string; aliases: string[] }>()
  for (const id of sorted) {
    const desired = repos.get(id)!.name.toLowerCase()
    const base = SLUG.test(desired) ? desired : 'repo-' + id
    let slug = base
    let index = 0
    while (reserved.has(slug) && reserved.get(slug) !== id)
      slug = base + '-' + id + (index++ ? '-' + index : '')
    reserved.set(slug, id)
    result.set(id, { slug, aliases: (previous.get(id) ?? []).filter((a) => a !== slug).sort() })
  }
  return result
}

function stale(base: Project, old: Project | undefined, now: Date): Project {
  const previous = old ?? base
  return {
    ...previous,
    slug: base.slug,
    aliases: base.aliases,
    archived: base.archived,
    template: base.template,
    fork: base.fork,
    artifacts: activeArtifacts(previous.artifacts, now),
    stale: ['项目详细资料'],
  }
}

/**
 * The public inventory is authoritative. Cached projects cannot opt themselves into a run.
 * A complete fresh inventory (200 or validated 304) is required both before and after collection.
 * No snippet of raw GitHub error text, personal account data or token enters a public report.
 */
export async function collect(options: CollectOptions = {}): Promise<Collection> {
  const now = options.now ?? new Date()
  const checkedAt = now.toISOString()
  const dir = options.stateDir ?? '.origin/collect'
  const stateFile = join(dir, 'state.json')
  const httpFile = join(dir, 'http.json')
  const state = await restore(stateFile)
  // Old, validated snapshots remain available for field-level fallback, but a
  // changed decoder must never replay a previous projection from an HTTP 304.
  const api = new GitHub({ ...options, now, force: options.force || state?.version !== CACHE_VERSION })
  await api.restore(httpFile)
  const old = new Map(state?.snapshot.projects.map((p) => [p.id, p]) ?? [])
  const warnings: string[] = []
  const fail = (message: string): never => {
    throw new CollectionError({
      checkedAt,
      status: 'failed',
      warnings: [message],
      ...api.stats,
      ...(state?.lastSuccess ? { lastSuccess: state.lastSuccess } : {}),
    })
  }
  const inventory = async () => {
    try {
      return await discover(api)
    } catch (e) {
      return fail('无法确认完整公开仓库列表' + (e instanceof RequestError ? ' · ' + e.message : ''))
    }
  }

  const repos = await inventory()
  const paths = routes(repos, old, options.aliases)
  const projects: Project[] = []
  const jobs: { job: ReturnType<typeof projectJob>; fallback: () => Project; failed: boolean }[] = []
  for (const repo of repos.values()) {
    const { slug, aliases } = paths.get(repo.id)!
    const previous = old.get(repo.id)
    // A new project reusing the previous name must not inherit any old evidence.
    const prior =
      previous?.name === repo.name && previous?.defaultBranch === repo.defaultBranch ? previous : undefined
    const base = emptyProject(repo, now, slug, aliases)
    const fallback = () => stale(base, prior, now)
    let verified
    try {
      verified = await verifyRepo(api, base)
    } catch (e) {
      if (e instanceof RequestError && [301, 302, 403, 404, 410, 451].includes(e.status)) continue
      // A transient timeout is not a deletion. The second public inventory must still confirm it.
      projects.push(fallback())
      continue
    }
    if (!verified) continue
    const project = emptyProject(verified, now, slug, aliases)
    jobs.push({ job: projectJob(api, project, prior, now, verified.size), fallback, failed: false })
  }
  // Prioritize the release history and default commits of *every* project before
  // activity or a large documentation tree. Serial requests bound the secondary rate.
  for (const phase of ['core', 'activity', 'content'] as const) {
    for (const entry of jobs) {
      if (entry.failed) continue
      try {
        await entry.job[phase]()
      } catch {
        entry.failed = true
      }
    }
  }
  for (const { job, failed, fallback } of jobs) {
    try {
      const project = failed ? fallback() : job.finish()
      assertSnapshot({ schema: 2, owner: OWNER, projects: [project], updatedAt: checkedAt })
      projects.push(project)
    } catch {
      projects.push(fallback())
    }
  }
  const confirmed = await inventory()
  const visible = projects
    .filter((p) => confirmed.get(p.id)?.name === p.name)
    .sort((a, b) => a.slug.localeCompare(b.slug, 'en'))
  const ids = new Set(visible.map((p) => p.id))
  const hidden = new Set([...old.keys(), ...repos.keys()].filter((id) => !ids.has(id))).size
  if (api.hitLimit) warnings.push('GitHub API 配额不足，部分项目等待下一轮补采')
  if (visible.length !== confirmed.size)
    warnings.push('部分项目公开状态或名称已变化，暂时隐藏，等待下一次核验')
  for (const p of visible) {
    if (p.stale.length) warnings.push(p.name + ' · ' + p.stale.join('、') + '暂未刷新')
  }
  const snapshot: Snapshot = { schema: 2, owner: OWNER, projects: visible, updatedAt: checkedAt }
  assertSnapshot(snapshot)
  const digest = fingerprint(snapshot)
  const changed = !state || digest !== fingerprint(state.snapshot)
  if (!changed) snapshot.updatedAt = state.snapshot.updatedAt
  const lastSuccess = warnings.length ? state?.lastSuccess : checkedAt
  const report: SyncReport = {
    checkedAt,
    status: warnings.length ? 'partial' : 'success',
    warnings,
    ...api.stats,
    hidden,
    ...(lastSuccess ? { lastSuccess } : {}),
  }
  await api.save(httpFile, ids)
  await atomicJSON(stateFile, { version: CACHE_VERSION, snapshot, sum: hash(snapshot), lastSuccess })
  return { snapshot, report, changed, fingerprint: digest }
}
