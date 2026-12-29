/** In-memory GitHub REST fixture. Every URL must be a recognized, read-only public endpoint. */
import { createHash } from 'node:crypto'

const OWNER = 'airanluo-dot'
const CREATED = '2026-01-02T03:04:05Z'
const PUBLIC = 'https://github.com/' + OWNER + '/'
const sha = (s: string) => createHash('sha1').update(s).digest('hex')

function repository(id: number, name: string) {
  return {
    id,
    name,
    owner: { login: OWNER },
    private: false,
    visibility: 'public',
    default_branch: 'main',
    created_at: CREATED,
    updated_at: CREATED,
    pushed_at: CREATED,
    description: 'A public tool',
    archived: false,
    fork: false,
    is_template: false,
    language: 'TypeScript',
    topics: [] as string[],
    license: { spdx_id: 'MIT' },
    homepage: '',
    stargazers_count: 0,
    size: 100,
  }
}

function published(id: number, tag: string, preview: boolean, name: string) {
  const url = PUBLIC + name + '/releases/'
  const date = new Date(Date.parse(CREATED) + id * 1000).toISOString()
  return {
    id,
    tag_name: tag,
    name: tag,
    draft: false,
    prerelease: preview,
    published_at: date,
    updated_at: date,
    html_url: url + 'tag/' + tag,
    body: 'Release notes ' + tag,
    assets: [
      {
        id: 10_000 + id,
        name: 'App-arm64.dmg',
        size: 180_000,
        state: 'uploaded',
        updated_at: date,
        browser_download_url: url + 'download/' + tag + '/App-arm64.dmg',
        download_count: 0,
      },
    ],
  }
}

export function syntheticGitHub() {
  const repo = repository(55, 'Sunrise')
  const files = new Map<string, string>([
    ['README.md', '# Sunrise\n\n公开使用说明'],
    ['docs/FAQ.md', '# FAQ\n\n常见问题'],
  ])
  const api = {
    repo,
    repository,
    files,
    other: [] as ReturnType<typeof repository>[],
    releases: [] as ReturnType<typeof published>[],
    release: (id: number, tag: string, preview = false) => published(id, tag, preview, api.repo.name),
    latest: null as number | null,
    artifacts: [] as unknown[],
    tags: [] as string[],
    pulls: [] as unknown[],
    runs: [] as unknown[],
    branches: ['main'],
    requests: [] as string[],
    unchanged: 0,
    head: 'first',
    intercept: undefined as ((url: URL, headers: Headers) => Response | undefined) | undefined,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const headers = new Headers(init?.headers)
      const path = url.pathname
      api.requests.push(path + url.search)
      if (url.origin !== 'https://api.github.com' || init?.method !== 'GET' || init?.redirect !== 'manual')
        throw new Error('Unexpected API call')
      const intercepted = api.intercept?.(url, headers)
      if (intercepted) return intercepted
      const reply = (body: unknown, next = false) => {
        const etag = '"' + sha(JSON.stringify([body, next])) + '"'
        if (headers.get('if-none-match') === etag) {
          api.unchanged++
          return new Response(null, { status: 304 })
        }
        return Response.json(body, {
          headers: {
            etag,
            ...(next ? { link: '<https://foreign.example/should-never-follow>; rel="next"' } : {}),
          },
        })
      }
      const repos = [api.repo, ...api.other]
      if (path === '/users/' + OWNER + '/repos') {
        const page = Number(url.searchParams.get('page'))
        return reply(page === 1 ? [api.repo] : api.other, page === 1 && !!api.other.length)
      }
      const [name, ...rest] = path.slice(('/repos/' + OWNER + '/').length).split('/')
      const p = repos.find((r) => r.name === name)
      if (!p) return new Response(null, { status: 404 })
      const primary = api.repo.id === p.id
      const endpoint = rest.join('/')
      if (!endpoint) return reply(p)
      if (endpoint === 'languages') return reply({ TypeScript: 4567, 'C++': 8 })
      if (endpoint === 'tags')
        return reply((primary ? api.tags : []).map((name) => ({ name, commit: { sha: sha(name) } })))
      if (endpoint === 'pulls') return reply(primary ? api.pulls : [])
      if (endpoint === 'branches') return reply((primary ? api.branches : ['main']).map((name) => ({ name })))
      if (endpoint === 'releases') return reply(primary ? api.releases : [])
      if (endpoint === 'releases/latest') {
        const stable = api.releases.filter((r) => !r.draft && !r.prerelease).at(-1)
        const latest = api.releases.find((r) => r.id === api.latest) ?? stable
        return latest ? reply(latest) : new Response(null, { status: 404 })
      }
      if (endpoint === 'actions/artifacts') return reply({ artifacts: primary ? api.artifacts : [] })
      if (endpoint === 'actions/runs') return reply({ workflow_runs: primary ? api.runs : [] })
      if (endpoint === 'actions/workflows') return reply({ workflows: [] })
      if (endpoint === 'commits') {
        if (!primary) return reply([])
        const changedPath = url.searchParams.get('path')
        return reply([
          {
            sha: changedPath
              ? sha(changedPath + files.get(changedPath))
              : sha(api.head + url.searchParams.get('sha')),
            commit: {
              committer: { date: CREATED, email: 'synthetic-committer@example.invalid' },
              message: 'First line\nSecond line should never be stored',
            },
          },
        ])
      }
      if (endpoint.startsWith('git/trees/')) {
        const dirId = rest[2]
        const directories = new Set<string>([''])
        for (const path of files.keys()) {
          const parts = path.split('/')
          for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join('/'))
        }
        const dir = [...directories].find((d) => sha(api.head + d) === dirId) || ''
        const children = new Map<string, object>()
        for (const [key, content] of files) {
          const prefix = dir ? dir + '/' : ''
          if (!key.startsWith(prefix)) continue
          const [path, ...more] = key.slice(prefix.length).split('/')
          if (more.length)
            children.set(path, { type: 'tree', path, mode: '040000', sha: sha(api.head + prefix + path) })
          else
            children.set(path, {
              type: 'blob',
              path,
              mode: '100644',
              size: Buffer.byteLength(content),
              sha: sha(content),
            })
        }
        return reply({ tree: [...children.values()], truncated: false })
      }
      if (endpoint.startsWith('git/blobs/')) {
        const content = [...files.values()].find((c) => sha(c) === rest[2])
        return content === undefined
          ? new Response(null, { status: 404 })
          : reply({ sha: rest[2], encoding: 'base64', content: Buffer.from(content).toString('base64') })
      }
      throw new Error('Unrecognized endpoint ' + endpoint)
    },
  }
  return api
}
