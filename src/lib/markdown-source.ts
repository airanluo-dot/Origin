import MarkdownIt from 'markdown-it'

const alerts: Record<string, string> = {
  NOTE: '说明',
  TIP: '提示',
  IMPORTANT: '重要',
  WARNING: '警告',
  CAUTION: '注意',
}

/** Apply only to parsed block tokens. Never reinterpret a sample inside a code span or fence.
 * Labels are static document content, not checkboxes visitors can edit or progress estimates. */
export function markdownSource() {
  const md = new MarkdownIt({ html: true, linkify: false, typographer: false })
  md.core.ruler.push('origin-source-labels', (state) => {
    for (let i = 0; i < state.tokens.length; i++) {
      const block = state.tokens[i]
      if (block.type !== 'list_item_open' && block.type !== 'blockquote_open') continue
      if (state.tokens[i + 1]?.type !== 'paragraph_open') continue
      const line = state.tokens[i + 2]
      const parts = line?.children
      const first = parts?.[0]
      if (!parts || !first || first.type !== 'text') continue
      if (block.type === 'list_item_open') {
        const task = first.content.match(/^\[([xX ])\]\s+/)
        if (!task || !line.content.startsWith('[')) continue
        const done = task[1] !== ' '
        block.attrSet('class', done ? 'task-done' : 'task-open')
        first.content = first.content.slice(task[0].length)
        const start = new state.Token('strong_open', 'strong', 1)
        const label = new state.Token('text', '', 0)
        label.content = done ? '已勾选' : '未勾选'
        const end = new state.Token('strong_close', 'strong', -1)
        const space = new state.Token('text', '', 0)
        space.content = ' '
        parts.unshift(start, label, end, space)
        continue
      }
      const match = first.content.trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i)
      if (
        !match ||
        !line.content.startsWith('[!') ||
        (parts[1] && !['softbreak', 'hardbreak'].includes(parts[1].type))
      )
        continue
      const type = match[1].toUpperCase()
      block.attrSet('class', 'notice-' + type.toLowerCase())
      first.content = alerts[type]
      const start = new state.Token('strong_open', 'strong', 1)
      const end = new state.Token('strong_close', 'strong', -1)
      if (parts[1]) {
        parts[1].type = 'hardbreak'
        parts[1].tag = 'br'
      }
      parts.splice(0, 1, start, first, end)
    }
  })
  return md
}
