import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { extractMarkdown } from '../src/lib/headings.ts'
import { openURL } from '../src/lib/paths.ts'
import { discoveryProject } from '../src/lib/discovery.ts'
import type { Project } from '../src/lib/model.ts'
import type { SearchIndex, SearchRecord } from '../src/lib/search.ts'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const parserVersion = 'origin-markdown-3'
type Extraction = ReturnType<typeof extractMarkdown>

/**
 * Only rendered text, public links and anchors are cached. A changed path, version or project name
 * always gets new URLs even if the document bytes already exist under another name.
 */
async function sectionsFor(markdown: string, file: string): Promise<Extraction> {
  const checksumFor = (parsed: Extraction) => digest(basename(file) + '\n' + JSON.stringify(parsed))
  try {
    const { sections, links, checksum } = JSON.parse(await readFile(file, 'utf8'))
    if (
      Array.isArray(sections) &&
      Array.isArray(links) &&
      links.every((link) => typeof link === 'string') &&
      checksumFor({ sections, links }) === checksum &&
      sections.every(
        (s) =>
          typeof s?.title === 'string' &&
          typeof s.body === 'string' &&
          typeof s.id === 'string' &&
          (!s.id || /^h-\S*$/.test(s.id)),
      )
    )
      return { sections, links }
  } catch {
    /* Missing, old or truncated caches are recoverable. */
  }
  const parsed = extractMarkdown(markdown)
  const checksum = checksumFor(parsed)
  const temp = file + '.' + process.pid + '.tmp'
  await writeFile(temp, JSON.stringify({ checksum, ...parsed }))
  await rename(temp, file)
  return parsed
}

export async function buildSearchIndex(
  projects: Project[],
  cacheDir: string,
  references?: Map<string, string[]>,
): Promise<SearchIndex> {
  await mkdir(cacheDir, { recursive: true })
  references?.clear()
  const cache = new Map<string, Promise<Extraction>>()
  const records: SearchRecord[] = []

  async function document(input: Omit<SearchRecord, 'body'>, markdown: string, extra = '') {
    const file = digest(parserVersion + '\n' + markdown) + '.json'
    if (!cache.has(file)) cache.set(file, sectionsFor(markdown, join(cacheDir, file)))
    const { sections, links } = await cache.get(file)!
    references?.set(markdown, links)
    if (!sections.length || (extra && sections[0].id)) records.push({ ...input, body: extra })
    for (const section of sections) {
      const href = section.id ? input.href.split('#')[0] + '#' + section.id : input.href
      records.push({
        ...input,
        href,
        ...(section.title && section.title !== input.title ? { section: section.title } : {}),
        body: section.id || !extra ? section.body : [section.body, extra].filter(Boolean).join(' '),
      })
    }
  }

  for (const p of projects) {
    const project = p.slug
    const version = p.defaultBranch
    const projectPath = 'projects/' + project + '/'
    const m = p.metadata
    const text = [
      m.introduction,
      p.description,
      ...p.platforms,
      ...p.topics,
      ...p.languages,
      p.license,
      ...(m.categories ?? []),
      ...(m.scenarios ?? []),
      ...(m.requirements ?? []),
      ...(m.installation ?? []),
      ...(m.features ?? []).flatMap((f) => [f.title, f.description]),
      ...(m.faq ?? []).flatMap((f) => [f.question, f.answer]),
    ]
    records.push({
      project,
      version,
      kind: 'project',
      title: p.name,
      source: m.source || p.repository,
      ...(m.summary && m.summary !== p.name ? { section: m.summary } : {}),
      href: projectPath,
      body: [...new Set(text.filter(Boolean))].join('\n'),
      date: p.commits[0]?.date ?? null,
    })
    const docs = p.readme ? [p.readme, ...p.docs] : p.docs
    for (const doc of docs) {
      const isReadme = doc === p.readme
      await document(
        {
          project,
          version,
          kind: isReadme ? 'readme' : 'doc',
          title: doc.title || doc.path,
          href: isReadme ? projectPath + '#readme' : 'docs/' + project + '/' + doc.key + '/',
          source: doc.url,
          date: doc.changedAt || null,
        },
        doc.markdown,
      )
    }
    for (const doc of m.documentation ?? []) {
      if (docs.some((d) => d.url === doc.url) || !openURL(doc.url)?.startsWith('https://')) continue
      records.push({
        project,
        version,
        kind: 'link',
        title: doc.title,
        body: '',
        source: m.source || p.repository,
        href: doc.url,
        date: null,
      })
    }
    for (const release of p.releases) {
      await document(
        {
          project,
          version: release.tag,
          kind: 'release',
          title: release.title || release.tag,
          source: release.url,
          date: release.publishedAt,
          channel: release.channel,
          href: 'releases/' + project + '/' + release.id + '/',
        },
        release.body,
        release.assets
          .filter((a) => a.available)
          .map((a) => a.name)
          .join(' '),
      )
    }
  }
  // Prune removed or unlisted material from the *current* cache, never merge old index entries.
  for (const file of await readdir(cacheDir)) {
    if (/^[a-f\d]{64}\.json$/.test(file) && !cache.has(file)) await rm(join(cacheDir, file), { force: true })
  }
  return {
    schema: 2,
    projects: projects.map((p) => ({ ...discoveryProject(p), defaultBranch: p.defaultBranch })),
    records,
  }
}
