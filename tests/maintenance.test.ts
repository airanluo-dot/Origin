import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runMaintenance } from '../scripts/maintenance.ts'

const now = new Date('2027-01-02T00:17:00Z')
const repo = 'airanluo-dot/Origin'
const root = 'https://api.github.com/repos/' + repo
const ref = 'heads/origin-health'
const env = {
  GITHUB_REPOSITORY: repo,
  GITHUB_EVENT_NAME: 'schedule',
  GITHUB_ACTIONS: 'true',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: repo + '/.github/workflows/publish.yml@refs/heads/main',
  GITHUB_TOKEN: 'test-transport-placeholder',
}
const hash = (letter: string) => letter.repeat(40)
const observed = (n: number, conclusion: string | null = 'success', month = '2026-12') => {
  const t = new Date(month + '-01T00:17:00Z').getTime() + (n - 1) * 3_600_000
  return {
    id: n,
    event: 'schedule',
    head_branch: 'main',
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
    created_at: new Date(t).toISOString(),
    run_started_at: new Date(t + 500).toISOString(),
    updated_at: new Date(t + 1000).toISOString(),
    actor: { login: 'unpublished-actor' },
    head_commit: { message: 'unpublished-message' },
    html_url: 'https://ignored.example/',
  }
}

type Fixture = ReturnType<typeof observed>
interface Controls {
  previous?: string
  extraFile?: boolean
  conflict?: boolean
  invalid?: boolean
  failListing?: boolean
}

function fakeGitHub(runs: Fixture[], controls: Controls = {}) {
  const writes: { path: string; method: string; body: Record<string, unknown> }[] = []
  const reads: string[] = []
  let record: Record<string, unknown> | null = controls.previous
    ? { schema: 1, repository: repo, event: 'schedule', workflow: 'publish.yml', month: controls.previous }
    : null
  let head = record ? hash('a') : null
  let next: Record<string, unknown> | null = null
  const request: typeof fetch = async (input, init) => {
    assert(String(input).startsWith(root + '/'))
    assert.equal(init?.redirect, 'error')
    const path = String(input).slice(root.length)
    const method = init?.method ?? 'GET'
    const ok = (body: unknown) => Response.json(body)
    const missing = () => new Response(null, { status: 404 })
    if (method === 'GET') {
      reads.push(path)
      if (path === '/contents/health.json?ref=origin-health') {
        if (!record) return missing()
        const data = controls.invalid ? '{}' : JSON.stringify(record)
        return ok({ sha: hash('b'), encoding: 'base64', content: Buffer.from(data).toString('base64') })
      }
      if (path.startsWith('/actions/workflows/publish.yml/runs?')) {
        if (controls.failListing) return new Response(null, { status: 503 })
        const query = new URL(String(input)).searchParams
        assert.equal(query.get('event'), 'schedule')
        assert.equal(query.get('branch'), 'main')
        const offset = (Number(query.get('page')) - 1) * 100
        return ok({ total_count: runs.length, workflow_runs: runs.slice(offset, offset + 100) })
      }
      if (path === '/git/ref/' + ref) return head ? ok({ object: { sha: head } }) : missing()
      if (path === '/git/commits/' + head) return ok({ tree: { sha: hash('c') } })
      if (path === '/git/trees/' + hash('c'))
        return ok({
          truncated: false,
          tree: [
            { path: 'health.json', type: 'blob', mode: '100644', sha: hash('b') },
            ...(controls.extraFile ? [{ path: 'keep.txt' }] : []),
          ],
        })
      throw new Error('Unexpected test endpoint')
    }
    const body = JSON.parse(String(init?.body))
    writes.push({ path, method, body })
    if (path === '/git/trees') {
      next = JSON.parse(body.tree[0].content)
      return ok({ sha: hash('d') })
    }
    if (path === '/git/commits') return ok({ sha: hash('e') })
    if (path === '/git/refs' || path === '/git/refs/' + ref) {
      if (controls.conflict) return new Response(null, { status: 422 })
      record = next
      head = body.sha
      return ok({ object: { sha: head } })
    }
    throw new Error('Unexpected test write')
  }
  return { request, writes, reads }
}

