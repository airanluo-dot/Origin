import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Asset } from '../src/lib/model.ts'
import {
  activeArtifacts,
  classifyAsset,
  classifyRelease,
  currentDownloads,
  latest,
  releaseInstructions,
  normalizeArtifacts,
  normalizeReleases,
  normalizeTags,
  tagOnly,
  versionOf,
} from '../src/lib/releases.ts'

const repository = 'https://github.com/airanluo-dot/Example'
const day = (n: number) => '2026-01-' + String(n).padStart(2, '0') + 'T00:00:00Z'

function release(id: number, tag: string, filenames: string[] = [], publication = id) {
  const at = day(publication)
  return {
    id,
    tag_name: tag,
    name: tag,
    html_url: repository + '/releases/tag/' + encodeURIComponent(tag),
    published_at: at,
    updated_at: at,
    draft: false,
    prerelease: false,
    body: '',
    assets: filenames.map((name, i) => ({
      id: id * 20 + i,
      name,
      state: 'uploaded',
      size: 32768,
      digest: 'sha256:' + 'b'.repeat(64),
      updated_at: at,
      browser_download_url:
        repository + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(name),
    })),
  }
}

test('SemVer is parsed strictly. Original non-standard tags remain usable.', () => {
  assert.equal(versionOf('v1.6.23'), '1.6.23')
  assert.equal(versionOf('V2.1.1-beta.12+rev.2'), '2.1.1-beta.12+rev.2')
  assert.equal(versionOf('release/v1.4.2'), '1.4.2')
  assert.equal(versionOf('macos-v0.1.0-beta.2'), '0.1.0-beta.2')
  assert.equal(versionOf('client@1.0.0'), '1.0.0')
  for (const t of ['v1.0', '2026-Spring', 'v01.0.1', 'bad+1.0.2', '1.0.0-alpha.01']) {
    assert.equal(versionOf(t), null, t)
  }
  const [r] = normalizeReleases([release(1, '春分/2026-03-20')], repository)
  assert.equal(r.tag, '春分/2026-03-20')
  assert.equal(r.version, null)
  assert.equal(r.channel, 'stable')
})

test('Previews, CI-like releases and optional components cannot shadow a stable release', () => {
  const check = (tag: string, title = '') => classifyRelease(tag, title, '', false).channel
  for (const t of ['v1.2.0-beta.2', 'macos-v1.2.3-alpha.1', '2.0-rc3', 'preview-2', 'v1.0.1-special']) {
    assert.equal(check(t), 'preview', t)
  }
  for (const t of ['v2.0.0-nightly.1', 'development', 'dev.34', 'canary.9', 'snapshot-2026']) {
    assert.equal(check(t), 'development', t)
  }
  for (const tag of ['models-xx-v1', 'cuda-llama-cpp-v1', 'runtime-x64', 'dlc-test'])
    assert.equal(check(tag), 'component')
  assert.equal(check('v2', '预发布版本'), 'preview')
  assert.equal(check('v2.1.0', 'Release Candidate 2'), 'preview')
  assert.equal(classifyRelease('v2.0.0', 'Product', '正式版', true).channel, 'preview')
  assert.equal(classifyRelease('v2.0.0', 'Product', 'Beta 2 users can upgrade', false).channel, 'stable')
  assert.equal(check('v2.1.0+build.11'), 'stable')
})

test('ReviewPlan-style version reset, explicitly withdrawn preview and GitHub Latest selection', () => {
  const obsolete = {
    ...release(2, 'v1.0-build7', ['Old.dmg']),
    prerelease: true,
    name: 'App 1.0（构建 7，初版已停用）',
    body: '> [!WARNING]\n> 此初版已停止分发。请更新。',
  }
  const old = release(1, 'v1.0', ['Old.dmg'])
  const current = release(3, 'v0.1.1', ['Current-macOS27-arm64.dmg'])
  const preview = { ...release(4, 'v2.0-dev', ['Dev.dmg']), prerelease: true }
  const releases = normalizeReleases([old, obsolete, current, preview], repository)
  const project = { releases, latestReleaseId: null }
  assert.equal(releases.find((r) => r.id === 2)?.channel, 'withdrawn')
  assert.equal(releases.find((r) => r.id === 2)?.assets.length, 0)
  assert.equal(latest(project, 'stable')?.tag, 'v0.1.1')
  assert.equal(latest(project, 'preview'), undefined)
  assert.equal(latest({ ...project, latestReleaseId: 1 }, 'stable')?.tag, 'v1.0')
  assert.equal(latest({ ...project, latestReleaseId: 2 }, 'stable')?.tag, 'v0.1.1')
  assert.equal(latest({ ...project, latestReleaseId: 4 }, 'stable')?.tag, 'v0.1.1')
  assert.deepEqual(
    currentDownloads(project).map((g) => g.release.tag),
    ['v0.1.1'],
  )
  assert.equal(
    classifyRelease('v1', 'App', '> [!WARNING]\n> 此初版已停止分发。请更新。', true).channel,
    'withdrawn',
  )
  assert.equal(classifyRelease('v1', 'App', 'This release has been withdrawn.', false).channel, 'withdrawn')
  assert.equal(
    classifyRelease('v1', 'App', 'Expired links are withdrawn. 修复撤销功能', false).channel,
    'stable',
  )
})

