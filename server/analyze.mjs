#!/usr/bin/env node
// Precompute every hand's analysis once, here, instead of in the browser on every
// page load. A finished hand never changes, so its report can only go stale one
// way: our analysis code moved on. That is what ANALYSIS_VERSION in
// src/lib/analysisCache.ts guards, and why nothing below is time-based.
//
// Usage:
//   node server/analyze.mjs [--dir <historyDir>] [--out <cacheDir>]
//                           [--concurrency N] [--iters N] [--every N]
//                           [--file <name>] [--force] [--quiet]
//
// Library:
//   analyseHistoryFile(hands, opts) -> Promise<Record<handId, CachedReport>>
//
// The analysis engine lives in src/lib as TypeScript, so it is bundled to a
// throwaway .mjs on demand (see buildEngine). No manual build step: the bundle is
// keyed on the source files, so editing src/lib rebuilds it on the next run.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { enumerateHistory, parseHandFile, withinHistoryWindow } from './parser.mjs'
import { analyseHand, DEFAULT_ITERS, readsFor, reportsInOrder } from './gradeHand.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.join(path.dirname(SELF), '..')
/** Marks a worker as ours, so being spawned by someone else doesn't hijack it. */
const TAG = 'felt-analyse'

export const ACCOUNTS_ROOT = path.join(
  process.env.HOME || '',
  'Library/Application Support/winamax/documents/accounts'
)

/**
 * One folder per Winamax account, and a player can have more than one: renaming
 * an account starts a fresh folder and leaves every earlier hand in the old one.
 * Reading all of them is what keeps a rename from looking like a player who
 * stopped playing and a stranger who just started.
 */
export function discoverHistoryDirs(root = ACCOUNTS_ROOT) {
  try {
    return fs
      .readdirSync(root)
      .map(account => path.join(root, account, 'history'))
      .filter(p => fs.existsSync(p))
      .sort()
  } catch {
    return []
  }
}

/** Where the precomputed reports land. One JSON per history file. */
const DEFAULT_OUT_DIR = path.join(ROOT, '.analysis')
const PREFLOP_TABLE = path.join(ROOT, 'public', 'preflop-equity.bin')

/**
 * Two, not os.cpus().length.
 *
 * This runs on the user's laptop while they are using it, and a full-core run
 * spins the fans up for minutes. Two threads keep a tournament under a minute
 * while the machine stays quiet. Raise it with --concurrency when the machine is
 * idle and you want it over with; it is capped at the core count.
 */
const DEFAULT_CONCURRENCY = 2

// ——————————————————————————————————————————————— engine

/**
 * What the runner needs out of src/lib. Anything added here must be a pure
 * function or a plain value: this is imported into worker threads that have no
 * DOM, no Worker constructor and no origin to fetch from.
 *
 * online/lib/gradingEngine.ts is the same list for the server's grader, written
 * as real imports because a function cannot esbuild at request time. Change one
 * and change the other; test/gradeOnline.test.mjs fails until they agree.
 */
const ENGINE_ENTRY = `
export { buildReport, judgeDecision, SIM_VILLAIN_CAP } from './src/lib/report'
export { buildReplay } from './src/lib/replay'
export { cardToInt } from './src/lib/cards'
export { computeEquityNode } from './src/lib/equityNode'
export { facingRanges, facingRangeLabel } from './src/lib/postflopRange'
export { opponentReads } from './src/lib/opponentStats'
export { estimateFoldEquity, solutionFromFoldEquity } from './src/lib/foldEquity'
export { equityVsRange, loadPreflopEquity } from './src/lib/preflopEquity'
export { rangeToCombos } from './src/lib/ranges'
export { cachedRange } from './src/lib/gto'
export { nashGradeFor } from './src/lib/nashSpot'
export { solutionFromAdvice, gradeAction, actionKindOf, adviceFromSolution, capVerdict } from './src/lib/solution'
export { toCached, isFresh, ANALYSIS_VERSION } from './src/lib/analysisCache'
`

/**
 * report.ts pulls in units.ts for fmtUnits, and units.ts also exports a React
 * hook. The hook is unreachable from anything here, so react is replaced by a
 * stub rather than dragged into a CLI — which also keeps the bundle free of any
 * bare import, so it runs from wherever it is written.
 */
const stubReact = {
  name: 'stub-react',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: TAG }))
    build.onLoad({ filter: /.*/, namespace: TAG }, () => ({
      contents: 'export const useEffect = () => {}; export const useState = () => []',
      loader: 'js',
    }))
  },
}

