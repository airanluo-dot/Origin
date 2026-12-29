import { defineConfig } from 'astro/config'
import { BASE, ORIGIN } from './src/lib/paths.ts'

export default defineConfig({
  site: ORIGIN,
  base: BASE,
  output: 'static',
  trailingSlash: 'always',
  publicDir: './.generated/public',
  build: { format: 'directory', inlineStylesheets: 'never' },
  compressHTML: true,
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "connect-src 'self' https://api.github.com",
        "img-src 'self' data: https:",
        "media-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-src 'none'",
      ],
      styleDirective: { resources: ["'self'", { resource: "'unsafe-inline'", kind: 'attribute' }] },
    },
  },
  devToolbar: { enabled: false },
  vite: { build: { sourcemap: false } },
})