test('Drafts, deleted releases and duplicate events never create spurious downloads', () => {
  const original = release(1, 'v1.0.0', ['Old.msi'])
  const reissued = release(7, 'v1.0.0', ['Reissue.msi'])
  const draft = { ...release(8, 'v2.0.0', ['Unpublished.apk']), draft: true }
  const unpublished = { ...release(9, 'new'), published_at: null }
  const tag = { name: original.tag_name, commit: { sha: 'a'.repeat(40) } }
  const tags = normalizeTags([tag, tag, { ...tag, name: 'only/tag' }], repository)
  const releases = normalizeReleases([original, draft, reissued, unpublished, reissued], repository)
  assert.deepEqual(
    releases.map((r) => r.id),
    [7],
  )
  assert.equal(releases[0].assets[0].name, 'Reissue.msi')
  assert.deepEqual(
    tagOnly({ tags, releases }).map((t) => t.name),
    ['only/tag'],
  )
  const deleted = { releases: normalizeReleases([draft], repository), tags, latestReleaseId: 7 }
  assert.equal(latest(deleted, 'stable'), undefined)
  assert.deepEqual(currentDownloads(deleted), [])
  assert.deepEqual(tagOnly(deleted), tags)
  assert.throws(() => normalizeReleases([{ message: 'not a release' }], repository))
  assert.throws(() => normalizeTags([{ name: 'not-a-tag' }], repository))
})

test('Platform and architecture inference uses asset names or explicit notes only', () => {
  const cases: [string, Asset['kind'], string | null, string | null][] = [
    ['Example-1.0-macOS27-arm64.dmg', 'installer', 'macOS', 'arm64'],
    ['Example-Darwin-x86_64.tar.gz', 'archive', 'macOS', 'x86_64'],
    ['App-macOS-Universal2.pkg', 'installer', 'macOS', 'universal'],
    ['App-macOS-arm64-Portable.zip', 'portable', 'macOS', 'arm64'],
    ['App-win-x64-setup.exe', 'installer', 'Windows', 'x86_64'],
    ['App-ARM64.msixbundle', 'installer', 'Windows', 'arm64'],
    ['Demo-win32.exe', 'other', 'Windows', 'x86'],
    ['Demo-linux-amd64.AppImage', 'portable', 'Linux', 'x86_64'],
    ['Demo_i386.deb', 'installer', 'Linux', 'x86'],
    ['Demo-aarch64.rpm', 'installer', 'Linux', 'arm64'],
    ['Demo-android-arm64-v8a.apk', 'installer', 'Android', 'arm64'],
    ['Example.ipa', 'installer', 'iOS', null],
    ['Example.zip', 'archive', null, null],
    ['Example-windows-macos.zip', 'archive', null, null],
    ['Example-checksums.txt', 'checksum', null, null],
    ['Example.tar.gz.sha256', 'checksum', null, null],
    ['SHA256SUMS-macos.txt', 'checksum', 'macOS', null],
    ['example-setup.exe.asc', 'checksum', null, null],
    ['example-source.zip', 'source', null, null],
    ['example-src.tar.xz', 'source', null, null],
    ['example-docs.zip', 'document', null, null],
    ['manual.pdf', 'document', null, null],
    ['manifest.json', 'metadata', null, null],
    ['model.gguf', 'other', null, null],
    ['debug-symbols.zip', 'other', null, null],
  ]
  for (const [name, kind, platform, arch] of cases) {
    assert.deepEqual(classifyAsset(name), { kind, platform, arch }, name)
  }
  const body =
    'For Windows x64 use the portable application (App.exe).\nSome other projects support macOS and Linux.'
  assert.deepEqual(classifyAsset('App.exe', body), { kind: 'portable', platform: 'Windows', arch: 'x86_64' })
  assert.equal(classifyAsset('Unmentioned.zip', body).platform, null)
})

