import { parse } from 'smol-toml'
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import type { Dependency } from '../../src/lib/model.ts'

type Table = Record<string, unknown>
const table = (value: unknown): Table =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const nonempty = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** Only transport-independent, public GitHub names are useful to the graph. No refs, credentials or query strings. */
function github(value: string): string | undefined {
  const parts =
    /^(?:(?:git\+)?(?:https?:\/\/|git:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:|github:)([a-z\d-]{1,39})\/([\w.-]{1,100})(?:#[^\s]*)?$/i.exec(
      value,
    )
  const repo = parts?.[2]?.replace(/\.git$/i, '')
  if (!repo || repo === '.' || repo === '..') return
  return 'https://github.com/' + parts![1] + '/' + repo
}

type Add = (system: string, name: string, repository?: string) => void

function npm(manifest: Table, add: Add) {
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const [name, raw] of Object.entries(table(manifest[key]))) {
      const spec = nonempty(raw)
      if (!spec) continue
      const repo = github(spec) ?? github('github:' + spec)
      const alias = /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@.*)?$/i.exec(spec)
      // Local paths, workspaces, alternate registries and unresolved VCS declarations cannot be matched safely.
      if (!repo && !alias && /[:/\\]/.test(spec)) continue
      add('npm', alias?.[1] ?? name, repo)
    }
  }
}

function cargo(manifest: Table, add: Add) {
  const workspace = table(table(manifest.workspace).dependencies)
  for (const group of [manifest, ...Object.values(table(manifest.target)).map(table)]) {
    for (const key of ['dependencies', 'dev-dependencies', 'build-dependencies']) {
      for (const [name, raw] of Object.entries(table(group[key]))) {
        const value = table(raw).workspace === true ? workspace[name] : raw
        const spec = table(value)
        const repo = github(nonempty(spec.git))
        if (!repo && (spec.path || spec.git || spec.registry || !(nonempty(value) || spec.version))) continue
        add('Cargo', nonempty(spec.package) || name, repo)
      }
    }
  }
}

function pythonLine(raw: unknown, add: Add) {
  const line = nonempty(raw)
  const match = /^([\w.-]+)(?:\[[^\]]+\])?\s*(.*)$/.exec(line)
  if (!match || line.startsWith('-')) return
  const spec = match[2]!
  const repo = spec.startsWith('@') ? github(spec.slice(1).trim().split(/\s/)[0]!) : undefined
  if (!repo && spec && !/^[;(#<>=!~]/.test(spec)) return
  add('PyPI', match[1]!.toLowerCase().replace(/[-_.]+/g, '-'), repo)
}

function pyproject(manifest: Table, add: Add) {
  const project = table(manifest.project)
  const groups = [
    project.dependencies,
    ...Object.values(table(project['optional-dependencies'])),
    ...Object.values(table(manifest['dependency-groups'])),
  ]
  for (const group of groups) for (const item of list(group)) pythonLine(item, add)
  const poetry = table(table(manifest.tool).poetry)
  for (const group of [
    poetry.dependencies,
    poetry['dev-dependencies'],
    ...Object.values(table(poetry.group)).map((value) => table(value).dependencies),
  ]) {
    for (const [name, raw] of Object.entries(table(group))) {
      const spec = table(raw)
      const repo = github(nonempty(spec.git))
      if (name === 'python' || (!repo && (spec.path || spec.git || spec.url || spec.source))) continue
      add('PyPI', name.toLowerCase().replace(/[-_.]+/g, '-'), repo)
    }
  }
}

function nuget(content: string, add: Add) {
  if (/<!DOCTYPE|<!ENTITY/i.test(content)) return
  SyntaxValidator.validate(content)
  const xml = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    removeNSPrefix: true,
    isArray: (_, path) => path === 'Project.ItemGroup' || path === 'Project.ItemGroup.PackageReference',
  }).parse(content) as Table
  for (const group of list(table(xml.Project).ItemGroup)) {
    for (const reference of list(table(group).PackageReference)) {
      add('NuGet', nonempty(table(reference)['@_Include']))
    }
  }
}

/**
 * Extract only literal SwiftPM URLs. Tokenize before matching so a commented-out
 * dependency or a package example inside a string never becomes an edge.
 */
function swift(content: string, add: Add) {
  const tokens: string[] = []
  let depth = 0
  for (let i = 0; i < content.length;) {
    if (content.startsWith('/*', i)) {
      depth++
      i += 2
      continue
    }
    if (depth && content.startsWith('*/', i)) {
      depth--
      i += 2
      continue
    }
    if (depth) {
      i++
      continue
    }
    if (content.startsWith('//', i)) {
      const to = content.indexOf('\n', i)
      if (to === -1) break
      i = to + 1
    } else if (content[i] === '"') {
      const quote = content.startsWith('"""', i) ? '"""' : '"'
      const start = i
      i += quote.length
      while (i < content.length && !content.startsWith(quote, i)) i += content[i] === '\\' ? 2 : 1
      if (i >= content.length) return
      i += quote.length
      tokens.push(content.slice(start, i))
    } else if (/\w/.test(content[i]!)) {
      const start = i++
      while (i < content.length && /\w/.test(content[i]!)) i++
      tokens.push(content.slice(start, i))
    } else {
      if (!/\s/.test(content[i]!)) tokens.push(content[i]!)
      i++
    }
  }
  if (depth) return
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== '.' || tokens[i + 1] !== 'package' || tokens[i + 2] !== '(') continue
    for (let j = i + 3; j < Math.min(i + 32, tokens.length); j++) {
      if (['(', ')'].includes(tokens[j]!)) break
      if (tokens[j] !== 'url' || tokens[j + 1] !== ':') continue
      const value = tokens[j + 2]
      if (value?.startsWith('"') && [',', ')'].includes(tokens[j + 3]!)) {
        const repo = github(value.slice(1, -1))
        if (repo) add('SwiftPM', repo.split('/').pop()!, repo)
      }
      break
    }
  }
}

/**
 * Manifest data is untrusted. Never execute a package manager, build script,
 * import, or a dependency URI. Report declared names, not installed versions.
 */
export function parseManifest(path: string, content: string, source: string): Dependency[] {
  if (!content || content.length > 512 * 1024) return []
  const seen = new Map<string, Dependency>()
  const add: Add = (system, name, repository) => {
    if (!/^(?:@[\w.-]+\/)?[\w][\w.-]{0,213}$/.test(name) || name.length > 214) return
    const key = [system, name, repository ?? ''].join(':').toLowerCase()
    if (!seen.has(key)) seen.set(key, { system, name, source, ...(repository ? { repository } : {}) })
  }
  const filename = path.split('/').pop()!.toLowerCase()
  try {
    if (filename === 'package.json') npm(table(JSON.parse(content)), add)
    else if (filename === 'package.swift') swift(content, add)
    else if (filename === 'cargo.toml') cargo(table(parse(content)), add)
    else if (filename === 'pyproject.toml') pyproject(table(parse(content)), add)
    else if (filename === 'requirements.txt') for (const line of content.split(/\r?\n/)) pythonLine(line, add)
    else if (filename.endsWith('.csproj')) nuget(content, add)
  } catch {
    return []
  }
  return [...seen.values()]
}
