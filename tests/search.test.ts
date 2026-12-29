import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSearchIndex } from '../scripts/search-index.ts'
import { headings, markdownSections } from '../src/lib/headings.ts'
import { buildGraph } from '../src/lib/graph.ts'
import { createSearch, highlightedParts, snippet } from '../src/lib/search.ts'
import { exampleDocument, exampleProject, exampleRelease } from './graph-fixtures.ts'

test('Heading anchors match the Markdown parser, including duplicate, Setext and nested headings', () => {
  const md =
    'Intro\n\n# Hello, **World**!\nA\n# Hello, World!\nB\n\n如何安装？\n---\n\n> ## [链接](https://example.org)\n\n~~~\n# code\n~~~'
  const fields = headings(md)
  assert.deepEqual(
    fields.map((h) => [h.id, h.line, h.level]),
    [
      ['h-hello-world', 2, 1],
      ['h-hello-world-1', 4, 1],
      ['h-如何安装', 7, 2],
      ['h-链接', 10, 2],
    ],
  )
  const parts = markdownSections(md)
  assert.deepEqual(
    parts.slice(1).map(({ body, ...heading }) => heading),
    fields,
  )
  assert.equal(parts[0].body, 'Intro')
  assert.equal(parts.at(-1)?.body, '# code')
  assert.ok(!JSON.stringify(parts).includes('example.org'))
})

test('Bilingual full-text retrieval, project/version filters and exact document targets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'origin-docs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = exampleProject(10, 'Writer', {
    aliases: ['former'],
    metadata: { documentation: [{ title: '官方说明书', url: 'https://example.org/manual/' }] },
    readme: exampleDocument(
      '# Open Writer\nMerging your clipboard history.\n## How to install\nDownload the app.',
    ),
    docs: [
      exampleDocument('## 文件同步\n安装后启用自动备份。\n## 文件同步\n禁用自动备份。', 'docs/setup.md'),
    ],
    releases: [exampleRelease('v1.0.0'), exampleRelease('v1.1.0-beta.1', '# Preview\nTab groups')],
  })
  const index = await buildSearchIndex([first, exampleProject(20, 'Other')], dir)
  const find = createSearch(index)
  assert.equal(index.schema, 2)
  assert.equal(find({ q: '剪贴板历史' })[0].record.href, 'projects/writer/#h-open-writer')
  assert.equal(find({ q: '剪貼簿歷史' })[0].record.href, 'projects/writer/#h-open-writer')
  assert.equal(find({ q: 'ＩＮＳＴＡＬＬ' })[0].record.href, 'projects/writer/#h-how-to-install')
  assert.equal(find({ q: '下载 禁用', project: 'writer' }).length, 0)
  assert.equal(
    find({ q: '禁用', project: 'writer' })[0].record.href,
    'docs/writer/docs-setup-md/#h-文件同步-1',
  )
  assert.equal(find({ q: '禁用', project: 'other' }).length, 0)
  assert.equal(find({ q: '禁用', project: 'former' })[0].record.project, 'writer')
  assert.equal(find({ q: 'download', version: 'v1.0.0' }).length, 0)
  assert.equal(find({ q: 'Tab', version: 'v1.1.0-beta.1' })[0].record.href, 'releases/writer/2/#h-preview')
  assert.equal(find({ q: 'Tab', version: 'v1.0.0' }).length, 0)
  assert.equal(find({ q: '说明书' })[0].record.href, 'https://example.org/manual/')
  assert.equal(find({ q: 'downlaod' })[0].approximate, true)
  assert.equal(find({ q: '文件同歩' })[0].approximate, true)
  assert.equal(find({ q: 'v1.0.1' }).length, 0)
  assert.equal(find({ project: 'writer' }).filter((r) => r.record.kind === 'readme').length, 1)
  assert.equal(find({ project: 'other' })[0].record.kind, 'project')
})

