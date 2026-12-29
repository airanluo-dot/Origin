import { z } from 'zod'
import type { Dependency, Document, Project } from '../../src/lib/model.ts'
import { SELF_ID } from '../../src/lib/paths.ts'
import { GitHub, HOUR, hash, OWNER } from './client.ts'
import { hasSecret, plain } from './privacy.ts'
import { encodePath, readMetadata, safePath } from './metadata.ts'
import { parseManifest } from './manifests.ts'

const MARKDOWN = /\.(?:md|mdx|markdown|mdown)$/i
const README =
  /^readme(?:(?:[._-](?:[a-z]{2}(?:[-_][a-z]{2,8})?|english|chinese))?\.(?:md|mdx|markdown|mdown|txt|rst|adoc|asciidoc|org|rdoc))?$/i
const ROOT_DOC =
  /^(?:faq|install(?:ation)?|change[-_]?log|usage|guide|manual|support|release[-_]?notes|contributing|quick[-_]?start|getting[-_]?started)(?:[._-][a-z]{2}(?:[-_][a-z]{2})?)?\.(?:md|markdown|mdx)$/i
const MANIFEST =
  /^(?:package\.json|package\.swift|cargo\.toml|[a-z0-9_.-]+\.csproj|pyproject\.toml|requirements\.txt)$/i
const PLATFORM = /^(?:macos|windows|linux|android|ios|web|desktop|website|app|native)$/i
const GUIDE_DIR =
  /^(?:api|docs?|guides?|manuals?|tutorials?|reference|getting[-_]started|quick[-_]start|releases?|notes|users?|architecture|development|engineering|protocol|security|features|setup|faq|installation|how[-_]to|usage|troubleshooting|config(?:uration)?|design|concepts|intro|[a-z]{2}(?:[-_][a-z]{2,6})?)$/i
const MEDIA_DIR = /^(?:public|assets|images|brand|branding|icons?)$/i
const MEDIA = /^(?:app[-_]?icon|logo|icon|hero|banner|cover)\.(?:png|jpg|jpeg|webp|avif|svg)$/i
const INTERNAL =
  /(?:^|[_. /-])(?:audit|internal|logs?|transcript|prompts?|fixtures?|samples?|credentials?|personal|worklog|plans?|test-plan|drafts?|runner|token)(?:[_. /-]|$)/i
const IMMUTABLE_TTL = 7 * 24 * HOUR
const MAX_DOC_BYTES = 384 * 1024
const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const MAX_DOCUMENTS = 160
const MAX_TREES = 60

const itemSchema = z.object({
  path: z.string(),
  type: z.string(),
  mode: z.string(),
  sha: z.string().regex(/^[0-9a-f]{40,64}$/i),
  size: z.number().int().nonnegative().optional(),
})
type Item = z.infer<typeof itemSchema>
type DocsResult = Pick<Project, 'metadata' | 'readme' | 'docs' | 'dependencies'>
const treeSchema = z.object({ truncated: z.literal(false), tree: z.array(itemSchema) })
const changes = z.array(
  z.object({
    sha: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i),
    commit: z.object({ committer: z.object({ date: z.iso.datetime({ offset: true }) }) }),
  }),
)

function isDocs(dir: string) {
  return /^(?:(?:macos|windows|linux|android|ios|web|desktop|website|app|native)\/)?docs?(?:\/|$)/i.test(dir)
}

export function isDocumentPath(path: string): boolean {
  if (!safePath(path) || INTERNAL.test(path)) return false
  const parts = path.split('/')
  const name = parts.pop()!
  const dir = parts.join('/')
  if (isDocs(dir)) return MARKDOWN.test(name) && parts.every((s) => GUIDE_DIR.test(s) || PLATFORM.test(s))
  if (dir === '.github' || PLATFORM.test(dir)) return README.test(name)
  return !dir && (README.test(name) || ROOT_DOC.test(name))
}

function allowedFolder(parent: string, name: string): boolean {
  if (!parent)
    return /^(?:\.github|docs?|src)$/.test(name.toLowerCase()) || PLATFORM.test(name) || MEDIA_DIR.test(name)
  if (isDocs(parent)) return parent.split('/').length < 4 && GUIDE_DIR.test(name)
  if (PLATFORM.test(parent)) return /^docs?$/i.test(name)
  if (MEDIA_DIR.test(parent)) return MEDIA_DIR.test(name)
  if (parent === 'src')
    return (
      /^[a-z0-9][\w.-]{0,80}$/i.test(name) &&
      !/^(?:data|test|tests|resources?|pages|node_modules)$/i.test(name)
    )
  return false
}

