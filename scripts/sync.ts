import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { collect, assertSnapshot, fingerprint } from './collect/index.ts'
import { enrichCached } from './enrich.ts'
import { checkLinks } from './links.ts'
import { aliasesFor, manifest, parseManifest, plan, readLive } from './plan.ts'
import { writeJson, jsonFile, sha256 } from './files.ts'
import { SOURCE } from '../src/lib/paths.ts'
import type { BuildState } from '../src/lib/data.ts'

const ci = process.env.GITHUB_ACTIONS === 'true'
const live =
  ci || process.argv.includes('--live')
    ? await readLive()
    : parseManifest(await jsonFile('.origin/local.json'))
function revision() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return sha256('Origin 2 · unversioned local copy')
  }
}
const sourceSha = revision()
const result = await collect({
  aliases: aliasesFor(live),
  token: process.env.GITHUB_TOKEN,
  force: process.argv.includes('--refresh'),
})
assertSnapshot(result.snapshot)
const { snapshot, parsed } = await enrichCached(
  result.snapshot,
  sourceSha,
  undefined,
  process.argv.includes('--refresh'),
)
const links = await checkLinks(snapshot)
assertSnapshot(snapshot)
const digest = fingerprint(snapshot)
if (live?.fingerprint === digest) snapshot.updatedAt = live.updatedAt
else snapshot.updatedAt = result.report.checkedAt
const next = manifest(snapshot, sourceSha, digest)
const decision = plan(next, live)
const state: BuildState = {
  snapshot,
  report: result.report,
  fingerprint: digest,
  sourceSha,
  links,
  ...(ci && /^\d+$/.test(process.env.GITHUB_RUN_ID ?? '')
    ? { runUrl: SOURCE + '/actions/runs/' + process.env.GITHUB_RUN_ID }
    : {}),
}
await writeJson('.origin/site.json', state)
await writeJson('.origin/candidate.json', next)
await writeJson('.origin/report.json', { ...result.report, links, parsed, ...decision })
const lines = [
  '仓库 ' +
    snapshot.projects.length +
    ' 个，发行 ' +
    snapshot.projects.reduce((n, p) => n + p.releases.length, 0) +
    ' 条，文档 ' +
    snapshot.projects.reduce((n, p) => n + p.docs.length + Number(Boolean(p.readme)), 0) +
    ' 份。',
  'GitHub 请求 ' +
    result.report.requests +
    '，缓存命中 ' +
    result.report.cached +
    '，链接检查 ' +
    links.checked +
    '，确认失效 ' +
    links.missing +
    '。',
  '采集 ' + result.report.status + '，指纹 ' + digest.slice(0, 12) + '，决策 ' + decision.reason + '。',
  '本轮重新解析 README ' + parsed + ' 份。',
  ...result.report.warnings,
]
console.log(lines.join('\n'))
if (ci && process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    'publish=' + decision.publish + '\nfingerprint=' + digest + '\nstatus=' + result.report.status + '\n',
  )
if (ci && process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    lines.map((s) => '- ' + s.replace(/[<>\n\r]/g, ' ')).join('\n') + '\n',
  )

// A checked archive or the next UTC cache epoch may update the cache without publishing a site.
const today = result.report.checkedAt.slice(0, 10)
const daily = (await jsonFile('.origin/cache-day.json')) !== today
const save = decision.publish || daily || links.checked > 0 || !!result.report.hidden
if (save) await writeJson('.origin/cache-day.json', today)
if (ci && process.env.GITHUB_OUTPUT) {
  const scope = snapshot.projects.map((p) => [p.id, p.name, p.archived])
  await appendFile(
    process.env.GITHUB_OUTPUT,
    'scope=' + JSON.stringify(scope) + '\ndaily=' + daily + '\nsave=' + save + '\n',
  )
}
