import type { Project } from './model.ts'

/** Keep the same public identity, lifecycle flags and stale-data notice in both discovery endpoints. */
export interface DiscoveryProject {
  id: number
  name: string
  slug: string
  aliases?: string[]
  labels?: string[]
}

export function discoveryProject(p: Project): DiscoveryProject {
  const labels = [
    p.fork && 'Fork',
    p.template && '模板',
    p.archived && '已归档',
    p.stale.length > 0 && '部分资料未刷新',
  ].filter(Boolean) as string[]
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    ...(p.aliases.length ? { aliases: p.aliases } : {}),
    ...(labels.length ? { labels } : {}),
  }
}