function allowedFile(path: string, parent: string, name: string): boolean {
  if (isDocumentPath(path)) return true
  if ((!parent || parent === '.github') && name === 'origin.json') return true
  if ((!parent || PLATFORM.test(parent) || /^src(?:\/[^/]+)?$/.test(parent)) && MANIFEST.test(name))
    return true
  return (!parent || parent.split('/').every((p) => MEDIA_DIR.test(p))) && MEDIA.test(name)
}

function selectTree(raw: unknown, parent: string, explicit: string[], self: boolean): Item[] {
  const entries: Item[] = []
  for (const item of treeSchema.parse(raw).tree) {
    if (item.path.includes('/')) continue
    const path = parent ? parent + '/' + item.path : item.path
    if (self && !(!parent && (README.test(path) || MANIFEST.test(path) || path === 'origin.json'))) continue
    if (!safePath(path) || INTERNAL.test(path)) continue
    if (
      item.type === 'tree' &&
      item.mode === '040000' &&
      (allowedFolder(parent, item.path) || explicit.some((p) => p.startsWith(path + '/')))
    ) {
      entries.push({ ...item, path })
    }
    if (
      item.type === 'blob' &&
      /^100(?:644|755)$/.test(item.mode) &&
      typeof item.size === 'number' &&
      (allowedFile(path, parent, item.path) || explicit.includes(path))
    ) {
      entries.push({ ...item, path })
    }
  }
  return entries
}

function decodeBlob(value: unknown, file: Item): string {
  const blob = z
    .object({ sha: z.literal(file.sha), content: z.string(), encoding: z.literal('base64') })
    .parse(value)
  const raw = Buffer.from(blob.content, 'base64')
  if (raw.length !== file.size || raw.includes(0)) throw new Error('文档大小或编码无效')
  const content = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  if (hasSecret(content)) throw new Error('文档含敏感字段')
  return content
}

