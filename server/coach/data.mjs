// What the coach can look up, as opposed to what it remembers.
//
// Every number the coach ever quotes comes through here, and nothing here is
// ever written to the notebook. That is the whole point of the split: a stat
// fetched at the moment it is quoted cannot be stale, and a stat written into a
// file always eventually is.
//
// The engine is the app's own TypeScript, bundled by esbuild exactly the way
// server/analyze.mjs and scripts/coach-brief.mjs already do it. Bundled rather
// than reimplemented so the coach and the screen he is looking at can never
// disagree about the same hand — a coach quoting its own arithmetic at a user
// staring at different arithmetic is worse than no coach.
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'

import { codeKeyOf } from '../analyze.mjs'
import { readVerdicts } from './memory.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

/**
 * Everything the coach's tools need out of src/lib.
 *
 * A superset of coach-brief.mjs's entry, because the tools answer questions the
 * brief never had to: per-session scoring, focus metrics over an arbitrary
 * window, and hand search.
 */
const ENGINE_ENTRY = `
  export { heroFacts, REG } from './src/lessons/heroFacts'
  export { handStats, aggregate, findLeaks } from './src/lib/stats'
  export { handCard } from './src/lib/handCard'
  export { findMeasurements, isRecordedMeasurement, renderMeasurement, renderMeasurementInline, refusalFor, lessonRefusalFor } from './src/lib/measurements'
  export { buildCoachContext, buildHeroProfile } from './src/lib/coachContext'
  export { buildReplay, positionsForHand } from './src/lib/replay'
  export { buildReport } from './src/lib/report'
  export { fromCached } from './src/lib/analysisCache'
  export { applyVerdictOverrides, applyAllOverrides, OVERRIDABLE_SOURCES } from './src/lib/verdictOverride'
  export { applyAllSolveVerdicts } from './src/lib/solveVerdict'
  export { villainStats, villainRaises } from './src/lib/villains'
  export { groupSessions, sessionIdOf, sessionLabel, nightOf, tournamentSession } from './src/lib/session'
  export { allEntries, entriesIn, findEntry, parseEntryId, entryIdOf, summaryEntries, summaryEntryFor } from './src/lib/tournamentEntry'
  export { sessionStats, scoreFocus, focusMetrics, FOCUS_METRICS } from './src/lib/sessionStats'
  export { resolveAmounts } from './src/lib/adviceText'
  export { BENCH, gameOf } from './src/lib/gameFormat'
  export { STAT } from './src/lib/statNames'
  export { solveRange, describeSpot, jammableSeats, seatLadder, parseRangeScope, rangeScope, TABLE_SIZES, MAX_JAM_BB } from './src/lib/rangeSpot'
  export { loadPreflopEquity } from './src/lib/preflopEquity'
  export { LESSON_OUTLINES } from './src/lib/lessonOutlines'
  export { buildSolveSpot, isRefusal } from './src/lib/solveSpot'
  export { readSolveFor, describeSolve } from './src/lib/solveReading'
  export { quizSpotAt, quizSpotFromCards, breakEvenPct, percentOf, asksForPrice, priceProblem, priceWorking, priceFacts, figureIn, hasPercent, PRICE_TOLERANCE } from './src/lib/quizSpot'
`

let enginePromise = null
let engineKey = null
let injectedEngine = null
/** the engine once it has resolved, for the one synchronous reader: appData */
let loadedEngine = null

/**
 * Hand the engine in instead of letting this build one.
 *
 * The bundling below writes to node_modules/.cache and reruns whenever src/lib
 * moves, which is exactly right on a laptop and impossible in a serverless
 * sandbox: the filesystem is read-only and every cold start would pay for it
 * again. The hosted side compiles src/lib once at build time and injects the
 * result here, which is the same code by a different route.
 *
 * The seam matters more than the mechanism. setDataSource already exists for the
 * same reason — the coach must read the app's own engine and the app's own data,
 * never a second implementation of either.
 */
export function setEngine(mod) {
  injectedEngine = mod
}

/** The compiled engine, rebuilt when src/lib moves. Same freshness rule as analyze.mjs. */
export async function engine() {
  if (injectedEngine) return injectedEngine
  const key = crypto.createHash('sha1').update(ENGINE_ENTRY).update(codeKeyOf()).digest('hex').slice(0, 16)
  if (engineKey !== key) {
    engineKey = key
    enginePromise = null
  }
  if (enginePromise) return enginePromise
  enginePromise = (async () => {
    const dir = path.join(ROOT, 'node_modules', '.cache', 'felt')
    const outfile = path.join(dir, `coach-engine-${key}.mjs`)
    if (!fs.existsSync(outfile)) {
      const esbuild = await import('esbuild')
      fs.mkdirSync(dir, { recursive: true })
      await esbuild.build({
        stdin: { contents: ENGINE_ENTRY, resolveDir: ROOT, loader: 'ts', sourcefile: 'coach-engine.ts' },
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        outfile,
        // src/lessons pulls React in transitively; the coach needs the facts, not
        // the components. Same stub analyze.mjs uses, for the same reason.
        external: ['react', 'react-dom', 'react/jsx-runtime'],
        logLevel: 'silent',
      })
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('coach-engine-') && f !== path.basename(outfile)) {
          try {
            fs.rmSync(path.join(dir, f))
          } catch {
            /* another run has it open */
          }
        }
      }
    }
    const mod = await import(pathToFileURL(outfile).href)
    loadedEngine = mod
    return mod
  })()
  return enginePromise
}