let enginePromise = null
let engineKey = null
let engineModule = null

/**
 * Bundle src/lib to a single .mjs and hand back its path.
 *
 * Cached under node_modules/.cache and keyed on the sources, so there is no
 * build step to forget and no chance of running yesterday's analysis code
 * against today's ANALYSIS_VERSION.
 */
function buildEngine() {
  // Re-derived every call, not memoised: a bundle cached for the life of the
  // process means editing the analysis (or bumping ANALYSIS_VERSION) while the
  // server is up changes nothing until a restart, and the developer who did
  // remember to bump concludes it worked. Hashing src/lib costs ~1ms; esbuild
  // only reruns when the key actually moved.
  const key = crypto.createHash('sha1').update(ENGINE_ENTRY).update(codeKeyOf()).digest('hex').slice(0, 16)
  if (engineKey !== key) {
    engineKey = key
    enginePromise = null
    engineModule = null
  }
  if (enginePromise) return enginePromise
  enginePromise = (async () => {
    const dir = path.join(ROOT, 'node_modules', '.cache', 'felt')
    const outfile = path.join(dir, `analysis-engine-${key}.mjs`)
    if (fs.existsSync(outfile)) return outfile

    let esbuild
    try {
      esbuild = await import('esbuild')
    } catch {
      throw new Error(
        'esbuild not found — run `npm install` (it ships with vite; nothing extra to add)'
      )
    }
    fs.mkdirSync(dir, { recursive: true })
    await esbuild.build({
      stdin: { contents: ENGINE_ENTRY, resolveDir: ROOT, loader: 'ts', sourcefile: 'engine.ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile,
      plugins: [stubReact],
    })
    // last run's bundle is dead weight the moment this one exists
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith('analysis-engine-') && f !== path.basename(outfile)) {
        try { fs.rmSync(path.join(dir, f)) } catch { /* someone else's run has it open */ }
      }
    }
    return outfile
  })()
  return enginePromise
}

async function engine() {
  const file = await buildEngine() // may clear engineModule when the code moved
  if (!engineModule) engineModule = await import(pathToFileURL(file).href)
  return engineModule
}

/**
 * The compiled engine, for in-process consumers (the Express server) that must
 * apply the same freshness rule as this runner. Exported rather than let anyone
 * reimplement `isFresh` or restate ANALYSIS_VERSION: two copies of that rule
 * drifting apart is precisely what it exists to prevent.
 */
export { engine as analysisEngine }

// ——————————————————————————————————————————————— cache files

/**
 * Identifies a history file by its contents.
 *
 * From the bytes, never from name or mtime: a tournament file is appended to
 * while play is ongoing and keeps both, so hands added after a cache write would
 * otherwise never be analysed. Whatever reads these files must use this same
 * function, or the cache simply never reads as fresh — slow, but the safe
 * direction to fail in.
 */
export function sourceKeyOf(bytes) {
  return crypto.createHash('sha1').update(bytes).digest('hex')
}

/**
 * Fingerprint of the analysis code, so a cache written by different logic can
 * never read as fresh.
 *
 * ANALYSIS_VERSION alone cannot do this: it is a hand-maintained integer, and it
 * fails precisely when someone edits a threshold and forgets to bump it — the
 * common case. Then every cache still reads fresh and the app serves verdicts
 * the current code would not produce, with nothing to show it.
 *
 * Hashes CONTENTS, not mtime: a checkout or copy bumps mtime and would force
 * needless full recomputes. Covers parser.mjs because reports are a function of
 * the parsed hand, and the equity table because it feeds the exact heads-up
 * equities and every nash solve — both live outside src/lib and are the inputs
 * least likely to be re-examined.
 *
 * Deliberately NOT memoised: the server is long-lived, and an edit made while it
 * runs has to invalidate on the next check rather than at the next restart.
 */
export function codeKeyOf() {
  const h = crypto.createHash('sha1')
  const libDir = path.join(ROOT, 'src', 'lib')
  for (const f of fs.readdirSync(libDir).sort()) {
    if (!f.endsWith('.ts')) continue
    h.update(f).update(fs.readFileSync(path.join(libDir, f)))
  }
  for (const extra of [
    path.join(ROOT, 'server', 'parser.mjs'),
    path.join(ROOT, 'server', 'ggParser.mjs'),
    path.join(ROOT, 'public', 'preflop-equity.bin'),
  ]) {
    try {
      h.update(path.basename(extra)).update(fs.readFileSync(extra))
    } catch {
      // absent is itself a state worth distinguishing from present
      h.update(`missing:${path.basename(extra)}`)
    }
  }
  return h.digest('hex').slice(0, 16)
}

