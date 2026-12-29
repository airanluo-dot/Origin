import { z } from 'zod'
import type { Metadata } from '../../src/lib/model.ts'
import { hasSecret, plain, safeUrl, sensitive } from './privacy.ts'

export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

/** Validate before constructing an API path. Never resolve traversal via URL normalization. */
export function safePath(path: string): boolean {
  return (
    !!path &&
    path.length <= 512 &&
    !sensitive(path) &&
    !/[\\%?#\u0000-\u001f\u007f]/.test(path) &&
    path
      .split('/')
      .every(
        (segment) =>
          segment &&
          segment !== '.' &&
          segment !== '..' &&
          (!segment.startsWith('.') || segment === '.github'),
      )
  )
}

const short = z.string().trim().min(1).max(240)
const prose = z.string().trim().min(1).max(4_096)
const link = z.object({ title: short, url: prose })
const metadataSchema = z.object({
  $schema: z.string().max(4096).optional(),
  schema: z.literal(1).optional(),
  summary: z.string().trim().min(1).max(500).optional(),
  introduction: prose.optional(),
  platforms: short.array().max(32).optional(),
  categories: short.array().max(32).optional(),
  related: short.array().max(64).optional(),
  features: z
    .array(z.object({ title: short, description: prose, source: prose.optional() }))
    .max(32)
    .optional(),
  faq: z
    .array(z.object({ question: short, answer: prose }))
    .max(64)
    .optional(),
  requirements: prose.array().max(32).optional(),
  scenarios: prose.array().max(32).optional(),
  installation: prose.array().max(32).optional(),
  documentation: link.array().max(64).optional(),
  logo: prose.optional(),
  cover: prose.optional(),
  screenshots: link.array().max(32).optional(),
})

/** Editor-facing structure. Public URL and sensitive-path checks are enforced at collection time. */
export function metadataContract() {
  return {
    ...z.toJSONSchema(metadataSchema, { target: 'draft-2020-12', io: 'input', reused: 'ref' }),
    title: 'Origin 项目元数据',
    description: '全部字段可选。采集时另行核验公开网址、相对路径及文件体积，忽略自定义发布状态。',
  }
}

/** Optional origin.json is descriptive only. It cannot change repository identity, status or releases. */
export function readMetadata(content: string, repository: string, revision: string, path: string): Metadata {
  if (hasSecret(content)) throw new Error('元数据包含敏感字段')
  const data = metadataSchema.parse(JSON.parse(content))
  const source = repository + '/blob/' + revision + '/' + encodePath(path)
  const raw =
    repository.replace('https://github.com/', 'https://raw.githubusercontent.com/') + '/' + revision + '/'
  function resolve(input: string, image = false): string {
    if (safeUrl(input)) {
      const pathname = decodeURIComponent(new URL(input).pathname)
      if (!sensitive(pathname)) return input
    } else {
      const [relative, fragment] = input.replace(/^\.\//, '').split('#', 2)
      if (
        !relative.includes(':') &&
        safePath(relative) &&
        (!image || /\.(?:png|jpg|jpeg|webp|avif|svg|gif)$/i.test(relative))
      ) {
        return (
          (image ? raw : repository + '/blob/' + revision + '/') +
          encodePath(relative) +
          (!image && fragment ? '#' + encodeURIComponent(fragment) : '')
        )
      }
    }
    throw new Error('元数据含不受支持的地址')
  }
  const output: Metadata = { source }
  if (data.summary) output.summary = plain(data.summary, 500)
  if (data.introduction) output.introduction = data.introduction
  for (const field of [
    'categories',
    'platforms',
    'scenarios',
    'requirements',
    'installation',
    'faq',
  ] as const) {
    if (data[field]?.length) Object.assign(output, { [field]: data[field] })
  }
  if (data.features?.length)
    output.features = data.features.map((f) => ({
      title: f.title,
      description: f.description,
      source: f.source ? resolve(f.source) : source,
    }))
  if (data.related?.length)
    output.related = data.related.filter(
      (value) => !sensitive(value) && (/^([\w-]+\/)?[a-z0-9_.-]+$/i.test(value) || safeUrl(value)),
    )
  if (data.logo) output.logo = resolve(data.logo, true)
  if (data.cover) output.cover = resolve(data.cover, true)
  if (data.documentation?.length)
    output.documentation = data.documentation.map((d) => ({ title: d.title, url: resolve(d.url) }))
  if (data.screenshots?.length)
    output.screenshots = data.screenshots.map((d) => ({ title: d.title, url: resolve(d.url, true) }))
  return output
}