/**
 * The live view of the history: hands, tournaments, precomputed reports.
 *
 * Supplied by server/index.mjs rather than re-read here, because the server
 * already holds a cache keyed on the history directory's contents and a second
 * copy would drift within a session — the coach would answer about the hands as
 * they were when it started while the screen showed the hand just played.
 */
let source = null

export function setDataSource(fns) {
  source = fns
}

export function appData() {
  if (!source) throw new Error('coach data source not registered — server/index.mjs must call setDataSource')
  const { hands = [], tournaments = [], heroNames = [] } = source.getData() ?? {}
  const src = source
  return {
    hands,
    tournaments,
    heroNames,
    // A getter, so the callers that only want the hands — thread labels, the
    // notebook's measurements — never need the engine that verdicts are
    // applied with.
    get reports() {
      return withCoachVerdicts(src.getReports() ?? {})
    },
  }
}

/**
 * The account's saved postflop solves, or null when this host keeps none.
 *
 * Solves run on the solver server (or, as a fallback, in his browser) and are stored per account in Postgres
 * (online/lib/store.ts, the solves table); only the hosted coach is handed a
 * reader, as `solves: { read(key), list(handId) }` beside getData. The local
 * server has no solve store, and null says so — it is not "no solves".
 */
export function solveStore() {
  return source?.solves ?? null
}

/** Why his solves could not be read this request, or null — said, never shown as "nothing solved". */
export function solvesError() {
  return source?.getSolvesError?.() ?? null
}

let verdictMemo = { reports: null, key: '', solves: null, out: null }

/**
 * The reports with the verdicts he agreed to change applied — the same function
 * the browser applies to the same list, so a tournament reading the coach
 * interprets counts what the review on his screen counts.
 *
 * Needs the engine, and appData is synchronous. runTurn loads the engine before
 * any tool runs; a caller that gets here first with overrides on file is told
 * so, loudly, rather than handed the ungraded counts as though they were final.
 */
function withCoachVerdicts(reports) {
  const list = readVerdicts()
  // And his solves, which outrank a coach's change (src/lib/solveVerdict.ts) —
  // the same order the screen applies them in, so the two count alike.
  const solves = source?.getSolves?.() ?? []
  if (!list.length && !solves.length) return reports
  const eng = injectedEngine ?? loadedEngine
  if (!eng) throw new Error('coach verdicts need the engine loaded first — await engine() before appData()')
  const key = JSON.stringify(list)
  if (verdictMemo.reports !== reports || verdictMemo.key !== key || verdictMemo.solves !== solves) {
    verdictMemo = { reports, key, solves, out: eng.applyAllSolveVerdicts(eng.applyAllOverrides(reports, list), solves) }
  }
  return verdictMemo.out
}

/**
 * Which game a hand is. Mirrors formatOf in src/lib/gameFormat.ts; the two must
 * agree, or the coach and the screen disagree about which hands are in scope.
 */
export const formatOf = h => {
  if (h.gameType !== 'tournament') return 'cash'
  const seats = h.maxSeats ?? 6
  if (seats <= 4) return 'short'
  if (seats >= 7) return 'mtt8'
  return 'mtt6'
}

/**
 * Every format is in scope now, and each is graded on its own terms.
 *
 * This was the coach's gate on which hands it would look at, and for a long time
 * it answered "not the expressos" — which meant a third of his sessions were
 * invisible to the one part of the app he actually talks to. He could not ask
 * about a night of expressos, because as far as this function was concerned he
 * had not played one.
 *
 * The stated reason was that no chart here describes 3-max. True, and beside the
 * point twice over: the coach reads finished analyses rather than charts, and
 * those analyses had exact shove/fold solves in them the whole time. Expressos
 * now have their own bands (BENCH.short) and, preflop, a real equilibrium —
 * which is better grading than any format that was already allowed through.
 *
 * The gate stays a function rather than becoming `() => true`. Formats can be
 * added, and the next one may genuinely have nothing behind it; this is where
 * that gets decided once instead of at seven call sites.
 *
 * Mirrors MODELLED_FORMATS in src/lib/gameFormat.ts. The two must agree.
 */
