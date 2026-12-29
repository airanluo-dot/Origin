import type { Channel } from './model.ts'
import type { DiscoveryProject } from './discovery.ts'

export type DocumentKind = 'project' | 'readme' | 'doc' | 'release' | 'link'
export interface SearchRecord {
  project: string
  kind: DocumentKind
  title: string
  section?: string
  body: string
  href: string
  source: string
  version: string
  date: string | null
  channel?: Channel
}
export interface SearchIndex {
  schema: 2
  projects: Array<DiscoveryProject & { defaultBranch: string }>
  records: SearchRecord[]
}
export interface SearchInput {
  q?: string
  project?: string
  version?: string
}
export interface SearchResult {
  record: SearchRecord
  score: number
  terms: string[]
  approximate: boolean
}
export const kinds: Record<DocumentKind, string> = {
  project: '项目',
  readme: 'README',
  doc: '文档',
  link: '外部文档',
  release: '发布说明',
}
export const channels: Record<Channel, string> = {
  stable: '正式版',
  preview: '预发行',
  development: '开发构建',
  component: '组件',
  withdrawn: '已撤回',
}

export const fold = (value: string) => value.normalize('NFKC').toLowerCase()

const equivalents = [
  '安装 安裝 install installation installer setup 安装包 安裝包',
  '下载 下載 download downloads',
  '指南 guide 教程 使用说明 使用說明',
  '入门 入門 quickstart getting-started',
  '使用 usage',
  '更新 changelog updates update 更新日志 变更日志 更新日誌',
  '发布 發布 release releases 发行 發行 版本',
  '预发布 预发行 测试版 beta preview prerelease 预览版 預覽版 測試版',
  '正式版 stable 稳定版 穩定版',
  '截图 截圖 screenshot screenshots',
  '设置 設定 配置 settings config configuration',
  '同步 sync',
  '备份 備份 backup',
  '剪贴板 剪切板 剪貼簿 剪貼板 clipboard',
  '历史 歷史 history',
  '快捷键 快捷鍵 快速鍵 shortcut shortcuts hotkey hotkeys',
  '许可 许可证 授權條款 license licence',
  '问题 faq 常见问题 常見問題',
  '故障排查 troubleshooting',
  '隐私 隱私 privacy',
  '安全 security',
  'mac macos osx',
  'windows win',
  'arm64 aarch64',
  'x86_64 amd64 x64',
  '安卓 android',
  '文档 文檔 文稿 docs documentation',
  '卸载 解除安裝 uninstall',
  '构建 建置 build',
].map((group) => group.split(' '))
const synonyms = new Map(equivalents.flatMap((group) => group.map((word) => [word, group] as const)))
const han = /^\p{Script=Han}+$/u

function tokenize(input: string): string[] {
  const words =
    fold(input)
      .replace(/(\p{Script=Han}+)/gu, ' $1 ')
      .match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*(?:\+\+|#)?/gu) ?? []
  const terms = words.flatMap((word) => {
    if (!han.test(word) || synonyms.has(word)) return [word]
    // Split compound Chinese queries only if every segment has a known translation.
    const translated: string[] = []
    let rest = word
    while (rest) {
      let n = Math.min(6, rest.length)
      while (n > 1 && !synonyms.has(rest.slice(0, n))) n--
      if (n === 1) return [word]
      translated.push(rest.slice(0, n))
      rest = rest.slice(n)
    }
    return translated
  })
  return [...new Set(terms)].slice(0, 12)
}

/** One edit including adjacent transposition. Avoid fuzzy version/architecture matches. */
function oneEdit(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length !== b.length)
    return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(b.length > a.length))
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  )
}

function closeWord(needle: string, text: string) {
  if (needle.length > 48) return
  if (han.test(needle) && needle.length >= 3) {
    for (const [run] of text.matchAll(/\p{Script=Han}{3,}/gu)) {
      for (let i = 0; i <= run.length - needle.length; i++) {
        if (run[i] !== needle[0] && run[i + 1] !== needle[1] && run[i] !== needle[1]) continue
        const word = run.slice(i, i + needle.length)
        if (oneEdit(needle, word)) return word
      }
    }
  } else if (/^[a-z]{4,}$/.test(needle)) {
    for (const [word] of text.matchAll(/[a-z]{3,}/g)) if (oneEdit(needle, word)) return word
  }
}

interface Prepared {
  fields: Array<[string, number]>
  all: string
}

function prepare(record: SearchRecord, project: string) {
  const channel = record.channel
  const fields: Array<[string, number]> = [
    [fold(record.section ?? ''), 26],
    [fold(record.title), 22],
    [fold(record.version), 16],
    [fold(project), 14],
    [fold(record.body), 9],
    [fold(kinds[record.kind] + ' ' + (channel ? channels[channel] + ' ' + channel : '')), 6],
  ]
  return { fields, all: fields.map(([text]) => text).join(' ') }
}

function contains(text: string, term: string) {
  if (!/^[a-z]{1,3}$/.test(term)) return text.includes(term)
  // Avoid matches such as "tab" in "stable" or "win" in "Darwin".
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
    if (!/[a-z]/.test(text[i - 1] ?? '') && !/[a-z]/.test(text[i + term.length] ?? '')) return true
  }
  return false
}