function titleFor(path: string, markdown: string) {
  const title = markdown
    .match(/^#\s+([^\n]+)/m)?.[1]
    ?.replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]*>|[*_`]/g, '')
  return plain(title ?? '', 180) || path.split('/').pop()!.replace(MARKDOWN, '')
}

function documentKey(path: string) {
  const base = path
    .replace(MARKDOWN, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return (base || 'doc').slice(0, 80) + '-' + hash(path).slice(0, 10)
}

/**
 * Walk only known public documentation/manifest directories. Do not clone, execute code,
 * follow repository symlinks, recurse generated Origin pages, or download an arbitrary README URL.
 */
export async function collectDocs(
  api: GitHub,
  project: Project,
  head: string,
  previous: Project | undefined,
  warn: (group: string) => void,
): Promise<DocsResult> {
  const { id, repository, name } = project
  const prefix = '/repos/' + OWNER + '/' + name + '/'
  const self = id === SELF_ID || name.toLowerCase() === 'origin'
  const explicit: string[] = []
  const result: DocsResult = { docs: [], dependencies: [], readme: null, metadata: {} }
  const base = { id, ttl: IMMUTABLE_TTL }
  const previousDocs = new Map<string, Document>()
  for (const doc of previous?.docs ?? []) previousDocs.set(doc.path, doc)
  if (previous?.readme) previousDocs.set(previous.readme.path, previous.readme)
  const files: Item[] = []
  const folders: Item[] = []
  const staleDirs: string[] = []
  const loadTree = async (revision: string, path: string) => {
    const items = await api.get(
      prefix + 'git/trees/' + revision,
      (raw) => selectTree(raw, path, explicit, self),
      {
        ...base,
        variant: hash([path, explicit]),
      },
    )
    for (const item of items) (item.type === 'tree' ? folders : files).push(item)
  }
  await loadTree(head, '')
  const github = folders.findIndex((f) => f.path === '.github')
  if (github >= 0) {
    const dir = folders.splice(github, 1)[0]
    try {
      await loadTree(dir.sha, dir.path)
    } catch {
      staleDirs.push(dir.path)
      warn('项目元数据')
    }
  }
  const metadataFile =
    files.find((f) => f.path === 'origin.json') ?? files.find((f) => f.path === '.github/origin.json')
  if (metadataFile && metadataFile.size! <= 64 * 1024) {
    try {
      const path = metadataFile.path
      result.metadata = await api.get(
        prefix + 'git/blobs/' + metadataFile.sha,
        (raw) => readMetadata(decodeBlob(raw, metadataFile), repository, head, path),
        { ...base, variant: path + head },
      )
      if (!self) {
        for (const { url } of result.metadata.documentation ?? []) {
          const root = repository + '/blob/' + head + '/'
          if (!url.startsWith(root)) continue
          const path = decodeURIComponent(url.slice(root.length).split('#')[0])
          if (
            /^docs?\//i.test(path) &&
            MARKDOWN.test(path) &&
            safePath(path) &&
            !INTERNAL.test(path) &&
            path.split('/').length <= 5
          )
            explicit.push(path)
        }
      }
    } catch {
      warn('项目元数据')
      result.metadata = previous?.metadata ?? {}
    }
  } else if (metadataFile) warn('项目元数据')
  folders.sort((a, b) => Number(isDocs(b.path)) - Number(isDocs(a.path)))
  for (let i = 0; i < folders.length && i < MAX_TREES; i++) {
    const dir = folders[i]
    try {
      await loadTree(dir.sha, dir.path)
    } catch {
      staleDirs.push(dir.path)
      warn('文档目录')
    }
  }
  if (folders.length > MAX_TREES) warn('目录数量超出限制')
  const media = files.filter((f) => MEDIA.test(f.path.split('/').pop()!) && f.size! < 6 * 1024 * 1024)
  const rawBase =
    repository.replace('https://github.com/', 'https://raw.githubusercontent.com/') + '/' + head + '/'
  const logo = media.find((f) => /^(?:app[-_]?icon|logo|icon)\./i.test(f.path.split('/').pop()!))
  const cover = media.find((f) => /^(?:hero|banner|cover)\./i.test(f.path.split('/').pop()!))
  if (!result.metadata.logo && logo) result.metadata.logo = rawBase + encodePath(logo.path)
  if (!result.metadata.cover && cover) result.metadata.cover = rawBase + encodePath(cover.path)

  const readmeCandidates = [
    'README.md',
    'README',
    'README.markdown',
    'README.txt',
    '.github/README.md',
    'docs/README.md',
  ]
  const main =
    readmeCandidates.map((r) => files.find((f) => f.path.toLowerCase() === r.toLowerCase())).find(Boolean) ??
    files.find((f) => README.test(f.path))
  const docs = files.filter((f) => isDocumentPath(f.path) || explicit.includes(f.path))
  const priority = (f: Item) => (f === main ? 0 : explicit.includes(f.path) ? 1 : 2)
  docs.sort((a, b) => priority(a) - priority(b) || a.path.localeCompare(b.path, 'en'))
  let bytes = 0
  if (docs.length > MAX_DOCUMENTS) warn('文档数量超出限制')
  for (const file of docs.slice(0, MAX_DOCUMENTS)) {
    const { path, sha } = file
    if (file.size! > MAX_DOC_BYTES || bytes + file.size! > MAX_TOTAL_BYTES) {
      warn('文档体积超出限制')
      continue
    }
    bytes += file.size!
    const old = previousDocs.get(path)
    let doc: Document
    try {
      const unchanged = !api.shouldRefresh && old?.sha === sha
      const markdown = unchanged
        ? old.markdown
        : await api.get(prefix + 'git/blobs/' + sha, (raw) => decodeBlob(raw, file), {
            ...base,
            variant: 'markdown',
          })
      if (!markdown.trim()) continue
      const key = file === main ? 'readme' : documentKey(path)
      doc = {
        key,
        title: titleFor(path, markdown),
        path,
        sha,
        markdown,
        url: repository + '/blob/' + head + '/' + encodePath(path),
      }
      if (unchanged && old.changedAt && old.changeUrl) {
        doc.changedAt = old.changedAt
        doc.changeUrl = old.changeUrl
      } else {
        try {
          const change = await api.get(
            prefix + 'commits?sha=' + head + '&path=' + encodeURIComponent(path) + '&per_page=1',
            (raw) => changes.parse(raw)[0] ?? null,
            base,
          )
          if (change) {
            doc.changedAt = change.commit.committer.date
            doc.changeUrl = repository + '/commit/' + change.sha
          } else warn('文档变更时间')
        } catch {
          warn('文档变更时间')
        }
      }
    } catch {
      warn(file === main ? '项目说明' : '文档')
      if (!old) continue
      doc = old
    }
    if (file === main) result.readme = doc
    else result.docs.push(doc)
  }
  if (staleDirs.length) {
    for (const doc of previousDocs.values()) {
      if (!staleDirs.some((dir) => doc.path.startsWith(dir + '/'))) continue
      if (doc.key === 'readme') result.readme ??= doc
      else result.docs.push(doc)
    }
  }

  const manifests = files.filter((f) => MANIFEST.test(f.path.split('/').pop()!) && f.size! < 512 * 1024)
  for (const file of manifests.slice(0, 30)) {
    const source = repository + '/blob/' + head + '/' + encodePath(file.path)
    try {
      const declarations: Dependency[] = await api.get(
        prefix + 'git/blobs/' + file.sha,
        (raw) => parseManifest(file.path, decodeBlob(raw, file), source),
        { ...base, variant: 'manifest:' + file.path },
      )
      result.dependencies.push(...declarations.map((dep) => ({ ...dep, source })))
    } catch {
      warn('依赖清单')
      result.dependencies.push(
        ...(previous?.dependencies ?? []).filter((d) => d.source.endsWith('/' + encodePath(file.path))),
      )
    }
  }
  return result
}
