import { markdownSource } from './markdown-source.ts'
import sanitize from 'sanitize-html'
import { slug } from 'github-slugger'
import { headings } from './headings.ts'
import type { Document, Project, Release } from './model.ts'
import { docUrl, openURL, projectUrl } from './paths.ts'

const md = markdownSource()
md.renderer.rules.heading_open = (tokens, i, _options, env) => {
  const tag = tokens[i].tag
  const context = env as { heads: ReturnType<typeof headings>; next: number }
  const id = context.heads[context.next++]?.id
  return '<' + tag + ' data-origin="' + md.utils.escapeHtml(id ?? '') + '">'
}
const blocked =
  /(?:^|\/)(?:\.env(?:\.|$)|private|secrets?|personal-data|course(?:work|s)?|course-materials|课程资料|私人资料)(?:\/|$)/i
export function resolveReference(
  raw: string,
  p: Project,
  record: Document | Release,
  image = false,
): string | undefined {
  if (!raw || raw.includes('\\') || raw.startsWith('//') || /[\p{Cc}]/u.test(raw)) return
  const isDoc = 'path' in record
  const ref = isDoc
    ? record.url.split('/blob/')[1]?.split('/')[0] || encodeURIComponent(p.defaultBranch)
    : record.tag.split('/').map(encodeURIComponent).join('/')
  const filePath = isDoc ? record.path : ''
  const pathBase = 'https://repo.invalid/'
  try {
    const parsed = new URL(raw, pathBase + filePath.split('/').map(encodeURIComponent).join('/'))
    const path = decodeURIComponent(parsed.pathname.slice(1))
    if (blocked.test('/' + path)) return
    if (parsed.origin !== pathBase.slice(0, -1)) {
      const href = openURL(parsed.href)
      if (!href) return
      if (image && parsed.protocol !== 'https:') return
      if (image && parsed.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/blob\//.test(parsed.pathname))
        return 'https://raw.githubusercontent.com' + parsed.pathname.replace('/blob/', '/')
      if (
        image &&
        !/^(?:raw\.githubusercontent\.com|github\.com|user-images\.githubusercontent\.com|avatars\.githubusercontent\.com|github\.githubassets\.com|camo\.githubusercontent\.com|airanluo-dot\.github\.io|img\.shields\.io|badgen\.net)$/i.test(
          parsed.hostname,
        ) &&
        (!p.homepage || new URL(p.homepage).origin !== parsed.origin)
      )
        return
      if (!image && parsed.pathname.includes('/releases/download/')) {
        const match = p.releases.flatMap((r) => r.assets).find((a) => a.url === href)
        if (!match?.available || match.linkStatus === 'missing') return
      }
      return href
    }
    const anchor = parsed.hash
      ? '#h-' + encodeURIComponent(slug(decodeURIComponent(parsed.hash.substring(1))))
      : ''
    if (!image && raw.startsWith('#')) {
      const id = decodeURIComponent(anchor.slice(1))
      const markdown = 'markdown' in record ? record.markdown : record.body
      if (headings(markdown).some((h) => h.id === id)) return anchor
      return record.url.split('#')[0] + parsed.hash
    }
    if (!image && isDoc) {
      const match = [p.readme, ...p.docs].find((d) => d && d.path === path)
      if (match) {
        if (anchor && !headings(match.markdown).some((h) => h.id === decodeURIComponent(anchor.slice(1))))
          return match.url + parsed.hash
        return match === p.readme ? projectUrl(p) + (anchor || '#readme') : docUrl(p, match) + anchor
      }
    }
    const root = image
      ? p.repository.replace('https://github.com/', 'https://raw.githubusercontent.com/') + '/'
      : p.repository + (path.endsWith('/') ? '/tree/' : '/blob/')
    return openURL(root + ref + parsed.pathname + parsed.search + parsed.hash)
  } catch {
    return
  }
}

/** All upstream HTML, including Markdown's raw HTML blocks, passes this terminal allowlist. */
export function renderMarkdown(project: Project, record: Document | Release) {
  const markdown = 'markdown' in record ? record.markdown : record.body
  const heads = headings(markdown)
  const html = md.render(markdown, { heads, next: 0 })
  const ids = new Set(heads.map((h) => h.id))
  return sanitize(html, {
    allowedTags: [
      'p',
      'em',
      'strong',
      'b',
      'i',
      'del',
      's',
      'sup',
      'sub',
      'kbd',
      'ul',
      'ol',
      'li',
      'pre',
      'code',
      'br',
      'hr',
      'blockquote',
      'table',
      'thead',
      'tbody',
      'th',
      'td',
      'tr',
      'tfoot',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'img',
      'a',
      'details',
      'summary',
      'span',
      'mark',
      'div',
      'dl',
      'dt',
      'dd',
    ],
    allowedAttributes: {
      a: ['href', 'title', 'rel'],
      img: ['src', 'alt', 'loading', 'decoding', 'referrerpolicy'],
      code: ['class'],
      blockquote: ['class'],
      li: ['class'],
      ol: ['start'],
      h2: ['id'],
      h3: ['id'],
      h4: ['id'],
      h5: ['id'],
      h6: ['id'],
    },
    allowedClasses: {
      blockquote: [/^notice-(?:note|tip|important|warning|caution)$/],
      li: ['task-open', 'task-done'],
      code: [/^language-[a-z0-9_+-]{1,30}$/i],
    },
    allowedSchemes: ['https', 'http'],
    allowProtocolRelative: false,
    transformTags: {
      '*': (tagName, attrs) => {
        if (/^h[1-6]$/.test(tagName)) {
          const id = attrs['data-origin']
          const tier = Math.min(
            6,
            Number(tagName[1]) + ('markdown' in record && record === project.readme ? 2 : 1),
          )
          const attribs: Record<string, string> = {}
          if (id && ids.delete(id)) attribs.id = id
          return { tagName: 'h' + tier, attribs }
        }
        return { tagName, attribs: attrs }
      },
      a: (_, attrs) => {
        const href = resolveReference(attrs.href, project, record)
        const attribs: Record<string, string> = {}
        if (href) {
          attribs.href = href
          attribs.rel = 'noreferrer noopener'
          if (attrs.title) attribs.title = attrs.title
        }
        return { tagName: href ? 'a' : 'span', attribs }
      },
      img: (_, attrs) => {
        const src = resolveReference(attrs.src, project, record, true)
        const attribs: Record<string, string> = {}
        if (src)
          Object.assign(attribs, {
            src,
            alt: attrs.alt || '项目文档图片',
            loading: 'lazy',
            decoding: 'async',
            referrerpolicy: 'no-referrer',
          })
        return { tagName: src ? 'img' : 'span', attribs, ...(!src && { text: attrs.alt || '图片暂不可用' }) }
      },
    },
  })
}
