import { openURL, site } from '../lib/paths.ts'
import {
  channels,
  createSearch,
  highlightedParts,
  kinds,
  snippet,
  type SearchIndex,
  type SearchResult,
} from '../lib/search.ts'

const pageSize = 12
const calendar = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function mark(parent: Element, text: string, terms: string[]) {
  for (const part of highlightedParts(text, terms)) {
    if (!part.match) parent.append(part.text)
    else {
      const el = document.createElement('mark')
      el.textContent = part.text
      parent.append(el)
    }
  }
}

export function initSearch() {
  const root = document.querySelector<HTMLElement>('#doc-search')
  if (!root) return
  const form = root.querySelector('form')!
  const query = form.querySelector('input')!
  const project = form.querySelector<HTMLSelectElement>('[name=project]')!
  const version = form.querySelector<HTMLSelectElement>('[name=version]')!
  const status = root.querySelector<HTMLElement>('[role=status]')!
  const reset = root.querySelector<HTMLButtonElement>('[type=reset]')!
  const retry = root.querySelector<HTMLButtonElement>('[data-retry]')!
  const list = root.querySelector<HTMLOListElement>('#search-results')!
  const template = root.querySelector<HTMLTemplateElement>('#doc-result')!
  const more = root.querySelector<HTMLElement>('.doc-more')!
  const params = new URLSearchParams(location.search)
  query.value = (params.get('q') ?? '').slice(0, query.maxLength)
  let data: SearchIndex
  let find: ReturnType<typeof createSearch> | undefined
  let projects: Map<string, SearchIndex['projects'][number]>
  let results: SearchResult[] = []
  let timer: number | undefined

  function resultItem({ record: row, terms, approximate }: SearchResult) {
    const item = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement
    const identity = projects.get(row.project)
    const name = identity?.name ?? row.project
    const kind = row.channel ? channels[row.channel] : kinds[row.kind]
    mark(item.querySelector('[data-project]')!, name, terms)
    mark(item.querySelector('[data-kind]')!, kind, terms)
    mark(item.querySelector('[data-version]')!, row.version, terms)
    item.querySelector<HTMLElement>('[data-fuzzy]')!.hidden = !approximate
    if (identity?.labels?.length) {
      const flags = item.querySelector<HTMLElement>('[data-labels]')!
      flags.textContent = identity.labels.join(' · ')
      flags.hidden = false
    }
    if (row.date && !Number.isNaN(Date.parse(row.date))) {
      const date = item.querySelector('time')!
      date.dateTime = row.date
      date.textContent = calendar.format(new Date(row.date)).replaceAll('/', '.')
      date.hidden = false
    }
    const title = item.querySelector<HTMLAnchorElement>('.doc-title')!
    const label = row.section ? row.title + ' · ' + row.section : row.title
    mark(title, label, terms)
    title.href = row.kind === 'link' ? openURL(row.href) || site('projects/') : site(row.href)
    if (row.kind === 'link') title.rel = 'noopener noreferrer'
    const description = item.querySelector<HTMLElement>('.doc-snippet')!
    if (row.body) mark(description, snippet(row.body, terms), terms)
    else description.hidden = true
    const source = item.querySelector<HTMLAnchorElement>('.doc-source')!
    const url = openURL(row.source)
    if (url) {
      source.href = url
      source.setAttribute('aria-label', '查看来源 · ' + name + ' · ' + label)
    } else source.hidden = true
    return item
  }

  function addPage(moveFocus = false) {
    const from = list.childElementCount
    const fragment = document.createDocumentFragment()
    for (const result of results.slice(from, from + pageSize)) fragment.append(resultItem(result))
    list.append(fragment)
    more.hidden = list.childElementCount >= results.length
    if (moveFocus) list.children[from]?.querySelector<HTMLAnchorElement>('.doc-title')?.focus()
  }

  function versions(select = '') {
    const labels = new Map<string, Set<string>>()
    const label = (key: string, text: string) => {
      if (!labels.has(key)) labels.set(key, new Set())
      labels.get(key)!.add(text)
    }
    for (const p of data.projects) {
      if (!project.value || p.slug === project.value) label(p.defaultBranch, '默认分支')
    }
    for (const row of data.records) {
      if (project.value && row.project !== project.value) continue
      if (row.kind === 'release') label(row.version, row.channel ? channels[row.channel] : kinds.release)
    }
    version.replaceChildren(new Option('全部版本', ''))
    for (const [tag, statuses] of labels)
      version.add(new Option(tag + ' · ' + [...statuses].join(' / '), tag))
    if (select && ![...version.options].some((o) => o.value === select))
      version.add(new Option(select + ' · 无记录', select))
    version.value = select
  }

  function update(writeURL = true) {
    window.clearTimeout(timer)
    if (!find) return
    const q = query.value.trim()
    const options = { q, project: project.value, version: version.value }
    const url = new URLSearchParams()
    for (const [key, value] of Object.entries(options)) if (value) url.set(key, value)
    reset.hidden = !url.toString()
    if (writeURL && location.search.slice(1) !== url.toString()) {
      try {
        history.replaceState(history.state, '', location.pathname + (reset.hidden ? '' : '?' + url))
      } catch {
        /* Browsers may throttle history writes. Local search must still work. */
      }
    }
    results = find(options)
    list.replaceChildren()
    addPage()
    list.setAttribute('aria-busy', 'false')
    status.textContent = results.length
      ? q
        ? '找到 ' + results.length + ' 条结果'
        : '共 ' + results.length + ' 条记录'
      : '没有匹配的结果。请更换关键词或清除筛选。'
  }

  async function load() {
    retry.hidden = true
    list.setAttribute('aria-busy', 'true')
    status.textContent = '正在读取文档索引…'
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(site('api/v2/search.json'), { signal: controller.signal })
      if (!response.ok) throw new Error()
      data = await response.json()
      if (data.schema !== 2 || !Array.isArray(data.records)) throw new Error()
      find = createSearch(data)
      projects = new Map(data.projects.map((p) => [p.slug, p]))
      project.replaceChildren(new Option('全部项目', ''))
      for (const [slug, info] of projects) project.add(new Option(info.name, slug))
      const requested = params.get('project') ?? ''
      const slug = projects.has(requested)
        ? requested
        : (data.projects.find((p) => p.aliases?.includes(requested))?.slug ?? requested)
      if (slug && !projects.has(slug)) project.add(new Option('项目无记录', slug))
      project.value = slug
      versions(params.get('version') ?? '')
      update(false)
    } catch {
      find = undefined
      list.setAttribute('aria-busy', 'false')
      status.textContent = '文档索引暂时无法加载。请稍后重试。'
      retry.hidden = false
    } finally {
      window.clearTimeout(timeout)
    }
  }

  retry.addEventListener('click', load)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    update()
    list.querySelector<HTMLAnchorElement>('.doc-title')?.focus()
  })
  query.addEventListener('input', (event) => {
    window.clearTimeout(timer)
    if (!(event as InputEvent).isComposing) timer = window.setTimeout(update, 100)
  })
  query.addEventListener('compositionend', () => update())
  project.addEventListener('change', () => {
    versions()
    update()
  })
  version.addEventListener('change', () => update())
  reset.addEventListener('click', () => {
    query.value = ''
    project.value = ''
    versions()
    update()
    query.focus()
  })
  more.querySelector('button')!.addEventListener('click', () => addPage(true))
  void load()
}
