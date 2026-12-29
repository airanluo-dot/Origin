import type { DirectLink, GraphData, GraphGroup, GraphNode } from './graph.ts'

export type Relation = 'dependency' | 'link' | 'shared' | 'similar'
export const relationNames: Record<Relation, string> = {
  dependency: '依赖',
  link: '明确关联',
  shared: '共享依赖',
  similar: '相似',
}
export const groupNames: Record<GraphGroup['kind'], string> = {
  platform: '平台',
  language: '语言',
  purpose: '用途或主题',
  document: '同一公开文档',
  shared: '共享依赖',
}
export interface Evidence {
  kind: Relation
  group?: GraphGroup['kind']
  label: string
  from?: number
  to?: number
  sources: Array<{ id: number; source: string }>
}
export interface Connection {
  node: GraphNode
  reasons: Evidence[]
}
export interface GraphFilters {
  q?: string
  platform?: string
  language?: string
  relation?: string
}
export interface Point {
  x: number
  y: number
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase()
const category = (group: GraphGroup): Relation => (group.kind === 'shared' ? 'shared' : 'similar')

/** Present one pair of source links for facts of the same type backed by the same evidence. */
export function evidenceRows(proofs: Evidence[]) {
  const rows: Evidence[] = []
  const grouped = new Map<string, Evidence>()
  for (const proof of proofs) {
    if (!proof.group) {
      rows.push(proof)
      continue
    }
    const key = JSON.stringify([proof.group, proof.sources])
    const previous = grouped.get(key)
    if (previous) previous.label += '、' + proof.label
    else {
      const entry = { ...proof, label: groupNames[proof.group] + ' · ' + proof.label }
      grouped.set(key, entry)
      rows.push(entry)
    }
  }
  return rows
}

/** Resolve one project's neighbors only on demand. Similarities never become directed links. */
export function selectGraph(data: GraphData, filters: GraphFilters = {}) {
  const { platform, language, relation = '' } = filters
  const query = fold(filters.q || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  const groupFilter = relation.startsWith('group:') ? data.groups[Number(relation.slice(6))] : null
  const docFilter = relation.startsWith('has:') ? relation.slice(4) : ''
  const type = Object.hasOwn(relationNames, relation) ? relation : ''
  const eligible = new Map(
    data.nodes
      .filter(
        (node) =>
          (!platform || node.platforms.includes(platform)) &&
          (!language || node.languages.includes(language)) &&
          (!docFilter || node.documents.includes(docFilter)) &&
          (!groupFilter || groupFilter.members.some((m) => m.id === node.id)),
      )
      .map((node) => [node.id, node]),
  )

  const groups = new Map<number, GraphGroup[]>()
  const links = new Map<number, DirectLink[]>()
  for (const group of data.groups) {
    if ((type && type !== category(group)) || (groupFilter && groupFilter !== group)) continue
    const members = group.members.filter((m) => eligible.has(m.id))
    if (type && members.length < 2) continue
    for (const { id } of members) {
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id)!.push(group)
    }
  }
  for (const direct of data.links) {
    if (!eligible.has(direct.from) || !eligible.has(direct.to)) continue
    if (groupFilter || (type && type !== direct.kind)) continue
    for (const id of [direct.from, direct.to]) {
      if (!links.has(id)) links.set(id, [])
      links.get(id)!.push(direct)
    }
  }
  const nodes = [...eligible.values()].filter((node) => {
    if (type && !groups.has(node.id) && !links.has(node.id)) return false
    if (!query.length) return true
    const text = fold(
      [
        node.name,
        ...(node.aliases ?? []),
        ...(node.labels ?? []),
        node.description,
        ...node.platforms,
        ...node.languages,
        ...node.documents,
        ...(groups.get(node.id)?.map((g) => g.label) ?? []),
      ].join(' '),
    )
    return query.every((term) => text.includes(term))
  })

  function neighbors(id: number): Connection[] {
    const connections = new Map<number, Connection>()
    function add(other: number, reason: Evidence) {
      const node = eligible.get(other)
      if (!node || other === id) return
      const row: Connection = connections.get(other) ?? { node, reasons: [] }
      row.reasons.push(reason)
      connections.set(other, row)
    }
    for (const { kind, from, to, label, source } of links.get(id) ?? []) {
      add(id === from ? to : from, { kind, from, to, label, sources: [{ id: from, source }] })
    }
    for (const group of groups.get(id) ?? []) {
      const origin = group.members.find((m) => m.id === id)!
      for (const member of group.members) {
        add(member.id, {
          kind: category(group),
          group: group.kind,
          label: group.label,
          sources: [origin, member],
        })
      }
    }
    const order = Object.keys(relationNames)
    const rank = (proof: Evidence) => order.indexOf(proof.kind)
    const rows = [...connections.values()]
    for (const row of rows) row.reasons.sort((a, b) => rank(a) - rank(b))
    return rows.sort((a, b) => rank(a.reasons[0]) - rank(b.reasons[0]) || b.reasons.length - a.reasons.length)
  }

  return { nodes, neighbors }
}

/** A stable ring for small collections; an expandable grid avoids piling up growing catalogs. */
export function arrange(nodes: GraphNode[], centerId: number) {
  const positions = new Map<number, Point>()
  const columns = Math.ceil(Math.sqrt(nodes.length * 1.3))
  const rows = Math.ceil(nodes.length / Math.max(1, columns))
  const grid = nodes.length > 10
  const width = grid ? columns * 194 : 900
  const height = grid ? rows * 186 : 600
  if (grid) {
    nodes.forEach(({ id }, i) =>
      positions.set(id, {
        x: ((i % columns) + 0.5) * 194,
        y: (Math.floor(i / columns) + 0.43) * 186,
      }),
    )
  } else if (nodes.length === 1) positions.set(nodes[0].id, { x: 450, y: 286 })
  else {
    const center = nodes.length > 2 ? nodes.find((n) => n.id === centerId) : undefined
    if (center) positions.set(center.id, { x: 450, y: 290 })
    const ring = nodes.filter((node) => node !== center)
    ring.forEach(({ id }, i) => {
      const angle = -Math.PI + (i * Math.PI * 2) / ring.length
      positions.set(id, {
        x: 450 + Math.cos(angle) * (nodes.length === 2 ? 170 : 308),
        y: 290 + Math.sin(angle) * 216,
      })
    })
  }
  return { width, height, positions }
}
