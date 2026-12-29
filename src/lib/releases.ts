import { z } from 'zod'
import type { Artifact, Asset, Project, Release, Tag } from './model.ts'
import {
  classifyAsset,
  classifyRelease,
  conflictingPlatforms,
  inferPlatform,
} from './release-classification.ts'

export { classifyAsset, classifyRelease, inferPlatform, versionOf } from './release-classification.ts'
export { releaseInstructions } from './release-instructions.ts'

const id = z.int().positive()
const timestamp = z.iso.datetime({ offset: true })
const text = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\p{Cc}]+$/u)
const assetSchema = z.object({
  id,
  name: text,
  size: z.int().nonnegative(),
  state: z.string(),
  browser_download_url: z.string(),
  updated_at: timestamp.optional(),
  digest: z.string().nullish(),
})
const releaseSchema = z.object({
  id,
  tag_name: text,
  draft: z.literal(false),
  prerelease: z.boolean(),
  published_at: timestamp,
  updated_at: timestamp.optional(),
  html_url: z.string(),
  name: z.string().nullish(),
  body: z.string().nullish(),
  assets: z.array(assetSchema),
})
const tagSchema = z.object({
  name: text,
  commit: z.object({ sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i) }),
})
const artifactSchema = z.object({
  id,
  name: text,
  size_in_bytes: z.int().nonnegative(),
  expired: z.literal(false),
  expires_at: timestamp,
  created_at: timestamp,
  workflow_run: z.object({ id }),
})

function repositoryPath(repository: string) {
  const url = new URL(repository)
  if (
    url.origin !== 'https://github.com' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[a-z0-9-]+\/[a-z0-9_.-]+\/?$/i.test(url.pathname)
  )
    throw new Error('Invalid GitHub repository URL')
  return url.pathname.replace(/\/$/, '')
}

// The publisher never creates download URLs from tags. Validate the public URL
// supplied by GitHub against its parent release and author before exposing it.
function matches(url: string, path: string) {
  try {
    const u = new URL(url)
    return (
      u.origin === 'https://github.com' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      decodeURIComponent(u.pathname) === path
    )
  } catch {
    return false
  }
}

function canonical(platform: string | null) {
  return platform?.trim() ? (inferPlatform(platform) ?? platform.trim()) : null
}

function packagePlatform(asset: Asset) {
  return inferPlatform(asset.name) ?? canonical(asset.platform)
}

export function isPackage(asset: Asset) {
  const binary =
    ['installer', 'portable', 'archive'].includes(asset.kind) ||
    (asset.kind === 'other' && /\.exe$/i.test(asset.name))
  if (!binary || conflictingPlatforms(asset.name)) return false
  const named = inferPlatform(asset.name)
  return !named || !asset.platform || named === canonical(asset.platform)
}

function releasedLater(a: Release, b: Release) {
  return (
    Date.parse(b.publishedAt) - Date.parse(a.publishedAt) ||
    b.id - a.id ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
    Number(b.channel === 'withdrawn') - Number(a.channel === 'withdrawn')
  )
}

export function normalizeReleases(raw: unknown[], repository: string): Release[] {
  const repo = repositoryPath(repository)
  const releases: Release[] = []
  for (const entry of raw) {
    if (
      entry &&
      typeof entry === 'object' &&
      (('draft' in entry && entry.draft === true) || ('published_at' in entry && entry.published_at === null))
    )
      continue
    // An invalid response must reach the collector's stale-data path. Returning
    // an empty list here would incorrectly unpublish earlier valid releases.
    const parsed = releaseSchema.safeParse(entry)
    if (!parsed.success) throw new Error('Malformed GitHub release')
    const r = parsed.data
    const tag = r.tag_name
    if (!matches(r.html_url, repo + '/releases/tag/' + tag)) throw new Error('Mismatched release URL')
    const title = r.name?.trim() || tag
    const body = (r.body ?? '').replace(/\r\n/g, '\n')
    const classification = classifyRelease(tag, title, body, r.prerelease)
    const assets: Asset[] = []
    const seen = new Set<number>()
    if (!classification.withdrawal) {
      for (const a of r.assets) {
        if (
          seen.has(a.id) ||
          a.state !== 'uploaded' ||
          a.size === 0 ||
          /[\\/]/.test(a.name) ||
          !matches(a.browser_download_url, repo + '/releases/download/' + tag + '/' + a.name)
        )
          continue
        seen.add(a.id)
        assets.push({
          id: a.id,
          name: a.name,
          size: a.size,
          url: a.browser_download_url,
          digest: a.digest && /^sha256:[a-f0-9]{64}$/i.test(a.digest) ? a.digest : null,
          updatedAt: a.updated_at ?? r.updated_at ?? r.published_at,
          available: true,
          ...classifyAsset(a.name, body),
        })
      }
    }
    const platforms = new Set(assets.filter(isPackage).flatMap((a) => (a.platform ? [a.platform] : [])))
    const declared = inferPlatform(tag + ' ' + title)
    // A platform in the heading can qualify an otherwise unmarked archive,
    // but must not contradict a package's explicit platform.
    if (declared && (!platforms.size || platforms.has(declared))) {
      platforms.add(declared)
      for (const a of assets) if (isPackage(a) && !a.platform) a.platform = declared
    }
    releases.push({
      id: r.id,
      tag,
      title,
      body,
      url: r.html_url,
      publishedAt: r.published_at,
      updatedAt: r.updated_at ?? r.published_at,
      ...classification,
      platforms: [...platforms].sort(),
      assets: assets.sort((a, b) => a.id - b.id),
    })
  }
  // GitHub's list order is by creation date. Older drafts can be published
  // later, or an author can reissue the same tag using a new release ID.
  const ids = new Set<number>()
  const tags = new Set<string>()
  return releases.sort(releasedLater).filter((r) => {
    if (ids.has(r.id) || tags.has(r.tag)) return false
    ids.add(r.id)
    tags.add(r.tag)
    return true
  })
}

