import { absolute, apiUrl, docUrl, projectUrl, releaseUrl, site, SOURCE } from '../src/lib/paths.ts'
import {
  activity,
  channelNames,
  heritage,
  history,
  plainText,
  status,
  summary,
  timeline,
} from '../src/lib/presentation.ts'
import { currentDownloads, latest, tagOnly } from '../src/lib/releases.ts'
import type { BuildState } from '../src/lib/data.ts'
import type { Project, Release } from '../src/lib/model.ts'

export const xml = (s: string) =>
  s
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

function title(p: Project, r: Release) {
  return p.name + ' ' + r.tag + ' · ' + channelNames[r.channel]
}
export function subscriptions({ snapshot }: Pick<BuildState, 'snapshot'>) {
  const records = history(snapshot.projects)
    .filter(({ r }) => r.channel !== 'component')
    .slice(0, 100)
  const items = records.map(({ p, r }) => ({
    id: 'origin-release-' + r.id,
    url: absolute(releaseUrl(p, r)),
    external_url: r.url,
    title: title(p, r),
    content_text: r.withdrawal || plainText(r.body, 800) || r.title || r.tag,
    date_published: r.publishedAt,
    date_modified: r.updatedAt,
    tags: [p.name, r.channel, ...r.platforms],
  }))
  const label = 'Origin 软件更新'
  const home = absolute('updates/')
  const rss = absolute('rss.xml')
  const atom = absolute('atom.xml')
  const json = {
    version: 'https://jsonfeed.org/version/1.1',
    title: label,
    home_page_url: home,
    feed_url: absolute('feed.json'),
    language: 'zh-CN',
    icon: absolute('brand/origin-256.png'),
    items,
  }
  return {
    json,
    rss:
      '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>' +
      '<title>' +
      label +
      '</title><description>正式版、预发行、撤回与开发构建</description><link>' +
      home +
      '</link>' +
      '<atom:link href="' +
      rss +
      '" rel="self" type="application/rss+xml"/><language>zh-CN</language>' +
      items
        .map(
          (i) =>
            '<item><guid isPermaLink="false">' +
            i.id +
            '</guid><title>' +
            xml(i.title) +
            '</title><link>' +
            xml(i.url) +
            '</link>' +
            '<pubDate>' +
            new Date(i.date_published).toUTCString() +
            '</pubDate><description>' +
            xml(i.content_text) +
            '</description>' +
            i.tags.map((tag) => '<category>' + xml(tag) + '</category>').join('') +
            '</item>',
        )
        .join('\n') +
      '</channel></rss>\n',
    atom:
      '<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">' +
      '<id>' +
      atom +
      '</id><title>' +
      label +
      '</title><link rel="self" href="' +
      atom +
      '"/><link href="' +
      home +
      '"/>' +
      '<author><name>Aren Vox</name></author><updated>' +
      snapshot.updatedAt +
      '</updated>' +
      items
        .map(
          (i) =>
            '<entry><id>urn:github:release:' +
            i.id.slice('origin-release-'.length) +
            '</id><title>' +
            xml(i.title) +
            '</title>' +
            '<link href="' +
            xml(i.url) +
            '"/><link rel="via" href="' +
            xml(i.external_url) +
            '"/><published>' +
            i.date_published +
            '</published>' +
            '<updated>' +
            i.date_modified +
            '</updated><summary>' +
            xml(i.content_text) +
            '</summary></entry>',
        )
        .join('\n') +
      '</feed>\n',
  }
}

function overview(p: Project) {
  const {
    id,
    slug,
    aliases,
    name,
    repository,
    description,
    homepage,
    homepageStatus,
    defaultBranch,
    createdAt,
    updatedAt,
    archived,
    fork,
    template,
    license,
    language,
    languages,
    platforms,
    topics,
    latestReleaseId,
    lastSuccess,
    stale,
    verifiedAt,
  } = p
  return {
    id,
    slug,
    aliases,
    name,
    repository,
    description,
    homepage,
    homepageStatus,
    defaultBranch,
    createdAt,
    updatedAt,
    archived,
    fork,
    template,
    license,
    language,
    languages,
    platforms,
    topics,
    latestReleaseId,
    lastSuccess,
    stale,
    verifiedAt,
    summary: summary(p),
    logo: p.metadata.logo ?? null,
    status: status(p),
    latestActivity: activity(p) ?? null,
    stable: latest(p, 'stable')?.tag ?? null,
    preview: latest(p, 'preview')?.tag ?? null,
    page: absolute(projectUrl(p)),
    api: absolute(apiUrl(p)),
  }
}

