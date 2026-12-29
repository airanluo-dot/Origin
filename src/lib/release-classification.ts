import parse from 'semver/functions/parse.js'
import type { Asset, AssetKind, Channel } from './model.ts'

// Match complete identifiers. "darwin" is macOS, never "win". Filenames and
// quoted source statements are evidence; the repository language is not.
const systems: [string, RegExp][] = [
  ['macOS', /(?:^|[^a-z0-9])(?:mac(?:os|osx)?|darwin|osx)(?:\d+)?(?=$|[^a-z0-9])|\.(?:dmg|pkg|mpkg|app)$/i],
  [
    'Windows',
    /(?:^|[^a-z0-9])(?:win(?:dows)?(?:32|64|11|10)?|mingw(?:32|64)?)(?=$|[^a-z0-9])|\.(?:exe|msi|msix(?:bundle)?|appx(?:bundle)?)$/i,
  ],
  [
    'Linux',
    /(?:^|[^a-z0-9])(?:linux|ubuntu|debian|fedora|centos|linuxmint|alpine|archlinux|musl)(?=$|[^a-z0-9])|\.(?:appimage|deb|rpm|snap|flatpak|flatpakref|pkg\.tar\.zst)$/i,
  ],
  ['Android', /(?:^|[^a-z0-9])android(?:\d+)?(?=$|[^a-z0-9])|\.(?:apks?|xapk|aab)$/i],
  ['iOS', /(?:^|[^a-z0-9])(?:ios|ipados)(?:\d+)?(?=$|[^a-z0-9])|\.ipa$/i],
  ['FreeBSD', /(?:^|[^a-z0-9])freebsd(?=$|[^a-z0-9])/i],
]
const processors: [string, RegExp][] = [
  ['arm64', /(?:^|[^a-z0-9])(?:aarch64|arm64(?:-v8a|ec)?|apple[ -]silicon)(?=$|[^a-z0-9])/i],
  ['x86_64', /(?:^|[^a-z0-9])(?:x86[-_]64|x64|amd64|win64|intel64|x8664)(?=$|[^a-z0-9])/i],
  ['x86', /(?:^|[^a-z0-9])(?:x86(?![-_]64)|i[3-6]86|ia32|win32)(?=$|[^a-z0-9])/i],
  ['armv7', /(?:^|[^a-z0-9])(?:armv7l?|armeabi-v7a|armhf)(?=$|[^a-z0-9])/i],
  ['riscv64', /(?:^|[^a-z0-9])riscv64(?=$|[^a-z0-9])/i],
  ['universal', /(?:^|[^a-z0-9])universal2?(?=$|[^a-z0-9])/i],
]

function unambiguous(rules: [string, RegExp][], text: string) {
  const matches = rules.filter(([, pattern]) => pattern.test(text))
  return matches.length === 1 ? matches[0][0] : null
}

export function inferPlatform(name: string) {
  return unambiguous(systems, name)
}

export function conflictingPlatforms(name: string) {
  return systems.filter(([, pattern]) => pattern.test(name)).length > 1
}

