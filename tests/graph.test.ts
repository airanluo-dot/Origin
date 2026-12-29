import assert from 'node:assert/strict'
import test from 'node:test'
import { parseManifest } from '../scripts/collect/manifests.ts'
import { buildGraph } from '../src/lib/graph.ts'
import { arrange, evidenceRows, selectGraph } from '../src/lib/graph-view.ts'
import { exampleDocument, exampleProject, exampleRelease } from './graph-fixtures.ts'

const source = 'https://github.com/example/Writer/blob/main/package.json'
const repo = 'https://github.com/example/Reader'
const deps = (path: string, value: string) => parseManifest(path, value, source)

test('Manifest parser accepts literal repository dependencies and keeps ecosystems separate', () => {
  const npm = deps(
    'app/package.json',
    JSON.stringify({
      dependencies: { alias: 'github:example/Reader#v2', react: '^18', local: 'file:../local' },
      devDependencies: { react: '^18', '@example/types': 'npm:@example/pub@1.3' },
    }),
  )
  assert.deepEqual(
    npm.map((dep) => dep.name),
    ['alias', 'react', '@example/pub'],
  )
  assert.deepEqual(npm[0], { name: 'alias', system: 'npm', source, repository: repo })
  const swift = deps(
    'Package.swift',
    [
      '// .package(url: "https://github.com/example/Ignore")',
      '/* nested /* comment */ .package(url: "https://github.com/example/Ignore") */',
      'let sample = """.package(url: "https://github.com/example/Ignore")"""',
      '.package(name: "Reader", url: "https://github.com/example/Reader.git", from: "1.0")',
      '.package(url: urlFromVariable), .package(path: "../test")',
    ].join('\n'),
  )
  assert.deepEqual(swift, [{ name: 'Reader', system: 'SwiftPM', source, repository: repo }])
  const cargo = deps(
    'Cargo.toml',
    '[dependencies]\nserde = "1"\nreader = {git="' + repo + '"}\nother={path="./dir"}',
  )
  assert.deepEqual(
    cargo.map((dep) => dep.name),
    ['serde', 'reader'],
  )
  assert.equal(cargo[1].repository, repo)
  const nuget = deps(
    'src/App.csproj',
    '<Project><ItemGroup><PackageReference Include="UI.Lib" Version="3"/><PackageReference Include="$(FromVar)"/></ItemGroup></Project>',
  )
  assert.deepEqual(nuget, [{ name: 'UI.Lib', system: 'NuGet', source }])
  const python = deps(
    'requirements.txt',
    'Py_Test[cli]==1.2\n# comment\n-r ./other\nfoo @ git+' + repo + '.git',
  )
  assert.deepEqual(
    python.map((dep) => dep.name),
    ['py-test', 'foo'],
  )
  assert.equal(python[1].repository, repo)
  assert.deepEqual(deps('pyproject.toml', '[project]\ndependencies = ["py.test>=1.0"]'), [python[0]])
})

test('Malformed or executable inputs do not produce dependency records', () => {
  assert.deepEqual(deps('test.csproj', '<!DOCTYPE x SYSTEM "file:///etc/fake"><Project/>'), [])
  assert.deepEqual(deps('package.json', '{broken'), [])
  assert.deepEqual(
    deps('package.json', '{"dependencies":{"thing":"workspace:*","test":"https://host.invalid/file.tgz"}}'),
    [],
  )
  assert.deepEqual(deps('requirements.txt', 'user @ https://name:password@github.com/org/pkg'), [])
  assert.deepEqual(deps('Cargo.toml', '[dependencies]\nfoo={registry="private",version="1"}'), [])
  assert.deepEqual(
    deps('Package.swift', '.package(url: "https://github.com/example/Reader" + privateSuffix)'),
    [],
  )
  assert.deepEqual(deps('makefile', 'echo whatever'), [])
  assert.deepEqual(deps('package.json', '{"dependencies":{"foo":"1"}}' + ' '.repeat(600_000)), [])
})

test('Only explicit evidence yields directed links; attributes stay grouped, isolated projects remain', () => {
  const x = exampleProject(1, 'Writer', {
    readme: exampleDocument(
      [
        'Reader and Other mentioned in plain text.',
        '[Link to source](https://github.com/example/Reader/blob/main/README.md)',
        '[Similar URL](https://github.com/example/OtherTest)',
        '[Fake](https://github.com.invalid/example/Other)',
        '~~~\nhttps://github.com/example/Other\n~~~',
      ].join('\n'),
    ),
    topics: ['tools'],
    platforms: ['Web'],
    language: 'TypeScript',
    dependencies: deps(
      'package.json',
      '{"dependencies":{"Other":"1","reader":"github:example/Reader","shared":"2"}}',
    ),
    releases: [exampleRelease('v1.0', 'See [Reader](https://example.org/reader/manual/)')],
  })
  const y = exampleProject(2, 'Reader', {
    metadata: { categories: ['Tools'] },
    homepage: 'https://example.org/reader/',
    platforms: ['Web'],
    languages: ['TypeScript'],
    dependencies: deps('package.json', '{"dependencies":{"shared":"^1"}}'),
  })
  const z = exampleProject(3, 'Other', { dependencies: deps('requirements.txt', 'shared==1') })
  const { links, groups, nodes } = buildGraph([x, y, z])
  assert.deepEqual(
    nodes.map((node) => node.name),
    ['Writer', 'Reader', 'Other'],
  )
  assert.deepEqual(
    links.map((link) => [link.from, link.to, link.kind]),
    [
      [1, 2, 'dependency'],
      [1, 2, 'link'],
      [1, 2, 'link'],
    ],
  )
  assert.equal(links[0].source, source)
  assert.equal(links[1].source, x.readme?.url)
  assert.equal(links[2].source, x.releases[0].url)
  assert.deepEqual(groups.map((g) => g.kind).sort(), ['language', 'platform', 'purpose', 'shared'])
  assert.ok(groups.every((g) => g.members.length === 2 && g.members.every((m) => m.source && m.id !== 3)))
})