test('Incremental index reuses unchanged input, recovers broken cache and removes obsolete paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'origin-docs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const content = '# Help\nCheck this unique phrase.'
  const p = exampleProject(10, 'Writer', { docs: [exampleDocument(content, 'docs/old.md')] })
  const first = await buildSearchIndex([p], dir)
  const cache = join(dir, (await readdir(dir))[0])
  const written = await stat(cache)
  assert.deepEqual(await buildSearchIndex([p], dir), first)
  assert.equal((await stat(cache)).mtimeMs, written.mtimeMs)
  p.docs = [exampleDocument(content, 'docs/new.md')]
  const moved = await buildSearchIndex([p], dir)
  assert.equal((await stat(cache)).mtimeMs, written.mtimeMs)
  assert.ok(!JSON.stringify(moved).includes('old.md'))
  assert.ok(moved.records.some((row) => row.href === 'docs/writer/docs-new-md/#h-help'))
  await writeFile(cache, 'invalid')
  assert.deepEqual(await buildSearchIndex([p], dir), moved)
  assert.ok(JSON.parse(await readFile(cache, 'utf8')).sections[0].body.includes('unique phrase'))
  const outdated = await readFile(cache)
  p.docs = [exampleDocument(content + ' Updated.', 'docs/new.md')]
  assert.ok(createSearch(await buildSearchIndex([p], dir))({ q: 'updated' }).length)
  // Even valid serialized records from another document must fail the cache identity check.
  await writeFile(join(dir, (await readdir(dir))[0]), outdated)
  assert.ok(createSearch(await buildSearchIndex([p], dir))({ q: 'updated' }).length)
  assert.deepEqual((await buildSearchIndex([], dir)).records, [])
  assert.deepEqual(await readdir(dir), [])
})

test('Snippets preserve code points; highlighting never needs untrusted HTML', () => {
  const text = '新闻🙂 '.repeat(40) + '<img alt="Ｈｅｌｌｏ"> ﬂower'
  const excerpt = snippet(text, ['hello'], 40)
  assert.ok(excerpt.includes('Ｈｅｌｌｏ'))
  assert.ok(!excerpt.includes('�'))
  const marked = highlightedParts(excerpt, ['hello', 'flower'])
  assert.deepEqual(
    marked.filter((p) => p.match).map((p) => p.text),
    ['Ｈｅｌｌｏ', 'ﬂower'],
  )
  assert.equal(marked.map((p) => p.text).join(''), excerpt)
  assert.deepEqual(highlightedParts('abc', ['x*', '']), [{ text: 'abc', match: false }])
})

test('Search and graph share visible HTML and Markdown extraction without hidden or executable content', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'origin-docs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const html = [
    '<table><tr><td><a href="https://github.com/example/Reader">阅读器</a></td></tr></table>',
    '<script>ignoreScript()</script>',
    '<!-- ignoreComment -->',
    '',
    '~~~html',
    '<a href="https://github.com/example/Fake">demo</a>',
    '~~~',
  ].join('\n')
  const projects = [
    exampleProject(1, 'Writer', { readme: exampleDocument(html) }),
    exampleProject(2, 'Reader'),
    exampleProject(3, 'Fake'),
  ]
  for (let i = 0; i < 2; i++) {
    const links = new Map<string, string[]>()
    const index = await buildSearchIndex(projects, dir, links)
    assert.deepEqual(links.get(html), ['https://github.com/example/Reader'])
    assert.equal(createSearch(index)({ q: '阅读器' }).length, 1)
    assert.ok(!JSON.stringify(index).includes('ignore'))
    const graph = buildGraph(projects, links)
    assert.deepEqual(
      graph.links.map((l) => [l.from, l.to, l.kind]),
      [[1, 2, 'link']],
    )
    assert.deepEqual(graph, buildGraph(projects))
  }
})

test('Graph and search carry stable identity and the same stale or special-project notices', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'origin-docs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const projects = [
    exampleProject(17, 'Project', { archived: true, fork: true, template: true, stale: ['docs'] }),
  ]
  const index = await buildSearchIndex(projects, dir)
  const graph = buildGraph(projects)
  assert.equal(index.projects[0].id, 17)
  assert.deepEqual(index.projects[0].labels, ['Fork', '模板', '已归档', '部分资料未刷新'])
  assert.deepEqual(graph.nodes[0].labels, index.projects[0].labels)
})
