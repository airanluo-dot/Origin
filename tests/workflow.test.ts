import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('automation keeps deployments isolated, pinned, and follows the documented cron', async () => {
  const workflow = await readFile('.github/workflows/publish.yml', 'utf8')
  assert.match(workflow, /cron: '23 \* \* \* \*'/)
  assert.match(workflow, /cancel-in-progress: false/)
  assert.doesNotMatch(workflow, /workflow_run:|push:.*gh-pages|git push/)
  for (const job of [
    'Sync and validate',
    'Collect public projects',
    'Complete collection',
    'Partial collection',
  ])
    assert.ok(workflow.includes('name: ' + job))
  for (const name of ['publish', 'patch', 'verify']) {
    const file = await readFile('.github/workflows/' + name + '.yml', 'utf8')
    const pins = [...file.matchAll(/uses:\s+(\S+)/g)]
    assert.ok(pins.length)
    assert.ok(pins.every((m) => /^actions\/[\w/-]+@[a-f0-9]{40}$/.test(m[1])))
    assert.ok(!file.includes('pull_request_target'))
  }
})
