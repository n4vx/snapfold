import { readFileSync } from 'node:fs'
// Bundle each serverless function into one self-contained file.
//
// Vercel *transpiles* a function rather than bundling it: `online/functions/x.ts`
// becomes `api/x.js` with its import specifiers left exactly as written. Node's
// ESM loader then needs a real file at `../src/lib/evaluator` — extensionless, and
// TypeScript besides — and there isn't one, so the function dies at module load
// with ERR_MODULE_NOT_FOUND and the platform reports the useless
// FUNCTION_INVOCATION_FAILED. That is what the first four deploys were.
//
// So the functions are bundled here instead, and what lands in `api/` is finished
// JavaScript with no imports left to resolve. Same reasoning as the engine
// bundling in server/analyze.mjs — the difference being that this one runs at
// build time, because a serverless sandbox has no writable disk to cache into and
// starts cold too often to want one.
//
//   node scripts/build-functions.mjs
//
// `api/` is generated and gitignored. `online/functions/` is the source.
//
// Which is why `vercel deploy` is the only way this app reaches production, and
// why vercel.json turns git deployments off. Vercel decides which functions a
// deployment has by reading `api/` in the source it was handed, *before* running
// the build — so a push builds all twelve bundles and routes none of them. That
// deployment then goes live looking perfectly healthy: the SPA loads, and every
// /api/* answers 404. It happened once, silently, when main was pushed over a
// working deployment thirteen minutes old. The CLI works because it uploads the
// already-built `api/` as source.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

import { keyFor } from '../server/analyze.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'online', 'functions')
const OUT = path.join(ROOT, 'api')

/**
 * src/lib reaches units.ts, which exports a React hook nothing server-side calls.
 * Pulling React into a function to satisfy an import that never runs is pure
 * weight, so it resolves to a stub — the same one server/analyze.mjs uses, for
 * the same reason.
 */
const stubReact = {
  name: 'stub-react',
  setup(build) {
    const TAG = 'stub-react'
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: TAG }))
    build.onLoad({ filter: /.*/, namespace: TAG }, () => ({
      contents: 'export const useEffect = () => {}; export const useState = () => []',
      loader: 'js',
    }))
  },
}

/**
 * Constants pasted into the bundles at build time.
 *
 * The grading fingerprints are the ones that matter: keyFor() hashes the
 * source files grading runs, and a deployed function has none of them — it has
 * one bundled file. Computed here, from the same files, it lets a report graded
 * on the server carry exactly the codeKey the Mac would have written, so "is
 * this stale?" has one answer whichever machine graded it. One per model —
 * v2's covers the second range model as well, v1's deliberately does not. See
 * online/lib/grader.ts. Exported so test/gradeOnline.test.mjs can bundle with
 * the very same definitions.
 */
export const functionDefines = () => ({
  __SNAPFOLD_GRADING_KEY__: JSON.stringify(keyFor('v1')),
  __SNAPFOLD_GRADING_KEY_V2__: JSON.stringify(keyFor('v2')),
})

/**
 * The route a source file answers: `online/functions/analysis/status.ts` →
 * `/api/analysis/status`. Fixed by where the file is, which is how Vercel maps it.
 */
export const routeOf = (file, src = SRC) =>
  '/api/' + path.relative(src, file).replace(/\\/g, '/').replace(/\.ts$/, '')

/**
 * Every function, wrapped in the same lock the middleware applies.
 *
 * Defence in depth. The middleware is the lock; this is the second one, inside
 * each function, for the day the first is bypassed — which has happened: a path
 * with one percent-encoded letter (`/%61pi/data`) read as public to the
 * middleware and was served as /api/data. Both locks ask online/lib/auth.ts, so
 * they cannot disagree about who may in.
 *
 * Which function is the login (the one route that must answer without a session)
 * is decided from the FILE, at build time, through the same routedPath/isLogin
 * the middleware uses — never from `req.url`, which a rewrite changes: vercel.json
 * sends /api/coach/verdicts to the analysis/status function, and a decision made
 * from the URL would be judging an address that function does not own.
 *
 * It also decides WHOSE request this is (online/lib/account.ts) and pins that
 * account to the request, where the handler reads it with requireAccount — so
 * the check that lets a request in and the account it then acts as are one
 * decision. A session cookie from before accounts is swapped for a new one here.
 * Everything a source file exports besides its handler is passed through.
 */