test('A project has independent current releases per platform and channel', () => {
  const win = release(1, 'v1.3.0', ['App-x64.msix', 'SHA256SUMS.txt'])
  const mac = release(2, 'macos-v0.1.0-beta.2', ['App-arm64.dmg', 'SHA256SUMS-macos.txt'])
  const winBeta = release(3, 'v1.4.0-beta.8', ['App-x64.msix', 'SHA256SUMS.txt'])
  const component = release(4, 'models-v2', ['Model-Linux.zip'])
  const releases = normalizeReleases([winBeta, component, mac, win], repository)
  const project = { releases, latestReleaseId: 1 }
  assert.deepEqual(
    currentDownloads(project).map((g) => [g.release.tag, g.platform, g.assets.length]),
    [
      [win.tag_name, 'Windows', 2],
      [winBeta.tag_name, 'Windows', 2],
      [mac.tag_name, 'macOS', 2],
    ],
  )
  assert.equal(latest(project, 'preview')?.tag, winBeta.tag_name)
  const combo = release(5, 'v1.5.0', ['App-arm64.dmg', 'App-x64.msi', 'SHA256SUMS.txt', 'Source.zip'])
  const grouped = { releases: normalizeReleases([win, combo], repository), latestReleaseId: 5 }
  assert.equal(currentDownloads(grouped).length, 2)
  for (const group of currentDownloads(grouped)) {
    assert.equal(group.assets.length, 3)
    assert(group.assets.some((a) => a.kind === 'checksum'))
    assert(group.assets.some((a) => a.kind === 'source'))
  }
  grouped.releases[0].assets[1].available = false
  assert.deepEqual(
    currentDownloads(grouped).map((g) => g.platform),
    ['macOS'],
  )
  assert.deepEqual(
    currentDownloads({
      releases: normalizeReleases([win, release(6, 'v2')], repository),
      latestReleaseId: 6,
    }),
    [],
  )
})

test('Only uploaded, positive-sized assets in the declared release are made available', () => {
  const r = release(1, 'release/v1.0.0', [
    'App.msi',
    'Rejected.exe',
    'Shadow.exe',
    'Incomplete.dmg',
    'Zero.zip',
    'Signed.exe',
  ])
  r.assets[1].browser_download_url = 'https://github.com.evil.example/test.exe'
  r.assets[2].browser_download_url = r.assets[0].browser_download_url
  r.assets[3].state = 'starter'
  r.assets[4].size = 0
  r.assets[5].browser_download_url += '?signature=not-for-publication'
  const [normalized] = normalizeReleases([r], repository)
  assert.deepEqual(
    normalized.assets.map((a) => a.name),
    ['App.msi'],
  )
  assert.equal(normalized.assets[0].digest, r.assets[0].digest)
  assert.throws(() => normalizeReleases([{ ...r, html_url: repository + '/issues/1' }], repository))
})

test('CI artifacts require login, have actual expiry and cannot appear as a published release', () => {
  const raw = {
    id: 101,
    name: 'App-arm64-dev',
    expired: false,
    expires_at: day(8),
    created_at: day(1),
    size_in_bytes: 10,
    workflow_run: { id: 1001 },
  }
  const artifacts = normalizeArtifacts(
    [
      raw,
      raw,
      { ...raw, id: 102, expired: true },
      { ...raw, id: 103, expires_at: day(2) },
      { ...raw, id: 104, name: 'github-pages' },
      { ...raw, id: 105, expires_at: null },
      { ...raw, id: 106, workflow_run: null },
    ],
    repository,
    new Date(day(2)),
  )
  assert.equal(artifacts.length, 1)
  assert.deepEqual(artifacts[0], {
    id: 101,
    name: raw.name,
    requiresLogin: true,
    size: 10,
    expiresAt: day(8),
    createdAt: day(1),
    runUrl: repository + '/actions/runs/1001',
    url: repository + '/actions/runs/1001/artifacts/101',
  })
  assert.deepEqual(activeArtifacts(artifacts, new Date(day(8))), [])
  const project = { releases: [], artifacts, latestReleaseId: null }
  assert.equal(latest(project, 'stable'), undefined)
  assert.deepEqual(currentDownloads(project), [])
})

