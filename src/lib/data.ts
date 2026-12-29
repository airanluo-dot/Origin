import { readFileSync } from 'node:fs'
import type { Snapshot, SyncReport } from './model.ts'

export type BuildState = {
  snapshot: Snapshot
  report: SyncReport
  fingerprint: string
  sourceSha: string
  runUrl?: string
  links: {
    checked: number
    cached: number
    missing: number
    unknown: number
    moved: number
    deferred: number
  }
}
export const state: BuildState = JSON.parse(readFileSync('.origin/site.json', 'utf8'))
export const { snapshot, report } = state
export const projects = snapshot.projects
export const mainProjects = projects.filter((p) => !p.archived && !p.fork && !p.template)
export const allPlatforms = [...new Set(projects.flatMap((p) => p.platforms))].sort()
