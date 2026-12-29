/** Shared by the collector and the clean, dependency-free pre-deployment checkout. */
import { isIP } from 'node:net'
import { OWNER } from '../../src/lib/paths.ts'

export const REPO = /^[A-Za-z0-9_.-]{1,100}$/
const PRIVATE =
  /(?:^|[_. /-])(?:private|personal[-_ ]?(?:data|notes?|backups?|diary|files?|vault)|passwords?|credentials?|secrets?|diary|vault|backups?|courses?|coursework|course[-_ ]?materials?|lectures?|homework|assignments?|study[-_ ]?(?:notes?|materials?)|class[-_ ]?notes?|origin[-_ ]?(?:exclude|ignore|hidden))(?:[_. /-]|$)|(?:私人资料|课程资料|课程讲义|个人数据备份|课堂笔记|个人日记|私人仓库)/i
const SECRET =
  /(?:\bgh[pousr]_[A-Za-z\d]{20,}|github_pat_[A-Za-z\d_]{20,}|\bsk-[A-Za-z\d_-]{28,}|\bAKIA[A-Z\d]{16}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|https?:\/\/[^\s/]+:[^\s/]+@|[?&](?:token|access[_-]?token|x-amz-[a-z-]+|x-goog-[a-z-]+|sig|signature|api[_-]?key|auth|jwt|key)=[^&\s]+)/i

export function sensitive(s: string): boolean {
  return PRIVATE.test(s.replace(/([a-z])([A-Z])/g, '$1-$2')) || SECRET.test(s)
}

export function hasSecret(s: string): boolean {
  return SECRET.test(s)
}

export function plain(s: string, max = 320): string {
  return hasSecret(s)
    ? ''
    : s
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
}

export function safeUrl(value: string): boolean {
  if (value.length > 4096 || /[\u0000-\u0020\\]/.test(value) || hasSecret(value)) return false
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      host.includes('.') &&
      !isIP(host) &&
      !/(?:^|\.)(localhost|local|internal|test|invalid|lan|home)$/.test(host)
    )
  } catch {
    return false
  }
}

/** Discovery starts at the public /users API. No repo-specific request precedes this gate. */
export function isEligible(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const p = value as Record<string, unknown>
  const owner = p.owner as { login?: unknown } | undefined
  if (!(
    p.private === false &&
    p.visibility === 'public' &&
    p.disabled !== true &&
    typeof owner?.login === 'string' &&
    owner.login.toLowerCase() === OWNER &&
    typeof p.name === 'string' &&
    REPO.test(p.name) &&
    p.name !== '.' &&
    p.name !== '..' &&
    p.name.toLowerCase() !== '.github' &&
    !sensitive(p.name)
  ))
    return false
  if (typeof p.default_branch === 'string' && sensitive(p.default_branch)) return false
  if (p.full_name !== undefined && String(p.full_name).toLowerCase() !== OWNER + '/' + p.name.toLowerCase())
    return false
  if (Array.isArray(p.topics) && p.topics.some((t) => typeof t === 'string' && sensitive(t))) return false
  if (
    typeof p.description === 'string' &&
    /课程资料(?:库|仓库|备份)?|个人数据仓库|个人资料备份|私人仓库|(?:private|personal) (?:data|document|notes?|backup|coursework) (?:repo|vault|backup)|course materials? (?:repo|backup)/i.test(
      p.description,
    )
  )
    return false
  return true
}
