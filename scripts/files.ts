import { mkdir, rename, writeFile, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export async function jsonFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}
export async function atomic(file: string, contents: string | Buffer) {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + process.pid + '.tmp'
  await writeFile(temp, contents)
  await rename(temp, file)
}
export const writeJson = (file: string, data: unknown) => atomic(file, JSON.stringify(data) + '\n')
export const asText = (err: unknown) => (err instanceof Error ? err.message : '未知错误')