test('System, installation and warning evidence comes from the selected release only', () => {
  const extract = (body: string) => releaseInstructions({ body, channel: 'stable' })
  const mac = extract(
    '**正式版 · Apple Silicon · macOS 27 或更高版本**\n\n### 安装与更新\n\n首次安装请下载 **App.dmg**，将 App 拖到「应用程序」。\n\n应用未经 Apple Developer ID 签名和公证。',
  )
  assert.deepEqual(mac.requirements, ['正式版 · Apple Silicon · macOS 27 或更高版本'])
  assert.deepEqual(mac.installation, ['首次安装请下载 App.dmg，将 App 拖到「应用程序」。'])
  assert.deepEqual(mac.warnings, ['应用未经 Apple Developer ID 签名和公证。'])
  const windows = extract(
    'For Windows x64 build 20348 or later, choose the installer (AppSetup.exe). Windows may flag unsigned downloads.',
  )
  assert.deepEqual(windows.requirements, ['For Windows x64 build 20348 or later'])
  assert.deepEqual(windows.installation, ['choose the installer (AppSetup.exe).'])
  assert.deepEqual(windows.warnings, ['Windows may flag unsigned downloads.'])
  const table = extract(
    '| 平台 | 软件 |\n| --- | --- |\n| Windows 11 x64 | [安装程序](https://example.org/app.exe) |\n| macOS · Apple Silicon | App |',
  )
  assert.deepEqual(table.requirements, ['Windows 11 x64', 'macOS · Apple Silicon'])
  const problem = extract(
    '**已知问题**\n\n服务器返回 HTTP 403，写入 0 字节。该样例仍未通过验收。[来源](https://example.org/check)',
  )
  assert.deepEqual(problem.warnings, ['服务器返回 HTTP 403，写入 0 字节。该样例仍未通过验收。'])
  assert.deepEqual(
    extract('<!-- requires a newer platform -->\n\n<script>请安装</script>\n\n~~~\n请下载安装\n~~~'),
    { requirements: [], installation: [], warnings: [] },
  )
  assert.deepEqual(
    releaseInstructions({ body: '请下载并安装。', withdrawal: '已停止分发', channel: 'withdrawn' }),
    { requirements: [], installation: [], warnings: ['已停止分发'] },
  )
})

test('Case and platform suffixes cannot create duplicate current groups and conflicting labels are excluded', () => {
  const legacy = release(1, 'v1.0.0', ['App.zip'])
  const previous = release(2, 'v1.1.0', ['Old-macos-x64.zip'])
  const current = release(3, 'v1.2.0', [
    'App-DARWIN-x86_64.zip',
    'App-macOS27-arm64.dmg',
    'App-Darwin-win64.zip',
    'App.zip',
  ])
  const releases = normalizeReleases([legacy, previous, current], repository)
  releases[0].assets[0].platform = 'darwin'
  releases[0].assets[1].platform = 'macOS 27'
  releases[1].assets[0].platform = 'MACOS'
  const groups = currentDownloads({ releases, latestReleaseId: null })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].platform, 'macOS')
  assert.deepEqual(
    groups[0].assets.map((a) => a.name),
    ['App-DARWIN-x86_64.zip', 'App-macOS27-arm64.dmg'],
  )
  releases[0].assets[0].platform = 'Windows'
  assert.deepEqual(
    currentDownloads({ releases, latestReleaseId: null })[0].assets.map((a) => a.name),
    ['App-macOS27-arm64.dmg'],
  )
  assert.equal(classifyAsset('AppSetup.exe', 'Windows x64 downloads are unsigned.').arch, 'x86_64')
  assert.equal(classifyAsset('App-arm64.dmg', 'Windows x64 downloads are unsigned.').arch, 'arm64')
})

test('Withdrawal beats duplicate same-clock data and a later genuine republication can restore the tag', () => {
  const original = release(1, 'v1.0.0', ['Original.msi'])
  const revoked = { ...original, name: '[撤回] 旧版' }
  const releases = normalizeReleases([original, revoked], repository)
  assert.equal(releases[0].channel, 'withdrawn')
  assert.deepEqual(releases[0].assets, [])
  assert.deepEqual(currentDownloads({ releases, latestReleaseId: 1 }), [])
  const fixed = release(2, original.tag_name, ['Replacement.msi'])
  const restored = normalizeReleases([original, revoked, fixed], repository)
  assert.equal(restored.length, 1)
  assert.equal(
    currentDownloads({ releases: restored, latestReleaseId: 2 })[0].assets[0].name,
    'Replacement.msi',
  )
})

test('Multi-platform installation notes stay with their target and retain shared safety warnings', () => {
  const source = {
    body: '| 平台 | 软件 |\n| --- | --- |\n| Windows 11 x64 | 安装包 |\n| macOS · Apple Silicon | App |\n\nWindows 便携版请解压整个文件夹。\n\n> [!WARNING]\n> 请使用校验清单。',
    channel: 'preview' as const,
  }
  const mac = releaseInstructions(source, 'macOS')
  const win = releaseInstructions(source, 'Windows')
  assert.deepEqual(mac.requirements, ['macOS · Apple Silicon'])
  assert.deepEqual(win.requirements, ['Windows 11 x64'])
  assert.deepEqual(win.installation, ['Windows 便携版请解压整个文件夹。'])
  assert.deepEqual(mac.installation, [])
  assert.deepEqual(mac.warnings, ['请使用校验清单。'])
  assert.deepEqual(win.warnings, mac.warnings)
})

test('Unclassified current archives cannot promote a previous platform-specific binary', () => {
  const old = release(1, 'v1.0.0', ['Example.msi'])
  const current = release(2, 'v1.1.0', ['Example.zip'])
  const releases = normalizeReleases([current, old], repository)
  const groups = currentDownloads({ releases, latestReleaseId: null })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].release.tag, 'v1.1.0')
  assert.equal(groups[0].platform, null)
})
