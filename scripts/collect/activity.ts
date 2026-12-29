import { z } from 'zod'
import type { Commit, Project, PullRequest, Workflow } from '../../src/lib/model.ts'
import { GitHub, OWNER, RequestError } from './client.ts'
import { plain, sensitive } from './privacy.ts'

const date = z.iso.datetime({ offset: true })
const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i)
const commitList = z.array(
  z.object({
    sha,
    commit: z.object({ message: z.string(), committer: z.object({ date }) }),
  }),
)
const pullList = z.array(
  z.object({
    number: z.int().positive(),
    title: z.string(),
    updated_at: date,
    draft: z.boolean(),
    state: z.string(),
    head: z.object({ ref: z.string(), repo: z.object({ id: z.int(), private: z.boolean() }).nullable() }),
  }),
)
const runSchema = z.object({
  id: z.int().positive(),
  name: z.string().nullable(),
  path: z.string().optional(),
  head_sha: sha,
  head_branch: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  updated_at: date,
  head_repository: z.object({ id: z.int() }).nullish(),
})
const workflows = z.object({ workflow_runs: z.array(runSchema) })

function rootOf(p: Project) {
  return '/repos/' + OWNER + '/' + p.name + '/'
}

/** Select the public default branch or a small number of explicitly evidenced development branches. */
export async function commitsFor(
  api: GitHub,
  p: Project,
  branch: string,
  mayBeEmpty = false,
): Promise<Commit[]> {
  const limit = branch === p.defaultBranch ? 5 : 1
  try {
    return await api.get(
      rootOf(p) + 'commits?sha=' + encodeURIComponent(branch) + '&per_page=' + limit,
      (raw) =>
        commitList.parse(raw).map((c) => ({
          sha: c.sha,
          title: plain(c.commit.message.split('\n')[0], 240),
          date: c.commit.committer.date,
          url: p.repository + '/commit/' + c.sha,
          branch,
        })),
      { id: p.id },
    )
  } catch (e) {
    // Empty repositories may have a non-null pushed_at. Only trust a 409 when
    // the repository metadata and the absence of prior commits independently agree.
    if (e instanceof RequestError && e.status === 409 && mayBeEmpty && branch === p.defaultBranch) return []
    throw e
  }
}

export async function openPulls(api: GitHub, p: Project): Promise<PullRequest[]> {
  const pulls = await api.pages(
    rootOf(p) + 'pulls?state=open&sort=updated&direction=desc',
    (raw) =>
      pullList
        .parse(raw)
        .filter(
          (pr) =>
            pr.state === 'open' &&
            pr.head.repo?.id === p.id &&
            pr.head.repo.private === false &&
            !sensitive(pr.head.ref),
        )
        .map((pr) => ({
          number: pr.number,
          draft: pr.draft,
          branch: pr.head.ref,
          title: plain(pr.title, 220),
          updatedAt: pr.updated_at,
          url: p.repository + '/pull/' + pr.number,
        })),
    { id: p.id },
  )
  return pulls.slice(0, 20)
}

function looksLikeBuild(label: string) {
  if (
    /\b(?:secret|scan|deploy|publish|draft|transfer|stage|pages|upload|security)\b|定时采集|草稿|同步|部署|扫描/i.test(
      label,
    )
  )
    return false
  return /(?:^|[\s/._-])(?:ci|builds?|rebuild|verify|verification|checks?|tests?|package|compile)(?:$|[\s/._-])|构建|编译|验证|测试|打包/i.test(
    label,
  )
}

function parseRuns(raw: unknown, p: Project): Workflow[] {
  return workflows
    .parse(raw)
    .workflow_runs.filter((run) => {
      if (
        !run.head_branch ||
        sensitive(run.head_branch) ||
        run.head_repository === null ||
        (run.head_repository && run.head_repository.id !== p.id)
      )
        return false
      return looksLikeBuild((run.name ?? '') + ' ' + (run.path ?? '')) && !!plain(run.name || run.path || '')
    })
    .map((run) => ({
      id: run.id,
      name: plain(run.name || run.path || ''),
      branch: run.head_branch!,
      date: run.updated_at,
      url: p.repository + '/actions/runs/' + run.id,
      sha: run.head_sha,
      conclusion: run.status === 'completed' ? run.conclusion : null,
    }))
}

export async function buildEvidence(api: GitHub, p: Project) {
  const prefix = rootOf(p) + 'actions/'
  const query = { id: p.id }
  // Scheduled collection, Pages deploys and secret scans do not prove a software build.
  const runs = await api.get(prefix + 'runs?per_page=100', (raw) => parseRuns(raw, p), query)
  // Runs are listed by creation, but a previously started job may have finished later.
  const newest = (a: Workflow, b: Workflow) => Date.parse(b.date) - Date.parse(a.date) || b.id - a.id
  const byUpdate = [...runs].sort(newest)
  if (byUpdate.length && byUpdate.some((r) => r.conclusion === 'success'))
    return {
      latestRun: byUpdate[0],
      lastSuccess: byUpdate.find((r) => r.conclusion === 'success')!,
    }
  const candidates = [...runs]
  // Find infrequent builds even if more than 100 unrelated scheduled jobs have run since.
  const ids = await api.pages(
    prefix + 'workflows',
    (raw) =>
      z
        .object({
          workflows: z.array(z.object({ id: z.int().positive(), name: z.string(), path: z.string() })),
        })
        .parse(raw)
        .workflows.filter((w) => looksLikeBuild(w.name + ' ' + w.path))
        .map((w) => w.id),
    query,
  )
  for (const id of ids.slice(0, 10)) {
    const endpoint = prefix + 'workflows/' + id + '/runs?per_page=1'
    const [latest] = await api.get(endpoint, (raw) => parseRuns(raw, p), query)
    if (latest) candidates.push(latest)
    if (latest?.conclusion !== 'success') {
      const [success] = await api.get(endpoint + '&status=success', (raw) => parseRuns(raw, p), query)
      if (success) candidates.push(success)
    }
  }
  candidates.sort(newest)
  return {
    latestRun: candidates[0] ?? null,
    lastSuccess: candidates.find((r) => r.conclusion === 'success') ?? null,
  }
}

export async function developmentBranches(api: GitHub, p: Project): Promise<Commit[]> {
  const branches = await api.pages(
    rootOf(p) + 'branches',
    (raw) =>
      z
        .array(z.object({ name: z.string().min(1) }))
        .parse(raw)
        .map((b) => b.name)
        .filter(
          (name) =>
            name !== p.defaultBranch &&
            !sensitive(name) &&
            !/^(?:gh-pages|pages|dependabot\/|renovate\/)/i.test(name),
        ),
    { id: p.id },
  )
  const named = branches.filter((name) =>
    /^(?:dev|development|develop|next|nightly|preview|beta)$/i.test(name),
  )
  const evidence = [p.latestRun?.branch, ...p.pulls.map((pr) => pr.branch)].filter(
    (name): name is string => !!name && branches.includes(name),
  )
  const active = new Set([...named, ...evidence, ...(branches.length === 1 ? branches : [])])
  const result: Commit[] = []
  for (const branch of [...active].slice(0, 5)) {
    const [head] = await commitsFor(api, p, branch)
    if (head && !p.commits.some((commit) => commit.sha === head.sha)) result.push(head)
  }
  return result.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
}
