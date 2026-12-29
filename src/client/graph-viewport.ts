import { SELF_ID } from '../lib/paths.ts'
import { arrange, type Connection, type Point, type Relation } from '../lib/graph-view.ts'
import type { GraphNode } from '../lib/graph.ts'

interface Line {
  a: number
  b: number
  kind: Relation
}
type Neighbors = (id: number) => Connection[]
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const xy = (p: Point) => Math.round(p.x) + ' ' + Math.round(p.y)

function edgeAnchor(point: Point, bend: Point) {
  const dx = bend.x - point.x,
    dy = bend.y - point.y
  const radius = Math.max(Math.abs(dx), Math.abs(dy), 1)
  const padding = dy > 0 && Math.abs(dx) < dy ? 87 : 55
  return { x: point.x + (dx * padding) / radius, y: point.y + (dy * padding) / radius }
}

/** Pick a shallow curve that clears intervening icons without simulating a layout in the render loop. */
function route(a: Point, b: Point, positions: Map<number, Point>) {
  const length = Math.max(1, distance(a, b))
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const sign = mid.y < 300 ? -1 : 1
  const normal = { x: ((a.y - b.y) * sign) / length, y: ((b.x - a.x) * sign) / length }
  let bestCost = Infinity
  let bend = mid
  for (const delta of positions.size > 20 ? [24] : [44, -44, 115, -115, 180, -180, 248, -248]) {
    const c = { x: mid.x + normal.x * delta, y: mid.y + normal.y * delta }
    let cost = Math.abs(delta)
    for (const p of positions.values()) {
      if (p === a || p === b) continue
      for (let k = 1; k < 9; k++) {
        const t = k / 9,
          u = 1 - t
        const point = {
          x: u * u * a.x + 2 * t * u * c.x + t * t * b.x,
          y: u * u * a.y + 2 * t * u * c.y + t * t * b.y,
        }
        cost += Math.max(0, 88 - distance(p, point)) * 18
      }
    }
    if (cost < bestCost) {
      bestCost = cost
      bend = c
    }
    if (cost <= Math.abs(delta)) break
  }
  return { start: edgeAnchor(a, bend), bend, end: edgeAnchor(b, bend) }
}

