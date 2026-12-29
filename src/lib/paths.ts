export const OWNER = 'airanluo-dot'
export const REPO = 'Origin'
export const SELF_ID = 1512305505
export const ORIGIN = 'https://airanluo-dot.github.io'
export const BASE = '/Origin/'
export const SOURCE = 'https://github.com/' + OWNER + '/' + REPO
export const API = 'https://api.github.com/repos/' + OWNER + '/' + REPO
export const site = (path = '') => (path.startsWith(BASE) ? path : BASE + path.replace(/^\/+/, ''))
export const absolute = (path = '') => ORIGIN + site(path)
export const projectUrl = (p: { slug: string }) => site('projects/' + p.slug + '/')
export const releaseUrl = (p: { slug: string }, r: { id: number }) =>
  site('releases/' + p.slug + '/' + r.id + '/')
export const docUrl = (p: { slug: string }, d: { key: string }) => site('docs/' + p.slug + '/' + d.key + '/')
export const apiUrl = (p: { slug: string }) => site('api/v2/projects/' + p.slug + '.json')
export const openURL = (value?: string | null) => {
  if (!value || /[\p{Cc}\\]/u.test(value)) return undefined
  try {
    const u = new URL(value)
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return undefined
    for (const key of u.searchParams.keys())
      if (/^(?:access[_-]?token|token|key|api[_-]?key|auth|sig|signature|x-amz-.+|jwt)$/i.test(key))
        return undefined
    return u.href
  } catch {
    return undefined
  }
}
