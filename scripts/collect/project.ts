import { z } from 'zod'
import type { Project, Release } from '../../src/lib/model.ts'
import { SELF_ID } from '../../src/lib/paths.ts'
import {
  activeArtifacts,
  inferPlatform,
  normalizeArtifacts,
  normalizeReleases,
  normalizeTags,
} from '../../src/lib/releases.ts'
import { buildEvidence, commitsFor, developmentBranches, openPulls } from './activity.ts'
import { GitHub, HOUR, OWNER, RequestError } from './client.ts'
import { collectDocs } from './docs.ts'
import { hasSecret, isEligible, plain, projectSchema, safeUrl, sensitive } from './validation.ts'

const iso = z.iso.datetime({ offset: true })
const repoFields = z.object({
  id: z.int().positive(),
  name: z.string(),
  description: z.string().nullish(),
  homepage: z.string().nullish(),
  default_branch: z.string().min(1),
  created_at: iso,
  updated_at: iso,
  pushed_at: iso.nullable(),
  language: z.string().nullish(),
  license: z.object({ spdx_id: z.string().nullish() }).nullish(),
  size: z.int().nonnegative().optional(),
  topics: z.array(z.string()).optional(),
  archived: z.boolean(),
  fork: z.boolean(),
  is_template: z.boolean().optional(),
})
type Identity = {
  id: number
  name: string
  description: string | null
  repository: string
  homepage: string | null
  defaultBranch: string
  createdAt: string
  updatedAt: string
  pushedAt: string | null
  language: string | null
  license: string | null
  size: number | null
  topics: string[]
  archived: boolean
  fork: boolean
  template: boolean
}

export function identity(raw: unknown): Identity | null {
  if (!isEligible(raw)) return null
  const p = repoFields.parse(raw)
  const license = p.license?.spdx_id
  return {
    id: p.id,
    name: p.name,
    size: p.size ?? null,
    repository: 'https://github.com/' + OWNER + '/' + p.name,
    description: p.description ? plain(p.description, 1000) || null : null,
    homepage: p.homepage && safeUrl(p.homepage) ? p.homepage : null,
    defaultBranch: p.default_branch,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    pushedAt: p.pushed_at,
    language: p.language ? plain(p.language, 100) || null : null,
    license: license && license !== 'NOASSERTION' && !hasSecret(license) ? license : null,
    topics: (p.topics ?? []).filter((t) => !!t && !sensitive(t)).sort(),
    archived: p.archived,
    fork: p.fork,
    template: p.is_template === true,
  }
}

export function emptyProject(repo: Identity, now: Date, slug: string, aliases: string[]): Project {
  const { size: _size, ...fields } = repo
  return {
    ...fields,
    slug,
    aliases,
    languages: repo.language ? [repo.language] : [],
    platforms: [],
    metadata: {},
    dependencies: [],
    readme: null,
    docs: [],
    releases: [],
    latestReleaseId: null,
    tags: [],
    artifacts: [],
    commits: [],
    branches: [],
    pulls: [],
    latestRun: null,
    lastSuccess: null,
    stale: [],
    verifiedAt: now.toISOString(),
  }
}

/** The first API assertion is the public owner listing. Confirm identity again before any content access. */
export async function verifyRepo(api: GitHub, project: Project) {
  const result = await api.get('/repos/' + OWNER + '/' + project.name, identity, { id: project.id })
  return result && result.id === project.id && result.name === project.name ? result : null
}

const publicRow = z.object({
  name: z.string(),
  id: z.int().positive(),
  owner: z.object({ login: z.string() }),
  private: z.boolean(),
  visibility: z.string(),
})

