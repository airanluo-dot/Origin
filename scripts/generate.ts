import { rm } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { BuildState } from '../src/lib/data.ts'
import { absolute } from '../src/lib/paths.ts'
import { buildGraph } from '../src/lib/graph.ts'
import { activeArtifacts } from '../src/lib/releases.ts'
import { assertSnapshot, fingerprint } from './collect/validation.ts'
import { buildSearchIndex } from './search-index.ts'
import { copyMedia } from './media.ts'
import { metadataContract } from './collect/metadata.ts'
import { manifest } from './plan.ts'
import { subscriptions, recordsFor } from './feeds.ts'
import { atomic, jsonFile, writeJson } from './files.ts'

export async function generate(state: BuildState, dest = '.generated/public', cacheDir = '.origin/search') {
  const { snapshot, sourceSha } = state
  assertSnapshot(snapshot)
  if (fingerprint(snapshot) !== state.fingerprint) throw new Error('快照指纹不符，请重新同步。')
  const { projects } = snapshot
  if (projects.some((p) => activeArtifacts(p.artifacts).length !== p.artifacts.length))
    throw new Error('测试产物已过期，请重新同步。')
  await rm(dest, { recursive: true, force: true })
  await copyMedia(projects, dest)
  const files = recordsFor(state)
  files.set('origin-deployment.json', manifest(snapshot, sourceSha, state.fingerprint))
  const feed = subscriptions(state)
  files.set('feed.json', feed.json)
  files.set('api/v2/origin.schema.json', metadataContract())
  const references = new Map<string, string[]>()
  files.set('api/v2/search.json', await buildSearchIndex(projects, cacheDir, references))
  files.set('api/v2/graph.json', buildGraph(projects, references))
  for (const [name, value] of files) await writeJson(dest + '/' + name, value)
  await atomic(dest + '/rss.xml', feed.rss)
  await atomic(dest + '/atom.xml', feed.atom)
  await atomic(dest + '/robots.txt', 'User-agent: *\nAllow: /\nSitemap: ' + absolute('sitemap.xml') + '\n')
  await atomic(dest + '/.nojekyll', '')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = await jsonFile('.origin/site.json')
  if (!input) throw new Error('缺少已核验快照。请先运行 npm run sync。')
  await generate(input as BuildState)
}
