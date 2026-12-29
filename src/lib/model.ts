/** Canonical, JSON-only exchange types. No raw GitHub user or credential objects. */
export type Channel = 'stable' | 'preview' | 'development' | 'component' | 'withdrawn'
export type AssetKind =
  'installer' | 'portable' | 'archive' | 'source' | 'checksum' | 'document' | 'metadata' | 'other'
export type LinkStatus = 'ok' | 'missing' | 'unknown' | 'moved'

export interface Asset {
  id: number
  name: string
  url: string
  size: number
  digest: string | null
  updatedAt: string
  platform: string | null
  arch: string | null
  kind: AssetKind
  available: boolean
  linkStatus?: LinkStatus
}
export interface Release {
  id: number
  tag: string
  title: string
  url: string
  publishedAt: string
  updatedAt: string
  body: string
  channel: Channel
  version: string | null
  platforms: string[]
  assets: Asset[]
  withdrawal?: string
}
export interface Tag {
  name: string
  sha: string
  url: string
}
export interface Artifact {
  id: number
  name: string
  size: number
  expiresAt: string
  createdAt: string
  url: string
  runUrl: string
  requiresLogin: true
}
export interface Dependency {
  name: string
  system: string
  source: string
  repository?: string
}
export interface Document {
  key: string
  title: string
  path: string
  sha: string
  markdown: string
  url: string
  changedAt?: string
  changeUrl?: string
}
export interface Feature {
  title: string
  description: string
  source?: string
}
export interface Link {
  title: string
  url: string
}
export interface Metadata {
  summary?: string
  introduction?: string
  platforms?: string[]
  categories?: string[]
  features?: Feature[]
  scenarios?: string[]
  requirements?: string[]
  installation?: string[]
  faq?: { question: string; answer: string }[]
  documentation?: Link[]
  related?: string[]
  logo?: string
  cover?: string
  screenshots?: Link[]
  source?: string
}
export interface Commit {
  sha: string
  title: string
  date: string
  url: string
  branch: string
}
export interface PullRequest {
  number: number
  title: string
  url: string
  draft: boolean
  branch: string
  updatedAt: string
}
export interface Workflow {
  id: number
  name: string
  url: string
  branch: string
  conclusion: string | null
  date: string
  sha: string
}
export interface Project {
  id: number
  slug: string
  aliases: string[]
  name: string
  repository: string
  description: string | null
  homepage: string | null
  homepageStatus?: LinkStatus
  defaultBranch: string
  createdAt: string
  updatedAt: string
  pushedAt: string | null
  archived: boolean
  fork: boolean
  template: boolean
  license: string | null
  language: string | null
  languages: string[]
  platforms: string[]
  topics: string[]
  metadata: Metadata
  dependencies: Dependency[]
  readme: Document | null
  docs: Document[]
  releases: Release[]
  latestReleaseId: number | null
  tags: Tag[]
  artifacts: Artifact[]
  commits: Commit[]
  branches: Commit[]
  pulls: PullRequest[]
  latestRun: Workflow | null
  lastSuccess: Workflow | null
  stale: string[]
  verifiedAt: string
}
export interface Snapshot {
  schema: 2
  owner: string
  projects: Project[]
  updatedAt: string
}
export interface SyncReport {
  checkedAt: string
  status: 'success' | 'partial' | 'failed'
  warnings: string[]
  requests: number
  cached: number
  remaining?: number
  lastSuccess?: string
  hidden?: number
}
export interface Collection {
  snapshot: Snapshot
  report: SyncReport
  changed: boolean
  fingerprint: string
}