function matchTerm(term: string, row: Prepared) {
  const choices = synonyms.get(term) ?? [term]
  let best = 0
  const found: string[] = []
  for (const word of choices) {
    if (!contains(row.all, word)) continue
    found.push(word)
    for (const [text, weight] of row.fields) {
      if (!contains(text, word)) continue
      // Exact language matches precede translation-only hits in otherwise stronger fields.
      best = Math.max(best, weight + Number(word === term) * 27 + Number(text === word) * 8)
    }
  }
  if (best) return { score: best, terms: found, approximate: false }
  const similar = closeWord(term, row.all)
  if (similar) return { score: 3, terms: [similar], approximate: true }
}

/** Normalize once per loaded index; re-query locally without sending keystrokes to a server. */
export function createSearch(index: SearchIndex) {
  const names = new Map(index.projects.map((p) => [p.slug, p.name]))
  const aliases = new Map(index.projects.flatMap((p) => (p.aliases ?? []).map((a) => [a, p.slug] as const)))
  const rows = new Map<SearchRecord, Prepared>()
  return ({ q = '', project = '', version = '' }: SearchInput = {}): SearchResult[] => {
    if (project && !names.has(project)) project = aliases.get(project) || project
    const tokens = tokenize(q.slice(0, 160))
    const result: SearchResult[] = []
    const browse = new Set<string>()
    for (const record of index.records) {
      if (project && record.project !== project) continue
      if (version && record.version !== version) continue
      if (!tokens.length) {
        // Browse one row per source, then expand to section matches when searching.
        const key = record.project + ':' + record.href.split('#')[0] + ':' + record.kind
        if (browse.has(key)) continue
        browse.add(key)
        result.push({ record, score: 0, terms: [], approximate: false })
        continue
      }
      if (!rows.has(record)) rows.set(record, prepare(record, names.get(record.project) ?? record.project))
      const row = rows.get(record)!
      let score = 0
      let approximate = false
      const terms: string[] = []
      for (const term of tokens) {
        const matched = matchTerm(term, row)
        if (!matched) {
          score = 0
          break
        }
        score += matched.score
        approximate ||= matched.approximate
        terms.push(...matched.terms)
      }
      if (!score) continue
      if (tokens.length > 1 && row.all.includes(fold(q.trim()))) score += 10
      result.push({ record, score, terms, approximate })
    }
    const priority: Record<DocumentKind, number> = { readme: 0, doc: 1, link: 2, release: 3, project: 4 }
    return result.sort(
      (a, b) =>
        Number(a.approximate) - Number(b.approximate) ||
        b.score - a.score ||
        priority[a.record.kind] - priority[b.record.kind] ||
        (b.record.date ?? '').localeCompare(a.record.date ?? ''),
    )
  }
}

interface Range {
  start: number
  end: number
}

/** Preserve source offsets even when NFKC expands ligatures or folds combining characters. */
function ranges(text: string, terms: string[]): Range[] {
  if (!terms.length || !text) return []
  const value = fold(text)
  const result: Range[] = []
  let offsets: Range[] | undefined
  if (value.length !== text.length) {
    offsets = []
    for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
      const start = match.index!
      const end = start + match[0].length
      for (let i = fold(match[0]).length; i > 0; i--) offsets.push({ start, end })
    }
  }
  for (const word of new Set(terms.map(fold))) {
    if (!word) continue
    for (let i = value.indexOf(word); i >= 0; i = value.indexOf(word, i + word.length)) {
      result.push({
        start: offsets?.[i]?.start ?? i,
        end: offsets?.[i + word.length - 1]?.end ?? i + word.length,
      })
    }
  }
  return result.sort((a, b) => a.start - b.start || b.end - a.end)
}

export function snippet(body: string, terms: string[], length = 146) {
  // Metadata fields are independent. Do not splice unrelated feature names into a paragraph.
  if (body.includes('\n')) {
    const lines = body.split('\n')
    body = lines.find((line) => terms.some((term) => contains(fold(line), term))) || lines[0]
  }
  if (body.length <= length) return body
  const first = ranges(body, terms)[0]?.start ?? 0
  let start = Math.min(body.length - length, Math.max(first - Math.floor(length / 3), 0))
  let end = Math.min(body.length, start + length)
  if (/[\uDC00-\uDFFF]/.test(body[start])) start--
  if (/[\uDC00-\uDFFF]/.test(body[end])) end++
  return (start ? '…' : '') + body.slice(start, end) + (end < body.length ? '…' : '')
}

/** UI can append the parts as text nodes and <mark> elements without injecting server HTML. */
export function highlightedParts(text: string, terms: string[]) {
  const parts: { text: string; match: boolean }[] = []
  let cursor = 0
  for (const { start, end } of ranges(text, terms)) {
    if (end <= cursor) continue
    if (start > cursor) parts.push({ text: text.slice(cursor, start), match: false })
    parts.push({ text: text.slice(Math.max(cursor, start), end), match: true })
    cursor = end
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false })
  return parts
}
