// The local server: the app, its data, and the coach, on one port.
//
//   GET  /api/data              the parsed history, cached on the directory's contents
//   GET  /api/analysis[/status] the precomputed reports
//   POST /api/coach/*           the coach — see coach/routes.mjs
//   *                           the built frontend
//
// Loopback only, and deliberately: these endpoints serve his entire hand history
// and spend an API key, and neither belongs on a LAN. The hosted twin of every
// route lives in online/functions/.
import express from 'express'
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseHistoryDirs, parseHandFile, enumerateHistory } from './parser.mjs'
import { loadEnvFile } from './env.mjs'
import { registerReview } from './review.mjs'
import { registerCoachRoutes } from './coach/routes.mjs'
import { setDataSource } from './coach/data.mjs'
import {
  analyseHistoryFile,
  analysisEngine,
  cachePathFor,
  readAnalysisFile,
  sourceKeyOf,
  keyFor,
  writeAnalysisFile,
  ACCOUNTS_ROOT,
  discoverHistoryDirs,
} from './analyze.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Before any env read below — a repo-root .env supplies the coach's API key.
loadEnvFile(path.join(__dirname, '..'))

// HISTORY_DIR overrides discovery, and takes a comma-separated list so it can
// still name more than one account.
const HISTORY_DIRS = process.env.HISTORY_DIR
  ? process.env.HISTORY_DIR.split(',').map(s => s.trim()).filter(Boolean)
  : discoverHistoryDirs()
const ANALYSIS_DIR = process.env.ANALYSIS_DIR || path.join(__dirname, '..', '.analysis')
const PORT = process.env.PORT || 4321

const app = express()

// Only answers to its own name. There is no login here, and a hostile website can
// point its own domain at 127.0.0.1 to read a local server through the browser;
// the Host header still carries that domain.
app.use((req, res, next) => {
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) return next()
  res.status(403).json({ error: 'This server only answers at localhost.' })
})

// Cache keyed on directory contents (names + mtimes) so new hands are
// picked up automatically on refresh without re-parsing when nothing changed.
let cache = { key: null, data: null }

function dirKey(dirs) {
  return dirs
    .flatMap(dir => {
      let names
      try {
        names = fs.readdirSync(dir)
      } catch {
        return []
      }
      return names
        .filter(f => f.endsWith('.txt'))
        .map(f => {
          const st = fs.statSync(path.join(dir, f))
          return `${dir}/${f}:${st.mtimeMs}:${st.size}`
        })
    })
    .sort()
    .join('|')
}

/**
 * The parsed history, reparsed only when the directory's contents moved.
 *
 * Extracted from the /api/data handler so the in-process coach reads the very
 * same cache. Giving it its own copy would mean the coach answering about the
 * hands as they were when it started while the screen shows the one just
 * played — a disagreement the user would have no way to see.
 */
function historyData() {
  const dirs = HISTORY_DIRS.filter(d => fs.existsSync(d))
  if (!dirs.length) return null
  const key = dirKey(dirs)
  if (cache.key !== key) {
    cache = { key, data: parseHistoryDirs(dirs) }
    // New or grown history: whatever is stale gets reanalysed off this thread.
    // Deliberately not awaited — this request answers now, with today's hands.
    scheduleAnalysis('history changed')
  }
  return { dirs, ...cache.data }
}

app.get('/api/data', (req, res) => {
  try {
    const data = historyData()
    if (!data) {
      return res
        .status(404)
        .json({ error: `No history directory found (looked in ${HISTORY_DIRS.join(', ') || ACCOUNTS_ROOT})` })
    }
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: String(err) })
  }
})

// ——————————————————————————————————————————————— precomputed analysis
//
// The reports the browser used to rebuild on every page load, computed once by
// server/analyze.mjs and served from memory. Two endpoints:
//
//   GET /api/analysis         { status, files[], reports }  — the payload
//   GET /api/analysis/status  { ... }                       — just the status
//
// `reports` is flat, keyed by hand.id, which the parser builds as
// `<file>#<index>` — unique across the whole directory, so the client's lookup
// is one indexed read and never has to know which file a hand came from.
//
// Nothing here is ever load-bearing for correctness. A hand missing from
// `reports` means exactly one thing to the client: compute it yourself, the way
// it always did. Cold start, a brand-new tournament, a bumped ANALYSIS_VERSION
// and a crashed worker all land in that same well-defined hole.