function assetKind(name: string, evidence: string): AssetKind {
  if (
    /(?:^|[._-])(?:sha[-_]?(?:1|224|256|384|512)|md5|b[23]|blake[23]|checksums?|hashes)(?:sums?)?(?=$|[._-])|\.(?:sig|asc|minisig|sigstore)$/i.test(
      name,
    )
  )
    return 'checksum'
  if (/(?:^|[._-])(?:src|sources?|source[-_]?code)(?=$|[._-])/i.test(name)) return 'source'
  if (
    /(?:^|[._-])(?:docs?|documentation|manual|readme|license|changelog|release[-_]?notes)(?=$|[._-])|\.(?:md|rst|txt|html?|pdf|epub|docx?)$/i.test(
      name,
    )
  )
    return 'document'
  if (/\.(?:json|xml|toml|ya?ml|blockmap|manifest|appinstaller|sbom|csv)$/i.test(name)) return 'metadata'
  if (
    /(?:^|[._-])(?:symbols?|debug[-_]?symbols?|pdb|dsym|cuda|cublas|worker|runtime|models?)(?=$|[._-])/i.test(
      name,
    )
  )
    return 'other'
  if (/(?:^|[._-])portable(?=$|[._-])|便携版/i.test(name)) return 'portable'
  if (/\.exe$/i.test(name)) {
    if (/(?:setup|install(?:er)?)\.exe$/i.test(name)) return 'installer'
    const before = evidence.split(name)[0].slice(-36)
    if (/portable(?: application)?\s*[(\x60\[*\s]*$|便携(?:版|程序)?\s*[（(\x60\[*\s]*$/i.test(before))
      return 'portable'
    // An EXE does not, by itself, prove that it is an installer.
    return 'other'
  }
  if (
    /\.(?:dmg|pkg|mpkg|msi|msix(?:bundle)?|appx(?:bundle)?|deb|rpm|flatpak|flatpakref|snap|apk|ipa)$/i.test(
      name,
    )
  )
    return 'installer'
  if (/\.(?:appimage|app)$/i.test(name)) return 'portable'
  if (/\.(?:zip|7z|rar|tar|tar\.(?:gz|bz2|xz|zst|lz)|tgz|txz|tbz2|tzst|apks|xapk|aab)$/i.test(name))
    return 'archive'
  return 'other'
}

export function classifyAsset(name: string, notes = ''): Pick<Asset, 'kind' | 'arch' | 'platform'> {
  // Use only statements explicitly mentioning this exact filename.
  const lines = notes.split(/\r?\n/)
  const evidence = lines.filter((line) => line.includes(name)).join('\n')
  const kind = assetKind(name, evidence)
  const packageFile = ['installer', 'portable', 'archive'].includes(kind) || /\.exe$/i.test(name)
  const platform = conflictingPlatforms(name)
    ? null
    : (inferPlatform(name) ?? (packageFile ? inferPlatform(evidence) : null))
  // Some publishers state the architecture for all downloads of one platform
  // instead of repeating it in every individual filename.
  const declaration =
    platform && packageFile
      ? lines
          .filter(
            (line) =>
              /^(?:Windows|macOS|Linux|Android)\s+(?:x64|amd64|x86_64|arm64|aarch64)\s+downloads\b/i.test(
                line,
              ) && inferPlatform(line) === platform,
          )
          .join('\n')
      : ''
  const arch =
    unambiguous(processors, name) ??
    (packageFile ? unambiguous(processors, evidence + '\n' + declaration) : null)
  return { kind, platform, arch }
}

// Keep the original tag intact. Only extract complete SemVer values and never
// coerce e.g. 1.0, build identifiers or calendar tags into a fictional x.y.z.
export function versionOf(tag: string) {
  const raw = tag.replace(/^(?:(?:release|macos|windows|linux|android|ios)[/_-]|[^/@]+@)?[vV]?/, '')
  if (!/^\d/.test(raw)) return null
  return parse(raw)?.raw ?? null
}

function withdrawn(title: string, body: string): string | undefined {
  // Avoid interpreting a release note such as "fixed withdrawn links" as a
  // retraction. Look for declarations about this release in the heading or lead.
  const heading =
    /(?:^|[\s([【（:：-])(?:withdrawn|retracted|yanked|撤回|撤销|停用|下架|停止分发)(?=$|[\s)\]】）:：-])|已(?:经)?(?:撤回|撤销|停用|下架|作废|停止分发)|请勿(?:下载|安装|使用)(?:此版|本版)?/i
  if (heading.test(title)) return title.slice(0, 160)
  const lead = body
    .slice(0, 1200)
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*!⚠️]+/u, ''))
  const declaration =
    /^(?:(?:此|本|该)(?:初版|版本|发布|构建|版|包)(?:现|已经|已)?(?:撤回|撤销|停用|下架|作废|停止分发)|(?:已撤回|已停止分发|请勿下载此版)|(?:this\s+)?(?:release|build|version)\s+(?:is\s+|has been\s+|was\s+)?(?:withdrawn|retracted|yanked)\b|(?:withdrawn|retracted|yanked)(?:[.!:\s]*$|[:!]))/i
  const line = lead.find((s) => declaration.test(s))
  return line?.split(/[。！]/)[0].slice(0, 160)
}

export function classifyRelease(tag: string, title: string, body: string, prerelease: boolean) {
  const version = versionOf(tag)
  const withdrawal = withdrawn(title, body) ?? (tag === title ? undefined : withdrawn(tag, ''))
  const label = tag + ' ' + title
  let channel: Channel
  if (withdrawal) channel = 'withdrawn'
  else if (/^(?:models?|cuda|runtime|dlc|components?|assets)[/_-]/i.test(tag)) channel = 'component'
  else if (
    /^(?:ci|build)[._/-]?\d/i.test(tag) ||
    /(?:^|[^a-z])(?:nightly|dev(?:elopment)?|canary|snapshot|experimental|unstable|continuous)(?=$|[^a-z])|开发(?:版本?|构建)|每夜构建/i.test(
      label,
    )
  )
    channel = 'development'
  else if (
    prerelease ||
    (version && parse(version)?.prerelease.length) ||
    /(?:^|[^a-z])(?:alpha|beta|rc|preview|pre|pre-release|prerelease|test(?:ing)?|insider|release candidate)(?=$|[^a-z])|内测|公测|测试版|预览版|预发布|候选版/i.test(
      label,
    )
  )
    channel = 'preview'
  else channel = 'stable'
  return { version, channel, ...(withdrawal ? { withdrawal } : {}) }
}
