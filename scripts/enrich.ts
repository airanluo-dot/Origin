import { jsonFile, writeJson, sha256 } from './files.ts'
import { projectSchema } from './collect/validation.ts'
import type { Project, Snapshot, Metadata } from '../src/lib/model.ts'
import { absolute, SELF_ID } from '../src/lib/paths.ts'
import { heritage, unique } from '../src/lib/presentation.ts'
import { markdownSections } from '../src/lib/headings.ts'
import { resolveReference } from '../src/lib/markdown.ts'

const gallery: Record<string, [string, string][]> = {
  dropspace: [
    ['文件暂存 · 官网示意', 'previews/dropspace-overview.webp'],
    ['灵动岛 · 官网示意', 'previews/dropspace-island.webp'],
  ],
  bonfire: [['Windows 工作台', 'previews/bonfire-workbench.webp']],
  novaclip: [['下载队列 · 界面测试样例', 'native/novaclip-downloads.png']],
  lifeos: [
    ['世界树', 'native/lifeos-tree-current.webp'],
    ['深色世界树', 'native/lifeos-tree-dark.webp'],
    ['超级时间线', 'native/lifeos-timeline-current.webp'],
    ['回到原件', 'native/lifeos-source-current.webp'],
    ['搜索资料', 'native/lifeos-search.webp'],
  ],
  reviewplan: [
    ['搜索与备注', 'native/reviewplan-workspace-current.webp'],
    ['自由画布', 'native/reviewplan-canvas-current.webp'],
    ['世界树', 'native/reviewplan-tree-current.webp'],
    ['超级时间线', 'native/reviewplan-timeline-current.webp'],
  ],
}

function fromReadme(p: Project) {
  const m = p.metadata
  const r = p.readme
  if (!r) return
  const sections = markdownSections(r.markdown)
  const pick = (match: RegExp) => sections.find((s) => match.test(s.title) && s.body && s.body.length < 1300)
  const requirements = pick(/^(系统要求|运行环境|环境要求|system requirements|prerequisites)$/i)
  const installation = pick(/^(安装(?:方法|方式|指南)?|install(?:ation)?)$/i)
  const scenarios = pick(/^(使用场景|适用场景|use cases?)$/i)
  const feature = pick(/^(主要功能|特性|功能(?:介绍)?|features|what it does)$/i)
  const intro = sections.find(
    (s) => s.body && s.body.length <= 350 && !s.body.match(/^(?:[a-z-]+ [a-z-]+\s*){4,}$/i),
  )
  if (!p.description && !m.summary && intro && intro.body.length < 120) m.summary = intro.body
  if (!m.requirements && requirements) m.requirements = [requirements.body]
  if (!m.installation && installation) m.installation = [installation.body]
  if (!m.scenarios && scenarios) m.scenarios = [scenarios.body]
  if (!m.features && feature)
    m.features = [{ title: feature.title, description: feature.body, source: r.url }]
  const faq = sections.findIndex((s) => /^(?:常见问题|faq|frequently asked questions)$/i.test(s.title))
  if (!m.faq && faq !== -1) {
    const items = []
    for (const s of sections.slice(faq + 1)) {
      if (s.level <= sections[faq].level) break
      if (s.body && s.title && s.body.length < 2000) items.push({ question: s.title, answer: s.body })
    }
    if (items.length) m.faq = items.slice(0, 32)
  }
  for (const match of r.markdown.matchAll(/!\[([^\]\n]{1,100})\]\(([^\s)\n]{1,1000})[^)\n]*\)/g)) {
    const url = resolveReference(match[2], p, r, true)
    if (!url?.startsWith('https://')) continue
    if (!m.logo && /(?:^|\b)(?:logo|app icon)\b|标志|应用图标/i.test(match[1])) m.logo = url
    if (!m.cover && /(?:^|\b)(?:banner|cover|hero)\b|宣传图|封面/i.test(match[1])) m.cover = url
    if (
      /截图|界面预览|screenshots?|\bpreview\b/i.test(match[1]) &&
      (!m.screenshots || (m.screenshots.length < 12 && !m.screenshots.some((shot) => shot.url === url)))
    ) {
      ;(m.screenshots ??= []).push({ title: match[1], url })
    }
  }
}

/** An optional editorial layer from the verified original site. Never creates a project, a release or a download. */
export function enrich(input: Snapshot, extract: (p: Project) => void = fromReadme) {
  const snapshot = structuredClone(input)
  for (const p of snapshot.projects) {
    const m = p.metadata
    const legacy = heritage(p)
    if (legacy) {
      const key = legacy.key
      const ext = key === 'dropspace' || key === 'novaclip' ? '.png' : '.svg'
      m.logo ??= absolute('brand/' + key + ext)
      m.cover ??= absolute('art/' + key + '-1600.avif')
      m.summary ??= legacy.summary
      m.introduction ??= legacy.introduction
      m.source ??= legacy.source
      m.features ??= legacy.features
      if (gallery[key])
        m.screenshots ??= gallery[key].map(([title, path]) => ({ title, url: absolute(path) }))
      if (!m.platforms?.length) {
        p.platforms = unique([...legacy.platforms, ...p.platforms])
        m.platforms = legacy.platforms
      }
    }
    if (p.id === SELF_ID) {
      m.logo ??= absolute('brand/origin-180.png')
      m.summary ??= '个人项目与发布中心'
      p.homepage ??= absolute()
      p.platforms = unique([...p.platforms, 'Web'])
    }
    extract(p)
    if (
      !p.metadata.summary &&
      !p.description &&
      p.readme &&
      p.readme.title !== p.name &&
      !/^readme$/i.test(p.readme.title)
    )
      p.metadata.summary = p.readme.title
  }
  return snapshot
}

type Derived = { value: Metadata; checksum: string }
/** Use immutable README blob IDs. Never retain summaries of an unlisted identity. */
export async function enrichCached(
  input: Snapshot,
  revision: string,
  path = '.origin/collect/descriptions.json',
  refresh = false,
) {
  const cache = refresh ? null : ((await jsonFile(path)) as Record<string, Derived> | null)
  const entries: Record<string, Derived> = {}
  let parsed = 0
  const snapshot = enrich(input, (p) => {
    if (!p.readme) return
    const { sha, url } = p.readme
    const key = sha256(
      JSON.stringify([revision, p.id, p.repository, p.description, p.homepage, sha, url, p.metadata]),
    )
    const previous = cache?.[key]
    if (
      previous?.value &&
      sha256(JSON.stringify(previous.value)) === previous.checksum &&
      projectSchema.shape.metadata.safeParse(previous.value).success
    ) {
      p.metadata = previous.value
    } else {
      fromReadme(p)
      parsed++
    }
    entries[key] = { value: structuredClone(p.metadata), checksum: sha256(JSON.stringify(p.metadata)) }
  })
  await writeJson(path, entries)
  return { snapshot, parsed }
}