/** file name -> { sourceKey, ids, state }. `ids` is what to evict on a rerun. */
const analysisFiles = new Map()
/** hand.id -> CachedReport, flattened across every fresh file. */
let reports = Object.create(null)
/**
 * Bumped on every change to `reports`. The client polls the cheap status
 * endpoint and only re-downloads the payload when this moves, so a page left
 * open during a run costs a few hundred bytes a second instead of a few hundred
 * kilobytes.
 */
let revision = 0

const progress = {
  state: 'starting', // starting | running | idle | error
  file: null, // the file being analysed right now
  filesTotal: 0, // stale files in this run
  filesDone: 0,
  handsTotal: 0, // hands in those files
  handsDone: 0,
  error: null,
}

/**
 * A short fingerprint of the history on disk.
 *
 * The browser fetches /api/data once, on mount, and never again — so a page
 * left open while he plays showed the hands as they were when he opened it,
 * forever. The server was picking up new files correctly; nothing was asking it.
 * The status poll already runs every second, so the cheapest fix is to carry the
 * key on it and let the client notice.
 *
 * Hashed rather than sent whole: the raw key is every filename, size and mtime,
 * which is kilobytes a second to say "nothing changed".
 */
function historyKey() {
  try {
    const dirs = HISTORY_DIRS.filter(d => fs.existsSync(d))
    return crypto.createHash('sha1').update(dirKey(dirs)).digest('hex').slice(0, 16)
  } catch {
    return null
  }
}

function statusPayload() {
  return {
    ...progress,
    // The honest number for the UI: what is left, not what has been done.
    handsRemaining: Math.max(0, progress.handsTotal - progress.handsDone),
    revision,
    version: analysisVersion,
    handsCached: Object.keys(reports).length,
    historyKey: historyKey(),
  }
}

let analysisVersion = null

/**
 * Publish one file's reports, replacing whatever it had before.
 *
 * Eviction by id matters: a rewritten history file can drop or renumber hands,
 * and a leftover entry would serve one hand another hand's verdicts.
 */
function publish(file, sourceKey, hands, state, stamp = null) {
  const prev = analysisFiles.get(file)
  const next = Object.create(null)
  for (const k of Object.keys(reports)) next[k] = reports[k]
  if (prev) for (const id of prev.ids) delete next[id]
  const ids = Object.keys(hands)
  for (const id of ids) next[id] = hands[id]
  reports = next
  analysisFiles.set(file, { sourceKey, ids, state, stamp })
  revision++
}

let running = false
let rerun = false

/** Never throws, never awaited by a request handler. */
function scheduleAnalysis(reason) {
  if (running) {
    rerun = true
    return
  }
  running = true
  runAnalysis(reason)
    .catch(err => {
      progress.state = 'error'
      progress.error = String(err && err.message ? err.message : err)
      console.error('analysis failed:', err)
    })
    .finally(() => {
      running = false
      if (rerun) {
        rerun = false
        scheduleAnalysis('rescan')
      }
    })
}

const historyFiles = dirs =>
  enumerateHistory(dirs).filter(e => !e.file.endsWith('_summary.txt'))

/**
 * Identity of an analysis file on disk. The history file being unchanged says
 * nothing about the analysis: re-running the analyser (or editing the analysis
 * code) rewrites these while the history sits still, and without this the server
 * serves whatever it loaded at boot, forever, with nothing to show it is old.
 */
