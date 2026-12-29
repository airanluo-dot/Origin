import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  collect,
  CollectionError,
  assertSnapshot,
  fingerprint,
  isEligible,
} from '../scripts/collect/index.ts'
import { GitHub, HOUR, RequestError } from '../scripts/collect/client.ts'
import { safeUrl } from '../scripts/collect/validation.ts'
import { isDocumentPath } from '../scripts/collect/docs.ts'
import { readMetadata } from '../scripts/collect/metadata.ts'
import { latest, tagOnly } from '../src/lib/releases.ts'
import { syntheticGitHub } from './collect-fixture.ts'

async function fixture(t: TestContext) {
  await mkdir('.origin', { recursive: true })
  const stateDir = await mkdtemp('.origin/test-collector-')
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const gh = syntheticGitHub()
  const at = (hours: number) => new Date(Date.parse('2026-07-01T08:00:00Z') + hours * HOUR)
  const sync = (hours = 0) => collect({ stateDir, fetch: gh.fetch, now: at(hours), retries: 0 })
  const state = () => readFile(join(stateDir, 'state.json'), 'utf8')
  const cached = () => readFile(join(stateDir, 'http.json'), 'utf8')
  return { gh, sync, stateDir, state, cached, at }
}

test('公开列表自动分页、新建项目无资料也可用，模板、fork、归档均有独立身份', async (t) => {
  const { gh, sync, cached, state } = await fixture(t)
  const first = await sync()
  assert.equal(first.report.status, 'success')
  assert.equal(first.snapshot.projects.length, 1)
  gh.other.push(
    { ...gh.repository(101, 'Rain'), is_template: true },
    { ...gh.repository(102, 'Cloud'), fork: true, archived: true },
    { ...gh.repository(103, 'Hidden'), private: true, visibility: 'private' },
    { ...gh.repository(104, 'Mismatch'), visibility: 'internal' },
    { ...gh.repository(105, 'Mirror'), owner: { login: 'unrelated' } },
    gh.repository(106, 'CourseMaterials'),
    { ...gh.repository(107, 'KeptOut'), topics: ['origin-ignore'] },
  )
  const second = await sync(1)
  assert.equal(second.report.status, 'success')
  assert.equal(second.changed, true)
  assert.deepEqual(
    second.snapshot.projects.map((p) => p.name),
    ['Cloud', 'Rain', 'Sunrise'],
  )
  const [cloud, rain] = second.snapshot.projects
  assert.equal(cloud.archived && cloud.fork, true)
  assert.equal(rain.template, true)
  assert.equal(rain.readme, null)
  assert.deepEqual(rain.releases, [])
  assert.ok(gh.requests.some((u) => u.includes('/users/') && u.includes('page=2')))
  assert.doesNotMatch(gh.requests.join('\n'), /Hidden|Mismatch|Mirror|CourseMaterials|KeptOut/)
  assert.doesNotMatch(
    (await state()) + (await cached()),
    /Hidden|Mismatch|Mirror|CourseMaterials|KeptOut|synthetic-committer|Second line/,
  )
  const third = await sync(2)
  assert.equal(third.changed, false)
  assert.equal(third.fingerprint, second.fingerprint)
})

