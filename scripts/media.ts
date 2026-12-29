import { readdir, readFile, copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mediaKey } from '../src/lib/presentation.ts'
import type { Project } from '../src/lib/model.ts'
import { atomic } from './files.ts'

/** Only the original artwork of identities in the current public allowlist is published.
 * The public directory is recreated from scratch on every candidate build. */
export async function copyMedia(projects: Project[], dest: string) {
  const root = 'resources/media'
  const keys = new Set(['origin', ...projects.map(mediaKey).filter((s): s is string => !!s)])
  for (const folder of ['art', 'brand', 'og', 'native', 'previews']) {
    await mkdir(join(dest, folder), { recursive: true })
    for (const file of await readdir(join(root, folder))) {
      if (!keys.has(file.split(/[-.]/)[0])) continue
      await copyFile(join(root, folder, file), join(dest, folder, file))
    }
  }
  const notice = await readFile(join(root, 'brand/NOTICE.txt'), 'utf8')
  const included = ['dropspace', 'hoyopro', 'bonfire', 'novaclip', 'lifeos', 'reviewplan'].every((k) =>
    keys.has(k),
  )
  if (included) await atomic(join(dest, 'brand/NOTICE.txt'), notice)
  else {
    // Keep applicable licence text and attribution even when only a subset remains visible.
    const header = notice.slice(0, notice.indexOf('DropSpace · Apache'))
    const credits = notice
      .slice(header.length, notice.indexOf('HOYOPRO、Bonfire'))
      .split(/\n\n/)
      .filter((s) => keys.has(s.trim().split(' · ')[0].toLowerCase()))
      .join('\n\n')
    const drop = keys.has('dropspace')
      ? notice.slice(notice.indexOf('DropSpace · NOTICE'), notice.indexOf('NovaClip · LICENSE'))
      : ''
    const nova = keys.has('novaclip') ? notice.slice(notice.indexOf('NovaClip · LICENSE')) : ''
    await atomic(join(dest, 'brand/NOTICE.txt'), header + credits + '\n\n' + drop + nova)
  }
  // Icon licences travel with the original visual assets.
  const licenses = await Promise.all(
    ['@primer/octicons', 'lucide-static', '@fontsource-variable/inter'].map(async (n) => {
      const name = (await readdir('node_modules/' + n)).find((f) => f.toUpperCase().startsWith('LICENSE'))
      if (!name) throw new Error('缺少图标许可 ' + n)
      return n + '\n' + (await readFile('node_modules/' + n + '/' + name, 'utf8'))
    }),
  )
  await atomic(join(dest, 'brand/icons.txt'), licenses.join('\n\n'))
}
