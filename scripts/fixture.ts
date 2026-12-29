/** Isolated, non-publishable preview for PR compatibility checks. Tests never require GitHub credentials. */
import { collect, fingerprint } from './collect/index.ts'
import { enrich } from './enrich.ts'
import { syntheticGitHub } from '../tests/collect-fixture.ts'
import { writeJson } from './files.ts'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_EVENT_NAME !== 'pull_request')
  throw new Error('仅限 PR 验证')
const gh = syntheticGitHub()
gh.repo.topics = ['macos', 'utility']
gh.files.set('README.md', '# Sunrise\n\n公开说明。\n\n## 安装\n\n请阅读 [FAQ](docs/FAQ.md)。')
gh.files.set('docs/FAQ.md', '# FAQ\n\n## 测试\n\n中文与 English 的文档。')
gh.files.set('package.json', JSON.stringify({ dependencies: { example: '^1.0.0' } }))
gh.other.push({ ...gh.repository(77, 'Daylight'), topics: ['macos', 'utility'] })
gh.releases.push(gh.release(210, 'v1.0.0'), gh.release(211, 'v1.0.1-rc.1', true))
const { snapshot, report } = await collect({ stateDir: 'test-results/fixtures', fetch: gh.fetch })
const rendered = enrich(snapshot)
await writeJson('.origin/site.json', {
  sourceSha: '0'.repeat(40),
  snapshot: rendered,
  report,
  fingerprint: fingerprint(rendered),
  links: { checked: 0, cached: 0, missing: 0, moved: 0, unknown: 0, deferred: 0 },
})