export const inFormat = h => {
  const f = formatOf(h)
  return f === 'mtt6' || f === 'mtt8' || f === 'short' || f === 'cash'
}

/** How a hand id becomes a thread file name: lossy, and not reversible. */
export const fileSafe = id => String(id).replace(/[^\w.-]/g, '_')

/**
 * A hand id from before ids were the site's own hand number: `<file>#<index>`.
 *
 * Every reference the coach has ever written down — thread names, the ids it
 * repeats back inside old conversations — is in this form, and those threads are
 * the one thing here that cannot be recomputed. So the old form stays readable
 * forever rather than being rewritten out of his history.
 */
const LEGACY_ID = /^(.*)#(\d+)$/

/**
 * Find a hand from whatever form of its id turned up.
 *
 * Exact, then substring, then the file-safe form — because a per-hand thread is
 * named `hand_<file-safe id>` and the coach is told which thread it is on, so
 * the id it repeats back has had its spaces, brackets and `#` flattened to
 * underscores. Without this last step the lookup missed, the coach fell through
 * to a loose numeric match, and it answered confidently about a different hand
 * than the one on screen. Silent, and exactly the failure this app exists to
 * not have.
 *
 * The legacy pass is last for the same reason: it decodes a location rather than
 * an identity, so it must never win over a real id.
 */
export function resolveHand(hands, id) {
  const want = String(id ?? '').trim()
  if (!want) return null
  return (
    hands.find(h => h.id === want) ??
    hands.find(h => h.id.includes(want)) ??
    hands.find(h => fileSafe(h.id) === want) ??
    hands.find(h => fileSafe(h.id).includes(want)) ??
    legacyHand(hands, want) ??
    null
  )
}

/** A `<file>#<index>` reference, in either its raw or its file-safe spelling. */
function legacyHand(hands, want) {
  const m = LEGACY_ID.exec(want) ?? LEGACY_ID.exec(want.replace(/_(\d+)$/, '#$1'))
  if (!m) return null
  const [, file, index] = m
  const n = Number(index)
  return (
    hands.find(h => h.file === file && h.index === n) ??
    hands.find(h => fileSafe(h.file) === fileSafe(file) && h.index === n) ??
    null
  )
}

/**
 * Which history file — and which buy-in of it — an entry reference names.
 *
 * A tournament scope is `tournament_<entry id>`, and an entry id is the file
 * with `#2` on the end for a second buy-in (src/lib/tournamentEntry.ts). The
 * scope is also the thread's file name, so it has been through fileSafe: the
 * spaces and brackets are underscores, and so is the `#`. parseEntryId only
 * knows the real spelling, which meant a second entry arrived as
 * `…no-limit.txt_2`, matched no file, and the coach was told "no tournament
 * matching" about a run that was on his screen. It then read the whole night
 * instead and reviewed the bust from his FIRST buy-in as though it were the
 * second — fluent, sourced, and about the wrong run.
 *
 * Returns the real file name and the life, or null. The `_N` suffix is only
 * tried after the whole string has failed to match a file, and a history file
 * never ends in digits (they end `.txt`), so it cannot steal a first entry.
 */
