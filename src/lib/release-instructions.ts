import MarkdownIt from 'markdown-it'
import type { Release } from './model.ts'
import { inferPlatform } from './release-classification.ts'

const md = new MarkdownIt({ html: true, linkify: false })
type Notes = { requirements: string[]; installation: string[]; warnings: string[] }
type Field = keyof Notes
type Token = ReturnType<typeof md.parse>[number]

function visibleText(token: Token) {
  const parts = token.children ?? []
  const source = parts.findIndex(
    (t, i) =>
      t.type === 'link_open' &&
      /[。！？.!?]\s*$/u.test(parts[i - 1]?.content ?? '') &&
      !parts.slice(i + 1, -1).some((part) => part.type === 'link_close'),
  )
  const body = source > 0 && parts.at(-1)?.type === 'link_close' ? parts.slice(0, source) : parts
  return body
    .map((t) => {
      if (t.type === 'text' || t.type === 'code_inline') return t.content
      return t.type === 'softbreak' || t.type === 'hardbreak' ? ' ' : ''
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

function category(text: string): Field | undefined {
  if (
    /^(?:(?:minimum |system |hardware |software )?requirements?|prerequisites?|supported platforms?|系统要求|硬件要求|环境要求|支持平台|最低要求|运行环境)[:：]?$/i.test(
      text,
    )
  )
    return 'requirements'
  if (
    /^(?:installation(?: and updates?)?|how to install|install|setup|安装(?:方式|说明|步骤|与升级|与更新|指南|教程)?|下载安装|下载与安装)[:：]?$/i.test(
      text,
    )
  )
    return 'installation'
  if (
    /^(?:known (?:issues?|limitations?)|warnings?|please note|caveats?|important|注意事项|已知(?:问题|限制)|重要提示|风险提示|警告)[:：]?$/i.test(
      text,
    )
  )
    return 'warnings'
}

const platform =
  /^(?:Windows(?:\s*(?:10|11))?|macOS(?:\s*\d+(?:\.\d+)*)?|Android(?:\s*\d+)?|Linux|iOS(?:\s*\d+)?)(?:[\s·-]*(?:x64|x86_64|arm64|amd64|Apple Silicon))?/i
const requirement =
  /^(?:系统要求|最低要求|运行环境|适用于|最低支持|requires?\s|system requirements?\b|(?:this )?(?:build|release|version|application|app) requires?\b)|(?:macOS|Windows|Android|iOS|Linux)[^。！？]{0,60}(?:或更高|或更新|及以上|or (?:later|newer|higher))/i
const install =
  /(?:首次安装|请(?:先)?(?:下载|安装|解压|打开|运行)|用户可运行|解压.*(?:启动|打开|运行)|下载.*(?:升级|拖到|安装)|^(?:copy|drag|open|install|extract|mount|unzip|double[- ]click|run the|choose the|portable users can)\s)/i
const warning =
  /(?:已知问题|警告[:：]|注意[:：]|请勿(?:安装|下载|使用)|仍未通过|未通过验收|没有完成线上下载|未(?:经|获|签名|通过 Apple)|尚未(?:签名|公证)|无法(?:安装|启动)|\b(?:unsigned|not notarized|known issue|do not install|permanently deletes?|no developer id signature|back up|data loss)\b)/i

/**
 * Short, verbatim evidence from this release only. Never inherit requirements
 * from a different tag or platform. Omit code blocks, HTML and link targets;
 * the original release page is the authoritative full instruction set.
 */
export function releaseInstructions(
  release: Pick<Release, 'body' | 'channel' | 'withdrawal'>,
  target?: string | null,
): Notes {
  const result: Notes = { requirements: [], installation: [], warnings: [] }
  const selectedPlatform = target && inferPlatform(target)
  if (release.channel === 'withdrawn' || release.withdrawal) {
    if (release.withdrawal) result.warnings.push(release.withdrawal)
    return result
  }
  function add(field: Field, value: string) {
    const s = value.trim()
    const scope = selectedPlatform && inferPlatform(s)
    if (field !== 'warnings' && scope && scope !== selectedPlatform) return
    // Never truncate a sentence mid-instruction.
    if (s && s.length <= 440 && result[field].length < 5 && !result[field].includes(s)) result[field].push(s)
  }
  let section: Field | undefined
  const tokens = md.parse(release.body, {})
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type !== 'inline') continue
    const text = visibleText(t)
    if (tokens[i - 1]?.type === 'heading_open') {
      section = category(text)
      continue
    }
    if (!text || !t.children?.some((c) => c.type === 'text' && c.content.trim())) continue
    const parts = t.children.filter((c) => c.type !== 'text' || c.content.trim())
    if (parts[0]?.type === 'strong_open' && parts.at(-1)?.type === 'strong_close' && text.length <= 50) {
      section = category(text)
      if (section) continue
    }
    const system = text.match(platform)?.[0]
    if (tokens[i - 1]?.type === 'td_open') {
      if (system && system === text) add('requirements', system)
      continue
    }
    if (
      system &&
      system.length < text.length &&
      /^(?:\s+用户可运行|\s+(?:installer|downloads? are|portable ZIP))/i.test(text.slice(system.length))
    ) {
      add('requirements', system)
    }
    if (/^\[!(?:warning|caution|important)]/i.test(text)) {
      add('warnings', text.replace(/^\[![a-z]+\]\s*/i, ''))
      continue
    }
    if (
      (section === 'warnings' && !install.test(text) && !requirement.test(text)) ||
      /^(?:not notarized|unsigned|no developer id signature)\b/i.test(text)
    ) {
      add('warnings', text)
      continue
    }
    if (section === 'requirements' && !warning.test(text)) {
      add('requirements', text)
      continue
    }
    if (parts[0]?.type === 'link_open' && parts.at(-1)?.type === 'link_close') continue
    const segments = text.split(/(?<=[。！？])|(?<=[.!?])\s+/u)
    for (const sentence of segments) {
      const s = sentence.trim()
      if (!s) continue
      if (warning.test(s)) add('warnings', s)
      else if (requirement.test(s)) {
        // "For Windows ... or later, choose ..." contains two distinct facts.
        const split = s.search(/,\s+(?:choose|install|download)\b/i)
        add('requirements', split > 0 ? s.slice(0, split) : s)
        if (split > 0) add('installation', s.slice(split + 1))
      } else if (section === 'installation' || install.test(s)) add('installation', s)
    }
  }
  return result
}