test('Metadata links survive rename, shared document is not a technical dependency', () => {
  const documentation = [{ title: 'Guide', url: 'https://example.org/docs/common.md' }]
  const first = exampleProject(1, 'A', { metadata: { related: ['old', 'unknown', 'A'], documentation } })
  const second = exampleProject(2, 'Fresh', { aliases: ['old'], metadata: { documentation } })
  const renamed = buildGraph([first, second])
  assert.deepEqual(
    renamed.links.map((edge) => [edge.from, edge.to, edge.kind]),
    [[1, 2, 'link']],
  )
  assert.deepEqual(
    renamed.groups.map((g) => g.kind),
    ['document'],
  )
  const reclaimed = buildGraph([first, second, exampleProject(3, 'Old')])
  assert.equal(reclaimed.links[0].to, 3)
  assert.deepEqual(buildGraph([first]).links, [])
  assert.deepEqual(buildGraph([]), { schema: 2, nodes: [], links: [], groups: [] })
})

test('Search and filters resolve only evidenced neighbors, with both sources for shared dependencies', () => {
  const dependencies = deps('package.json', '{"dependencies":{"shared":"^1"}}')
  const data = buildGraph([
    exampleProject(1, 'Writer', {
      platforms: ['macOS'],
      language: 'Swift',
      topics: ['productivity'],
      readme: exampleDocument('[Reader](https://github.com/example/Reader)'),
      dependencies,
    }),
    exampleProject(2, 'Reader', { platforms: ['macOS'], language: 'Swift', topics: ['productivity'] }),
    exampleProject(3, 'Paired', { platforms: ['Web'], language: 'TypeScript', dependencies }),
  ])
  const cases = [
    [{ q: 'ＷＲＩｔｅｒ' }, [1]],
    [{ q: 'productivity' }, [1, 2]],
    [{ platform: 'macOS', language: 'Swift' }, [1, 2]],
    [{ relation: 'has:README' }, [1]],
    [{ relation: 'link' }, [1, 2]],
    [{ relation: 'dependency' }, []],
    [{ relation: 'shared' }, [1, 3]],
    [{ relation: 'similar' }, [1, 2]],
    [{ relation: 'shared', platform: 'macOS' }, []],
  ] as const
  for (const [filter, ids] of cases) {
    assert.deepEqual(
      selectGraph(data, filter).nodes.map((n) => n.id),
      ids,
    )
  }
  const groupIndex = data.groups.findIndex((g) => g.kind === 'purpose')
  const topical = selectGraph(data, { relation: 'group:' + groupIndex }).neighbors(1)
  assert.equal(topical.length, 1)
  assert.match(topical[0].reasons[0].label, /productivity/)
  const shared = selectGraph(data, { relation: 'shared' }).neighbors(1)
  assert.deepEqual(
    shared[0].reasons[0].sources.map((item) => item.id),
    [1, 3],
  )
  assert.equal(selectGraph(data, { q: 'Writer' }).neighbors(1).length, 2)
})

test('Large catalogs keep linear group evidence, with no coordinates or identity collisions', () => {
  for (const size of [0, 1, 2, 3, 7, 10, 11, 52, 101]) {
    const data = buildGraph(
      Array.from({ length: size }, (_, i) => exampleProject(i + 1, 'App' + i, { platforms: ['Web'] })),
    )
    const { width, height, positions } = arrange(data.nodes, 1)
    assert.equal(positions.size, size)
    assert.equal(new Set([...positions.values()].map((point) => JSON.stringify(point))).size, size)
    assert.ok([...positions.values()].every(({ x, y }) => x > 0 && y > 0 && x < width && y < height))
    assert.equal(data.groups[0]?.members.length ?? 0, size)
    assert.equal(data.links.length, 0)
    assert.equal(selectGraph(data).neighbors(1).length, Math.max(0, size - 1))
  }
})

test('An unlisted repository, ambiguous homepages and differently cased documents do not create associations', () => {
  const text = 'https://github.com/example/Hidden/docs/guide.md\n\nhttps://shared.example.org/manual/'
  const dependencies = deps('package.json', '{"dependencies":{"Hidden":"github:example/Hidden"}}')
  const data = buildGraph([
    exampleProject(1, 'One', {
      readme: exampleDocument(text + '\n\nhttps://example.org/docs/Alpha.md'),
      dependencies,
      homepage: 'https://shared.example.org',
    }),
    exampleProject(2, 'Two', {
      readme: exampleDocument(text + '\n\nhttps://example.org/docs/alpha.md'),
      dependencies,
      homepage: 'https://shared.example.org/',
    }),
  ])
  assert.deepEqual(data.links, [])
  assert.deepEqual(data.groups, [])
  assert.ok(!JSON.stringify(data).includes('Hidden'))
})

test('The detail panel consolidates repeated citations without merging different evidence types', () => {
  const projects = ['Reader', 'Writer'].map((name, i) =>
    exampleProject(i + 1, name, { languages: ['C++', 'Swift'], topics: ['tools'] }),
  )
  const proofs = selectGraph(buildGraph(projects)).neighbors(1)[0].reasons
  const rows = evidenceRows(proofs)
  assert.deepEqual(
    rows.map((row) => row.label),
    ['语言 · C++、Swift', '用途或主题 · tools'],
  )
  assert.equal(rows[0].sources.length, 2)
  assert.equal(proofs[0].label, 'C++')
})
