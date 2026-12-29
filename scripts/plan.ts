import originalGallery from '../resources/heritage.json' with { type: 'json' }
import { z } from 'zod'
import { absolute } from '../src/lib/paths.ts'
import type { Snapshot } from '../src/lib/model.ts'
import { SLUG } from './collect/validation.ts'

const manifestSchema = z.object({
  schema: z.literal(2),
  sourceSha: z.string().regex(/^[\da-f]{40,64}$/),
  fingerprint: z.string().regex(/^[\da-f]{64}$/),
  updatedAt: z.iso.datetime({ offset: true }),
  projects: z.array(
    z.object({
      id: z.int().positive(),
      slug: z.string().regex(SLUG),
      aliases: z.array(z.string().regex(SLUG)),
    }),
  ),
})
export type Manifest = z.infer<typeof manifestSchema>
export function manifest(snapshot: Snapshot, sourceSha: string, fingerprint: string): Manifest {
  return manifestSchema.parse({
    schema: 2,
    sourceSha,
    fingerprint,
    updatedAt: snapshot.updatedAt,
    projects: snapshot.projects.map(({ id, slug, aliases }) => ({ id, slug, aliases })),
  })
}
export function parseManifest(input: unknown) {
  return manifestSchema.safeParse(input).data
}
export function aliasesFor(previous?: Manifest): Record<string, string[]> {
  const history: Record<string, string[]> = Object.fromEntries(
    Object.entries(originalGallery).map(([id, info]) => [id, [info.key]]),
  )
  for (const p of previous?.projects ?? [])
    history[p.id] = [...new Set([p.slug, ...p.aliases, ...(history[p.id] ?? [])])]
  return history
}
/** A successful fetch/build is not a deployment receipt. Compare only against the live marker. */
export function plan(next: Manifest, live?: Manifest) {
  const reason = !live
    ? 'unconfirmed'
    : live.sourceSha !== next.sourceSha
      ? 'source'
      : live.fingerprint !== next.fingerprint
        ? 'content'
        : 'unchanged'
  return { publish: reason !== 'unchanged', reason }
}
export async function readLive(fetcher = globalThis.fetch) {
  // No Authorization, cookies or cache keys on public Pages.
  const url = absolute('origin-deployment.json')
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetcher(url + '?ref=' + Date.now(), {
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      })
      if (res.status === 404) return
      if (res.ok) {
        const body = await res.text()
        if (body.length > 2_000_000) return
        const raw = JSON.parse(body)
        if (raw.schema === 1) return
        const parsed = parseManifest(raw)
        if (parsed) return parsed
      }
    } catch {
      /* retry without trusting the last unsuccessful candidate */
    }
    if (i < 2) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** i))
  }
  throw new Error('无法核实当前 Pages 版本，保留原部署。')
}

/** A legacy Pages site may still be serving a user-approved version. Keep its
 * candidate receipt separate. The first run after activation always compares
 * with Pages itself, including when a valid candidate already exists in cache. */
export function deliveryPlan(next: Manifest, live: Manifest | undefined, mode: string, prepared?: Manifest) {
  if (mode !== 'workflow' && mode !== 'legacy') throw new Error('无法核实当前 Pages 发布来源')
  const pending = mode === 'legacy'
  const { publish: build, reason } = plan(next, pending ? prepared : live)
  return { build, publish: build && !pending, reason, pending }
}
