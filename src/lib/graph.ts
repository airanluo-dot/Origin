import type { Project } from './model.ts'
import { BASE, ORIGIN } from './paths.ts'
import { extractMarkdown } from './headings.ts'
import { discoveryProject, type DiscoveryProject } from './discovery.ts'

/** Directed links are deliberately separate from membership in an undirected group. */
export interface GraphNode extends DiscoveryProject {
  repository: string
  description: string
  logo: string | null
  platforms: string[]
  languages: string[]
  documents: string[]
}
export interface DirectLink {
  kind: 'dependency' | 'link'
  from: number
  to: number
  label: string
  source: string
}
export interface GraphGroup {
  kind: 'shared' | 'platform' | 'language' | 'purpose' | 'document'
  label: string
  members: Array<{ id: number; source: string }>
}
export interface GraphData {
  schema: 2
  nodes: GraphNode[]
  links: DirectLink[]
  groups: GraphGroup[]
}

function absolute(href: string) {
  try {
    const url = new URL(href)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url
  } catch {
    // Relative paths and unsupported schemes cannot identify another repository.
  }
}

function repository(url?: URL) {
  if (url?.hostname !== 'github.com') return
  const pair = /^\/([\w.-]+\/[\w.-]+)(?:\/|$)/.exec(url.pathname)
  return pair?.[1]?.toLowerCase().replace(/\.git$/, '')
}

function githubNames(projects: Project[]) {
  const names = new Map<string, number>()
  for (const p of projects) {
    const repo = repository(absolute(p.repository))
    if (repo) names.set(repo, p.id)
    names.set(p.name.toLowerCase(), p.id)
  }
  // A subsequent project with the old name takes precedence over the historical alias.
  for (const p of projects) {
    const owner = repository(absolute(p.repository))?.split('/')[0]
    for (const alias of [p.slug, ...p.aliases]) {
      const key = alias.toLowerCase()
      if (!names.has(key)) names.set(key, p.id)
      if (owner && !names.has(owner + '/' + key)) names.set(owner + '/' + key, p.id)
    }
  }
  return names
}

export function buildGraph(projects: Project[], references?: ReadonlyMap<string, string[]>): GraphData {
  const linksIn = (text: string) => references?.get(text) ?? extractMarkdown(text).links
  const names = githubNames(projects)
  const nodes: GraphNode[] = []
  const links = new Map<string, DirectLink>()
  const groups = new Map<string, GraphGroup>()
  const homepageCounts = new Map<string, number>()
  const sites = projects
    .flatMap((p) => {
      const url = p.homepage && absolute(p.homepage)
      if (!url || p.homepageStatus === 'missing' || url.hostname === 'github.com') return []
      const prefix = url.origin + url.pathname.replace(/\/?$/, '/')
      homepageCounts.set(prefix, (homepageCounts.get(prefix) || 0) + 1)
      return [{ prefix, id: p.id }]
    })
    .sort((a, b) => b.prefix.length - a.prefix.length)

  for (const p of projects) {
    const metadataSource = p.metadata.source || p.repository
    const owner = repository(absolute(p.repository))?.split('/')[0]
    const unlisted = (repo: string) => !names.has(repo) && repo.split('/')[0] === owner
    function group(kind: GraphGroup['kind'], label: string, source: string, identity = label) {
      const key = kind + ':' + (kind === 'document' ? identity.trim() : identity.trim().toLowerCase())
      const entry: GraphGroup = groups.get(key) ?? { kind, label, members: [] }
      if (label.trim() && !entry.members.some((member) => member.id === p.id)) {
        entry.members.push({ id: p.id, source })
        groups.set(key, entry)
      }
    }
    function connect(kind: DirectLink['kind'], target: number | undefined, label: string, source: string) {
      if (!target || target === p.id) return
      const key = [kind, p.id, target, label].join(':')
      if (!links.has(key)) links.set(key, { kind, from: p.id, to: target, label, source })
    }
    function reference(href: string, label: string, source: string, declaredDocument = false) {
      const url = absolute(href)
      if (!url) return
      const repo = repository(url)
      if (repo && unlisted(repo)) return
      const path = url.origin + url.pathname.replace(/\/?$/, '/')
      const site = repo ? undefined : sites.find((item) => path.startsWith(item.prefix))
      const target = repo
        ? names.get(repo)
        : site && homepageCounts.get(site.prefix) === 1
          ? site.id
          : undefined
      connect('link', target, label, source)
      // Only group the same, explicitly linked public document. No "both have README" edges.
      if (!url.search && (declaredDocument || /(?:\/(?:docs?|wiki)\/|\.mdx?$)/i.test(url.pathname))) {
        const document = url.hostname + url.pathname.replace(/\/$/, '')
        group('document', document, source)
      }
    }

    const languages = [...new Set([...(p.language ? [p.language] : []), ...p.languages])]
    const documents: string[] = []
    if (p.readme) documents.push('README')
    if (p.docs.length || p.metadata.documentation?.length) documents.push('文档')
    if (p.releases.some((release) => release.body)) documents.push('发布说明')
    nodes.push({
      ...discoveryProject(p),
      repository: p.repository,
      description: p.metadata.summary || p.description || '',
      logo: p.metadata.logo?.startsWith(ORIGIN + BASE)
        ? p.metadata.logo.slice(ORIGIN.length)
        : p.metadata.logo || null,
      platforms: p.platforms,
      languages,
      documents,
    })
    for (const platform of p.platforms) {
      const release = p.releases.find((r) => r.platforms.includes(platform))
      group(
        'platform',
        platform,
        p.metadata.platforms?.includes(platform)
          ? metadataSource
          : (release?.url ?? p.readme?.url ?? p.repository),
      )
    }
    for (const language of languages) group('language', language, p.repository)
    for (const topic of p.topics) group('purpose', topic, p.repository)
    for (const category of p.metadata.categories ?? []) group('purpose', category, metadataSource)
    for (const scenario of p.metadata.scenarios ?? []) group('purpose', scenario, metadataSource)
    for (const dep of p.dependencies) {
      const repo = dep.repository && repository(absolute(dep.repository))
      if (repo && unlisted(repo)) continue
      const label = dep.system + ' · ' + dep.name
      if (repo) connect('dependency', names.get(repo), label, dep.source)
      // An identically named registry package is never evidence for a directed project dependency.
      group('shared', label, dep.source, dep.system + ':' + (repo ? 'git:' + repo : 'package:' + dep.name))
    }
    for (const href of p.metadata.related ?? []) {
      const direct = names.get(href.toLowerCase())
      if (direct) connect('link', direct, '项目声明', metadataSource)
      else reference(href, '项目声明', metadataSource)
    }
    for (const doc of p.metadata.documentation ?? []) reference(doc.url, '文档入口', metadataSource, true)
    for (const doc of p.readme ? [p.readme, ...p.docs] : p.docs) {
      for (const href of linksIn(doc.markdown)) reference(href, doc.path, doc.url)
    }
    for (const release of p.releases) {
      for (const href of linksIn(release.body)) reference(href, release.tag, release.url)
    }
  }
  return {
    schema: 2,
    nodes,
    links: [...links.values()],
    // Groups preserve O(n) evidence for a property shared by n repositories.
    groups: [...groups.values()].filter(
      (group) => group.members.length > 1 || !['shared', 'document'].includes(group.kind),
    ),
  }
}