/**
 * The second range model (src/lib/rangeLine.ts), as its own entry.
 *
 * Kept out of ENGINE_ENTRY on purpose. The v1 fingerprint is the import graph
 * of ENGINE_ENTRY, so anything listed there makes every v1 grade stale when it
 * changes — and v2 is being built and tuned beside v1, which must not cost his
 * real grades a regrade every time it moves. The Mac does not grade with v2;
 * the server imports it directly (online/lib/grader.ts).
 */
const V2_ENTRY = `
export { facingRangesV2 } from './src/lib/rangeLine'
`

/**
 * The per-hand grading steps — which sim runs, which range is used, what is
 * stored. Not reachable from ENGINE_ENTRY (it receives the engine rather than
 * importing it), so for as long as the fingerprint followed imports alone, an
 * edit here changed grades without making a single one read as stale.
 */
const GRADE_HAND = path.join(ROOT, 'server', 'gradeHand.mjs')

/** Which entries make up each grading model. v2 is v1 plus its own graph. */
const MODEL_ENTRIES = {
  v1: [ENGINE_ENTRY],
  v2: [ENGINE_ENTRY, V2_ENTRY],
}

/**
 * The files grading actually runs under `model`: everything reachable by
 * import from its entries, server/gradeHand.mjs, plus (in keyFor) the parser
 * and the equity table.
 *
 * codeKeyOf hashes every file in src/lib, which is right for deciding when to
 * REBUILD the engine bundle and wrong for deciding when saved grades are stale.
 * src/lib also holds the trends page, the API client, the session maths — and
 * an edit to any of them made every one of his ~8,400 saved reports read as
 * stale, so his next sync re-graded the lot at full CPU for most of an hour to
 * produce identical verdicts. It happened twice on 5 October 2026: a table
 * layout change and a polling fix each cost a full regrade.
 *
 * Followed by reading import statements rather than by asking esbuild, because
 * this runs synchronously on every freshness check. Over-inclusive on purpose:
 * type-only imports count, and an import it cannot resolve is hashed as its
 * own name — missing a real dependency would serve stale verdicts, which is the
 * failure this whole fingerprint exists to prevent.
 */
const IMPORT_RE =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|new\s+URL\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g

export function gradingFiles(model = 'v1') {
  const entries = MODEL_ENTRIES[model]
  if (!entries) throw new Error(`unknown grading model "${model}"`)
  const seen = new Set()
  const unresolved = new Set()
  const resolve = (fromDir, spec) => {
    const base = path.resolve(fromDir, spec)
    for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, path.join(base, 'index.ts')]) {
      try {
        if (fs.statSync(c).isFile()) return c
      } catch { /* try the next spelling */ }
    }
    return null
  }
  const queue = [GRADE_HAND]
  for (const entry of entries) {
    for (const m of entry.matchAll(IMPORT_RE)) {
      const f = resolve(ROOT, m[1])
      if (f) queue.push(f)
      else unresolved.add(m[1])
    }
  }
  while (queue.length) {
    const f = queue.pop()
    if (seen.has(f)) continue
    seen.add(f)
    if (!/\.(ts|tsx|mjs|js)$/.test(f)) continue
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(IMPORT_RE)) {
      const dep = resolve(path.dirname(f), m[1])
      if (dep) queue.push(dep)
      else unresolved.add(`${path.relative(ROOT, f)}→${m[1]}`)
    }
  }
  return { files: [...seen].sort(), unresolved: [...unresolved].sort() }
}

/**
 * Fingerprint of the code that produces a saved report under `model` — what
 * decides whether a report on disk, or a row on the server, is still the one
 * today's code would write.
 *
 * One key per model, because the two models' grades are stored apart and go
 * stale for different reasons: v2's key covers everything v1's does plus
 * rangeLine.ts and what it imports, and v1's key does not cover rangeLine.ts
 * at all — so tuning v2 never makes a v1 grade stale.
 */
