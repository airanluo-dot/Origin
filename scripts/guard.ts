/** Last check in the Pages job. No npm installation or secret-bearing shell arguments. */
import { isEligible } from './collect/privacy.ts'
import { pathToFileURL } from 'node:url'
import { API, OWNER, SELF_ID } from '../src/lib/paths.ts'

export type Scope = Array<[number, string, boolean]>
export async function guard(input: { sha: string; projects: Scope; token?: string; fetch?: typeof fetch }) {
  if (!/^[a-f\d]{40}$/.test(input.sha)) throw new Error('缺少可信源码版本')
  const get = async (url: string) => {
    const res = await (input.fetch ?? fetch)(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(18000),
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Origin-publish-gate',
        'X-GitHub-Api-Version': '2026-03-10',
        ...(input.token ? { Authorization: 'Bearer ' + input.token } : {}),
      },
    })
    if (!res.ok) throw new Error('发布前核验失败 HTTP ' + res.status)
    return { data: (await res.json()) as any, more: /;\s*rel="next"/.test(res.headers.get('link') || '') }
  }
  const current = await get(API)
  if (current.data.id !== SELF_ID || current.data.private !== false || current.data.default_branch !== 'main')
    throw new Error('Origin 仓库身份、可见性或默认分支已变化')
  const target = new Map(input.projects.map(([id, name, archived]) => [id, { name, archived }]))
  if (!target.has(SELF_ID)) throw new Error('候选版本缺少公开的 Origin 仓库')
  for (let page = 1; page <= 100; page++) {
    const res = await get(
      'https://api.github.com/users/' +
        OWNER +
        '/repos?type=owner&sort=full_name&direction=asc&per_page=100&page=' +
        page,
    )
    if (!Array.isArray(res.data)) throw new Error('公开清单无效')
    for (const p of res.data) {
      const expected = target.get(p.id)
      if (!expected) continue
      if (!isEligible(p) || p.name !== expected.name || p.archived !== expected.archived)
        throw new Error('发布前公开范围发生变化，已阻止旧数据上线')
      target.delete(p.id)
    }
    if (!res.more) break
    if (page === 100) throw new Error('公开清单超出分页预算')
  }
  if (target.size) throw new Error('有仓库已不在公开清单中，等待下次重新采集')
  const head = await get(API + '/git/ref/heads/main')
  if (head.data.object?.sha !== input.sha) throw new Error('main 已更新，旧运行不得覆盖新版')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_REPOSITORY !== 'airanluo-dot/Origin' || process.env.GITHUB_REF !== 'refs/heads/main')
    throw new Error('仅允许从 Origin main 部署')
  await guard({
    sha: process.env.GITHUB_SHA ?? '',
    projects: JSON.parse(process.env.PUBLIC_SCOPE ?? '[]'),
    token: process.env.GITHUB_TOKEN,
  })
  console.log('已核对 main、仓库可见性及归档状态')
}