test('Monthly health is read-only by default, paginates and excludes actor and commit data', async () => {
  const runs = Array.from({ length: 101 }, (_, n) => observed(n + 1))
  runs.push(
    observed(102, 'failure'),
    observed(103, 'cancelled'),
    observed(104, 'skipped'),
    observed(105, 'timed_out'),
    observed(106, 'action_required'),
  )
  const api = fakeGitHub(runs)
  const result = await runMaintenance({ now, env: {}, fetch: api.request })
  assert.equal(result.status, 'preview')
  assert.equal(result.month, '2026-12')
  assert.equal(api.writes.length, 0)
  const summary = result.summary!
  assert.deepEqual(summary.runs, {
    total: 106,
    success: 101,
    failure: 1,
    cancelled: 1,
    skipped: 1,
    timedOut: 1,
    other: 1,
  })
  assert.equal(summary.successRate, 101 / 106)
  assert.deepEqual(summary.hours, { inMonth: 744, observed: 106, withSuccess: 101 })
  assert.deepEqual(summary.window, { from: '2026-12-01T00:00:00Z', until: '2027-01-01T00:00:00Z' })
  assert.equal(summary.lastSuccess?.id, 101)
  assert.equal(summary.lastSuccess?.updatedAt, runs[100].updated_at)
  assert.equal(summary.recordedAt, now.toISOString())
  assert.equal(
    new URL(summary.source).searchParams.get('created'),
    '2026-12-01T00:00:00Z..2026-12-31T23:59:59Z',
  )
  assert.equal(api.reads.length, 3)
  assert(api.reads.at(-1)?.endsWith('&page=2'))
  assert(!/unpublished-|ignored\.example|test-transport-placeholder/.test(JSON.stringify(summary)))
})

test('The first real report uses an orphan branch. A repeated run reads one record and writes nothing', async () => {
  const api = fakeGitHub([observed(1)])
  const options = { now, env, fetch: api.request, write: true }
  const first = await runMaintenance(options)
  assert.equal(first.status, 'published')
  assert.deepEqual(
    api.writes.map((w) => [w.method, w.path]),
    [
      ['POST', '/git/trees'],
      ['POST', '/git/commits'],
      ['POST', '/git/refs'],
    ],
  )
  assert.deepEqual(api.writes[1].body.parents, [])
  assert.equal(api.writes[2].body.ref, 'refs/heads/origin-health')
  const tree = api.writes[0].body.tree as { path: string; content: string }[]
  assert.equal(tree.length, 1)
  assert.equal(tree[0].path, 'health.json')
  assert.deepEqual(JSON.parse(tree[0].content), first.summary)
  assert(!JSON.stringify(api.writes).includes(env.GITHUB_TOKEN))
  const reads = api.reads.length
  const next = await runMaintenance(options)
  assert.equal(next.status, 'recorded')
  assert.equal(api.reads.length - reads, 1)
  assert.equal(api.writes.length, 3)
})

test('Existing health history advances only with a non-forced fast-forward', async () => {
  const api = fakeGitHub([observed(1, 'failure'), observed(2, 'cancelled')], { previous: '2026-11' })
  const result = await runMaintenance({ now, env, fetch: api.request, write: true })
  assert.equal(result.summary?.successRate, 0)
  assert.equal(result.summary?.lastSuccess, null)
  assert.deepEqual(api.writes[1].body.parents, [hash('a')])
  assert.deepEqual(api.writes[2], {
    path: '/git/refs/heads/origin-health',
    method: 'PATCH',
    body: { sha: hash('e'), force: false },
  })
  const conflict = fakeGitHub([observed(1)], { previous: '2026-11', conflict: true })
  await assert.rejects(runMaintenance({ now, env, fetch: conflict.request, write: true }), /422/)
  assert.equal(conflict.writes.length, 3)
  assert.equal(conflict.writes[2].body.force, false)
})

