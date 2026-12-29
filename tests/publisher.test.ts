import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SyntaxValidator } from 'fast-xml-validator'
import { workflowEvidence, deploymentEvidence, overdue, nextCheck } from '../src/lib/health.ts'
import { site, absolute, projectUrl, SOURCE, SELF_ID } from '../src/lib/paths.ts'
import { renderMarkdown, resolveReference } from '../src/lib/markdown.ts'
import { guard, type Scope } from '../scripts/guard.ts'
import { verifyLive } from '../scripts/live.ts'
import { plan, manifest, parseManifest, aliasesFor, readLive } from '../scripts/plan.ts'
import { recordsFor, subscriptions } from '../scripts/feeds.ts'
import { enrich } from '../scripts/enrich.ts'
import { collect, fingerprint } from '../scripts/collect/index.ts'
import { syntheticGitHub } from './collect-fixture.ts'

const rev = 'a'.repeat(40)
const base = '2026-12-01T14:28:20Z'
const fixture = async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'origin-fixture-'))
  try {
    const gh = syntheticGitHub()
    gh.releases.push(gh.release(1, 'v1.0.1'), gh.release(2, 'v2.0-rc1', true))
    gh.files.set(
      'origin.json',
      JSON.stringify({
        schema: 1,
        logo: 'media/icon.png',
        requirements: ['macOS'],
        documentation: [{ title: '使用说明', url: 'docs/FAQ.md' }],
      }),
    )
    const input = await collect({ stateDir, fetch: gh.fetch })
    const snapshot = enrich(input.snapshot)
    return {
      snapshot,
      sourceSha: rev,
      fingerprint: fingerprint(snapshot),
      report: input.report,
      links: { checked: 0, cached: 0, missing: 0, unknown: 0, moved: 0, deferred: 0 },
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true })
  }
}

