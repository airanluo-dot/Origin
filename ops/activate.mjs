#!/usr/bin/env node
/**
 * One-time, owner-side activation. Requires Git, Node 24 and an existing GitHub CLI sign-in.
 * Never force-pushes, writes to another repository, removes protections or modifies billing.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const repo = 'airanluo-dot/Origin'
const url = 'https://github.com/' + repo + '.git'
const apply = process.argv.includes('--apply')
const bundle = join(root, 'Origin-2.0.bundle')
const work = existsSync(bundle) ? await mkdtemp(join(tmpdir(), 'origin-source-')) : root
function run(binary, args, cwd = root, options = {}) {
  return execFileSync(binary, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  })?.trim()
}
const api = (path, ...args) => JSON.parse(run('gh', ['api', 'repos/' + repo + path, ...args]) || 'null')
const git = (...args) => run('git', args, work)
const requireSafe = (condition, message) => {
  if (!condition) throw new Error(message)
}

async function start() {
  requireSafe(Number(process.versions.node.split('.')[0]) >= 24, '请使用 Node.js 24 或更高版本。')
  if (work !== root) run('git', ['clone', '--no-checkout', '-b', 'main', bundle, work])
  else requireSafe(resolve(git('rev-parse', '--show-toplevel')) === root, '请从完整交付包或源码仓库运行。')
  const revision = git('rev-parse', 'HEAD')
  requireSafe(/^[a-f0-9]{40}$/.test(revision), '无法识别本地版本。')
  git('cat-file', '-e', revision + ':.github/workflows/publish.yml')
  const meta = api('')
  requireSafe(
    meta.id === 1512305505 &&
      meta.private === false &&
      meta.default_branch === 'main' &&
      meta.permissions?.push,
    '请使用有权发布 Origin 的 GitHub 身份。',
  )
  const current = api('/git/ref/heads/main').object.sha
  const pages = api('/pages')
  requireSafe(
    pages.html_url === 'https://airanluo-dot.github.io/Origin/' &&
      (pages.build_type === 'workflow' || (pages.source?.branch === 'gh-pages' && pages.source.path === '/')),
    '现网域名或源分支与原站不同，请先检查 Pages 配置。',
  )
  if (current !== revision) {
    try {
      git('merge-base', '--is-ancestor', current, revision)
    } catch {
      throw new Error('远端 main 含额外更改，请先合并。不会执行强推。')
    }
  }
  console.log('Origin 当前版本', current, '候选版本', revision, 'Pages', pages.build_type)
  if (!apply) {
    console.log('只读检查完成。确认发布可执行 node ops/activate.mjs --apply')
    return
  }
  if (current !== revision) {
    run(
      'git',
      [
        '-c',
        'credential.https://github.com.helper=',
        '-c',
        'credential.https://github.com.helper=!gh auth git-credential',
        'push',
        url,
        revision + ':refs/heads/main',
      ],
      work,
      { stdio: 'inherit' },
    )
  }
  requireSafe(api('/git/ref/heads/main').object.sha === revision, '远端版本与候选版本不一致。')
  const environment = api('/environments/github-pages')
  if (environment.deployment_branch_policy?.custom_branch_policies) {
    const target = '/environments/github-pages/deployment-branch-policies'
    const branches = api(target + '?per_page=100').branch_policies
    if (!branches.some((b) => b.name === 'main' && b.type === 'branch'))
      api(target, '-X', 'POST', '-f', 'name=main', '-f', 'type=branch')
  }
  if (pages.build_type !== 'workflow') api('/pages', '-X', 'PUT', '-f', 'build_type=workflow')
  requireSafe(api('/pages').build_type === 'workflow', '无法确认 Pages 已启用 Actions。')
  const workflow = api('/actions/workflows/publish.yml')
  if (workflow.state !== 'active') api('/actions/workflows/publish.yml/enable', '-X', 'PUT')
  const latest = () =>
    api('/actions/workflows/publish.yml/runs?branch=main&head_sha=' + revision + '&per_page=5')
      .workflow_runs[0]
  let runInfo = latest()
  if (pages.build_type !== 'workflow' || !runInfo || runInfo.status === 'completed') {
    const previous = runInfo?.id
    api('/actions/workflows/publish.yml/dispatches', '-X', 'POST', '-f', 'ref=main')
    for (let i = 0; i < 30 && (!runInfo || runInfo.id === previous); i++) {
      await delay(3000)
      runInfo = latest()
    }
    requireSafe(runInfo?.id && runInfo.id !== previous, '请查看 GitHub Actions 排队记录。')
  }
  console.log('运行记录', runInfo.html_url)
  run('gh', ['run', 'watch', String(runInfo.id), '--repo', repo, '--interval', '10', '--exit-status'], root, {
    stdio: 'inherit',
  })
  run(process.execPath, ['--use-env-proxy', 'scripts/live.ts'], root, {
    env: { ...process.env, EXPECTED_SOURCE: revision },
    stdio: 'inherit',
  })
  console.log('发布与线上验证已完成。https://airanluo-dot.github.io/Origin/')
}
try {
  await start()
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  if (work !== root) await rm(work, { recursive: true, force: true })
}