test('改名保留旧路径，归档不丢失，私有后清除公开内容及 HTTP 缓存，再公开可重新发现', async (t) => {
  const { sync, gh, state, cached } = await fixture(t)
  await sync()
  gh.repo.name = 'Aurora'
  gh.repo.archived = true
  const renamed = await sync(1)
  const project = renamed.snapshot.projects[0]
  assert.deepEqual(project.aliases, ['sunrise'])
  assert.equal(project.slug, 'aurora')
  assert.equal(project.id, 55)
  assert.equal(project.archived, true)
  assert.match(project.readme!.url, /\/Aurora\/blob\//)
  gh.other.push(gh.repository(56, 'Sunrise'))
  const reused = await sync(2)
  assert.equal(reused.snapshot.projects.find((p) => p.id === 56)?.slug, 'sunrise-56')
  gh.other = []
  gh.repo.private = true
  gh.repo.visibility = 'private'
  gh.requests.length = 0
  const hidden = await sync(3)
  assert.deepEqual(hidden.snapshot.projects, [])
  assert.equal(
    gh.requests.every((p) => p.startsWith('/users/')),
    true,
  )
  assert.doesNotMatch((await state()) + (await cached()), /Aurora|Sunrise|公开使用说明/)
  gh.repo.private = false
  gh.repo.visibility = 'public'
  assert.equal((await sync(4)).snapshot.projects[0].name, 'Aurora')
})

test('删除与改私有在采集期间发生时，再验公开身份阻止旧资料进入快照', async (t) => {
  const { gh, sync, cached, state } = await fixture(t)
  await sync()
  gh.intercept = (url) => {
    if (url.pathname.endsWith('/tags')) gh.repo.private = true
    return undefined
  }
  const result = await sync(1)
  assert.equal(result.snapshot.projects.length, 0)
  assert.equal(result.report.hidden, 1)
  assert.doesNotMatch((await state()) + (await cached()), /Sunrise|公开使用说明/)
})

test('完整分页结果与二次公开性判断均为必须，失败保留上次已校验快照', async (t) => {
  const { gh, sync, state } = await fixture(t)
  await sync()
  const before = await state()
  for (const status of [429, 500, 503]) {
    gh.intercept = (u) =>
      u.pathname.startsWith('/users/') ? new Response('private diagnostic body', { status }) : undefined
    await assert.rejects(sync(1), (error: unknown) => {
      assert.ok(error instanceof CollectionError)
      assert.equal(error.report.status, 'failed')
      assert.doesNotMatch(error.message, /private diagnostic body/)
      return true
    })
    assert.equal(await state(), before)
  }
  gh.other.push(gh.repository(98, 'New'))
  gh.intercept = (u) =>
    u.pathname.startsWith('/users/') && u.searchParams.get('page') === '2'
      ? new Response(null, { status: 502 })
      : undefined
  await assert.rejects(sync(2), CollectionError)
  assert.equal(await state(), before)
  gh.intercept = undefined
  assert.equal((await sync(3)).snapshot.projects.length, 2)
})

test('Release 正式/测试、仅有 Tag、草稿、撤回、重新发布和资产替换各自独立', async (t) => {
  const { gh, sync, cached, state } = await fixture(t)
  gh.tags = ['v1.0.0', 'nightly']
  gh.releases = [gh.release(1, 'v1.0.0'), { ...gh.release(2, 'unreleased-draft'), draft: true }]
  const one = await sync()
  assert.equal(latest(one.snapshot.projects[0], 'stable')?.id, 1)
  assert.deepEqual(
    tagOnly(one.snapshot.projects[0]).map((t) => t.name),
    ['nightly'],
  )
  assert.doesNotMatch((await state()) + (await cached()), /unreleased-draft/)
  gh.releases.push(gh.release(3, 'v2.0.0-rc.1', true))
  const two = await sync(1)
  const p = two.snapshot.projects[0]
  assert.equal(two.changed, true)
  assert.equal(latest(p, 'stable')?.id, 1)
  assert.equal(latest(p, 'preview')?.id, 3)
  gh.releases[0].assets[0].size++
  assert.equal((await sync(2)).changed, true)
  gh.releases.shift()
  assert.equal(latest((await sync(3)).snapshot.projects[0], 'stable'), undefined)
  gh.releases.push(gh.release(4, 'v1.0.0'))
  assert.equal(latest((await sync(4)).snapshot.projects[0], 'stable')?.id, 4)
  gh.releases[2].name = 'v1.0.0 已撤回'
  const withdrawn = (await sync(5)).snapshot.projects[0]
  assert.equal(latest(withdrawn, 'stable'), undefined)
  assert.equal(withdrawn.latestReleaseId, null)
})

test('单项目超时、异常 Release 响应不能等同删除，其他项目更新仍成功', async (t) => {
  const { gh, sync } = await fixture(t)
  gh.releases.push(gh.release(1, 'v1.0.0'))
  gh.other.push(gh.repository(100, 'Comet'))
  const ok = await sync()
  gh.other[0].archived = true
  gh.intercept = (u) => {
    if (u.pathname.endsWith('/Sunrise/releases')) throw new DOMException('test', 'TimeoutError')
    return undefined
  }
  const partial = await sync(1)
  assert.equal(partial.report.status, 'partial')
  assert.equal(partial.report.lastSuccess, ok.report.checkedAt)
  const sunrise = partial.snapshot.projects.find((p) => p.id === 55)!
  assert.equal(sunrise.releases.length, 1)
  assert.ok(sunrise.stale.includes('版本历史'))
  assert.equal(partial.snapshot.projects.find((p) => p.id === 100)?.archived, true)
  gh.intercept = (u) =>
    u.pathname.endsWith('/Sunrise/releases') ? Response.json({ error: 'ignored' }) : undefined
  assert.equal((await sync(2)).snapshot.projects.find((p) => p.id === 55)?.releases.length, 1)
  gh.intercept = undefined
  gh.releases = []
  const recovered = await sync(3)
  assert.equal(recovered.report.status, 'success')
  assert.equal(recovered.snapshot.projects.find((p) => p.id === 55)?.releases.length, 0)
})

test('CI 临时产物即使 API 未更新也按 expires_at 移除，开发分支和草稿 PR 不升级为正式发行', async (t) => {
  const { gh, sync, at } = await fixture(t)
  gh.artifacts = [
    {
      id: 123,
      name: 'macOS-arm64-build',
      size_in_bytes: 10,
      expired: false,
      expires_at: at(1).toISOString(),
      created_at: at(-1).toISOString(),
      workflow_run: { id: 42 },
    },
  ]
  const run = {
    id: 42,
    name: 'macOS verification',
    head_branch: 'develop',
    head_sha: 'a'.repeat(40),
    status: 'completed',
    conclusion: 'success',
    updated_at: at(0).toISOString(),
  }
  gh.runs = [
    { ...run, name: 'Deploy official website', id: 44 },
    { ...run, id: 43, conclusion: 'failure' },
    run,
  ]
  gh.branches.push('develop')
  gh.pulls = [
    {
      number: 3,
      draft: true,
      state: 'open',
      title: 'Public draft',
      head: { ref: 'develop', repo: { private: false, id: gh.repo.id } },
      updated_at: at(0).toISOString(),
    },
  ]
  const current = (await sync()).snapshot.projects[0]
  assert.equal(current.latestRun?.id, 43)
  assert.equal(current.lastSuccess?.id, 42)
  assert.equal(current.artifacts[0].requiresLogin, true)
  assert.equal(current.branches[0].branch, 'develop')
  assert.equal(current.pulls[0].draft, true)
  assert.equal(latest(current, 'stable'), undefined)
  gh.intercept = (u) =>
    u.pathname.endsWith('/actions/artifacts') ? new Response(null, { status: 503 }) : undefined
  assert.deepEqual((await sync(1)).snapshot.projects[0].artifacts, [])
})

test('可选 origin.json、文档改名、README 缺失、删除、清单及敏感路径隔离', async (t) => {
  const { sync, gh, cached, state } = await fixture(t)
  gh.files.set(
    'origin.json',
    JSON.stringify({
      schema: 1,
      summary: 'A concise description',
      logo: 'images/logo.png',
      platforms: ['macOS'],
      documentation: [{ title: 'Guide', url: 'docs/concepts/Guide.md' }],
    }),
  )
  gh.files.set('docs/concepts/Guide.md', '# Guide')
  gh.files.set('docs/private/Credentials.md', '# Never save this synthetic secret')
  gh.files.set('courses/README.md', '# Never save this course')
  gh.files.set(
    'package.json',
    JSON.stringify({ dependencies: { example: '^1.0.0' }, scripts: { prepare: 'never execute' } }),
  )
  const p = (await sync()).snapshot.projects[0]
  assert.deepEqual(
    p.docs.map((d) => d.title),
    ['Guide', 'FAQ'],
  )
  assert.match(
    p.metadata.logo!,
    /^https:\/\/raw\.githubusercontent\.com\/airanluo-dot\/Sunrise\/[a-f\d]{40}\/images\/logo.png$/,
  )
  assert.equal(p.dependencies[0].name, 'example')
  assert.doesNotMatch((await cached()) + (await state()), /Never save|never execute|Credentials|courses/)
  gh.files.delete('README.md')
  gh.files.delete('docs/FAQ.md')
  gh.files.set('docs/new-filename.md', '# FAQ\n\n常见问题')
  gh.head = 'next'
  const next = (await sync(1)).snapshot.projects[0]
  assert.equal(next.readme, null)
  assert.equal(
    next.docs.some((d) => d.path === 'docs/new-filename.md'),
    true,
  )
  assert.equal(
    next.docs.some((d) => d.path === 'docs/FAQ.md'),
    false,
  )
  gh.head = 'clean'
  gh.files.clear()
  const clean = (await sync(2)).snapshot.projects[0]
  assert.deepEqual(clean.docs, [])
  assert.deepEqual(clean.metadata, {})
  assert.deepEqual(clean.dependencies, [])
})

test('两轮无实质变化、下载计数和仓库时间变化均不新建指纹，文档未变不重扫', async (t) => {
  const { sync, gh, at } = await fixture(t)
  gh.releases = [gh.release(1, 'v1.0.0')]
  const first = await sync()
  gh.requests.length = 0
  gh.repo.stargazers_count++
  gh.repo.updated_at = at(1).toISOString()
  gh.repo.pushed_at = at(1).toISOString()
  gh.releases[0].assets[0].download_count++
  const second = await sync(1)
  const third = await sync(2)
  assert.equal(second.changed, false)
  assert.equal(third.changed, false)
  assert.equal(third.snapshot.updatedAt, first.snapshot.updatedAt)
  assert.equal(third.fingerprint, first.fingerprint)
  assert.notEqual(third.report.checkedAt, first.report.checkedAt)
  assert.ok(gh.unchanged > 0)
  assert.doesNotMatch(gh.requests.join('\n'), /git\/trees|git\/blobs|\/languages|&path=/)
  assert.equal(fingerprint(third.snapshot), first.fingerprint)
})

test('Origin 本身只读取默认分支说明，内容不会沿站点、工作流、历史缓存或 PR 递归', async (t) => {
  const { sync, gh } = await fixture(t)
  gh.repo.name = 'Origin'
  gh.files.set('README.md', '# Origin\n[website](https://airanluo-dot.github.io/Origin/)')
  gh.files.set('docs/README.md', '# Never include this')
  gh.files.set('dist/index.html', '<html></html>')
  const p = (await sync()).snapshot.projects[0]
  assert.equal(p.readme?.title, 'Origin')
  assert.equal(p.docs.length, 0)
  assert.doesNotMatch(gh.requests.join('\n'), /\/actions\/|\/branches|\/pulls|github\.io/)
})

test('缓存损坏或过期会冷启动重新核实，仍可从线上部署收据恢复旧路径', async (t) => {
  const { sync, stateDir, gh, at } = await fixture(t)
  await sync()
  await writeFile(join(stateDir, 'http.json'), '{bad')
  await writeFile(join(stateDir, 'state.json'), '{"snapshot":{"projects":[]}}')
  const next = await collect({
    fetch: gh.fetch,
    stateDir,
    now: at(16 * 24),
    aliases: { '55': ['old-name', '../../escape'] },
  })
  assert.equal(next.report.status, 'success')
  assert.deepEqual(next.snapshot.projects[0].aliases, ['old-name'])
  gh.requests.length = 0
  const refreshed = await sync(32 * 24)
  assert.equal(refreshed.report.status, 'success')
  assert.ok(gh.requests.some((r) => r.includes('git/trees')))
  assert.equal(refreshed.changed, false)
})

test('公开状态、快照结构、元数据地址与文档白名单验证失败即拒绝', async (t) => {
  const { gh, sync } = await fixture(t)
  assert.equal(isEligible(gh.repo), true)
  for (const bad of [
    { private: undefined },
    { visibility: undefined },
    { disabled: true },
    { name: 'personal-data-backup' },
  ]) {
    assert.equal(isEligible({ ...gh.repo, ...bad }), false)
  }
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/config',
    'https://user:password@example.org/',
    'https://127.0.0.1/',
    'https://host.test/?access_token=redacted',
  ]) {
    assert.equal(safeUrl(url), false)
  }
  for (const path of [
    'docs/../README.md',
    'docs/private/notes.md',
    'docs/course-materials.md',
    'notes/diary.md',
    'src/app.ts',
    'dist/docs/public.md',
  ]) {
    assert.equal(isDocumentPath(path), false)
  }
  for (const logo of [
    '../assets/logo.png',
    '//external.example/logo.png',
    'https://user:password@example.org/logo.png',
    'javascript:alert(1)',
  ]) {
    assert.throws(() =>
      readMetadata(
        JSON.stringify({ logo }),
        'https://github.com/airanluo-dot/Sunrise',
        'a'.repeat(40),
        'origin.json',
      ),
    )
  }
  const valid = (await sync()).snapshot
  assert.doesNotThrow(() => assertSnapshot(valid))
  assert.throws(() => assertSnapshot({ ...valid, extra: 'injected' }))
  const changed = structuredClone(valid)
  changed.projects[0].commits[0].url = 'https://foreign.example/commit/123'
  assert.throws(() => assertSnapshot(changed))
})