test('a candidate never marks itself published; a change of source also requires a fresh deployment', async () => {
  const state = await fixture()
  const receipt = manifest(state.snapshot, rev, state.fingerprint)
  assert.equal(plan(receipt).reason, 'unconfirmed')
  assert.equal(plan(receipt, receipt).publish, false)
  assert.equal(plan({ ...receipt, sourceSha: 'b'.repeat(40) }, receipt).reason, 'source')
  assert.equal(plan({ ...receipt, fingerprint: '0'.repeat(64) }, receipt).reason, 'content')
  const get: typeof fetch = async (url, opts) => {
    assert.ok(String(url).startsWith(absolute('origin-deployment.json')))
    assert.equal(new Headers(opts?.headers).has('Authorization'), false)
    return Response.json(receipt)
  }
  const live = await readLive(get)
  assert.deepEqual(live, receipt)
  assert.equal(await readLive(async () => Response.json({ schema: 1 })), undefined)
  assert.equal(parseManifest({ ...receipt, projects: [{ id: 55, slug: '../up', aliases: [] }] }), undefined)
  assert.deepEqual(aliasesFor(live)[55], ['sunrise'])
})
test('XML and JSON subscriptions escape upstream text and preserve stable IDs', async () => {
  const state = await fixture()
  const project = state.snapshot.projects[0]
  project.releases[0].body = 'Some & more “公开” <![CDATA[ignored]]> <b>text</b>'
  const result = subscriptions(state)
  for (const xml of [result.rss, result.atom]) {
    assert.ok(SyntaxValidator.validate(xml, { multipleRoots: false }))
    assert.ok(xml.includes('Some &amp; more'))
    assert.ok(!xml.includes('<b>text</b>'))
  }
  assert.equal(result.json.items[0].id, 'origin-release-2')
  const files = recordsFor(state)
  const doc = JSON.stringify(files.get('api/v2/projects/sunrise.json'))
  assert.ok(doc.includes('v2.0-rc1') && doc.includes('v1.0.1') && !doc.includes('synthetic-committer'))
  assert.ok(!JSON.stringify(files.get('api/v2/downloads.json')).includes('Authorization'))
})
test('Markdown preserves real local anchors, path resolution and image sources, removes active content', async () => {
  const p = (await fixture()).snapshot.projects[0]
  const readme = p.readme!
  readme.markdown =
    '# 操作说明\n\n[本节](#操作说明) [FAQ](docs/FAQ.md) ![示例](img/a.png)\n\n' +
    '<script>document.cookie</script><iframe src="https://invalid.example"></iframe>\n\n' +
    '<img src="javascript:alert(1)" onerror="noop()"><form action="/"></form>\n\n' +
    '[危险](javascript:alert(1)) [凭据](https://user:pass@example.com/)'
  const html = renderMarkdown(p, readme)
  assert.ok(html.includes('id="h-操作说明"'))
  assert.ok(decodeURIComponent(html).includes('href="#h-操作说明"'))
  assert.ok(html.includes(site('docs/sunrise/' + p.docs[0].key + '/')))
  assert.ok(html.includes('https://raw.githubusercontent.com/airanluo-dot/Sunrise/'))
  assert.doesNotMatch(
    html,
    /<script|onerror|<form|<iframe|src="javascript:|href="javascript:|user:pass|document.cookie/i,
  )
  assert.equal(resolveReference('data:text/html;base64,AA', p, readme), undefined)
  assert.equal(resolveReference('//example.org/file', p, readme), undefined)
  assert.equal(resolveReference('https://10.0.0.1/logo.jpg', p, readme, true), undefined)
  assert.equal(resolveReference('../README.md', p, p.docs[0]), projectUrl(p) + '#readme')
  assert.equal(
    resolveReference('https://github.com/airanluo-dot/Sunrise/releases/download/removed/F.zip', p, readme),
    undefined,
  )
})
test('pre-deploy guard prevents stale source, private, excluded, transferred and newly archived projects', async () => {
  const meta = {
    name: 'Origin',
    id: SELF_ID,
    owner: { login: 'airanluo-dot' },
    private: false,
    visibility: 'public',
    archived: false,
    default_branch: 'main',
  }
  const projects: Scope = [[SELF_ID, 'Origin', false]]
  function mock(list: unknown[] = [meta], sha = rev): typeof fetch {
    return async (input, options) => {
      assert.equal(options?.redirect, 'error')
      assert.ok(String(input).startsWith('https://api.github.com/'))
      return Response.json(
        String(input).includes('/users/')
          ? list
          : String(input).includes('git/ref')
            ? { object: { sha } }
            : meta,
      )
    }
  }
  await guard({ sha: rev, projects, fetch: mock() })
  for (const item of [
    [],
    [{ ...meta, archived: true }],
    [{ ...meta, name: 'Other' }],
    [{ ...meta, private: true }],
    [{ ...meta, topics: ['origin-ignore'] }],
    [{ ...meta, description: '课程资料仓库' }],
    [{ ...meta, owner: { login: 'other' } }],
  ]) {
    await assert.rejects(guard({ sha: rev, projects, fetch: mock(item) }))
  }
  await assert.rejects(guard({ sha: rev, projects, fetch: mock([meta], 'c'.repeat(40)) }))
  await assert.rejects(guard({ sha: rev, projects, fetch: async () => new Response(null, { status: 429 }) }))
})
test('status separates collection success from failed deploy, and only cites actual timestamps', async () => {
  const run = {
    id: 66,
    event: 'schedule',
    created_at: base,
    updated_at: '2026-12-01T14:32:00Z',
    status: 'completed',
    conclusion: 'failure',
  }
  const steps = [
    { name: 'Collect public projects', conclusion: 'success', completed_at: '2026-12-01T14:30:00Z' },
    { name: 'Complete collection', conclusion: 'success' },
  ]
  const request: typeof fetch = async (url) => {
    const u = String(url)
    if (u.includes('workflows/')) return Response.json({ workflow_runs: [run] })
    if (u.includes('/jobs'))
      return Response.json({
        jobs: [
          { name: 'Sync and validate', steps, conclusion: 'success' },
          {
            name: 'Deploy and verify',
            conclusion: 'failure',
            steps: [{ name: 'Publish Pages artifact', conclusion: 'failure' }],
          },
        ],
      })
    if (u.includes('/statuses'))
      return Response.json([{ state: 'success', created_at: base, log_url: 'https://example.com/ignored' }])
    return Response.json([{ id: 33 }])
  }
  const check = await workflowEvidence(request)
  assert.equal(check?.status, 'failed')
  assert.equal(check?.lastSuccess?.at, steps[0].completed_at)
  assert.equal(check?.failure?.label, 'Publish Pages artifact')
  assert.equal(check?.lastScheduled?.at, base)
  assert.deepEqual(await deploymentEvidence(request), { at: base, url: SOURCE + '/deployments/github-pages' })
  assert.equal(nextCheck(base), '2026-12-01T15:23:00.000Z')
  assert.ok(overdue(base, Date.parse(base) + 4 * 3600000))
  assert.ok(!overdue(base, Date.parse(base) + 3600000))
  assert.equal(await workflowEvidence(async () => Response.json({ workflow_runs: [] })), null)
  await assert.rejects(workflowEvidence(async () => new Response(null, { status: 403 })))
})
test('a stale, unavailable or mixed live deployment must fail the publication smoke check', async () => {
  const state = await fixture()
  const receipt = manifest(state.snapshot, rev, state.fingerprint)
  const { projects } = receipt
  const routes =
    (fail = ''): typeof fetch =>
    async (input, options) => {
      assert.equal(options?.credentials, 'omit')
      const path = new URL(String(input)).pathname.split('/Origin/')[1]
      if (path === fail && fail) return new Response('stale', { status: 404 })
      if (path === 'origin-deployment.json') return Response.json(receipt)
      if (path.endsWith('.xml')) return new Response('<?xml version="1.0"?><a/>')
      if (path.endsWith('.json')) return Response.json({ ...receipt, nodes: projects, items: [] })
      if (path.endsWith('.png')) return new Response('image', { headers: { 'content-type': 'image/png' } })
      return new Response('<link rel="canonical"><main><h1>最近成功部署</h1></main>')
    }
  const ok = await verifyLive({ source: rev, fetch: routes() })
  assert.equal(ok.projects, 1)
  await assert.rejects(verifyLive({ source: 'b'.repeat(40), fetch: routes() }))
  await assert.rejects(verifyLive({ fetch: routes('status/') }))
  await assert.rejects(verifyLive({ fetch: routes('docs/') }))
  await assert.rejects(verifyLive({ fetch: routes('api/v2/graph.json') }))
})
test('cached README extraction invalidates by revision and discards unpublished identities', async (t) => {
  const { enrichCached } = await import('../scripts/enrich.ts')
  const dir = await mkdtemp(join(tmpdir(), 'origin-readme-cache-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'result.json')
  const { snapshot } = await fixture()
  const first = await enrichCached(snapshot, rev, file)
  assert.equal(first.parsed, 1)
  const second = await enrichCached(snapshot, rev, file)
  assert.equal(second.parsed, 0)
  assert.deepEqual(second.snapshot, first.snapshot)
  snapshot.projects[0].readme!.sha = 'b'.repeat(40)
  assert.equal((await enrichCached(snapshot, rev, file)).parsed, 1)
  snapshot.projects = []
  await enrichCached(snapshot, rev, file)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {})
})

test('only confirmed missing same-project assets are removed; third-party image URLs never trigger server fetch', async (t) => {
  const { checkLinks } = await import('../scripts/links.ts')
  const dir = await mkdtemp(join(tmpdir(), 'origin-images-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { snapshot } = await fixture()
  const m = snapshot.projects[0].metadata
  const logo = m.logo!
  assert.ok(logo.startsWith('https://raw.githubusercontent.com/'))
  m.cover = 'https://images.example.org/hero.png'
  const requests: string[] = []
  const report = await checkLinks(snapshot, {
    cacheDir: dir,
    fetch: async (url) => {
      requests.push(String(url))
      return new Response(null, { status: String(url) === logo ? 404 : 200 })
    },
  })
  assert.equal(report.missing, 1)
  assert.equal(m.logo, undefined)
  assert.ok(!requests.includes(m.cover))
  assert.equal(requests.filter((u) => u === logo).length, 2)
})

test('legacy production stays intact and no-op runs skip staging until real Pages activation', async () => {
  const { deliveryPlan } = await import('../scripts/plan.ts')
  const state = await fixture()
  const next = manifest(state.snapshot, rev, state.fingerprint)
  assert.deepEqual(deliveryPlan(next, undefined, 'legacy'), {
    build: true,
    publish: false,
    pending: true,
    reason: 'unconfirmed',
  })
  assert.deepEqual(deliveryPlan(next, undefined, 'legacy', next), {
    build: false,
    publish: false,
    pending: true,
    reason: 'unchanged',
  })
  // Switching sources must not promote a cached candidate to a live receipt.
  assert.equal(deliveryPlan(next, undefined, 'workflow', next).publish, true)
  assert.equal(deliveryPlan(next, next, 'workflow', next).publish, false)
  assert.throws(() => deliveryPlan(next, undefined, 'unconfirmed'))
})

test('GitHub callouts and non-interactive checklist labels match indexed text but preserve code examples', async () => {
  const { extractMarkdown } = await import('../src/lib/headings.ts')
  const p = (await fixture()).snapshot.projects[0]
  const r = p.readme!
  r.markdown =
    '> [!WARNING]\n> 需要备份 **资料**\n\n- [x] 启动验证\n- [ ] 文档校对\n\n~~~md\n> [!TIP]\n- [ ] sample\n~~~'
  const rendered = renderMarkdown(p, r)
  const text = extractMarkdown(r.markdown)
    .sections.map((s) => s.body)
    .join(' ')
  assert.ok(rendered.includes('<blockquote class="notice-warning">'))
  assert.ok(rendered.includes('<strong>警告</strong>') && rendered.includes('<strong>资料</strong>'))
  assert.ok(!rendered.includes('[!WARNING]') && !rendered.includes('<input'))
  assert.match(rendered, /已勾选<\/strong> 启动验证/)
  assert.match(rendered, /未勾选<\/strong> 文档校对/)
  assert.ok(
    text.includes('警告 需要备份') && text.includes('未勾选 文档校对') && text.includes('已勾选 启动验证'),
  )
  assert.ok(rendered.includes('[!TIP]') && rendered.includes('[ ] sample'))
})
