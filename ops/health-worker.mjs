// Optional read-only HTTP probe for an independent runtime with Fetch API support.
// Responds with 503 when evidence is stale. No tokens, webhooks, writes or paid APIs.
const api = 'https://api.github.com/repos/airanluo-dot/Origin/actions/workflows/publish.yml'
const marker = 'https://airanluo-dot.github.io/Origin/origin-deployment.json'
export async function probe(transport = fetch, now = Date.now()) {
  const json = async (url) => {
    const result = await transport(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'origin-public-health' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      credentials: 'omit',
    })
    if (!result.ok) throw new Error('HTTP ' + result.status)
    return result.json()
  }
  try {
    const [workflow, runs, site] = await Promise.all([
      json(api),
      json(api + '/runs?event=schedule&branch=main&per_page=12'),
      json(marker),
    ])
    const last = runs.workflow_runs.find((r) => r.conclusion === 'success')?.updated_at
    const stale = !last || !Number.isFinite(Date.parse(last)) || now - Date.parse(last) > 3 * 3600000
    const healthy =
      workflow.state === 'active' && !stale && site.schema === 2 && /^[\da-f]{64}$/.test(site.fingerprint)
    return {
      healthy,
      state: workflow.state,
      lastSuccessfulSchedule: last ?? null,
      stale,
      siteSchema: site.schema,
    }
  } catch {
    return { healthy: false, state: 'unverified' }
  }
}
export default {
  async fetch() {
    const state = await probe()
    return Response.json(state, {
      status: state.healthy ? 200 : 503,
      headers: { 'Cache-Control': 'no-store' },
    })
  },
}
