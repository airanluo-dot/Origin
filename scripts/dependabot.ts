/**
 * Run only the trusted copy from main. PR blobs are compared as inert data,
 * never checked out, imported, installed, or executed by this privileged job.
 * Default mode is read-only. Any uncertainty leaves the PR open for review.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const repository = 'airanluo-dot/Origin'
const repositoryId = 1512305505
const apiRoot = 'https://api.github.com/repos/' + repository
const registry = 'https://registry.npmjs.org/'
const checkName = 'Verify Origin'
const checkPath = '.github/workflows/verify.yml'
const approved = new Set([
  'prettier',
  '@types/markdown-it',
  '@types/node',
  '@types/sanitize-html',
  '@types/semver',
])
const managed = ['package.json', 'package-lock.json']
const integrity = /^sha512-[A-Za-z0-9+/]{86}==$/

type Json = Record<string, unknown>
type Options = { write?: boolean; env?: NodeJS.ProcessEnv; event?: unknown; fetch?: typeof fetch }
type Request = (path: string, merge?: Json) => Promise<unknown>
type Files = { manifest: Json; lock: Json }
type Patch = { name: string; from: string; to: string; oldRecord: Json; newRecord: Json }
type Decision =
  | { status: 'skipped'; reason: string }
  | { status: 'eligible' | 'merged'; number: number; dependency: string; from: string; to: string }

class Skip extends Error {}
function requireCondition(test: unknown, reason: string): asserts test {
  if (!test) throw new Skip(reason)
}
function object(data: unknown): Json {
  requireCondition(data && typeof data === 'object' && !Array.isArray(data), '缺少可核实的对象')
  return data as Json
}
function positive(value: unknown) {
  requireCondition(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
    '无效的 GitHub 记录标识',
  )
  return value
}
function sha(value: unknown) {
  requireCondition(typeof value === 'string' && /^[0-9a-f]{40}$/.test(value), '缺少完整的 Git 提交标识')
  return value
}
function origin(value: unknown) {
  const repo = object(value)
  requireCondition(repo.id === repositoryId && repo.full_name === repository, '仓库身份不匹配')
}
function dependabot(value: unknown) {
  const actor = object(value)
  requireCondition(
    actor.id === 49699333 && actor.login === 'dependabot[bot]' && actor.type === 'Bot',
    '非官方 Dependabot 身份',
  )
}

async function getJSON(request: typeof fetch, url: string, options: RequestInit) {
  const response = await request(url, {
    ...options,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  })
  const service = url.startsWith(registry) ? 'npm' : 'GitHub'
  requireCondition(response.ok, service + ' HTTP ' + response.status + '，未获准或无法核验')
  requireCondition(Number(response.headers.get('content-length') || 0) <= 4_000_000, '远端数据超出核验上限')
  return (await response.json()) as unknown
}

function github(options: Options, env: NodeJS.ProcessEnv): Request {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'Origin-dependency-review',
    'X-GitHub-Api-Version': '2026-03-10',
  }
  if (env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + env.GITHUB_TOKEN
  return (path, merge) => {
    if (merge) requireCondition(options.write && /^\/pulls\/[1-9]\d*\/merge$/.test(path), '禁止写入')
    return getJSON(options.fetch ?? fetch, apiRoot + path, {
      method: merge ? 'PUT' : 'GET',
      headers,
      body: merge ? JSON.stringify(merge) : undefined,
    })
  }
}

function runIdentity(run: Json) {
  origin(run.repository)
  origin(run.head_repository)
  dependabot(run.actor)
  requireCondition(
    run.event === 'pull_request' &&
      run.path === checkPath &&
      run.name === checkName &&
      run.status === 'completed' &&
      run.conclusion === 'success',
    '对应的 PR 验证工作流未成功',
  )
  requireCondition(
    typeof run.head_branch === 'string' && run.head_branch.startsWith('dependabot/npm_and_yarn/'),
    '不是同仓库的 npm Dependabot 分支',
  )
  requireCondition(Array.isArray(run.pull_requests) && run.pull_requests.length === 1, '工作流未唯一关联 PR')
  const ref = object(run.pull_requests[0])
  const head = object(ref.head)
  const base = object(ref.base)
  requireCondition(
    head.sha === run.head_sha &&
      head.ref === run.head_branch &&
      base.ref === 'main' &&
      object(head.repo).id === repositoryId &&
      object(base.repo).id === repositoryId,
    '验证提交与 PR 头不一致',
  )
  return {
    id: positive(run.id),
    attempt: positive(run.run_attempt),
    workflowId: positive(run.workflow_id),
    number: positive(ref.number),
    branch: run.head_branch,
    head: sha(head.sha),
    base: sha(base.sha),
  }
}

type Run = ReturnType<typeof runIdentity>

async function verifyRun(api: Request, run: Run) {
  const current = runIdentity(object(await api('/actions/runs/' + run.id)))
  requireCondition(isDeepStrictEqual(run, current), '验证结果已更新或与事件不一致')
  const workflow = object(await api('/actions/workflows/verify.yml'))
  requireCondition(
    workflow.id === run.workflowId &&
      workflow.path === checkPath &&
      workflow.name === checkName &&
      workflow.state === 'active',
    '无法确认验证工作流来源',
  )
  const jobs = object(await api('/actions/runs/' + run.id + '/jobs?filter=latest&per_page=100'))
  requireCondition(
    Array.isArray(jobs.jobs) &&
      jobs.jobs.length === 1 &&
      jobs.jobs.length === jobs.total_count &&
      jobs.jobs.every((raw) => {
        const job = object(raw)
        return (
          job.name === 'Validate production build' &&
          job.run_id === run.id &&
          job.head_sha === run.head &&
          job.status === 'completed' &&
          job.conclusion === 'success'
        )
      }),
    '验证任务未全部成功或不是同一提交',
  )
}

async function verifyPR(api: Request, run: Run) {
  const pr = object(await api('/pulls/' + run.number))
  const head = object(pr.head)
  const base = object(pr.base)
  dependabot(pr.user)
  origin(head.repo)
  origin(base.repo)
  requireCondition(
    pr.number === run.number &&
      pr.state === 'open' &&
      pr.draft === false &&
      pr.merged === false &&
      head.ref === run.branch &&
      head.sha === run.head &&
      base.ref === 'main' &&
      base.sha === run.base,
    'PR 已改变、关闭或尚未就绪',
  )
  requireCondition(
    pr.changed_files === 2 && pr.commits === 1 && pr.mergeable === true && pr.mergeable_state === 'clean',
    'PR 不是单次提交的干净双文件更新',
  )
  const main = object(await api('/git/ref/heads/main'))
  requireCondition(object(main.object).sha === run.base, '主分支已前进，需要重新验证')
}

async function signedCommit(api: Request, run: Run) {
  const commits = await api('/pulls/' + run.number + '/commits?per_page=2')
  requireCondition(Array.isArray(commits) && commits.length === 1, '非单一补丁提交')
  const commit = object(commits[0])
  dependabot(commit.author)
  const verification = object(object(commit.commit).verification)
  requireCondition(
    commit.sha === run.head &&
      verification.verified === true &&
      verification.reason === 'valid' &&
      Array.isArray(commit.parents) &&
      commit.parents.length === 1 &&
      object(commit.parents[0]).sha === run.base,
    '提交签名、父提交或最新基线未通过核实',
  )
}

async function tree(api: Request, ref: string) {
  const result = object(await api('/git/trees/' + ref))
  requireCondition(result.truncated === false && Array.isArray(result.tree), '不完整的 Git 文件树')
  const paths = new Map<string, Json>()
  for (const item of result.tree) {
    const entry = object(item)
    requireCondition(typeof entry.path === 'string' && !paths.has(entry.path), '无效的 Git 路径')
    paths.set(entry.path, { mode: entry.mode, type: entry.type, sha: sha(entry.sha) })
  }
  return paths
}

async function file(api: Request, node: Json | undefined) {
  requireCondition(node?.mode === '100644' && node.type === 'blob', '依赖文件类型或权限变化')
  const data = object(await api('/git/blobs/' + sha(node.sha)))
  requireCondition(
    data.sha === node.sha &&
      data.encoding === 'base64' &&
      typeof data.content === 'string' &&
      data.content.length <= 3_000_000,
    'Git 文件来源或大小不符',
  )
  const bytes = Buffer.from(data.content, 'base64')
  const id = createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
  requireCondition(bytes.length === data.size && id === node.sha, 'Git 文件内容校验失败')
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const parsed = object(JSON.parse(raw))
  // A strict round trip also rejects duplicate keys hidden by JSON.parse.
  const indent = raw.match(/^\{\n([ \t]{1,8})"/)?.[1]
  requireCondition(!!indent && JSON.stringify(parsed, null, indent) + '\n' === raw, '非标准 JSON 或重复键')
  return parsed
}

async function readPair(api: Request, run: Run) {
  const old = await tree(api, run.base)
  const next = await tree(api, run.head)
  const all = new Set([...old.keys(), ...next.keys()])
  const changed = [...all].filter((key) => !isDeepStrictEqual(old.get(key), next.get(key)))
  requireCondition(
    changed.length === 2 && managed.every((k) => changed.includes(k)),
    '含其他文件、目录或权限变更',
  )
  const read = async (entries: Map<string, Json>): Promise<Files> => ({
    manifest: await file(api, entries.get(managed[0])),
    lock: await file(api, entries.get(managed[1])),
  })
  return { before: await read(old), after: await read(next) }
}

function version(input: unknown) {
  requireCondition(
    typeof input === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(input),
    '只允许精确的正式三段式版本号',
  )
  return input
}

function checkLock(files: Files, name: string, target: string) {
  const packages = object(files.lock.packages)
  requireCondition(
    files.lock.lockfileVersion === 3 && object(object(packages['']).devDependencies)[name] === target,
    'npm 锁文件与项目声明不匹配',
  )
  for (const [path, raw] of Object.entries(packages)) {
    if (path === '') continue
    const item = object(raw)
    requireCondition(
      typeof item.resolved === 'string' &&
        item.resolved.startsWith(registry) &&
        typeof item.integrity === 'string' &&
        integrity.test(item.integrity) &&
        !item.link,
      '锁文件存在非官方来源、链接或缺失的 SHA-512 摘要',
    )
  }
  const pkg = object(packages['node_modules/' + name])
  const url = registry + name + '/-/' + name.split('/').at(-1) + '-' + target + '.tgz'
  requireCondition(
    pkg.version === target && pkg.resolved === url && !pkg.hasInstallScript,
    '版本、官方包地址或安装脚本不符合要求',
  )
  return pkg
}

function inspect(before: Files, after: Files): Patch {
  const a = object(before.manifest.devDependencies)
  const b = object(after.manifest.devDependencies)
  const changes = Object.keys(b).filter((key) => a[key] !== b[key])
  const name = changes[0]
  requireCondition(changes.length === 1 && approved.has(name), '不是白名单内的单个开发工具更新')
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    requireCondition(
      !Object.hasOwn(object(before.manifest[field] ?? {}), name),
      '工具同时被声明为直接运行依赖',
    )
  }
  const from = version(a[name])
  const to = version(b[name])
  const [major, minor, patch] = from.split('.').map(Number)
  const [newMajor, newMinor, newPatch] = to.split('.').map(Number)
  requireCondition(
    major > 0 && major === newMajor && minor === newMinor && newPatch > patch,
    '不是前进的低风险补丁版本',
  )
  const oldRecord = checkLock(before, name, from)
  const newRecord = checkLock(after, name, to)
  requireCondition(oldRecord.integrity !== newRecord.integrity, '版本已变但摘要未变')
  // Allow exactly five differences across the two complete file trees.
  const expected = structuredClone(before)
  object(expected.manifest.devDependencies)[name] = to
  const packages = object(expected.lock.packages)
  object(object(packages['']).devDependencies)[name] = to
  Object.assign(object(packages['node_modules/' + name]), {
    version: to,
    resolved: newRecord.resolved,
    integrity: newRecord.integrity,
  })
  requireCondition(isDeepStrictEqual(expected, after), '补丁附带额外包、脚本、权限、配置或依赖关系变更')
  return { name, from, to, oldRecord, newRecord }
}

async function registryCheck(patch: Patch, request: typeof fetch) {
  const { name, from, to, oldRecord, newRecord } = patch
  // No GitHub headers or caller-provided URLs cross this boundary.
  const read = async (v: string, record: Json) => {
    const url = registry + name.replace('/', '%2F') + '/' + v
    const item = object(
      await getJSON(request, url, { method: 'GET', headers: { Accept: 'application/json' } }),
    )
    const dist = object(item.dist)
    requireCondition(
      item.name === name &&
        item.version === v &&
        !item.deprecated &&
        dist.tarball === record.resolved &&
        dist.integrity === record.integrity,
      'npm 官方发布数据与锁文件不匹配或已弃用',
    )
    requireCondition(!Object.keys(object(item.scripts ?? {})).length, '工具包含未获批准的脚本')
    return item
  }
  const a = await read(from, oldRecord)
  const b = await read(to, newRecord)
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'peerDependenciesMeta',
    'bundledDependencies',
    'bundleDependencies',
    'bin',
    'engines',
    'os',
    'cpu',
  ]) {
    requireCondition(isDeepStrictEqual(a[field], b[field]), 'npm 官方包的依赖、命令或运行要求有变')
  }
}

export async function reviewPatch(options: Options = {}): Promise<Decision> {
  try {
    const env = options.env ?? process.env
    if (options.write) {
      requireCondition(
        env.GITHUB_ACTIONS === 'true' &&
          env.GITHUB_REPOSITORY === repository &&
          env.GITHUB_EVENT_NAME === 'workflow_run' &&
          env.GITHUB_REF === 'refs/heads/main' &&
          env.GITHUB_WORKFLOW_REF === repository + '/.github/workflows/patch.yml@refs/heads/main' &&
          !!env.GITHUB_TOKEN,
        '仅允许从可信主分支的 workflow_run 环境写入',
      )
    }
    const raw =
      options.event ??
      (env.GITHUB_EVENT_PATH ? JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8')) : null)
    requireCondition(raw, '本次没有 workflow_run 事件')
    const event = object(raw)
    requireCondition(event.action === 'completed', '验证尚未完成')
    origin(event.repository)
    const run = runIdentity(object(event.workflow_run))
    if (options.write) requireCondition(env.GITHUB_SHA === run.base, '当前运行未基于已验证的 main')
    const api = github(options, env)
    await verifyRun(api, run)
    await verifyPR(api, run)
    await signedCommit(api, run)
    const { before, after } = await readPair(api, run)
    const patch = inspect(before, after)
    await registryCheck(patch, options.fetch ?? fetch)
    const details = { number: run.number, dependency: patch.name, from: patch.from, to: patch.to }
    if (!options.write) return { status: 'eligible', ...details }
    // Confirm both tips again after registry I/O. GitHub also enforces the
    // exact PR head atomically at the merge endpoint.
    await verifyPR(api, run)
    const response = object(
      await api('/pulls/' + run.number + '/merge', {
        sha: run.head,
        merge_method: 'squash',
        commit_title: 'Update ' + patch.name + ' from ' + patch.from + ' to ' + patch.to,
        commit_message: 'Verified development-only patch from Dependabot (#' + run.number + ').',
      }),
    )
    requireCondition(response.merged === true, 'GitHub 未确认合并，请查看 PR')
    return { status: 'merged', ...details }
  } catch (error) {
    return {
      status: 'skipped',
      reason: error instanceof Skip ? error.message : '请求、解码或核验失败，请查看 PR',
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  console.log(JSON.stringify(await reviewPatch({ write: args.length === 1 && args[0] === '--write' })))
}