export function keyFor(model = 'v1') {
  const h = crypto.createHash('sha1')
  const { files, unresolved } = gradingFiles(model)
  for (const f of files) h.update(path.relative(ROOT, f)).update(fs.readFileSync(f))
  for (const u of unresolved) h.update(`unresolved:${u}`)
  for (const extra of [
    path.join(ROOT, 'server', 'parser.mjs'),
    path.join(ROOT, 'server', 'ggParser.mjs'),
    path.join(ROOT, 'public', 'preflop-equity.bin'),
  ]) {
    try {
      h.update(path.basename(extra)).update(fs.readFileSync(extra))
    } catch {
      h.update(`missing:${path.basename(extra)}`)
    }
  }
  return h.digest('hex').slice(0, 16)
}

/** One analysis file per history file, named after it. */
export function cachePathFor(outDir, historyFileName) {
  // A file key may be qualified by account (`rioplays/…`) when two accounts hold
  // the same filename. Flatten the separator rather than taking the basename:
  // the basename is exactly what collides, and it is what the qualifier exists
  // to separate.
  const flat = historyFileName.replace(/[/\\]/g, '__')
  return path.join(outDir, path.basename(flat, '.txt') + '.json')
}

export function readAnalysisFile(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null // missing or corrupt reads the same way: recompute
  }
}