export function resolveEntry(hands, id) {
  const want = String(id ?? '').trim()
  if (!want) return null
  const byFile = f => hands.find(h => h.file === f)?.file ?? hands.find(h => fileSafe(h.file) === f)?.file ?? null
  const m = /^(.*)[#_](\d+)$/.exec(want)
  const whole = byFile(want)
  if (whole) return { file: whole, life: 1 }
  if (!m) return null
  const file = byFile(m[1])
  return file ? { file, life: Number(m[2]) } : null
}

/**
 * The app's own hand number — `index + 1` within its file, which is what the
 * Replayer and Review screens print. The coach must quote this and never the
 * trailing digits of a hand id, which are one lower and have caused confusion.
 *
 * Read off the hand rather than scraped out of its id. It used to match `#(\d+)$`
 * against the id, which worked only while the id ended in the index — so the day
 * ids became the site's hand number, every label would have quietly become "#?".
 */
export function handNumber(hand) {
  const i = typeof hand === 'object' && hand ? hand.index : null
  return Number.isInteger(i) ? i + 1 : null
}

/** A short, stable label for a hand: what a human would call it out loud. */
export function handLabel(hand) {
  const t = hand.tournamentName ? `${hand.tournamentName} ` : ''
  const no = handNumber(hand)
  return `${t}#${no ?? '?'}`
}

/**
 * What a hand looks like on a link: number, cards, result. See src/lib/handCard.
 *
 * The coach stores which hands it opened alongside every answer, and those are
 * how he gets from a paragraph to the replayer. Stored as ids, though — so
 * without this the links under an answer read `wx:4969711164441688497-27-…`,
 * which names nothing he could recognise and is not even the hand number the
 * app prints.
 */
export async function describeHandCalls(actions) {
  if (!Array.isArray(actions)) return actions
  if (!actions.some(a => a?.name === 'hand' && !a.card)) return actions
  let hands, heroNames, eng
  try {
    ;({ hands, heroNames } = appData())
    eng = await engine()
  } catch {
    // No history loaded, or the engine could not be built. A link with an ugly
    // label still works; a thread that will not load does not.
    return actions
  }
  return actions.map(a => {
    if (a?.name !== 'hand' || a.card) return a
    const hand = resolveHand(hands, a.input?.id)
    if (!hand) return a
    try {
      return { ...a, card: eng.handCard(hand, heroNames) }
    } catch {
      return a
    }
  })
}

/**
 * The same, for a whole conversation as it is served.
 *
 * Done on read rather than at write time so that every thread already on disk —
 * including every one written while ids were still `<file>#<index>` — gets its
 * links back, without rewriting a single stored message.
 */
export async function describeThread(messages) {
  if (!Array.isArray(messages)) return messages
  const out = []
  for (const m of messages) {
    let next = m?.actions ? { ...m, actions: await describeHandCalls(m.actions) } : m
    // The hand each question was asked about, named. Same reason as the links:
    // the id says nothing a person could recognise, and this is the line that
    // tells him where the conversation moved.
    if (m?.viewing && !m.viewingCard) {
      const card = await cardForHand(m.viewing)
      if (card) next = { ...next, viewingCard: card }
    }
    out.push(next)
  }
  return out
}

/** One hand's card, or null if the id does not resolve or the engine will not load. */
async function cardForHand(id) {
  try {
    const { hands, heroNames } = appData()
    const hand = resolveHand(hands, id)
    if (!hand) return null
    return (await engine()).handCard(hand, heroNames)
  } catch {
    return null
  }
}

/**
 * How the notebook reads once its figures have been checked against today.
 *
 * Two jobs, and they are the same job at two ages.
 *
 * A measurement recorded properly comes back paired with what that metric is
 * now — "VPIP 43.7 over 300 hands on 2026-08-06 → 32.9 now" — so it can never
 * be quoted as current, and the comparison is the thing worth knowing anyway.
 *
 * An entry written before any of this existed has its figures loose in the
 * prose, and there is no honest way to re-derive them: the window they were
 * taken over was never recorded. Those entries are not rewritten — they are the
 * record of what was actually said, and that is the one thing here that cannot
 * be recomputed. They are STAMPED instead, so the coach reads them as history.
 * That is the answer to the question a memory design has to answer, which is how
 * a wrong memory dies.
 */
export async function annotateMemory(text, { measurements = [], at = null } = {}) {
  const body = String(text ?? '')
  if (!body.trim()) return body
  let eng
  try {
    eng = await engine()
  } catch {
    return body
  }

  const lines = []
  if (measurements.length) {
    const { hands, heroNames } = appData()
    for (const m of measurements) {
      if (!eng.isRecordedMeasurement(m)) continue
      // Today's value over the same size of window, so the two are comparable.
      const window = heroWindow({ hands, heroNames }, Math.max(1, m.hands))
      const now = window.length ? eng.focusMetrics(window, heroNames)[m.metric] : null
      lines.push(`- ${eng.renderMeasurement(m, Number.isFinite(now) ? now : null)}`)
    }
  }

  const loose = eng.findMeasurements(body)
  const out = [body]
  if (lines.length) out.push('', 'Figures, re-derived just now:', ...lines)
  if (loose.length) {
    out.push(
      '',
      `[The figures in the text above were written${at ? ` on ${at}` : ''} and have NOT been re-derived. ` +
        `They were true over a window that was never recorded, so they cannot be checked and must not be quoted as ` +
        `current. Call a tool for anything you want to state as a number.]`
    )
  }
  return out.join('\n')
}

/** Sessions newest first, tournaments and cash kept apart as they must be. */
export async function sessions({ kind = null } = {}) {
  const eng = await engine()
  const { hands } = appData()
  const list = eng.groupSessions(hands)
  return list.filter(s => !kind || s.kind === kind).sort((a, b) => b.start.localeCompare(a.start))
}

export async function sessionById(id) {
  const all = await sessions()
  if (!id) return all[0] ?? null
  // `2026-12-28|cash` is a Winamax night, never another site's of that date.
  return all.find(s => s.id === id) ?? all.find(s => s.id.startsWith(String(id)) && s.id !== `${id}|gg` && s.id !== `${id}|cp`) ?? null
}

/** Hero's hands only, most recent last — the window every metric is read over. */
export function heroWindow({ hands, heroNames }, n = null) {
  const ordered = hands
    .filter(inFormat)
    .slice()
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
  return n ? ordered.slice(-n) : ordered
}
