// Render the lessons to one self-contained HTML file.
//
// The lessons compute their figures at render time from the hand histories, so
// "static" here means the numbers are frozen at the moment this ran — the page
// carries that date in its header rather than pretending to be live. Everything
// is inlined, fonts included, so the single file works opened from Files on a
// tablet, published as a page, or dropped on a host. No network at read time.
//
//   node scripts/build-lessons-page.mjs [--out dist-lessons/index.html]
//
// Needs the local server up, because that is what knows where the histories are.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const outFile = path.resolve(
  ROOT,
  args.includes('--out') ? args[args.indexOf('--out') + 1] : 'dist-lessons/index.html'
)
const PORT = process.env.PORT || 4321

// ——————————————————————————————————————————————— the hands
let data
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/data`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  data = await res.json()
} catch (err) {
  console.error(
    `Could not read the history from http://127.0.0.1:${PORT}/api/data — is the server running?\n` +
      `  start it with: npm start\n  (${err.message})`
  )
  process.exit(1)
}

// ——————————————————————————————————————————————— render
const ENTRY = `
import { renderToStaticMarkup } from 'react-dom/server'
import { LESSONS } from './src/lessons'

export function render(hands, heroNames) {
  return LESSONS.map(l => ({
    id: l.id,
    title: l.title,
    blurb: l.blurb,
    added: l.added,
    html: renderToStaticMarkup(<l.Body hands={hands} heroNames={heroNames} />),
  }))
}
`
const bundle = path.join(ROOT, 'node_modules', '.cache', 'lessons-ssr.mjs')
fs.mkdirSync(path.dirname(bundle), { recursive: true })
await esbuild.build({
  stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'tsx', sourcefile: 'ssr.tsx' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  jsx: 'automatic',
  outfile: bundle,
  // Left for Node to resolve rather than bundled. There is a stray Yarn
  // Plug'n'Play manifest above this directory (~/.pnp.cjs) that esbuild honours
  // and that refuses to hand out react-dom, so bundling React here fails on this
  // machine for reasons that have nothing to do with this repo. Node ignores the
  // manifest and finds the real node_modules, so externalising sidesteps it
  // entirely — and keeps the SSR bundle to just our own code.
  external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime'],
})
const { render } = await import(pathToFileURL(bundle).href)
const lessons = render(data.hands, data.heroNames)

// ——————————————————————————————————————————————— styles and fonts
const css = ['src/theme.css', 'src/styles/lessons.css']
  .map(f => fs.readFileSync(path.join(ROOT, f), 'utf8'))
  .join('\n')

const FONTS = [
  ['Bricolage Grotesque Variable', '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', '200 800'],
  ['Schibsted Grotesk Variable', '@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2', '400 900'],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', '400'],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', '600'],
]
const fontCss = FONTS.map(([family, rel, weight]) => {
  const b64 = fs.readFileSync(path.join(ROOT, 'node_modules', rel)).toString('base64')
  return `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format('woff2')}`
}).join('\n')

const stamp = new Date().toISOString().slice(0, 10)
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="dark">
<title>Snapfold — Lessons</title>
<style>
${fontCss}
${css}
/* ——— reading page: one column, no app chrome ——— */
body { padding: 0; }
.lp-shell { max-width: 780px; margin: 0 auto; padding: 28px 20px 80px; }
.lp-head { border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 26px; }
.lp-head .wordmark { font-size: 22px; }
.lp-head .sub { color: var(--ink-3); font-size: 12.5px; margin-top: 6px; line-height: 1.5; }
.lp-toc { display: flex; flex-direction: column; gap: 2px; margin-bottom: 34px; }
.lp-toc a {
  color: var(--ink); text-decoration: none; padding: 9px 12px; border-radius: 9px;
  border-left: 3px solid var(--gold-dim); background: var(--surface-2);
}
.lp-toc a .t { font-family: var(--font-display); font-weight: 700; font-size: 13.5px; }
.lp-toc a .b { display: block; color: var(--ink-3); font-size: 11.5px; line-height: 1.4; margin-top: 2px; }
.lp-lesson { padding-top: 22px; margin-bottom: 44px; scroll-margin-top: 12px; }
.lp-lesson > h2 {
  font-family: var(--font-display); font-size: 23px; font-weight: 800; color: var(--gold);
  padding-bottom: 10px; margin-bottom: 18px; border-bottom: 1px solid var(--border);
}
.lp-foot { color: var(--ink-3); font-size: 12px; border-top: 1px solid var(--border); padding-top: 16px; }
/* the app styles assume a .panel wrapper; the reading page has none */
.lp-lesson p { font-size: 15.5px; line-height: 1.7; color: var(--ink-2); margin-bottom: 15px; }
.lp-lesson p strong { color: var(--ink); font-weight: 600; }
.lp-lesson h4 {
  font-family: var(--font-display); font-size: 12px; font-weight: 700;
  letter-spacing: 0.14em; text-transform: uppercase; color: var(--gold-bright);
  margin: 28px 0 10px;
}
.lp-lesson .ls-lead { font-size: 17px !important; color: var(--ink) !important; }
.table-scroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
@media (max-width: 620px) {
  .lp-shell { padding: 20px 14px 60px; }
  .lp-lesson p { font-size: 16px; }
}
</style>
</head>
<body>
<div class="lp-shell">
  <header class="lp-head">
    <div class="wordmark">SNAPFOLD</div>
    <div class="sub">
      Lessons · ${data.hands.length} hands read on ${stamp}<br>
      Every figure here was computed from your own play at that moment. The live
      version in the app recomputes as you play.
    </div>
  </header>

  <nav class="lp-toc">
    ${lessons.map(l => `<a href="#${l.id}"><span class="t">${esc(l.title)}</span><span class="b">${esc(l.blurb)}</span></a>`).join('\n    ')}
  </nav>

  ${lessons
    .map(l => `<article class="lp-lesson" id="${l.id}"><h2>${esc(l.title)}</h2>${l.html}</article>`)
    .join('\n  ')}

  <footer class="lp-foot">Snapfold · snapshot of ${stamp}</footer>
</div>
</body>
</html>
`

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, html)
fs.rmSync(bundle, { force: true })
console.log(
  `${path.relative(ROOT, outFile)} — ${lessons.length} lessons, ` +
    `${(Buffer.byteLength(html) / 1024).toFixed(0)}kB, ${data.hands.length} hands as of ${stamp}`
)