export async function writeAnalysisFile(p, sourceKey, hands) {
  const { ANALYSIS_VERSION } = await engine()
  const file = {
    version: ANALYSIS_VERSION,
    codeKey: keyFor('v1'),
    sourceKey,
    generatedAt: new Date().toISOString(),
    hands,
  }
  fs.mkdirSync(path.dirname(p), { recursive: true })
  // rename, not a plain write: isFresh guards against a file cut short mid-write,
  // and this is how that never happens in the first place.
  const tmp = `${p}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(file))
  fs.renameSync(tmp, p)
  return fs.statSync(p).size
}

// ——————————————————————————————————————————————— the analysis itself
//
// analyseHand, the seeds and the per-file rules live in server/gradeHand.mjs,
// shared with the server's grader (online/functions/grade.ts). What stays here
// is how this machine runs them: worker threads, an engine built on demand.

// ——————————————————————————————————————————————— worker side

async function runWorker({ enginePath, tablePath, iters, reads }) {
  const eng = await import(pathToFileURL(enginePath).href)
  // Load the preflop table by absolute path, once. Everything downstream
  // (solvePushFold, the exact heads-up lookup) calls loadPreflopEquity with its
  // browser default of '/preflop-equity.bin', which resolves only by luck of the
  // working directory; getting there first makes the run cwd-independent.
  await eng.loadPreflopEquity(tablePath)

  parentPort.on('message', async msg => {
    if (msg.type === 'stop') {
      parentPort.close()
      return
    }
    // Safe to be async without a queue: the pool sends the next hand only after
    // this one reports back.
    try {
      const report = await analyseHand(eng, msg.hand, iters, reads)
      parentPort.postMessage({ type: 'done', index: msg.index, id: msg.hand.id, report })
    } catch (err) {
      parentPort.postMessage({
        type: 'failed',
        index: msg.index,
        id: msg.hand?.id ?? null,
        message: String(err && err.stack ? err.stack : err),
      })
    }
  })
  parentPort.postMessage({ type: 'ready' })
}

// ——————————————————————————————————————————————— pool

/**
 * Analyse `hands` and return { handId: CachedReport } for the ones that worked.
 *
 * opts:
 *   concurrency  worker threads, default 2, capped at the core count. Low on
 *                purpose — see DEFAULT_CONCURRENCY.
 *   iters        Monte Carlo iterations per simulation, default 8000 (the
 *                browser's). Changing it changes every stored equity.
 *   onProgress   ({ done, total, id, ms }) after each hand
 *   onError      ({ id, message }) for a hand that threw; it is left out of the
 *                result, so the client falls back to computing that one itself
 *   reads        per-opponent reads, default derived from `hands`. One history
 *                file is one tournament and reads never span tournaments, so the
 *                default is right for every real caller; pass `{}` to analyse a
 *                file as though every opponent were a stranger, which is how the
 *                adjustment gets compared against the unadjusted model.
 *
 * Always runs in worker threads, even at concurrency 1: the work is seconds of
 * solid arithmetic, and an Express process that called this on its own thread
 * would stop answering requests for the duration.
 */
export async function analyseHistoryFile(hands, opts = {}) {
  if (!hands.length) return {}

  const iters = opts.iters ?? DEFAULT_ITERS
  const concurrency = Math.max(
    1,
    Math.min(opts.concurrency ?? DEFAULT_CONCURRENCY, os.cpus().length, hands.length)
  )
  const enginePath = await buildEngine()
  // Once for the file, not once per hand — see readsFor.
  const reads = opts.reads ?? readsFor(await engine(), hands)

  // Indexed by input position, not filled in completion order — see
  // reportsInOrder for why that matters.
  const results = new Array(hands.length)
  let next = 0
  let done = 0
  let fatal = null
  const workers = []

  await new Promise(resolve => {
    let alive = concurrency
    const retire = () => { if (--alive === 0) resolve() }

    for (let i = 0; i < concurrency; i++) {
      const w = new Worker(SELF, {
        workerData: { felt: TAG, enginePath, tablePath: PREFLOP_TABLE, iters, reads },
      })
      workers.push(w)

      const feed = () => {
        if (fatal || next >= hands.length) return w.postMessage({ type: 'stop' })
        const index = next++
        w.postMessage({ type: 'hand', index, hand: hands[index] })
      }

      let started = Date.now()
      w.on('message', m => {
        if (m.type === 'ready') {
          started = Date.now()
          return feed()
        }
        const ms = Date.now() - started
        started = Date.now()
        done++
        if (m.type === 'done') results[m.index] = m.report
        else opts.onError?.({ id: m.id, message: m.message })
        opts.onProgress?.({ done, total: hands.length, id: m.id, ms, ok: m.type === 'done' })
        feed()
      })
      // A worker that dies takes the run down: it means the engine itself is
      // broken, and grinding on would write a half-analysed file that reads as
      // fresh.
      w.on('error', err => { fatal = fatal ?? err; for (const o of workers) o.terminate() })
      w.on('exit', retire)
    }
  })

  if (fatal) throw fatal
  // A worker can also die without an 'error' event, and a short result would be
  // written out as a complete file that then reads as fresh forever. Every hand
  // reports back exactly once, so anything less than the full count is a bug we
  // must not persist.
  if (done !== hands.length) {
    throw new Error(`analysis incomplete: ${done}/${hands.length} hands reported back`)
  }
  return reportsInOrder(hands, results)
}

// ——————————————————————————————————————————————— CLI

function parseArgs(argv) {
  const a = { concurrency: null, iters: null, every: 10, force: false, quiet: false, dir: null, out: null, file: null }
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i]
    switch (v) {
      case '--dir': a.dir = argv[++i]; break
      case '--out': a.out = argv[++i]; break
      case '--file': a.file = argv[++i]; break
      case '--concurrency': case '-c': a.concurrency = Number(argv[++i]); break
      case '--iters': a.iters = Number(argv[++i]); break
      case '--every': a.every = Number(argv[++i]); break
      case '--force': case '-f': a.force = true; break
      case '--quiet': case '-q': a.quiet = true; break
      case '--help': case '-h': a.help = true; break
      default: throw new Error(`unknown argument: ${v}`)
    }
  }
  return a
}

const HELP = `felt precompute — analyse hand histories once, so the app only reads

  node server/analyze.mjs [options]

  --dir <path>       history directory (default: Winamax's, or $HISTORY_DIR)
                     $HISTORY_SINCE (YYYYMMDD) skips older tournaments; --file
                     names one explicitly and ignores that window
  --out <path>       where to write the analysis (default: <repo>/.analysis)
  --file <name>      only this history file
  --concurrency N    worker threads (default 2 — low on purpose, fans)
  --iters N          Monte Carlo iterations (default 8000, the browser's)
  --every N          progress line every N hands (default 10, 0 = every hand)
  --force            re-analyse files whose cache is already fresh
  --quiet            only the summary
`

const human = ms => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)
const kb = b => (b < 1e6 ? `${(b / 1e3).toFixed(0)} kB` : `${(b / 1e6).toFixed(1)} MB`)
/** shortened only when it actually reads shorter — --out can point anywhere */
const short = p => {
  const rel = path.relative(ROOT, p)
  return rel.startsWith('..') ? p : rel
}

async function main(argv) {
  const args = parseArgs(argv)
  if (args.help) return void process.stdout.write(HELP)

  const dirs = args.dir
    ? [args.dir]
    : process.env.HISTORY_DIR
      ? process.env.HISTORY_DIR.split(',').map(s => s.trim()).filter(Boolean)
      : discoverHistoryDirs()
  if (!dirs.length) throw new Error(`no history directory found (looked in ${ACCOUNTS_ROOT})`)
  // Two accounts can hold a file of the same name; the server looks for those
  // under the account's name, so they are written there. See enumerateHistory.
  const keys = new Map(enumerateHistory(dirs).map(h => [path.join(h.dir, h.file), h.key]))
  // An account with nothing recent in it must not stop the next one.
  const empty = []
  for (const dir of dirs) {
    try {
      await analyseDir(dir, args, keys)
    } catch (err) {
      if (err?.code !== 'NO_FILES') throw err
      empty.push(err)
    }
  }
  if (empty.length === dirs.length) throw empty[0]
}

async function analyseDir(dir, args, keys) {
  const outDir = args.out ?? process.env.ANALYSIS_DIR ?? DEFAULT_OUT_DIR
  const envC = Number(process.env.ANALYSE_CONCURRENCY)
  const concurrency =
    args.concurrency ?? (Number.isFinite(envC) && envC > 0 ? envC : DEFAULT_CONCURRENCY)
  const iters = args.iters ?? DEFAULT_ITERS
  if (!fs.existsSync(dir)) throw new Error(`history directory not found: ${dir}`)

  const { isFresh, ANALYSIS_VERSION } = await engine()
  const log = (...m) => { if (!args.quiet) console.log(...m) }

  let files = fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.txt') && !f.endsWith('_summary.txt'))
    .sort()
  // Naming a file is a deliberate choice and outranks the window — otherwise
  // `--file` on an older tournament would silently analyse nothing.
  if (args.file) files = files.filter(f => f === args.file || f === path.basename(args.file))
  else files = files.filter(withinHistoryWindow)
  if (!files.length) throw Object.assign(new Error(`no hand history files in ${dir}`), { code: 'NO_FILES' })

  log(
    `felt precompute · v${ANALYSIS_VERSION} · ${files.length} file(s) · ` +
      `concurrency ${concurrency} · ${iters} iters`
  )
  log(`  from ${dir}`)
  log(`  to   ${outDir}`)

  const t0 = Date.now()
  let totalHands = 0
  let totalFailed = 0
  let skipped = 0

  for (const f of files) {
    const bytes = fs.readFileSync(path.join(dir, f))
    const sourceKey = sourceKeyOf(bytes)
    const key = keys.get(path.join(dir, f)) ?? f
    const outPath = cachePathFor(outDir, key)

    if (!args.force && isFresh(readAnalysisFile(outPath), sourceKey, keyFor('v1'))) {
      skipped++
      log(`· ${f} — fresh, skipped`)
      continue
    }

    const { hands } = parseHandFile(bytes.toString('utf8'), key)
    if (!hands.length) {
      log(`· ${f} — no hands`)
      continue
    }
    const ft = Date.now()
    log(`· ${f} — ${hands.length} hands`)

    let failed = 0
    const reports = await analyseHistoryFile(hands, {
      concurrency,
      iters,
      onError: ({ id, message }) => {
        failed++
        console.error(`  ! ${id}: ${message.split('\n')[0]}`)
      },
      onProgress: ({ done, total }) => {
        const tick = args.every === 0 || done % args.every === 0 || done === total
        if (tick && !args.quiet) {
          const el = Date.now() - ft
          console.log(`  ${String(done).padStart(4)}/${total}  ${human(el)}  ${(done / (el / 1000)).toFixed(1)}/s`)
        }
      },
    })

    // Written even when individual hands failed: one broken hand shouldn't cost
    // the other hundred, and a missing key is already a well-defined "not
    // cached" — the client just computes that one itself.
    const size = await writeAnalysisFile(outPath, sourceKey, reports)
    totalHands += Object.keys(reports).length
    totalFailed += failed
    log(
      `  → ${short(outPath)}  ${kb(size)}  ` +
        `${Object.keys(reports).length} hands${failed ? `, ${failed} failed` : ''}  ${human(Date.now() - ft)}`
    )
  }

  console.log(
    `done · ${totalHands} hands · ${human(Date.now() - t0)}` +
      (skipped ? ` · ${skipped} file(s) already fresh` : '') +
      (totalFailed ? ` · ${totalFailed} failed` : '')
  )
}

// ——————————————————————————————————————————————— entry

const isCli =
  isMainThread &&
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (!isMainThread && workerData?.felt === TAG) {
  await runWorker(workerData)
} else if (isCli) {
  await main(process.argv.slice(2)).catch(err => {
    console.error(String(err && err.message ? err.message : err))
    process.exitCode = 1
  })
}