export async function discover(api: GitHub) {
  const rows = await api.pages(
    '/users/' + OWNER + '/repos?type=owner&sort=full_name&direction=asc',
    (raw) => {
      const list = z.array(z.unknown()).parse(raw)
      for (const row of list) publicRow.parse(row)
      return list.map(identity).filter((id): id is Identity => !!id)
    },
    { id: 0 },
  )
  const unique = new Map<number, Identity>()
  const names = new Set<string>()
  for (const repo of rows) {
    // Paged lists can shift while repositories are being changed. Do not publish an inconsistent view.
    if (unique.has(repo.id) || names.has(repo.name.toLowerCase())) throw new RequestError(0, 'pages')
    unique.set(repo.id, repo)
    names.add(repo.name.toLowerCase())
  }
  return unique
}

async function releasesFor(api: GitHub, p: Project) {
  const prefix = '/repos/' + OWNER + '/' + p.name
  const rows = await api.pages(
    prefix + '/releases',
    (raw) => {
      // The endpoint can include drafts for a token with write permission. The cache must never include them.
      const releases = normalizeReleases(z.array(z.unknown()).parse(raw), p.repository)
      return releases
        .filter((r) => !hasSecret(r.tag) && !hasSecret(r.url))
        .map((r) => ({
          ...r,
          title: hasSecret(r.title) ? r.tag : r.title,
          body: hasSecret(r.body) ? '' : r.body,
          withdrawal: r.withdrawal && !hasSecret(r.withdrawal) ? r.withdrawal : undefined,
          assets: r.assets.filter((a) => !hasSecret(a.name) && !hasSecret(a.url)),
        }))
    },
    { id: p.id },
  )
  const ids = new Set<number>()
  const tags = new Set<string>()
  const result: Release[] = []
  for (const row of rows.sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || b.id - a.id,
  )) {
    if (ids.has(row.id) || tags.has(row.tag)) continue
    result.push(row)
    tags.add(row.tag)
    ids.add(row.id)
  }
  return result
}

function supportedPlatforms(p: Project) {
  const declared = new Set(p.metadata.platforms ?? [])
  for (const release of p.releases) {
    if (release.channel !== 'stable' && release.channel !== 'preview') continue
    for (const platform of release.platforms) declared.add(platform)
  }
  for (const tag of p.topics) {
    const platform = inferPlatform(tag)
    if (platform) declared.add(platform)
    if (/^(?:website|web-app|web)$/i.test(tag)) declared.add('Web')
  }
  if (
    !declared.size &&
    p.description &&
    !/does not|not (?:for|on)|unsupported|不支持/i.test(p.description) &&
    /(?:native|for|runs? on|supports?|支持|适用(?:于)?|原生)\s+(?:mac(?:os)?|windows|win(?:10|11)|linux|android|ios)\b/i.test(
      p.description,
    )
  ) {
    const platform = inferPlatform(p.description)
    if (platform) declared.add(platform)
  }
  return [...declared].sort()
}

/**
 * Integrate each endpoint independently. A valid empty response (e.g. all releases withdrawn)
 * is different from a rate limit, malformed page or timeout. Those use only public, validated data.
 */