export function recordsFor(state: BuildState) {
  const { projects, updatedAt, owner } = state.snapshot
  const info = { schema: 2, owner, updatedAt }
  const feeds = new Map<string, unknown>()
  const descriptions = projects.map((p) => overview(p))
  feeds.set('api/v2/projects.json', { ...info, projects: descriptions })
  feeds.set('api/v2/releases.json', {
    ...info,
    releases: history(projects).map(({ p, r }) => ({
      project: p.slug,
      projectId: p.id,
      id: r.id,
      tag: r.tag,
      title: r.title,
      url: r.url,
      page: absolute(releaseUrl(p, r)),
      channel: r.channel,
      platforms: r.platforms,
      publishedAt: r.publishedAt,
      updatedAt: r.updatedAt,
      assets: r.assets.length,
    })),
  })
  feeds.set('api/v2/downloads.json', {
    ...info,
    downloads: projects.flatMap((p) =>
      currentDownloads(p).map((g) => ({
        project: p.slug,
        projectId: p.id,
        platform: g.platform,
        releaseId: g.release.id,
        tag: g.release.tag,
        channel: g.release.channel,
        url: g.release.url,
        page: absolute(releaseUrl(p, g.release)),
        assets: g.assets,
      })),
    ),
  })
  feeds.set('api/v2/activity.json', {
    ...info,
    events: timeline(projects).map(({ p, kind, title, url, date, source, note }) => ({
      project: p.slug,
      projectId: p.id,
      kind,
      title,
      url: url.startsWith('/') ? absolute(url) : url,
      date,
      source,
      note,
    })),
  })
  for (const p of projects) {
    const details = {
      ...info,
      project: {
        ...overview(p),
        metadata: p.metadata,
        dependencies: p.dependencies,
        commits: p.commits,
        branches: p.branches,
        pulls: p.pulls,
        latestRun: p.latestRun,
        tags: p.tags,
        tagOnly: tagOnly(p),
        releases: p.releases,
        artifacts: p.artifacts,
        readme: p.readme
          ? {
              title: p.readme.title,
              url: p.readme.url,
              sha: p.readme.sha,
              changedAt: p.readme.changedAt,
              changeUrl: p.readme.changeUrl,
              page: absolute(projectUrl(p)) + '#readme',
            }
          : null,
        docs: p.docs.map(({ title, url, sha, changedAt, changeUrl, key }) => ({
          title,
          url,
          sha,
          changedAt,
          changeUrl,
          page: absolute(docUrl(p, { key })),
        })),
      },
    }
    for (const slug of [p.slug, ...p.aliases]) feeds.set('api/v2/projects/' + slug + '.json', details)
  }
  feeds.set('api/v2/status.json', {
    ...info,
    sourceSha: state.sourceSha,
    fingerprint: state.fingerprint,
    collection: {
      checkedAt: state.report.checkedAt,
      lastSuccess: state.report.lastSuccess ?? null,
      status: state.report.status,
      warnings: state.report.warnings,
      run: state.runUrl ?? null,
    },
    links: state.links,
    schedule: '23 * * * *',
    workflow: SOURCE + '/actions/workflows/publish.yml',
    liveEvidence: absolute('status/'),
    note: '静态快照记录数据构建时的采集结果。最新运行与实际部署时间见状态页。',
  })
  feeds.set('api/v1/projects.json', {
    schemaVersion: 1,
    snapshotPublishedAt: updatedAt,
    projects: projects.map((p) => {
      const original = heritage(p)
      return {
        id: p.slug,
        name: p.name,
        status: status(p),
        summary: summary(p),
        introduction: p.metadata.introduction || p.description || '',
        platforms: p.platforms,
        page: absolute(projectUrl(p)),
        website: p.homepage,
        websites: p.homepage
          ? [
              { role: 'official', url: p.homepage },
              ...(original?.websites ?? []).filter((w) => w.url !== p.homepage),
            ]
          : [],
        source: p.readme?.url || p.repository,
        repository: p.repository,
        license: p.license,
        icon: p.metadata.logo ?? null,
        contentVerifiedOn: original?.contentVerifiedOn ?? p.verifiedAt.slice(0, 10),
        lastVerifiedAt: p.verifiedAt,
        stale: !!p.stale.length,
        reviewReasons: p.stale,
        scope: original?.scope ?? '',
        limitations: original?.limitations ?? [],
        features: (p.metadata.features ?? []).map((f) => ({
          title: f.title,
          description: f.description,
          evidence: [f.source || p.repository],
        })),
        releases: p.releases.map((r) => ({
          id: r.id,
          tag: r.tag,
          channel: r.channel,
          platform: r.platforms.join(' / '),
          publishedAt: r.publishedAt,
          status: r.channel === 'withdrawn' ? 'withdrawn' : p.stale.length ? 'stale' : 'published',
          source: r.url,
          summary: r.withdrawal || plainText(r.body),
          downloads: r.assets.some((a) => a.available)
            ? absolute(site('releases/' + p.slug + '/' + r.id + '/')) + '#downloads'
            : null,
        })),
      }
    }),
  })
  return feeds
}