export function normalizeTags(raw: unknown[], repository: string): Tag[] {
  const repo = repositoryPath(repository)
  const tags = new Map<string, Tag>()
  for (const entry of raw) {
    const parsed = tagSchema.safeParse(entry)
    if (!parsed.success) throw new Error('Malformed GitHub tag')
    const { name, commit } = parsed.data
    if (!tags.has(name))
      tags.set(name, {
        name,
        sha: commit.sha,
        url: 'https://github.com' + repo + '/tree/' + name.split('/').map(encodeURIComponent).join('/'),
      })
  }
  return [...tags.values()]
}

export function tagOnly(project: Pick<Project, 'tags' | 'releases'>) {
  const published = new Set(project.releases.map((r) => r.tag))
  return project.tags.filter((tag) => !published.has(tag.name))
}

export function activeArtifacts(artifacts: Artifact[], now = new Date()) {
  return artifacts.filter((a) => Date.parse(a.expiresAt) > now.getTime())
}

export function normalizeArtifacts(raw: unknown[], repository: string, now = new Date()): Artifact[] {
  const root = 'https://github.com' + repositoryPath(repository)
  const artifacts = new Map<number, Artifact>()
  for (const entry of raw) {
    const parsed = artifactSchema.safeParse(entry)
    if (!parsed.success) continue
    const a = parsed.data
    // Pages archives are deployment intermediates, not development builds.
    if (/^github[-_]pages(?:$|[-_])/i.test(a.name) || Date.parse(a.expires_at) <= now.getTime()) continue
    const runUrl = root + '/actions/runs/' + a.workflow_run.id
    artifacts.set(a.id, {
      id: a.id,
      name: a.name,
      size: a.size_in_bytes,
      requiresLogin: true,
      expiresAt: a.expires_at,
      createdAt: a.created_at,
      runUrl,
      url: runUrl + '/artifacts/' + a.id,
    })
  }
  return [...artifacts.values()].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id,
  )
}

type Releases = Pick<Project, 'releases' | 'latestReleaseId'>
type PublicChannel = 'stable' | 'preview'

function byChannel(project: Releases, channel: PublicChannel) {
  const releases = project.releases.filter((r) => r.channel === channel && !r.withdrawal).sort(releasedLater)
  // Respect the publisher's explicit GitHub Latest selection, but never
  // promote pre-releases, withdrawals, or component builds to stable.
  if (channel === 'stable' && project.latestReleaseId != null) {
    const index = releases.findIndex((r) => r.id === project.latestReleaseId)
    if (index > 0) releases.unshift(...releases.splice(index, 1))
  }
  return releases
}

export function latest(project: Releases, channel: PublicChannel): Release | undefined {
  return byChannel(project, channel)[0]
}

export interface DownloadGroup {
  release: Release
  platform: string | null
  assets: Asset[]
}

export function currentDownloads(project: Releases): DownloadGroup[] {
  const groups: DownloadGroup[] = []
  for (const channel of ['stable', 'preview'] as const) {
    const covered = new Set<string>()
    const releases = byChannel(project, channel)
    for (const release of releases) {
      const packages = release.assets.filter(isPackage)
      const platforms = new Set(packages.map(packagePlatform))
      // An archive with no platform must not become a second "latest" next
      // to a known package or accidentally revive an old unclassified file.
      if (platforms.size > 1 || release !== releases[0]) platforms.delete(null)
      if (!packages.length) for (const label of release.platforms) platforms.add(canonical(label))
      // A new release with no platform information and no packages is not an
      // invitation to promote an older binary as that release's download.
      if (!platforms.size && release === releases[0]) break
      for (const platform of platforms) {
        const key = platform?.toLowerCase() ?? ''
        if (covered.has(key)) continue
        covered.add(key)
        const assets = release.assets.filter(
          (asset) =>
            asset.available &&
            asset.linkStatus !== 'missing' &&
            (isPackage(asset)
              ? (packagePlatform(asset)?.toLowerCase() ?? '') === key
              : ['source', 'document', 'checksum', 'metadata', 'other'].includes(asset.kind) &&
                (!asset.platform || canonical(asset.platform)?.toLowerCase() === key)),
        )
        if (assets.some(isPackage)) groups.push({ release, platform, assets })
      }
      if (platforms.has(null)) break
    }
  }
  return groups
}
