import MarkdownIt from 'markdown-it'
import GithubSlugger from 'github-slugger'
import { parseFragment } from 'parse5'
import { openURL } from './paths.ts'

const md = new MarkdownIt({ html: true, linkify: false, typographer: false })
type Token = ReturnType<typeof md.parse>[number]

export interface Heading {
  id: string
  title: string
  level: number
  /** Zero-based Markdown source line, including front matter and blank lines. */
  line: number
}

function inlineText(token: Token): string {
  switch (token.type) {
    case 'text':
    case 'code_inline':
    case 'fence':
    case 'code_block':
      return token.content
    case 'hardbreak':
    case 'softbreak':
      return ' '
    case 'html_inline':
      return /^<br\b/i.test(token.content) ? ' ' : ''
    case 'image':
      return token.children?.map(inlineText).join('') || token.content
    case 'inline':
      return token.children?.map(inlineText).join('') ?? ''
    default:
      return ''
  }
}

function readHeading(open: Token, inline: Token, slugger: GithubSlugger): Heading {
  const title = inlineText(inline).replace(/\s+/g, ' ').trim()
  return {
    id: 'h-' + slugger.slug(title || 'section'),
    title,
    level: Number(open.tag.slice(1)),
    line: open.map?.[0] ?? 0,
  }
}

/** Use the same parser/slugger for links in the search index and IDs emitted by the site. */
export function headings(markdown: string): Heading[] {
  const slugger = new GithubSlugger()
  const tokens = md.parse(markdown, {})
  const result: Heading[] = []
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'heading_open') result.push(readHeading(token, tokens[i + 1]!, slugger))
  }
  return result
}

/** Extract visible HTML text without retaining markup, comments, embedded scripts or styles. */
function htmlContents(html: string, addLink: (url: string) => void) {
  const text: string[] = []
  const stack = parseFragment(html).childNodes.slice().reverse()
  while (stack.length) {
    const node = stack.pop()!
    if ('value' in node) text.push(node.value)
    if (!('tagName' in node)) continue
    if (
      /^(?:script|style|template|noscript|iframe|object|textarea|svg|math)$/.test(node.tagName) ||
      node.attrs.some((a) => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'))
    )
      continue
    if (node.tagName === 'a') addLink(node.attrs.find((a) => a.name === 'href')?.value || '')
    if (node.tagName === 'img') text.push(node.attrs.find((a) => a.name === 'alt')?.value || '')
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
  }
  return text.join(' ')
}

function inlineLinks(token: Token, add: (url: string) => void) {
  let linked = false
  for (const part of token.children ?? []) {
    if (part.type === 'link_open') {
      add(String(part.attrGet('href') || ''))
      linked = true
    } else if (part.type === 'link_close') linked = false
    else if (part.type === 'html_inline' && /^<a\s/i.test(part.content)) htmlContents(part.content, add)
    else if (part.type === 'text' && !linked && part.content.includes('://')) {
      for (const match of md.linkify.match(part.content) ?? []) add(match.url)
    }
  }
}

/** Parse once per changed source. Fenced examples are searchable, never project link evidence. */
export function extractMarkdown(markdown: string) {
  const tokens = md.parse(markdown, {})
  const slugger = new GithubSlugger()
  const sections: Array<Heading & { body: string }> = []
  const links = new Set<string>()
  function addLink(value: string) {
    const url = openURL(value)
    if (url?.startsWith('https://')) links.add(url)
  }
  let heading: Heading = { title: '', id: '', level: 0, line: 0 }
  let parts: string[] = []
  const flush = () => {
    const body = parts.join(' ').replace(/\s+/g, ' ').trim()
    if (heading.title || body) sections.push({ ...heading, body })
    parts = []
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.type === 'heading_open') {
      flush()
      const inline = tokens[++i]!
      inlineLinks(inline, addLink)
      heading = readHeading(token, inline, slugger)
    } else if (token.type === 'inline' || token.type === 'code_block' || token.type === 'fence') {
      if (token.type === 'inline') inlineLinks(token, addLink)
      parts.push(inlineText(token))
    } else if (token.type === 'html_block') parts.push(htmlContents(token.content, addLink))
  }
  flush()
  return { sections, links: [...links] }
}

export const markdownSections = (markdown: string) => extractMarkdown(markdown).sections