function analysisStampOf(p) {
  try {
    const st = fs.statSync(p)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

async function runAnalysis(reason) {
  const dirs = HISTORY_DIRS.filter(d => fs.existsSync(d))
  if (!dirs.length) {
    progress.state = 'idle'
    return
  }
  // isFresh and ANALYSIS_VERSION live in src/lib/analysisCache.ts, so they come
  // from the same bundle the workers run. Reimplementing the freshness rule here
  // would be exactly the drift that rule exists to catch.
  const { isFresh, ANALYSIS_VERSION } = await analysisEngine()
  analysisVersion = ANALYSIS_VERSION

  const jobs = []
  for (const { dir, file, key } of historyFiles(dirs)) {
    let bytes
    try {
      bytes = fs.readFileSync(path.join(dir, file))
    } catch {
      continue // vanished between readdir and here
    }
    const sourceKey = sourceKeyOf(bytes)
    const cachePath = cachePathFor(ANALYSIS_DIR, key)
    const stamp = analysisStampOf(cachePath)
    const have = analysisFiles.get(key)
    if (have && have.state === 'fresh' && have.sourceKey === sourceKey && have.stamp === stamp) {
      continue
    }

    const onDisk = readAnalysisFile(cachePath)
    if (isFresh(onDisk, sourceKey, keyFor('v1'))) {
      publish(key, sourceKey, onDisk.hands, 'fresh', stamp)
      continue
    }
    // Stale, and the reports we may still be holding for it describe a file that
    // no longer exists in that form. Drop them now and let the client compute
    // those hands live — slow, but it is the only direction this may fail in.
    const { hands } = parseHandFile(bytes.toString('utf8'), key)
    publish(key, sourceKey, {}, hands.length ? 'pending' : 'empty')
    if (hands.length) jobs.push({ file: key, sourceKey, hands })
  }

  progress.filesTotal = jobs.length
  progress.filesDone = 0
  progress.handsTotal = jobs.reduce((n, j) => n + j.hands.length, 0)
  progress.handsDone = 0
  progress.file = null
  progress.error = null

  if (!jobs.length) {
    progress.state = 'idle'
    return
  }

  progress.state = 'running'
  console.log(
    `analysis: ${jobs.length} file(s), ${progress.handsTotal} hands (${reason}) → ${ANALYSIS_DIR}`
  )
  const t0 = Date.now()

  // One file at a time. analyseHistoryFile already runs worker threads (two by
  // default, low on purpose — this machine is the user's laptop), and stacking
  // files on top of that would only multiply the fan noise.
  for (const job of jobs) {
    progress.file = job.file
    analysisFiles.get(job.file).state = 'running'
    const ft = Date.now()
    let failed = 0
    const hands = await analyseHistoryFile(job.hands, {
      concurrency: Number(process.env.ANALYSE_CONCURRENCY) || undefined,
      onProgress: () => { progress.handsDone++ },
      onError: ({ id, message }) => {
        failed++
        console.error(`  ! ${id}: ${String(message).split('\n')[0]}`)
      },
    })
    await writeAnalysisFile(cachePathFor(ANALYSIS_DIR, job.file), job.sourceKey, hands)
    publish(job.file, job.sourceKey, hands, 'fresh')
    progress.filesDone++
    console.log(
      `  ${job.file} — ${Object.keys(hands).length} hands` +
        `${failed ? `, ${failed} failed` : ''} in ${((Date.now() - ft) / 1000).toFixed(1)}s`
    )
  }

  progress.file = null
  progress.state = 'idle'
  console.log(`analysis: done in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
}

app.get('/api/analysis/status', (req, res) => res.json(statusPayload()))

app.get('/api/analysis', (req, res) => {
  // Cheap: a few statSync calls unless something actually moved.
  scheduleAnalysis('poll')
  res.json({
    status: statusPayload(),
    files: [...analysisFiles].map(([file, v]) => ({
      file,
      sourceKey: v.sourceKey,
      state: v.state,
      hands: v.ids.length,
    })),
    reports,
  })
})

// Must precede the SPA catch-all below, or index.html would swallow it.
registerReview(app)

// The coach reads the server's own caches rather than fetching from itself.
// `reports` is reassigned wholesale by publish(), so this must stay a getter.
setDataSource({ getData: historyData, getReports: () => reports })
registerCoachRoutes(app)

const dist = path.join(__dirname, '..', 'dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')))
}

// Loopback only. The coach endpoints are unauthenticated, spend an API key and
// can write to .coach/, and /api/data is the entire hand history — none of it
// belongs on a shared network.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Snapfold server on http://localhost:${PORT}`)
  console.log(`Reading hand histories from:\n  ${HISTORY_DIRS.join('\n  ')}`)
  // After listen, so a cold cache costs the user a progress bar, not a wait for
  // the port to open.
  scheduleAnalysis('startup')
})
