import { BASE, openURL, projectUrl, site } from '../lib/paths.ts'
import type { GraphData, GraphNode } from '../lib/graph.ts'
import { evidenceRows, groupNames, relationNames, selectGraph, type Connection } from '../lib/graph-view.ts'
import { createViewport } from './graph-viewport.ts'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}

function avatar(project: GraphNode) {
  const box = el('span', 'graph-avatar')
  box.setAttribute('aria-hidden', 'true')
  const fallback = () => {
    box.dataset.missing = ''
    // Keep the fallback decorative: the adjacent visible project name supplies the text alternative.
    const template = document.querySelector<HTMLTemplateElement>('#graph-fallback')!
    box.replaceChildren(template.content.cloneNode(true))
  }
  const src = project.logo?.startsWith(BASE) ? project.logo : openURL(project.logo)
  if (src) {
    const img = el('img')
    img.alt = ''
    img.draggable = false
    img.referrerPolicy = 'no-referrer'
    img.addEventListener('error', fallback, { once: true })
    img.src = src
    box.append(img)
  } else fallback()
  return box
}

export function initGraph() {
  const root = document.querySelector<HTMLElement>('#project-graph')
  if (!root) return
  const form = root.querySelector('form')!
  const query = form.querySelector('input')!
  const platform = form.querySelector<HTMLSelectElement>('[name=platform]')!
  const language = form.querySelector<HTMLSelectElement>('[name=language]')!
  const relation = form.querySelector<HTMLSelectElement>('[name=relation]')!
  const modes = form.querySelectorAll<HTMLButtonElement>('[data-view]')
  const board = root.querySelector<HTMLElement>('.graph-board')!
  const map = root.querySelector<HTMLElement>('.graph-visual')!
  const list = root.querySelector<HTMLElement>('.graph-list')!
  const listRows = list.querySelector('ul')!
  const details = root.querySelector<HTMLElement>('.graph-details')!
  const connections = details.querySelector<HTMLElement>('.graph-connections')!
  const note = root.querySelector<HTMLElement>('.graph-note')!
  const retry = note.querySelector<HTMLButtonElement>('[data-retry]')!
  const reset = note.querySelector<HTMLButtonElement>('[data-reset]')!
  const status = root.querySelector<HTMLElement>('[role=status]')!
  const icons = root.querySelector<HTMLTemplateElement>('#graph-icons')!.content.children
  const icon = (index: number) => icons[index].cloneNode(true)
  const compact = window.matchMedia('(max-width: 925px)')
  const params = new URLSearchParams(location.search)
  const viewport = createViewport(root, (id) => select(id, true), avatar)
  const order = root.dataset.order?.split(',').filter(Boolean).map(Number) ?? []
  const sequence = (node: GraphNode) => (order.includes(node.id) ? order.indexOf(node.id) : order.length)
  let view = params.get('view') === 'list' || (!params.has('view') && compact.matches) ? 'list' : 'map'
  let data: GraphData | undefined
  let graph: ReturnType<typeof selectGraph>
  let active = 0
  let timer: number | undefined
  let chosenView = params.has('view')
  const names = new Map<number, string>()

  // A shared link names a group, never its changing position in a generated array.
  function groupName(index: number) {
    const group = data?.groups[index]
    return group ? group.kind + ':' + group.label : ''
  }

  function share() {
    if (!data || !graph) return
    const url = new URL(location.href)
    const state = {
      project: graph.nodes.find((n) => n.id === active)?.slug ?? '',
      q: query.value.trim(),
      language: language.value,
      platform: platform.value,
      relation: relation.value.startsWith('group:')
        ? groupName(Number(relation.value.slice(6)))
        : relation.value,
      view: chosenView ? view : '',
    }
    for (const [key, value] of Object.entries(state)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    if (url.href === location.href) return
    try {
      history.replaceState(history.state, '', url)
    } catch {
      /* Selecting a node must work even when the browser throttles URL changes. */
    }
  }

  function pick(node: GraphNode, summary?: string) {
    const button = el('button', 'graph-pick')
    button.type = 'button'
    button.dataset.id = String(node.id)
    const caption = el('span', '', node.name)
    if (summary) caption.append(' ', el('small', '', summary))
    button.append(el('span', 'sr-only', '聚焦 '), avatar(node), caption)
    button.addEventListener('click', () => select(node.id, true))
    return button
  }

  function relationRow({ node, reasons }: Connection) {
    const row = el('li')
    const disclosure = el('details')
    const first = reasons[0].kind
    const summary = el('summary', '', relationNames[first])
    summary.setAttribute('aria-label', relationNames[first] + ' · 查看与 ' + node.name + ' 的关联依据')
    summary.dataset.kind = first
    summary.append(icon(0))
    const evidence = el('ul', 'graph-evidence')
    for (const { kind, label, from, to, sources } of evidenceRows(reasons)) {
      const direction =
        from && to
          ? names.get(from) + (kind === 'dependency' ? ' 声明依赖 ' : ' 链接到 ') + names.get(to) + ' · '
          : ''
      const item = el('li')
      item.append(el('p', '', direction + label))
      for (const { id, source } of sources) {
        const url = openURL(source)
        if (!url) continue
        const anchor = el('a', 'link', names.get(id) + ' 来源')
        anchor.href = url
        anchor.rel = 'noopener noreferrer'
        item.append(anchor)
      }
      evidence.append(item)
    }
    disclosure.append(summary, evidence)
    row.append(pick(node), disclosure)
    return row
  }

  function inspect(node: GraphNode) {
    const image = details.querySelector('.graph-avatar')!
    image.replaceWith(avatar(node))
    details.querySelector('h2')!.textContent = node.name
    details.querySelector('.graph-focal p')!.textContent = node.description || '暂无介绍'
    const flags = details.querySelector<HTMLElement>('[data-labels]')!
    flags.hidden = !node.labels?.length
    flags.textContent = node.labels?.join(' · ') ?? ''
    const targets = details.querySelector('.graph-platforms')!
    targets.replaceChildren()
    for (const name of node.platforms) {
      const span = el('span')
      span.append(icon(/android|iOS|手机/i.test(name) ? 2 : /web|网页/i.test(name) ? 3 : 1), name)
      targets.append(span)
    }
    if (!node.platforms.length) targets.append('暂无平台信息')
    details.querySelector<HTMLAnchorElement>('[data-project]')!.href = projectUrl(node)
    const linked = graph.neighbors(node.id)
    connections.querySelector('p')!.hidden = linked.length > 0
    connections.querySelector('ul')!.replaceChildren(...linked.map(relationRow))
    details.hidden = false
    details.scrollTop = 0
    status.textContent =
      '显示 ' + graph.nodes.length + ' 个项目。已聚焦 ' + node.name + '，' + linked.length + ' 个相关项目。'
  }

  function select(id: number, move = false) {
    active = id
    const node = graph.nodes.find((n) => n.id === id)
    if (!node && query.value) {
      // A related project may fall outside the current text query.
      query.value = ''
      update()
    } else if (node) {
      viewport.focus(id)
      for (const button of listRows.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(Number(button.dataset.id) === id))
      }
      inspect(node)
    }
    if (!move || details.hidden) return
    share()
    if (compact.matches || !document.activeElement || document.activeElement === document.body) {
      details.querySelector('h2')!.focus({ preventScroll: true })
      if (compact.matches) details.scrollIntoView({ block: 'start' })
    }
  }

  function show(next: string) {
    view = next
    list.hidden = view !== 'list'
    map.hidden = view !== 'map'
    for (const control of modes) control.setAttribute('aria-pressed', String(control.dataset.view === view))
    if (!graph) return
    if (view === 'map') viewport.render(graph.nodes, graph.neighbors, active)
    else {
      listRows.replaceChildren()
      for (const node of graph.nodes) {
        const row = el('li')
        const caption = [node.platforms.join(' · ') || '暂无平台信息', ...(node.labels ?? [])].join(' · ')
        const button = pick(node, caption)
        button.setAttribute('aria-pressed', String(node.id === active))
        const visit = el('a', 'link', '查看项目')
        visit.href = projectUrl(node)
        visit.setAttribute('aria-label', '查看项目 ' + node.name)
        visit.append(icon(0))
        row.append(button, visit)
        listRows.append(row)
      }
    }
  }

  function update(initial = false) {
    window.clearTimeout(timer)
    if (!data) return
    graph = selectGraph(data, {
      q: query.value,
      relation: relation.value,
      language: language.value,
      platform: platform.value,
    })
    board.hidden = !graph.nodes.length
    note.hidden = !board.hidden
    if (board.hidden) {
      reset.hidden = !data.nodes.length
      status.textContent = note.querySelector('p')!.textContent = data.nodes.length
        ? '没有匹配的项目或关系。'
        : '暂无公开项目。'
      if (!initial) share()
      return
    }
    const selected = graph.nodes.find((n) => n.id === active) || graph.nodes[0]
    active = selected.id
    show(view)
    inspect(selected)
    if (!initial) share()
  }

  function options(data: GraphData) {
    const populate = (select: HTMLSelectElement, values: string[]) => {
      for (const value of [...new Set(values)].sort()) select.add(new Option(value, value))
    }
    populate(
      platform,
      data.nodes.flatMap((node) => node.platforms),
    )
    populate(
      language,
      data.nodes.flatMap((node) => node.languages),
    )
    for (const kind of ['purpose', 'shared', 'document'] as const) {
      const group = el('optgroup')
      group.label = groupNames[kind]
      data.groups.forEach((g, index) => {
        if (g.kind === kind) group.append(new Option(g.label, 'group:' + index))
      })
      if (group.childElementCount) relation.append(group)
    }
    const documents = el('optgroup')
    documents.label = '公开资料'
    for (const doc of new Set(data.nodes.flatMap((node) => node.documents))) {
      documents.append(new Option('含' + doc, 'has:' + doc))
    }
    if (documents.childElementCount) relation.append(documents)
    for (const input of [relation, platform, language]) {
      const value = params.get(input.name)
      if (!value) continue
      const index = input === relation ? data.groups.findIndex((_, i) => groupName(i) === value) : -1
      const option = index < 0 ? value : 'group:' + index
      if ([...input.options].some((o) => o.value === option)) input.value = option
    }
  }

  async function load() {
    board.setAttribute('aria-busy', 'true')
    retry.hidden = note.hidden = true
    status.textContent = '正在读取项目图谱…'
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(site('api/v2/graph.json'), { signal: controller.signal })
      if (!response.ok) throw new Error()
      const result: GraphData = await response.json()
      if (result.schema !== 2 || !Array.isArray(result.nodes)) throw new Error()
      data = result
      data.nodes.sort((a, b) => sequence(a) - sequence(b))
      for (const node of data.nodes) names.set(node.id, node.name)
      const project = params.get('project') || ''
      active =
        data.nodes.find((node) => node.slug === project)?.id ??
        data.nodes.find((node) => node.aliases?.includes(project))?.id ??
        0
      options(data)
      update(true)
    } catch {
      data = undefined
      board.hidden = reset.hidden = true
      status.textContent = note.querySelector('p')!.textContent = '项目图谱暂时无法加载。请稍后重试。'
      retry.hidden = note.hidden = false
    } finally {
      board.setAttribute('aria-busy', 'false')
      window.clearTimeout(timeout)
    }
  }

  query.value = (params.get('q') || '').slice(0, query.maxLength)
  query.addEventListener('input', (event) => {
    window.clearTimeout(timer)
    if (!(event as InputEvent).isComposing) timer = window.setTimeout(update, 100)
  })
  query.addEventListener('compositionend', () => update())
  for (const select of [platform, language, relation]) select.addEventListener('change', () => update())
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    update()
  })
  retry.addEventListener('click', load)
  reset.addEventListener('click', () => {
    form.reset()
    update()
    query.focus()
  })
  for (const control of modes)
    control.addEventListener('click', () => {
      chosenView = true
      show(control.dataset.view!)
      share()
    })
  compact.addEventListener('change', () => {
    if (!chosenView) show(compact.matches ? 'list' : 'map')
  })
  show(view)
  void load()
}
