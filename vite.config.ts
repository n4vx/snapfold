import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'

// What the top bar prints under the wordmark, so he can tell whether the page
// in front of him is the one just deployed. The time is the part that always
// works: a CLI deploy builds on Vercel from an archive with no .git in it, so
// the commit is a bonus when the build happens somewhere that has one.
const commit = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? ''
  }
})()

// Link previews need full addresses, and this file is the only place that knows
// them at build time. Empty when nothing says where the site lives.
const siteUrl = (
  process.env.SNAPFOLD_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')
).replace(/\/+$/, '')

export default defineConfig({
  plugins: [react(), { name: 'site-url', transformIndexHtml: html => html.replaceAll('%SITE_URL%', siteUrl) }],
  define: {
    __BUILT_AT__: JSON.stringify(new Date().toISOString()),
    __COMMIT__: JSON.stringify(commit),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4321',
    },
  },
})
