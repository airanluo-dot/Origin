import type { Asset, Channel, Commit, Project, Release } from './model.ts'
import { latest } from './releases.ts'
import { projectUrl, releaseUrl, SELF_ID, ORIGIN, BASE } from './paths.ts'
import archive from '../../resources/heritage.json' with { type: 'json' }

export const heritage = (p: Pick<Project, 'id'>) =>
  Object.hasOwn(archive, String(p.id)) ? archive[String(p.id) as keyof typeof archive] : undefined
export const mediaKey = (p: Pick<Project, 'id'>) => (p.id === SELF_ID ? 'origin' : heritage(p)?.key)
export const localMedia = (s: string) => (s.startsWith(ORIGIN + BASE) ? s.slice(ORIGIN.length) : s)
export const unique = <T>(items: T[]) => [...new Set(items)]
export const humanList = (items: string[]) => items.join(' · ') || '暂无信息'
export const channelNames: Record<Channel, string> = {
  stable: '正式版',
  preview: '预发行版',
  component: '组件',
  development: '开发构建',
  withdrawn: '已撤回',
}
export const assetNames: Record<Asset['kind'], string> = {
  installer: '安装包',
  portable: '便携版',
  archive: '压缩包',
  checksum: '校验文件',
  source: '源码',
  document: '文档',
  metadata: '更新清单',
  other: '其他文件',
}
export function byteSize(n: number) {
  const i = Math.min(4, Math.max(0, Math.floor(Math.log(Math.max(1, n)) / Math.log(1000))))
  return (n / 1000 ** i).toFixed(i === 0 ? 0 : 1) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
const fmt = (showTime: boolean) =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(showTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const } : {}),
  })
const dateOnly = fmt(false),
  withTime = fmt(true)
export function date(value?: string | null, clock = false) {
  return value && !Number.isNaN(Date.parse(value))
    ? (clock ? withTime : dateOnly).format(new Date(value)).replaceAll('/', '.')
    : '暂无记录'
}
export function summary(p: Project) {
  return p.metadata.summary || p.description || '暂无介绍'
}
export function channelLabel(r?: Release) {
  return r ? channelNames[r.channel] : '暂无正式版'
}
export function status(p: Project) {
  if (p.archived) return '已归档'
  if (latest(p, 'stable')) return '已正式发布'
  if (latest(p, 'preview')) return '预发行阶段'
  if (p.homepage && p.homepageStatus !== 'missing') return '项目官网'
  return p.commits.length || p.pulls.length || p.branches.length ? '开发中' : '暂无发布'
}
export function kinds(p: Project) {
  const kinds = [p.fork && 'Fork', p.template && '模板', p.archived && '已归档'].filter(Boolean) as string[]
  return kinds.length ? kinds : ['自有项目']
}
export function activity(p: Project): Commit | undefined {
  return [...p.commits, ...p.branches].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0]
}
export function usableWebsite(p: Project) {
  return p.homepage && p.homepageStatus !== 'missing' ? p.homepage : undefined
}
export const history = (projects: Project[]) =>
  projects
    .flatMap((p) => p.releases.map((r) => ({ p, r })))
    .sort((a, b) => Date.parse(b.r.publishedAt) - Date.parse(a.r.publishedAt) || b.r.id - a.r.id)
export const plainText = (md: string, limit = 135) => {
  const summary = md
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/(?:^|\n)[^|\n]*\|[^\n]*\n/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/[#>*~_\x60]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return summary.length > limit ? summary.slice(0, limit) + '…' : summary
}
export interface EventItem {
  p: Project
  kind: Channel | 'docs' | 'commit' | 'branch' | 'build' | 'pull' | 'created' | 'archive'
  title: string
  date: string
  url: string
  source: string
  note?: string
  release?: Release
}
export const eventLabels = {
  ...channelNames,
  docs: '文档更新',
  commit: '默认分支',
  branch: '开发分支',
  build: '成功构建',
  pull: '拉取请求',
  created: '仓库创建',
  archive: '归档状态',
}
export function timeline(projects: Project[]): EventItem[] {
  const list: EventItem[] = []
  for (const p of projects) {
    for (const r of p.releases)
      list.push({
        p,
        kind: r.channel,
        title: r.tag,
        date: r.publishedAt,
        url: releaseUrl(p, r),
        source: r.url,
        note: r.withdrawal || plainText(r.body),
        release: r,
      })
    for (const d of p.readme ? [p.readme, ...p.docs] : p.docs) {
      if (d.changedAt)
        list.push({
          p,
          kind: 'docs',
          title: d.title,
          date: d.changedAt,
          source: d.changeUrl ?? d.url,
          url: d.url,
        })
    }
    for (const c of [...p.commits, ...p.branches])
      list.push({
        p,
        kind: c.branch === p.defaultBranch ? 'commit' : 'branch',
        title: c.title || c.sha.slice(0, 8),
        date: c.date,
        url: c.url,
        source: c.url,
        note: c.branch + ' · ' + c.sha.slice(0, 8),
      })
    for (const pr of p.pulls)
      list.push({
        p,
        kind: 'pull',
        title: (pr.draft ? '草稿 · ' : '') + pr.title,
        date: pr.updatedAt,
        url: pr.url,
        source: pr.url,
        note: pr.branch + ' · #' + pr.number,
      })
    const w = p.lastSuccess
    if (w)
      list.push({
        p,
        kind: 'build',
        title: w.name,
        date: w.date,
        source: w.url,
        url: w.url,
        note: w.branch + ' · ' + w.sha.slice(0, 8),
      })
    if (p.archived)
      list.push({
        p,
        kind: 'archive',
        title: '仓库已归档',
        date: p.updatedAt,
        source: p.repository,
        url: p.repository,
        note: '时间为仓库记录的最后更新时间',
      })
    list.push({
      p,
      kind: 'created',
      title: '创建仓库',
      date: p.createdAt,
      url: projectUrl(p),
      source: p.repository,
    })
  }
  return list.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
}