test('瞬时网络错误、服务退避、限流与无权限跨库 Actions 的只读匿名回退', async () => {
  const waits: number[] = []
  const auth: boolean[] = []
  const sequence = [
    new Response(null, { status: 429, headers: { 'retry-after': '2' } }),
    new Response(null, { status: 503 }),
    new Response('Resource not accessible by integration', { status: 403 }),
    Response.json({ ok: true }),
  ]
  const api = new GitHub({
    token: 'synthetic',
    retries: 3,
    sleep: async (ms) => {
      waits.push(ms)
    },
    fetch: async (_url, init) => {
      auth.push(new Headers(init?.headers).has('authorization'))
      return sequence.shift()!
    },
  })
  const url = '/repos/airanluo-dot/Sunrise/actions/runs'
  assert.deepEqual(await api.get(url, (r) => r, { id: 55 }), { ok: true })
  assert.ok(waits[0] >= 2000 && waits[1] >= 2000)
  assert.deepEqual(auth, [true, true, true, false])
  await assert.rejects(
    api.get('https://other.example/repo', (r) => r, { id: 55 }),
    RequestError,
  )
  const blocked = new GitHub({
    fetch: async () =>
      new Response(null, {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Date.now() / 1000 + 3600) },
      }),
  })
  await assert.rejects(
    blocked.get(url, (r) => r, { id: 55 }),
    RequestError,
  )
  await assert.rejects(
    blocked.get(url, (r) => r, { id: 55 }),
    RequestError,
  )
  assert.equal(blocked.stats.requests, 1)
})

