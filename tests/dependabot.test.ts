import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewPatch } from '../scripts/dependabot.ts'

const repo = { id: 1512305505, full_name: 'airanluo-dot/Origin' }
const actor = { id: 49699333, type: 'Bot', login: 'dependabot[bot]' }
const api = 'https://api.github.com/repos/' + repo.full_name
const registry = 'https://registry.npmjs.org/'
const headSha = 'c'.repeat(40)
const baseSha = 'd'.repeat(40)
const branch = 'dependabot/npm_and_yarn/prettier-3.10.3'
const env = {
  GITHUB_REPOSITORY: repo.full_name,
  GITHUB_ACTIONS: 'true',
  GITHUB_TOKEN: 'test-transport-placeholder',
  GITHUB_EVENT_NAME: 'workflow_run',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: baseSha,
  GITHUB_WORKFLOW_REF: repo.full_name + '/.github/workflows/patch.yml@refs/heads/main',
}

function fixture(name = 'prettier', from = '3.10.2', to = '3.10.3') {
  const head = { repo: { ...repo }, ref: branch, sha: headSha }
  const base = { repo: { ...repo }, ref: 'main', sha: baseSha }
  const run = {
    id: 1,
    workflow_id: 2,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    name: 'Verify Origin',
    path: '.github/workflows/verify.yml',
    actor: { ...actor },
    repository: { ...repo },
    head_repository: { ...repo },
    head_branch: branch,
    head_sha: headSha,
    pull_requests: [{ number: 12, head: structuredClone(head), base: structuredClone(base) }],
  }
  const event = { action: 'completed', repository: { ...repo }, workflow_run: structuredClone(run) }
  const workflow = { id: 2, name: run.name, path: run.path, state: 'active' }
  const job = {
    run_id: run.id,
    name: 'Validate production build',
    head_sha: headSha,
    status: 'completed',
    conclusion: 'success',
  }
  const pr = {
    number: 12,
    head,
    base,
    state: 'open',
    user: { ...actor },
    merged: false,
    draft: false,
    changed_files: 2,
    commits: 1,
    mergeable: true,
    mergeable_state: 'clean',
  }
  const commit = {
    sha: headSha,
    parents: [{ sha: baseSha }],
    author: { ...actor },
    commit: { verification: { verified: true, reason: 'valid' } },
  }
  function project(v: string, sample: number) {
    const devDependencies = { [name]: v }
    const item = {
      version: v,
      resolved: registry + name + '/-/' + name.split('/').at(-1) + '-' + v + '.tgz',
      integrity: 'sha512-' + Buffer.alloc(64, sample).toString('base64'),
      license: 'MIT',
    }
    return {
      manifest: { scripts: { test: 'node --test' }, devDependencies },
      lock: {
        lockfileVersion: 3,
        packages: { '': { devDependencies: { ...devDependencies } }, ['node_modules/' + name]: item },
      },
      item,
      release: { name, version: v, scripts: {}, dist: { tarball: item.resolved, integrity: item.integrity } },
    }
  }
  const before = project(from, 1)
  const after = project(to, 2)
  const controls = {
    foreignTree: false,
    executable: false,
    duplicate: false,
    corruptBlob: false,
    mergeStatus: 200,
    staleTip: false,
    staleHead: false,
    failRegistry: false,
  }
  const blobs = new Map<string, unknown>()
  const tree = (next: boolean) => {
    const selected = next ? after : before
    const contents = [selected.manifest, selected.lock]
    const files = contents.map((value, i) => {
      let body = JSON.stringify(value, null, 2) + '\n'
      if (next && controls.duplicate && !i) body = body.replace('{\n', '{\n  "scripts": {},\n')
      const size = Buffer.byteLength(body)
      const sha = createHash('sha1')
        .update('blob ' + size + '\0')
        .update(body)
        .digest('hex')
      const raw = Buffer.from(next && controls.corruptBlob ? body + ' ' : body).toString('base64')
      blobs.set(sha, { sha, content: raw, encoding: 'base64', size })
      return {
        path: i ? 'package-lock.json' : 'package.json',
        type: 'blob',
        sha,
        mode: next && controls.executable ? '100755' : '100644',
      }
    })
    const source = {
      path: '.github',
      type: 'tree',
      mode: '040000',
      sha: (next && controls.foreignTree ? 'f' : 'a').repeat(40),
    }
    return { tree: [...files, source], truncated: false }
  }
  const requests: {
    url: string
    method: string
    authorization: string | null
    redirect?: string
    body?: string
  }[] = []
  let tips = 0,
    reads = 0
  const request: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    requests.push({
      url,
      method,
      authorization: new Headers(init?.headers).get('authorization'),
      redirect: init?.redirect,
      body: init?.body ? String(init.body) : undefined,
    })
    const asJSON = (x: unknown) => Response.json(x)
    if (url.startsWith(registry)) {
      if (controls.failRegistry) throw new Error('untrusted-error-text-' + env.GITHUB_TOKEN)
      if (url === registry + name.replace('/', '%2F') + '/' + from) return asJSON(before.release)
      if (url === registry + name.replace('/', '%2F') + '/' + to) return asJSON(after.release)
    }
    if (!url.startsWith(api)) throw new Error('Unknown endpoint')
    const path = url.slice(api.length)
    if (path === '/actions/runs/1') return asJSON(run)
    if (path === '/actions/workflows/verify.yml') return asJSON(workflow)
    if (path === '/actions/runs/1/jobs?filter=latest&per_page=100')
      return asJSON({ total_count: 1, jobs: [job] })
    if (path === '/pulls/12') {
      if (++reads > 1 && controls.staleHead) pr.head.sha = 'f'.repeat(40)
      return asJSON(pr)
    }
    if (path === '/git/ref/heads/main')
      return asJSON({ object: { sha: ++tips > 1 && controls.staleTip ? 'e'.repeat(40) : baseSha } })
    if (path === '/pulls/12/commits?per_page=2') return asJSON([commit])
    if (path === '/git/trees/' + baseSha) return asJSON(tree(false))
    if (path === '/git/trees/' + headSha) return asJSON(tree(true))
    if (path.startsWith('/git/blobs/')) return asJSON(blobs.get(path.split('/').at(-1)!))
    if (path === '/pulls/12/merge' && method === 'PUT')
      return controls.mergeStatus === 200
        ? asJSON({ merged: true })
        : new Response('private-error-body', { status: controls.mergeStatus })
    throw new Error('Unrecognized endpoint ' + path)
  }
  return {
    event,
    run,
    workflow,
    job,
    pr,
    commit,
    controls,
    before,
    after,
    requests,
    execute: (write = true) => reviewPatch({ event, env, fetch: request, write }),
    writes: () => requests.filter((r) => r.method !== 'GET'),
  }
}