const guard = {
  name: 'snapfold-guard',
  setup(build) {
    const TAG = 'snapfold-guard'
    build.onResolve({ filter: /^snapfold-guard:/ }, args => ({ path: args.path.slice(TAG.length + 1), namespace: TAG }))
    build.onLoad({ filter: /.*/, namespace: TAG }, args => {
      const file = args.path
      const route = routeOf(file)
      // `export *` below passes every named export through untouched, and Vercel
      // will serve a named GET/POST/fetch export as a handler of its own — past
      // this guard. So a function that grows one does not build.
      const source = readFileSync(file, 'utf8')
      const unguarded = /export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|fetch)\b|export\s*\{[^}]*\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|fetch)\b[^}]*\}/.exec(source)
      if (unguarded) {
        throw new Error(`${route}: exports ${unguarded[1] ?? unguarded[2]}, which Vercel would serve without the credential check. Use the default export.`)
      }
      return {
        resolveDir: path.dirname(file),
        loader: 'js',
        contents: `
import handler from ${JSON.stringify(file)}
export * from ${JSON.stringify(file)}
import { isLogin, routedPath } from ${JSON.stringify(path.join(ROOT, 'online', 'lib', 'auth.ts'))}
import { pinAccount, resolveAccount } from ${JSON.stringify(path.join(ROOT, 'online', 'lib', 'account.ts'))}

const OPEN = isLogin(routedPath(${JSON.stringify(route)}))

export default async function guarded(req, res) {
  if (OPEN) return handler(req, res)
  const h = (req && req.headers) || {}
  let r
  try {
    r = await resolveAccount({ cookie: h.cookie ?? null, authorization: h.authorization ?? null })
  } catch (err) {
    // The account could not be looked up (a database error on an old cookie).
    // Refused, never guessed: an unknown account must not become anyone's.
    console.error('guard: could not resolve the account', err)
    r = { ok: false, status: 503 }
  }
  if (!r.ok) {
    res.statusCode = r.status
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    return res.end(JSON.stringify({ error: r.status === 503 ? 'Not configured' : 'Locked.' }))
  }
  if (r.setCookie) res.setHeader('set-cookie', r.setCookie)
  pinAccount(req, r.account)
  return handler(req, res)
}
`,
      }
    })
  },
}

/**
 * Bundle these function sources into `outdir`, each behind the guard above.
 * Exported so test/functionGuard.test.mjs builds with the very same wrapper;
 * `plugins` lets it stand a fake store in for the database.
 */
export async function bundleFunctions({ entries, outdir, src = SRC, plugins = [] }) {
  await esbuild.build({
    entryPoints: entries.map(file => ({
      in: `snapfold-guard:${file}`,
      out: path.relative(src, file).replace(/\.ts$/, ''),
    })),
    outdir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    define: functionDefines(),
    plugins: [...plugins, guard, stubReact],
    logLevel: 'warning',
  })
}

const isCli = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isCli) {
  if (!fs.existsSync(SRC)) {
    console.log('no online/functions — nothing to build')
    process.exit(0)
  }

  /**
   * Walked rather than listed, because a route with a path — /api/analysis/status —
   * is a file with a path, and Vercel maps one onto the other. `outbase` below is
   * what keeps that shape in the output.
   */
  const walk = dir =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) return walk(full)
      return e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [full] : []
    })

  const entries = walk(SRC)

  if (!entries.length) {
    console.log('no functions found in online/functions')
    process.exit(0)
  }

  // Rebuilt from empty every time: a function deleted from the source must not
  // linger in api/ and keep answering requests.
  fs.rmSync(OUT, { recursive: true, force: true })
  fs.mkdirSync(OUT, { recursive: true })

  /**
   * Third-party packages are left for the runtime to resolve; only this project's
   * own source is inlined.
   *
   * That is the right split anyway — the bug this script exists to fix was Vercel
   * not shipping `src/lib`, not it failing to install dependencies it can read out
   * of package.json. It also sidesteps a resolution problem that has nothing to do
   * with this project: there is a stray Yarn Plug'n'Play manifest at ~/.pnp.cjs,
   * left over from July 2025, and esbuild walks up far enough to find it and then
   * refuses to resolve any package that manifest does not list. Node itself never
   * loads it, so only bundlers under this home directory are affected.
   */
  // Enumerating package.json was the wrong rule: server/coach/data.mjs reaches for
  // esbuild, which is not a dependency at all — it arrives inside vite. The rule
  // that holds is simply "bundle our source, leave packages to the runtime", which
  // is what `packages: 'external'` says directly.
  //
  // data.mjs only wants esbuild on the branch that compiles the engine at request
  // time; the hosted side injects a prebuilt one, so that branch never runs and the
  // unresolved import is never reached.

  await bundleFunctions({ entries, outdir: OUT })

  /** Everything under a directory, whatever its extension — `walk` above wants .ts. */
  const allFiles = dir =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
      const full = path.join(dir, e.name)
      return e.isDirectory() ? allFiles(full) : [full]
    })

  const built = allFiles(OUT).map(f => path.relative(OUT, f)).sort()
  for (const f of built) {
    const kb = (fs.statSync(path.join(OUT, f)).size / 1024).toFixed(1)
    console.log(`  api/${f}  ${kb}KB`)
  }
  console.log(`${built.length} function(s) bundled.`)

  // The count is the check: a route that silently failed to build is a route that
  // 404s in production, and that is not obvious from a green build.
  if (built.length !== entries.length) {
    console.error(`\n! ${entries.length} source file(s) but ${built.length} output(s) — something did not build.`)
    process.exit(1)
  }
}