test('真正空仓库 size=0、pushed_at 非空及 HTTP 409 不误报同步失败，首个提交可补齐', async (t) => {
  const { sync, gh } = await fixture(t)
  gh.repo.size = 0
  gh.intercept = (url) =>
    url.pathname.endsWith('/commits')
      ? Response.json({ message: 'Git Repository is empty.' }, { status: 409 })
      : undefined
  const empty = await sync()
  assert.equal(empty.report.status, 'success')
  assert.ok(empty.snapshot.projects[0].pushedAt)
  assert.deepEqual(empty.snapshot.projects[0].commits, [])
  assert.equal(empty.snapshot.projects[0].readme, null)
  assert.doesNotMatch(gh.requests.join('\n'), /\/git\/|\/branches|\/tags|\/actions\//)
  gh.intercept = undefined
  const first = await sync(1)
  assert.equal(first.report.status, 'success')
  assert.equal(first.snapshot.projects[0].readme?.title, 'Sunrise')
  gh.intercept = (url) =>
    url.pathname.endsWith('/commits') ? new Response(null, { status: 409 }) : undefined
  const conflict = await sync(2)
  assert.equal(conflict.report.status, 'partial')
  assert.deepEqual(conflict.snapshot.projects[0].commits, first.snapshot.projects[0].commits)
})

test('已公开仓库改名并被同名新 ID 复用时，保留旧品牌与旧路径所属身份', async (t) => {
  const { sync, gh } = await fixture(t)
  const { enrich } = await import('../scripts/enrich.ts')
  gh.repo.id = 1326860542
  gh.repo.name = 'DropSpace'
  gh.files.set('README.md', '# Legacy work')
  const original = enrich((await sync()).snapshot).projects[0]
  assert.match(original.metadata.logo!, /dropspace\.png/i)
  gh.repo.name = 'DropSpaceNext'
  gh.other.push(gh.repository(1600000000, 'DropSpace'))
  const now = enrich((await sync(1)).snapshot)
  const renamed = now.projects.find((p) => p.id === gh.repo.id)!
  const newcomer = now.projects.find((p) => p.name === 'DropSpace')!
  assert.equal(renamed.metadata.logo, original.metadata.logo)
  assert.deepEqual(renamed.aliases, ['dropspace'])
  assert.equal(newcomer.slug, 'dropspace-1600000000')
  assert.deepEqual(newcomer.aliases, [])
  assert.equal(newcomer.readme, null)
  assert.equal(newcomer.metadata.logo, undefined)
  assert.equal(newcomer.metadata.features, undefined)
})

test('仓库单独可见性核验拒绝时不访问内容，不缓存清单中的过时资料', async (t) => {
  const { sync, gh, cached, state } = await fixture(t)
  await sync()
  for (const response of [
    Response.json({ ...gh.repo, private: true, visibility: 'private' }),
    new Response(null, { status: 404 }),
  ]) {
    gh.requests.length = 0
    gh.intercept = (url) => (url.pathname.endsWith('/Sunrise') ? response : undefined)
    const hidden = await sync(1)
    assert.equal(hidden.report.status, 'partial')
    assert.equal(hidden.snapshot.projects.length, 0)
    assert.doesNotMatch((await state()) + (await cached()), /Sunrise|公开使用说明/)
    assert.doesNotMatch(gh.requests.join('\n'), /Sunrise\//)
  }
  gh.intercept = undefined
  assert.equal((await sync(2)).snapshot.projects.length, 1)
})

test('Release 端点权限错误保留已核实版本；重新设为草稿或无发布时间时移除', async (t) => {
  const { gh, sync, state, cached } = await fixture(t)
  gh.releases = [gh.release(1, 'v1.0.0')]
  await sync()
  for (const status of [403, 404]) {
    gh.intercept = (url) => (url.pathname.endsWith('/releases') ? new Response(null, { status }) : undefined)
    const failed = await sync(1)
    assert.equal(failed.report.status, 'partial')
    assert.equal(failed.snapshot.projects[0].releases[0].tag, 'v1.0.0')
  }
  gh.intercept = (url) =>
    url.pathname.endsWith('/releases')
      ? Response.json([
          { ...gh.releases[0], draft: true, body: 'never show draft details' },
          { ...gh.release(2, 'v2.0.0'), published_at: null, body: 'never show unpublished details' },
        ])
      : undefined
  const hidden = await sync(2)
  assert.equal(hidden.report.status, 'success')
  assert.deepEqual(hidden.snapshot.projects[0].releases, [])
  assert.doesNotMatch((await state()) + (await cached()), /never show|Release notes v1\.0\.0/)
})

test('文档对应的是该路径最后一次提交，历史无回链的快照在下一次同步补全', async (t) => {
  const { sync, gh, state, stateDir } = await fixture(t)
  const { hash } = await import('../scripts/collect/client.ts')
  const revision = 'e'.repeat(40)
  const expected = '2026-04-01T05:03:01Z'
  gh.intercept = (url) =>
    url.pathname.endsWith('/commits') && url.searchParams.has('path')
      ? Response.json([{ sha: revision, commit: { committer: { date: expected } } }])
      : undefined
  const first = (await sync()).snapshot
  const p = first.projects[0]
  assert.notEqual(p.commits[0].sha, revision)
  assert.equal(p.readme?.changedAt, expected)
  assert.equal(p.readme?.changeUrl, p.repository + '/commit/' + revision)
  assert.equal(p.docs[0].changeUrl, p.repository + '/commit/' + revision)
  const prior = JSON.parse(await state())
  delete prior.snapshot.projects[0].readme.changeUrl
  delete prior.snapshot.projects[0].docs[0].changeUrl
  delete prior.version
  prior.sum = hash(prior.snapshot)
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(prior))
  gh.requests.length = 0
  const next = await sync(1)
  assert.ok(gh.requests.some((u) => u.includes('&path=README.md')))
  assert.equal(next.snapshot.projects[0].readme?.changeUrl, p.readme?.changeUrl)
  assert.equal(next.snapshot.projects[0].docs[0].changeUrl, p.docs[0].changeUrl)
  assert.equal(next.fingerprint, fingerprint(first))
})

test('强制刷新绕过所有条件缓存，单文件变化时其余 Markdown 不需要重新下载', async (t) => {
  const { sync, gh, at, stateDir } = await fixture(t)
  await sync()
  gh.head = 'update-faq-only'
  gh.files.set('docs/FAQ.md', '# FAQ\n\n新增问题说明')
  gh.requests.length = 0
  const second = await sync(1)
  assert.equal(second.snapshot.projects[0].docs[0].markdown, '# FAQ\n\n新增问题说明')
  assert.equal(gh.requests.filter((p) => p.includes('git/blobs/')).length, 1)
  gh.requests.length = 0
  const forced = await collect({ stateDir, fetch: gh.fetch, now: at(2), force: true })
  assert.equal(gh.requests.filter((p) => p.includes('git/blobs/')).length, 2)
  assert.equal(forced.changed, false)
})

test('限额紧张时优先公开性确认和关键版本，API 指示二级限流时不反复请求', async (t) => {
  const { sync, gh } = await fixture(t)
  gh.releases = [gh.release(1, 'v1.0.0')]
  gh.other.push(gh.repository(59, 'Night'))
  gh.intercept = (url) =>
    url.pathname.endsWith('/tags') && url.pathname.includes('/Night/')
      ? Response.json([], { headers: { 'x-ratelimit-remaining': '3' } })
      : undefined
  const partial = await sync()
  assert.equal(partial.report.status, 'partial')
  assert.ok(partial.report.warnings.some((w) => w.includes('配额')))
  assert.equal(partial.snapshot.projects.find((p) => p.id === 55)?.releases[0].tag, 'v1.0.0')
  assert.equal(gh.requests.filter((r) => r.startsWith('/users/')).length, 4)
  gh.intercept = undefined
  assert.equal((await sync(1)).report.status, 'success')
  const client = new GitHub({
    fetch: async () =>
      Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }),
  })
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      client.get('/repos/airanluo-dot/Sunrise', (r) => r, { id: 55 }),
      RequestError,
    )
  assert.equal(client.stats.requests, 1)
})

