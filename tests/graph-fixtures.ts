import type { Document, Project, Release } from '../src/lib/model.ts'

const date = '2025-06-11T10:00:00Z'

export function exampleProject(id: number, name: string, extra: Partial<Project> = {}): Project {
  return {
    id,
    name,
    slug: name.toLowerCase(),
    aliases: [],
    repository: 'https://github.com/example/' + name,
    description: null,
    homepage: null,
    license: null,
    archived: false,
    fork: false,
    template: false,
    createdAt: date,
    updatedAt: date,
    pushedAt: date,
    verifiedAt: date,
    defaultBranch: 'main',
    language: null,
    languages: [],
    platforms: [],
    topics: [],
    metadata: {},
    dependencies: [],
    readme: null,
    docs: [],
    releases: [],
    latestReleaseId: null,
    tags: [],
    commits: [],
    branches: [],
    artifacts: [],
    pulls: [],
    latestRun: null,
    lastSuccess: null,
    stale: [],
    ...extra,
  }
}

export function exampleDocument(markdown: string, path = 'README.md'): Document {
  return {
    key: path.toLowerCase().replace(/\W/g, '-'),
    title: path,
    path,
    markdown,
    sha: 'abc123',
    url: 'https://github.com/example/Writer/blob/main/' + path,
  }
}

export function exampleRelease(tag: string, body = 'Signed installer.'): Release {
  return {
    id: tag.includes('beta') ? 2 : 1,
    tag,
    title: 'Writer ' + tag,
    body,
    version: tag,
    url: 'https://github.com/example/Writer/releases/tag/' + tag,
    channel: tag.includes('beta') ? 'preview' : 'stable',
    publishedAt: date,
    updatedAt: date,
    platforms: [],
    assets: [],
  }
}
