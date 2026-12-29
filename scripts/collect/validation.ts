import { z } from 'zod'
import type { Metadata, Project, Snapshot } from '../../src/lib/model.ts'
import { hash, OWNER } from './client.ts'
import { hasSecret, REPO, safeUrl, sensitive } from './privacy.ts'
export { hasSecret, isEligible, plain, safeUrl, sensitive } from './privacy.ts'

export const SLUG = /^(?!\.{1,2}$)(?!\.)[a-z0-9_.-]{1,128}$/

const text = z.string().refine((s) => !hasSecret(s))
const nonempty = z
  .string()
  .min(1)
  .refine((s) => !hasSecret(s))
const strings = z.array(nonempty)
const url = z.string().refine(safeUrl)
const date = z.iso.datetime({ offset: true })
const id = z.number().int().positive()
const sha = z.string().regex(/^[a-f\d]{40}(?:[a-f\d]{24})?$/i)
const size = z.number().int().nonnegative()
const status = z.enum(['ok', 'missing', 'unknown', 'moved'])
const link = z.strictObject({ title: nonempty, url })
const meta = z.strictObject({
  summary: nonempty.optional(),
  introduction: nonempty.optional(),
  platforms: strings.optional(),
  categories: strings.optional(),
  scenarios: strings.optional(),
  requirements: strings.optional(),
  installation: strings.optional(),
  documentation: z.array(link).optional(),
  related: strings.optional(),
  logo: url.optional(),
  cover: url.optional(),
  screenshots: z.array(link).optional(),
  source: url.optional(),
  features: z
    .array(z.strictObject({ title: nonempty, description: text, source: url.optional() }))
    .optional(),
  faq: z.array(z.strictObject({ question: nonempty, answer: nonempty })).optional(),
}) satisfies z.ZodType<Metadata>

const document = z.strictObject({
  key: z.string().regex(/^[a-z\d_-]+$/),
  title: nonempty,
  path: nonempty,
  sha,
  markdown: text,
  url,
  changedAt: date.optional(),
  changeUrl: url.optional(),
})
const asset = z.strictObject({
  id,
  name: nonempty,
  url,
  size,
  digest: text.nullable(),
  updatedAt: date,
  platform: text.nullable(),
  arch: text.nullable(),
  available: z.boolean(),
  linkStatus: status.optional(),
  kind: z.enum(['installer', 'portable', 'archive', 'source', 'checksum', 'document', 'metadata', 'other']),
})
const release = z.strictObject({
  id,
  title: text,
  tag: nonempty,
  url,
  publishedAt: date,
  updatedAt: date,
  body: text,
  channel: z.enum(['stable', 'preview', 'development', 'component', 'withdrawn']),
  version: text.nullable(),
  platforms: strings,
  assets: z.array(asset),
  withdrawal: text.optional(),
})
const commit = z.strictObject({ sha, title: text, date, url, branch: nonempty })
const pull = z.strictObject({
  number: id,
  title: text,
  url,
  draft: z.boolean(),
  branch: nonempty,
  updatedAt: date,
})
const workflow = z.strictObject({
  id,
  name: nonempty,
  url,
  branch: nonempty,
  conclusion: text.nullable(),
  date,
  sha,
})
const artifact = z.strictObject({
  id,
  name: nonempty,
  size,
  expiresAt: date,
  createdAt: date,
  url,
  runUrl: url,
  requiresLogin: z.literal(true),
})
const slug = z.string().regex(SLUG)
export const projectSchema = z.strictObject({
  id,
  slug,
  aliases: z.array(slug),
  name: z.string().regex(REPO),
  repository: url,
  description: text.nullable(),
  homepage: url.nullable(),
  homepageStatus: status.optional(),
  defaultBranch: nonempty,
  createdAt: date,
  updatedAt: date,
  pushedAt: date.nullable(),
  archived: z.boolean(),
  fork: z.boolean(),
  template: z.boolean(),
  license: text.nullable(),
  language: text.nullable(),
  languages: strings,
  platforms: strings,
  topics: strings,
  metadata: meta,
  dependencies: z.array(
    z.strictObject({ name: nonempty, system: nonempty, source: url, repository: url.optional() }),
  ),
  readme: document.nullable(),
  docs: z.array(document),
  releases: z.array(release),
  latestReleaseId: id.nullable(),
  tags: z.array(z.strictObject({ name: nonempty, sha, url })),
  artifacts: z.array(artifact),
  commits: z.array(commit),
  branches: z.array(commit),
  pulls: z.array(pull),
  latestRun: workflow.nullable(),
  lastSuccess: workflow.nullable(),
  stale: strings,
  verifiedAt: date,
}) satisfies z.ZodType<Project>

const snapshotSchema = z.strictObject({
  schema: z.literal(2),
  owner: z.literal(OWNER),
  projects: z.array(projectSchema),
  updatedAt: date,
})

export function assertSnapshot(value: unknown): asserts value is Snapshot {
  const parsed = snapshotSchema.safeParse(value)
  if (!parsed.success) throw new Error('快照字段无效 ' + parsed.error.issues[0].path.join('.'))
  const identities = new Set<number>()
  const routes = new Set<string>()
  for (const project of parsed.data.projects) {
    if (
      identities.has(project.id) ||
      project.repository !== 'https://github.com/' + OWNER + '/' + project.name ||
      sensitive(project.name)
    )
      throw new Error('仓库身份不匹配')
    identities.add(project.id)
    for (const path of [project.slug, ...project.aliases]) {
      if (routes.has(path)) throw new Error('项目路径重复')
      routes.add(path)
    }
    const documents = [...project.docs, ...(project.readme ? [project.readme] : [])]
    if (
      documents.some(
        (doc) =>
          sensitive(doc.path) ||
          (doc.changeUrl &&
            (!doc.changedAt ||
              !doc.changeUrl.startsWith(project.repository + '/commit/') ||
              !/\/commit\/[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(doc.changeUrl))),
      )
    ) {
      throw new Error('文档证据无效')
    }
    const records = [
      ...project.commits,
      ...project.branches,
      ...project.pulls,
      ...project.tags,
      ...documents,
      ...project.releases,
      ...project.releases.flatMap((release) => release.assets),
      ...project.artifacts,
      ...(project.lastSuccess ? [project.lastSuccess] : []),
      ...(project.latestRun ? [project.latestRun] : []),
    ]
    if (
      records.some((record) => !record.url.startsWith(project.repository + '/')) ||
      project.artifacts.some((item) => !item.runUrl.startsWith(project.repository + '/actions/runs/'))
    ) {
      throw new Error('项目证据地址越界')
    }
    if (
      new Set(project.releases.map((r) => r.id)).size !== project.releases.length ||
      new Set(documents.map((d) => d.key)).size !== documents.length ||
      (project.latestReleaseId !== null &&
        !project.releases.some((r) => r.id === project.latestReleaseId && r.channel === 'stable'))
    ) {
      throw new Error('项目版本或文档标识无效')
    }
  }
}

/** Exclude observation times and incidental repository timestamps. Commits and releases retain evidence times. */
export function fingerprint(snapshot: Snapshot): string {
  return hash({
    schema: snapshot.schema,
    owner: snapshot.owner,
    projects: snapshot.projects.map(
      ({ verifiedAt: _verified, pushedAt: _push, updatedAt: _updated, ...content }) => content,
    ),
  })
}
