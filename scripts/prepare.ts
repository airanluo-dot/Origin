import { jsonFile } from './files.ts'
import { generate } from './generate.ts'
import type { BuildState } from '../src/lib/data.ts'
let state = (await jsonFile('.origin/site.json')) as BuildState | undefined
if (!state && process.env.GITHUB_ACTIONS !== 'true') {
  await import('./sync.ts')
  state = (await jsonFile('.origin/site.json')) as BuildState | undefined
}
if (!state) throw new Error('自动化构建需要本轮已核验的公开数据')
await generate(state)