type Fixture = ReturnType<typeof fixture>
async function rejects(f: Fixture) {
  const result = await f.execute()
  assert.equal(result.status, 'skipped', JSON.stringify(result))
  assert.deepEqual(f.writes(), [])
}

test('Verified Dependabot patch is read-only by default and merges only the exact checked SHA on opt-in', async () => {
  const dry = fixture()
  const preview = await dry.execute(false)
  assert.equal(preview.status, 'eligible', JSON.stringify(preview))
  assert.equal(dry.writes().length, 0)
  for (const name of [
    'prettier',
    '@types/node',
    '@types/semver',
    '@types/markdown-it',
    '@types/sanitize-html',
  ]) {
    const f = fixture(name)
    const result = await f.execute()
    assert.equal(result.status, 'merged', JSON.stringify(result))
    assert.equal(f.writes().length, 1)
    const action = f.writes()[0]
    assert.equal(action.method, 'PUT')
    assert.equal(action.url, api + '/pulls/12/merge')
    assert.equal(JSON.parse(action.body!).sha, headSha)
    assert.equal(JSON.parse(action.body!).merge_method, 'squash')
    assert.equal(f.requests.filter((r) => r.url === api + '/git/ref/heads/main').length, 2)
    const registryRequests = f.requests.filter((r) => r.url.startsWith(registry))
    assert.equal(registryRequests.length, 2)
    assert(registryRequests.every((r) => r.authorization === null))
    assert(f.requests.every((r) => r.redirect === 'error'))
  }
})

test('Disallow unknown tools, range changes, prereleases, downgrades, minors and majors', async () => {
  for (const name of ['typescript', '@types/other', 'prettier-plugin-astro', 'astro'])
    await rejects(fixture(name))
  for (const version of ['3.10.2', '3.10.1', '^3.10.3', '3.10.3-rc.1', '3.11.0', '4.0.0']) {
    await rejects(fixture('prettier', '3.10.2', version))
  }
  await rejects(fixture('prettier', '0.1.0', '0.1.1'))
})