export function projectJob(
  api: GitHub,
  p: Project,
  old: Project | undefined,
  now: Date,
  size: number | null,
) {
  const stale = new Set<string>()
  const warn = (group: string) => {
    stale.add(group)
  }
  async function section<T>(name: string, previous: T, get: () => Promise<T>): Promise<T> {
    try {
      return await get()
    } catch {
      warn(name)
      return previous
    }
  }

  const prefix = '/repos/' + OWNER + '/' + p.name
  const query = { id: p.id }
  const self = p.id === SELF_ID || p.name.toLowerCase() === 'origin'
  const mayBeEmpty = !old?.commits.length && (size === 0 || !p.pushedAt)

  const core = async () => {
    p.commits = await section('默认分支', old?.commits ?? [], () =>
      commitsFor(api, p, p.defaultBranch, mayBeEmpty),
    )
    p.releases = await section('版本历史', old?.releases ?? [], () => releasesFor(api, p))
    const stable = p.releases.filter((r) => r.channel === 'stable')
    if (stable.length) {
      const latestId = await section('正式版本标记', old?.latestReleaseId ?? null, async () => {
        try {
          return await api.get(
            prefix + '/releases/latest',
            (raw) =>
              z
                .object({
                  id: z.int().positive(),
                  draft: z.literal(false),
                  prerelease: z.literal(false),
                })
                .parse(raw).id,
            query,
          )
        } catch (e) {
          if (e instanceof RequestError && e.status === 404) return null
          throw e
        }
      })
      p.latestReleaseId = stable.some((r) => r.id === latestId) ? latestId : null
    }
    if (!mayBeEmpty || p.commits.length)
      p.tags = await section('版本标签', old?.tags ?? [], async () => {
        const tags = await api.pages(
          prefix + '/tags',
          (raw) =>
            normalizeTags(z.array(z.unknown()).parse(raw), p.repository).filter((t) => !hasSecret(t.name)),
          query,
        )
        return [...new Map(tags.map((t) => [t.name, t])).values()]
      })
  }

  const activity = async () => {
    if (!self && (!mayBeEmpty || p.commits.length)) {
      p.pulls = await section('拉取请求', old?.pulls ?? [], () => openPulls(api, p))
      const runs = await section(
        '构建记录',
        { latestRun: old?.latestRun ?? null, lastSuccess: old?.lastSuccess ?? null },
        () => buildEvidence(api, p),
      )
      Object.assign(p, runs)
      const artifacts = await section('测试产物', old?.artifacts ?? [], async () => {
        const all = await api.pages(
          prefix + '/actions/artifacts',
          (raw) =>
            normalizeArtifacts(
              z.object({ artifacts: z.array(z.unknown()) }).parse(raw).artifacts,
              p.repository,
              now,
            ).filter((a) => !sensitive(a.name)),
          query,
        )
        return [...new Map(all.map((a) => [a.id, a])).values()].sort(
          (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id,
        )
      })
      p.artifacts = activeArtifacts(artifacts, now)
      p.branches = await section('开发分支', old?.branches ?? [], () => developmentBranches(api, p))
    }
  }

  const content = async () => {
    if (mayBeEmpty && !p.commits.length) return
    p.languages = await section('技术栈', old?.languages ?? p.languages, async () => {
      const languages = await api.get(
        prefix + '/languages',
        (raw) =>
          Object.keys(z.record(z.string(), z.number().nonnegative()).parse(raw))
            .filter((k) => !!k && !hasSecret(k))
            .sort(),
        { ...query, ttl: 24 * HOUR },
      )
      return [...new Set([...(p.language ? [p.language] : []), ...languages])]
    })
    const head = p.commits[0]?.sha
    if (head) {
      const prior = {
        readme: old?.readme ?? null,
        docs: old?.docs ?? [],
        metadata: old?.metadata ?? {},
        dependencies: old?.dependencies ?? [],
      }
      const docsStale = old?.stale.some((group) =>
        /文档|项目说明|项目资料|项目元数据|项目详细资料|目录|依赖清单/.test(group),
      )
      const needsChangeEvidence =
        old && [old.readme, ...old.docs].some((d) => d && (!d.changeUrl || !d.changedAt))
      if (
        !api.shouldRefresh &&
        old &&
        head === old.commits[0]?.sha &&
        !docsStale &&
        !needsChangeEvidence &&
        p.repository === old.repository &&
        p.defaultBranch === old.defaultBranch &&
        Math.floor(now.getTime() / (7 * 24 * HOUR)) ===
          Math.floor(Date.parse(old.verifiedAt) / (7 * 24 * HOUR))
      ) {
        Object.assign(p, prior)
      } else {
        Object.assign(p, await section('文档与项目资料', prior, () => collectDocs(api, p, head, old, warn)))
      }
    }
  }
  const finish = () => {
    p.platforms = supportedPlatforms(p)
    p.stale = [...stale].sort()
    if (p.stale.length && old) p.verifiedAt = old.verifiedAt
    return projectSchema.parse(p)
  }
  return { core, activity, content, finish }
}