test('对 100 条无 Link 页仍补取下一页，发布草稿过滤不截断其余分页', async (t) => {
  const { sync, gh } = await fixture(t)
  gh.releases = Array.from({ length: 101 }, (_, i) => gh.release(i + 1, 'v1.0.' + i))
  gh.releases[0].draft = true
  gh.intercept = (url) =>
    url.pathname.endsWith('/releases')
      ? Response.json(
          url.searchParams.get('page') === '1' ? gh.releases.slice(0, 100) : gh.releases.slice(100),
        )
      : undefined
  const result = await sync()
  assert.equal(result.report.status, 'success')
  assert.equal(result.snapshot.projects[0].releases.length, 100)
  assert.equal(result.snapshot.projects[0].latestReleaseId, 101)
})

test('公开目录被安装令牌权限拒绝时只有公开 GET 走匿名回退；不扩大失败权限', async (t) => {
  const { gh, stateDir, cached, state, at } = await fixture(t)
  const auth: boolean[] = []
  gh.intercept = (url, headers) => {
    if (!url.pathname.startsWith('/users/')) return
    auth.push(headers.has('authorization'))
    if (headers.has('authorization'))
      return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 })
  }
  const out = await collect({
    stateDir,
    token: 'synthetic-credential-never-store',
    fetch: gh.fetch,
    now: at(0),
  })
  assert.equal(out.report.status, 'success')
  assert.deepEqual(auth, [true, false, false])
  assert.doesNotMatch((await cached()) + (await state()), /synthetic-credential-never-store|Authorization/)
})