test('Workflow, base, bot, commit signature and PR identity cannot be substituted', async () => {
  const mutations: ((f: Fixture) => void)[] = [
    (f) => {
      f.event.action = 'requested'
    },
    (f) => {
      f.event.repository.id++
    },
    (f) => {
      f.event.workflow_run.head_sha = baseSha
    },
    (f) => {
      f.run.run_attempt++
    },
    (f) => {
      f.workflow.path = '.github/workflows/other.yml'
    },
    (f) => {
      f.run.conclusion = 'failure'
    },
    (f) => {
      f.run.actor.id++
    },
    (f) => {
      f.job.name = 'Skipped validation'
    },
    (f) => {
      f.job.conclusion = 'skipped'
    },
    (f) => {
      f.job.head_sha = baseSha
    },
    (f) => {
      f.pr.head.repo.id++
    },
    (f) => {
      f.pr.user.login = 'dependabot'
    },
    (f) => {
      f.pr.user.type = 'User'
    },
    (f) => {
      f.pr.draft = true
    },
    (f) => {
      f.pr.mergeable_state = 'blocked'
    },
    (f) => {
      f.pr.head.ref = 'other'
    },
    (f) => {
      f.pr.changed_files = 3
    },
    (f) => {
      f.pr.commits = 2
    },
    (f) => {
      f.commit.author.id++
    },
    (f) => {
      f.commit.commit.verification.verified = false
    },
    (f) => {
      f.commit.parents[0].sha = headSha
    },
    (f) => {
      f.controls.staleTip = true
    },
    (f) => {
      f.controls.staleHead = true
    },
  ]
  for (const mutate of mutations) {
    const f = fixture()
    mutate(f)
    await rejects(f)
  }
})

test('Guard against extra files, mode changes, scripts, shadowed JSON keys, altered dependencies and untrusted origins', async () => {
  const mutations: ((f: Fixture) => void)[] = [
    (f) => {
      f.controls.foreignTree = true
    },
    (f) => {
      f.controls.executable = true
    },
    (f) => {
      f.controls.duplicate = true
    },
    (f) => {
      f.controls.corruptBlob = true
    },
    (f) => {
      f.after.manifest.scripts.test = 'different script'
    },
    (f) => {
      f.after.manifest.devDependencies.extra = '1.0.0'
    },
    (f) => {
      Object.assign(f.after.lock.packages, { 'node_modules/extra': f.after.item })
    },
    (f) => {
      Object.assign(f.after.item, { hasInstallScript: true })
    },
    (f) => {
      Object.assign(f.after.item, { dependencies: { extra: '1.0.0' } })
    },
    (f) => {
      f.after.item.resolved = 'https://registry.npmjs.org.example/package'
    },
    (f) => {
      f.after.item.integrity = 'sha1-unverified'
    },
    (f) => {
      f.after.release.dist.integrity = f.before.item.integrity
    },
    (f) => {
      f.after.release.scripts = { postinstall: 'unapproved' }
    },
    (f) => {
      Object.assign(f.after.release, { dependencies: { extra: '1.0.0' } })
    },
    (f) => {
      Object.assign(f.after.release, { deprecated: true })
    },
  ]
  for (const mutate of mutations) {
    const f = fixture()
    mutate(f)
    await rejects(f)
  }
})

test('No privilege on pull_request, forks, stale main or other workflows. Errors are safe to log.', async () => {
  const f = fixture()
  for (const patch of [
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REPOSITORY: 'different/Origin' },
    { GITHUB_WORKFLOW_REF: 'different' },
    { GITHUB_REF: 'refs/pull/1/merge' },
    { GITHUB_TOKEN: '' },
    { GITHUB_SHA: headSha },
  ]) {
    const result = await reviewPatch({
      event: f.event,
      env: { ...env, ...patch },
      write: true,
      fetch: async () => {
        throw new Error('unexpected')
      },
    })
    assert.equal(result.status, 'skipped')
  }
  f.controls.failRegistry = true
  const skipped = await f.execute()
  assert.equal(skipped.status, 'skipped')
  assert(!JSON.stringify(skipped).includes(env.GITHUB_TOKEN))
  assert(!JSON.stringify(skipped).includes('untrusted-error'))
  for (const status of [403, 405, 409, 422]) {
    const denied = fixture()
    denied.controls.mergeStatus = status
    const result = await denied.execute()
    assert.equal(result.status, 'skipped')
    assert(JSON.stringify(result).includes(String(status)))
    assert(!JSON.stringify(result).includes('private-error-body'))
    assert.equal(denied.writes().length, 1)
  }
})