export function createViewport(
  root: Element,
  select: (id: number) => void,
  avatar: (node: GraphNode) => HTMLElement,
) {
  const viewport = root.querySelector<HTMLElement>('.graph-viewport')!
  const world = viewport.querySelector<HTMLElement>('.graph-world')!
  const points = viewport.querySelector<HTMLElement>('.graph-points')!
  const svg = viewport.querySelector<SVGSVGElement>('.graph-lines')!
  const zoomIn = root.querySelector<HTMLButtonElement>('[data-zoom=in]')!
  const zoomOut = root.querySelector<HTMLButtonElement>('[data-zoom=out]')!
  const fitAll = root.querySelector<HTMLButtonElement>('[data-zoom=fit]')!
  const buttons = new Map<number, HTMLButtonElement>()
  const pointers = new Map<number, Point>()
  let layout = arrange([], SELF_ID)
  let nodes: GraphNode[] = []
  let active = 0
  let neighbors: Neighbors = () => []
  let fit = 1,
    zoom = 1,
    cx = 0,
    cy = 0
  let frame = 0
  let drag: { id: number; origin: Point; last: Point; moved: boolean } | undefined
  let pinch = 0
  let suppressClick = false

  function transform() {
    const scale = fit * zoom
    world.style.transform = 'translate(' + cx + 'px,' + cy + 'px) scale(' + scale + ')'
    zoomIn.disabled = zoom >= 4
    zoomOut.disabled = zoom <= 0.5
  }

  function resetView() {
    const w = viewport.clientWidth,
      h = viewport.clientHeight
    if (!w || !h) return
    fit = Math.min(w / layout.width, h / layout.height)
    world.style.setProperty('--graph-label-size', clamp(13 / fit, 18, 34) + 'px')
    zoom = 1
    cx = (w - layout.width * fit) / 2
    cy = (h - layout.height * fit) / 2
    transform()
  }

  function scaleBy(factor: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    const next = clamp(zoom * factor, 0.5, 4)
    cx = x - ((x - cx) * next) / zoom
    cy = y - ((y - cy) * next) / zoom
    zoom = next
    transform()
  }

  function position(id: number) {
    const point = layout.positions.get(id)!
    const btn = buttons.get(id)!
    btn.style.left = point.x + 'px'
    btn.style.top = point.y + 'px'
  }

  function draw() {
    window.cancelAnimationFrame(frame)
    const lines = new Map<string, Line>()
    // Keep large catalogs legible by rendering the selected neighborhood, never an all-pairs mesh.
    for (const node of nodes) {
      if (nodes.length > 20 && node.id !== active) continue
      for (const { node: other, reasons } of neighbors(node.id)) {
        if (!buttons.has(other.id)) continue
        const [a, b] = node.id < other.id ? [node.id, other.id] : [other.id, node.id]
        lines.set(a + '-' + b, { a, b, kind: reasons[0].kind })
      }
    }
    const fragment = document.createDocumentFragment()
    const ns = 'http://www.w3.org/2000/svg'
    for (const { a, b, kind } of lines.values()) {
      const u = layout.positions.get(a)!,
        v = layout.positions.get(b)!
      if (distance(u, v) < 120) continue
      const { start, bend, end } = route(u, v, layout.positions)
      const group = document.createElementNS(ns, 'g')
      group.dataset.kind = kind
      if (a !== active && b !== active) group.classList.add('graph-weak')
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', 'M' + xy(start) + ' Q' + xy(bend) + ' ' + xy(end))
      group.append(path)
      for (const pt of [start, end]) {
        const dot = document.createElementNS(ns, 'circle')
        dot.setAttribute('cx', String(pt.x))
        dot.setAttribute('cy', String(pt.y))
        dot.setAttribute('r', '2.5')
        group.append(dot)
      }
      fragment.append(group)
    }
    svg.replaceChildren(fragment)
  }

  function reveal(id: number) {
    const point = layout.positions.get(id)
    if (!point || !viewport.clientWidth) return
    const scale = fit * zoom
    const x = cx + point.x * scale,
      y = cy + point.y * scale
    const edge = Math.min(90 * scale, Math.min(viewport.clientWidth, viewport.clientHeight) / 2)
    if (x < edge || x > viewport.clientWidth - edge || y < edge || y > viewport.clientHeight - edge) {
      cx += viewport.clientWidth / 2 - x
      cy += viewport.clientHeight / 2 - y
      transform()
    }
  }

  function focus(id: number) {
    active = id
    for (const [key, button] of buttons) button.setAttribute('aria-pressed', String(key === active))
    reveal(id)
    draw()
  }

  function render(next: GraphNode[], connections: Neighbors, id: number) {
    nodes = next
    neighbors = connections
    layout = arrange(nodes, SELF_ID)
    world.style.width = layout.width + 'px'
    world.style.height = layout.height + 'px'
    points.replaceChildren()
    buttons.clear()
    for (const node of nodes) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'graph-node'
      button.dataset.id = String(node.id)
      button.title = node.name
      button.setAttribute('aria-label', '聚焦 ' + node.name)
      const caption = document.createElement('span')
      caption.className = 'graph-label'
      caption.textContent = node.name
      button.append(avatar(node), caption)
      button.addEventListener('click', (event) => {
        if (suppressClick && event.detail) return
        select(node.id)
      })
      button.addEventListener('focus', () => reveal(node.id))
      points.append(button)
      buttons.set(node.id, button)
      position(node.id)
    }
    resetView()
    focus(id)
  }

  function restore() {
    layout = arrange(nodes, SELF_ID)
    for (const { id } of nodes) position(id)
    draw()
    resetView()
  }
  zoomIn.addEventListener('click', () => scaleBy(1.25))
  zoomOut.addEventListener('click', () => scaleBy(0.8))
  fitAll.addEventListener('click', restore)
  new ResizeObserver(resetView).observe(viewport)

  viewport.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    const directions: Record<string, Point> = {
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
    }
    if (event.key === '+' || event.key === '=') scaleBy(1.25)
    else if (event.key === '-') scaleBy(0.8)
    else if (['Escape', 'Home', '0'].includes(event.key)) restore()
    else if (directions[event.key]) {
      const dir = directions[event.key]
      const id = Number((event.target as HTMLElement).dataset.id) || active
      const current = layout.positions.get(id)
      if (!current) return
      let best = Infinity,
        other = 0
      for (const [candidate, point] of layout.positions) {
        const dot = (point.x - current.x) * dir.x + (point.y - current.y) * dir.y
        if (dot < 1) continue
        const cost = distance(point, current) ** 2 / dot
        if (cost < best) {
          best = cost
          other = candidate
        }
      }
      if (other) buttons.get(other)?.focus({ preventScroll: true })
    } else return
    event.preventDefault()
  })

  viewport.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const rect = viewport.getBoundingClientRect()
      scaleBy(Math.exp(-event.deltaY * 0.008), event.clientX - rect.left, event.clientY - rect.top)
    },
    { passive: false },
  )
  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return
    const point = { x: event.clientX, y: event.clientY }
    pointers.set(event.pointerId, point)
    suppressClick = false
    const button = (event.target as Element).closest<HTMLButtonElement>('.graph-node')
    const capture = button ?? viewport
    capture.setPointerCapture(event.pointerId)
    if (pointers.size > 1) {
      const [a, b] = [...pointers.values()]
      pinch = distance(a, b)
      drag = undefined
      suppressClick = true
    } else drag = { id: Number(button?.dataset.id) || 0, origin: point, last: point, moved: false }
  })
  viewport.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId)) return
    const next = { x: event.clientX, y: event.clientY }
    pointers.set(event.pointerId, next)
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      const rect = viewport.getBoundingClientRect()
      const d = distance(a, b)
      if (pinch && d) scaleBy(d / pinch, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top)
      pinch = d
      return
    }
    if (!drag || (!drag.moved && distance(drag.origin, next) < 5)) return
    suppressClick = true
    drag.moved = true
    viewport.dataset.dragging = ''
    const dx = next.x - drag.last.x,
      dy = next.y - drag.last.y
    drag.last = next
    const point = layout.positions.get(drag.id)
    if (point) {
      point.x = clamp(point.x + dx / (fit * zoom), 82, layout.width - 82)
      point.y = clamp(point.y + dy / (fit * zoom), 65, layout.height - 88)
      position(drag.id)
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(draw)
    } else {
      cx = clamp(cx + dx, 55 - layout.width * fit * zoom, viewport.clientWidth - 55)
      cy = clamp(cy + dy, 55 - layout.height * fit * zoom, viewport.clientHeight - 55)
      transform()
    }
  })
  function finish(event: PointerEvent) {
    pointers.delete(event.pointerId)
    drag = undefined
    delete viewport.dataset.dragging
  }
  viewport.addEventListener('pointerup', finish)
  viewport.addEventListener('pointercancel', finish)
  viewport.addEventListener('lostpointercapture', finish)
  return { render, focus, resetView }
}
