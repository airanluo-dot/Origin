/** Local preview of the exact Pages directory under its production prefix. No runtime dependency on Node for Pages. */
import { createServer } from 'node:http'
import { stat, readFile } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'

const option = (key, fallback) =>
  process.argv.includes('--' + key) ? process.argv[process.argv.indexOf('--' + key) + 1] : fallback
const root = resolve(option('dir', 'dist'))
const port = Number(option('port', '4341'))
const host = option('host', '127.0.0.1')
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.gif': 'image/gif',
}
await stat(join(root, 'index.html'))
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost')
    if (!['HEAD', 'GET'].includes(req.method)) return res.writeHead(405).end()
    const path = decodeURIComponent(url.pathname)
    if (path === '/' || path === '/Origin')
      return res.writeHead(302, { location: '/Origin/' + url.search }).end()
    if (!path.startsWith('/Origin/') || path.includes('\\') || path.includes('\0'))
      return res.writeHead(404).end()
    let file = resolve(root, path.slice('/Origin/'.length))
    if (file !== root && !file.startsWith(root + sep)) return res.writeHead(404).end()
    if ((await stat(file)).isDirectory()) {
      if (!path.endsWith('/')) return res.writeHead(301, { location: url.pathname + '/' + url.search }).end()
      file = join(file, 'index.html')
    }
    const ext = extname(file)
    if (!mime[ext]) return res.writeHead(404).end()
    const data = await readFile(file)
    const gzip =
      /\bgzip\b/.test(req.headers['accept-encoding'] || '') &&
      ['.html', '.css', '.js', '.json', '.xml', '.svg', '.txt'].includes(ext)
    const body = gzip ? gzipSync(data) : data
    res.writeHead(200, {
      'Content-Type': mime[ext],
      'Content-Length': body.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(await readFile(join(root, '404.html')).catch(() => Buffer.from('Not found')))
  }
}).listen(port, host, () => console.log('Origin · http://' + host + ':' + port + '/Origin/'))