test('No empty monthly commits, incomplete runs, invalid records or unrecognized branch replacements', async () => {
  const empty = fakeGitHub([])
  assert.equal((await runMaintenance({ now, env, fetch: empty.request, write: true })).status, 'empty')
  assert.equal(empty.writes.length, 0)
  const pending = fakeGitHub([observed(1, null)])
  assert.equal((await runMaintenance({ now, env, fetch: pending.request, write: true })).status, 'pending')
  assert.equal(pending.writes.length, 0)
  const cases = [
    fakeGitHub([observed(1)], { previous: '2026-11', extraFile: true }),
    fakeGitHub([observed(1)], { previous: '2026-11', invalid: true }),
    fakeGitHub([observed(1)], { failListing: true }),
    fakeGitHub([observed(1), observed(1)]),
    fakeGitHub([{ ...observed(1), event: 'push' }]),
    fakeGitHub([observed(1, 'success', '2027-01')]),
  ]
  for (const api of cases) {
    await assert.rejects(runMaintenance({ now, env, fetch: api.request, write: true }))
    assert.equal(api.writes.length, 0)
  }
})

test('Only the trusted scheduled Origin workflow can enter write mode', async () => {
  const api = fakeGitHub([observed(1)])
  for (const patch of [
    { GITHUB_ACTIONS: 'false' },
    { GITHUB_REPOSITORY: 'airanluo-dot/Another' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_TOKEN: '' },
    { GITHUB_WORKFLOW_REF: 'untrusted' },
    { GITHUB_REF: 'refs/heads/gh-pages' },
  ]) {
    await assert.rejects(
      runMaintenance({ now, env: { ...env, ...patch }, fetch: api.request, write: true }),
      /requires/,
    )
  }
  assert.equal(api.reads.length, 0)
  assert.equal(api.writes.length, 0)
})

test('UTC windows cover leap months and count successful hours only once', async () => {
  const leap = observed(1, 'success', '2028-02')
  const api = fakeGitHub([leap, { ...leap, id: 2 }])
  const result = await runMaintenance({ now: new Date('2028-03-01T00:01:00Z'), env: {}, fetch: api.request })
  assert.equal(result.month, '2028-02')
  assert.deepEqual(result.summary?.hours, { inMonth: 696, observed: 1, withSuccess: 1 })
  assert.equal(result.summary?.runs.total, 2)
})

test('Missing workflow in a new checkout is disclosed without inventing an empty healthy report', async () => {
  const noWorkflow = async () => new Response(null, { status: 404 })
  const result = await runMaintenance({ now, env: {}, fetch: noWorkflow })
  assert.equal(result.status, 'unavailable')
  assert.equal(result.summary, undefined)
  await assert.rejects(runMaintenance({ now, env, fetch: noWorkflow, write: true }), /404/)
})

test('Filtered searches over 1,000 rows split into disjoint time windows', async () => {
  const api = fakeGitHub([])
  const data = Array.from({ length: 1001 }, (_, i) => {
    const row = observed(1 + Math.floor(i / 2))
    row.id = i + 1
    return row
  })
  const paths = new Set<string>()
  const read: typeof fetch = async (input, init) => {
    const params = new URL(String(input)).searchParams
    const filter = params.get('created')
    if (!filter) return api.request(input, init)
    paths.add(filter)
    const [from, until] = filter.split('..').map((v) => Date.parse(v))
    const page = Number(params.get('page'))
    const rows = data.filter(
      (run) => Date.parse(run.created_at) >= from && Date.parse(run.created_at) <= until,
    )
    return Response.json({
      total_count: rows.length,
      workflow_runs: rows.slice((page - 1) * 100, page * 100),
    })
  }
  const result = await runMaintenance({ now, env: {}, fetch: read })
  assert.equal(result.summary?.runs.total, 1001)
  assert.equal(result.summary?.hours.observed, 501)
  assert.equal(paths.size, 3)
})