test('成功构建按公开运行更新时间选取，跳过其他仓库或身份未明确的运行', async (t) => {
  const { gh, sync, at } = await fixture(t)
  const common = {
    name: 'Windows CI',
    head_branch: 'main',
    head_sha: 'a'.repeat(40),
    status: 'completed',
    conclusion: 'success',
    head_repository: { id: gh.repo.id },
  }
  gh.runs = [
    { ...common, id: 50, updated_at: at(-1).toISOString() },
    { ...common, id: 49, updated_at: at(-3).toISOString() },
    { ...common, id: 47, updated_at: at(0).toISOString() },
    { ...common, id: 61, updated_at: at(1).toISOString(), head_repository: { id: 1234 } },
    { ...common, id: 62, updated_at: at(1).toISOString(), head_repository: null },
  ]
  const p = (await sync()).snapshot.projects[0]
  assert.equal(p.latestRun?.id, 47)
  assert.equal(p.lastSuccess?.id, 47)
})

test('公开元数据 Schema 与运行时规则一致，文档范例可用，元数据不能指定发行或下载', async () => {
  const { metadataContract } = await import('../scripts/collect/metadata.ts')
  const schema = JSON.parse(await readFile(new URL('../docs/origin.schema.json', import.meta.url), 'utf8'))
  assert.deepEqual(schema, JSON.parse(JSON.stringify(metadataContract())))
  const tutorial = await readFile(new URL('../docs/collection.md', import.meta.url), 'utf8')
  const sample = JSON.parse(tutorial.split('```json\n')[1].split('\n```')[0])
  const repo = 'https://github.com/airanluo-dot/Sunrise'
  const revision = 'a'.repeat(40)
  const parsed = readMetadata(
    JSON.stringify({ ...sample, releases: [{ id: 100 }], downloads: ['https://example.com/'] }),
    repo,
    revision,
    'origin.json',
  )
  assert.equal(parsed.summary, sample.summary)
  assert.equal(parsed.features?.[0].source, repo + '/blob/' + revision + '/docs/guide.md#browse')
  assert.equal('releases' in parsed || 'downloads' in parsed || '$schema' in parsed, false)
  assert.throws(() => readMetadata('{"schema":2}', repo, revision, 'origin.json'))
})
