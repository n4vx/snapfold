#!/usr/bin/env node
// The coaching brief: the app's own analysis, sliced by time.
//
// This computes almost nothing. Every figure is read from something the app
// already produced — the server's parsed hands and tournament summaries, the
// precomputed reports behind the Review screen, the dashboard's own stats and
// leak finder, the lessons' fact engine — because a coach that reimplements
// VPIP is a coach that will eventually argue with the dashboard.
//
// What it genuinely adds is the two things the app has no place for: cutting
// those outputs into sessions so "how did last night go" has an answer, and
// scoring the focus points from last time against the hands played since.
//
//   node scripts/coach-brief.mjs [--hands N] [--sessions N] [--json]
//   node scripts/coach-brief.mjs --hand <hand id>   # the in-app coach's own context block
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = process.env.PORT || 4321
const COACH_DIR = path.join(ROOT, '.coach')
const FOCUS_FILE = path.join(COACH_DIR, 'focus.json')
const JOURNAL_FILE = path.join(COACH_DIR, 'journal.md')
const ESTABLISHED_FILE = path.join(COACH_DIR, 'established.md')

const args = process.argv.slice(2)
const opt = (name, dflt) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt
}
const RECENT_HANDS = Number(opt('--hands', 300))
const SESSIONS_SHOWN = Number(opt('--sessions', 6))
const TOURNAMENTS_SHOWN = Number(opt('--tournaments', 5))
const AS_JSON = args.includes('--json')
const ONE_HAND = opt('--hand', null)

// ——————————————————————————————————————————————— what the app already produced
//
// The server owns where the histories live and keeps the analysis fresh, so a
// plain GET is also the refresh: /api/data reparses on any change and schedules
// reanalysis of whatever went stale.
const get = async p => {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`)
  if (!res.ok) throw new Error(`${p} → HTTP ${res.status}`)
  return res.json()
}
let data
let analysis = { reports: {} }
try {
  data = await get('/api/data')
  analysis = await get('/api/analysis').catch(() => ({ reports: {} }))
} catch (err) {
  console.error(
    `Could not reach the app on :${PORT} (${err.message}).\n` +
      `The server is what knows where your histories are and what has been analysed.\n` +
      `  start it with: npm start`
  )
  process.exit(1)
}

// --tournament scopes the whole brief to one tournament. Winamax writes one
// file per tournament, so a fragment of the file name or the tournament name is
// enough to name it — "SPACE KO", "1142000749", "20260804".
// Everything downstream — the gto charts, the REG benchmarks, the leak flags —
// describes 6-max and 8-max tournament poker, each on its own charts. A cash game
// or a 3-max table graded against those is not a worse session, it is a different
// sport, and pooling them makes the focus scoring meaningless. Excluded by
// default, counted out loud, --all to override.
//
// This used to read `maxSeats >= 6` while the server read `5..6`, so the brief and
// the coach disagreed about whether an 8-max hand existed. Both now say the same
// thing, which is what src/lib/gameFormat.ts says.
const INCLUDE_ALL = args.includes('--all')
const inFormat = h => h.gameType === 'tournament' && (h.maxSeats ?? 6) >= 5
const allHands = data.hands ?? []
const offFormat = INCLUDE_ALL ? [] : allHands.filter(h => !inFormat(h))
const inScope = INCLUDE_ALL ? allHands : allHands.filter(inFormat)

const TOURNAMENT = opt('--tournament', null)
const hands = TOURNAMENT
  ? inScope.filter(h =>
      `${h.file ?? ''} ${h.tournamentName ?? ''}`.toLowerCase().includes(TOURNAMENT.toLowerCase())
    )
  : inScope
if (TOURNAMENT && !hands.length) {
  const names = [...new Set(allHands.map(h => h.tournamentName).filter(Boolean))]
  console.error(
    `No hands match --tournament "${TOURNAMENT}".\nTournaments in the history:\n` +
      names.map(n => `  ${n}`).join('\n')
  )
  process.exit(1)
}
const heroNames = data.heroNames ?? []
const tournaments = data.tournaments ?? []
const reports = analysis.reports ?? {}
if (!hands.length) {
  console.error('No hands in the history.')
  process.exit(1)
}

// ——————————————————————————————————————————————— the app's engine, as-is
//
// Bundled from src/ rather than reimplemented, the same way
// build-lessons-page.mjs does it. React is externalised for the Yarn PnP reason
// documented there.
const bundle = path.join(ROOT, 'node_modules', '.cache', 'coach-brief.mjs')
fs.mkdirSync(path.dirname(bundle), { recursive: true })
await esbuild.build({
  stdin: {
    contents: `
      export { heroFacts, REG } from './src/lessons/heroFacts'
      export { handStats, aggregate, findLeaks } from './src/lib/stats'
      export { buildCoachContext, buildHeroProfile } from './src/lib/coachContext'
      export { buildReplay } from './src/lib/replay'
      export { buildReport } from './src/lib/report'
      export { fromCached } from './src/lib/analysisCache'
      export { villainStats } from './src/lib/villains'
    `,
    resolveDir: ROOT,
    loader: 'ts',
    sourcefile: 'brief.ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: bundle,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  logLevel: 'silent',
})
const app = await import(pathToFileURL(bundle).href)
const cleanup = () => fs.rmSync(bundle, { force: true })

// ——————————————————————————————————————————————— --hand: the in-app coach's block
//
// Not a description of the hand written for this script — the exact text the
// panel's model is given, so the CLI coach and the in-app coach are reading the
// same page.
if (ONE_HAND) {
  const hand = hands.find(h => h.id === ONE_HAND) ?? hands.find(h => h.id.includes(ONE_HAND))
  if (!hand) {
    console.error(`No hand matching "${ONE_HAND}".`)
    cleanup()
    process.exit(1)
  }
  const snaps = app.buildReplay(hand)
  // Prefer the precomputed report: it carries the equities and the solver
  // regrade. buildReport alone is chart-graded and would disagree with Review.
  const cached = reports[hand.id]
  const report = cached ? app.fromCached(cached) : app.buildReport(hand, snaps)
  console.log(
    app.buildCoachContext({
      hand,
      snaps,
      report,
      profile: app.buildHeroProfile(hands, heroNames),
      villainStats: app.villainStats(hands),
    })
  )
  if (!cached) {
    console.log('\n(no precomputed analysis for this hand — verdicts above are chart-graded only)')
  }
  cleanup()
  process.exit(0)
}

// ——————————————————————————————————————————————— sessions
//
// A session is a day you played on. Winamax writes one file per tournament and
// an evening is usually three of them, so the day is the smallest slice with
// enough hands to say anything.
const dayOf = h => {
  const t = h.timestamp ? new Date(h.timestamp) : null
  if (t && !Number.isNaN(t.getTime())) {
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
  }
  const m = /^(\d{4})(\d{2})(\d{2})_/.exec(h.id ?? '') // 20260804_NAME…
  return m ? `${m[1]}-${m[2]}-${m[3]}` : 'unknown'
}

// The app labels hands index+1 (Replayer.tsx, Review.tsx) while a hand id ends
// with the raw index. Quote the app's number, or the brief and the screen argue
// about which hand they are looking at.
const handNo = id => {
  const m = /#(\d+)$/.exec(String(id ?? ''))
  return m ? `#${Number(m[1]) + 1}` : ''
}

const byDay = new Map()
for (const h of hands) {
  const d = dayOf(h)
  if (!byDay.has(d)) byDay.set(d, [])
  byDay.get(d).push(h)
}
const days = [...byDay.keys()].filter(d => d !== 'unknown').sort()
const lastDay = days[days.length - 1] ?? null
const lastSession = lastDay ? byDay.get(lastDay) : []

const ordered = [...hands].sort(
  (a, b) => dayOf(a).localeCompare(dayOf(b)) || String(a.id).localeCompare(String(b.id))
)
const recent = ordered.slice(-RECENT_HANDS)

// ——————————————————————————————————————————————— metrics
//
// Accessors, not calculations: each one names a field heroFacts already
// computed. They exist so a focus point can say which number measures it and be
// scored automatically next time.
const entered = f => f.entries.raised + f.entries.limped + f.entries.calledARaise
const share = (n, f) => (entered(f) ? (n / entered(f)) * 100 : 0)
const seat = (f, pos) => f.byPosition.find(p => p.pos === pos)?.perHand ?? 0

const METRICS = {
  vpip: { label: 'VPIP', unit: '%', better: 'near', get: f => f.agg.vpip },
  pfr: { label: 'PFR', unit: '%', better: 'up', get: f => f.agg.pfr },
  gap: { label: 'VPIP−PFR gap', unit: 'pts', better: 'down', get: f => f.agg.vpip - f.agg.pfr },
  limpShare: { label: 'limp share of pots entered', unit: '%', better: 'down', get: f => share(f.entries.limped, f) },
  callRaiseShare: { label: 'cold-call share of pots entered', unit: '%', better: 'down', get: f => share(f.entries.calledARaise, f) },
  raiseShare: { label: 'raise share of pots entered', unit: '%', better: 'up', get: f => share(f.entries.raised, f) },
  // 'near', not 'up': a reg 3-bets 6–9%, so overshooting the target is a leak in
  // the other direction and the scoreboard has to say so rather than applaud it.
  threeBet: { label: '3-bet', unit: '%', better: 'near', get: f => f.agg.threeBet },
  wtsd: { label: 'WTSD', unit: '%', better: 'near', get: f => f.agg.wtsd },
  // WTSD says how often he arrives at a showdown; wsd says whether he should
  // have. Read together they separate "bluffs too much" from "calls too much".
  wsd: { label: 'won at showdown', unit: '%', better: 'up', get: f => f.agg.wsd },
  af: { label: 'aggression factor', unit: '', better: 'up', get: f => f.agg.af },
  sbPerHand: { label: 'SB net per hand', unit: 'bb', better: 'up', get: f => seat(f, 'SB') },
  bbPerHand: { label: 'BB net per hand', unit: 'bb', better: 'up', get: f => seat(f, 'BB') },
  netPerHand: { label: 'net per hand', unit: 'bb', better: 'up', get: f => (f.agg.hands ? f.agg.netBB / f.agg.hands : 0) },
  // Descriptive, not comparative: he raises good hands and limps bad ones, so
  // these carry different cards before they carry different play.
  netWhenRaised: { label: 'net per hand when you raised in', unit: 'bb', better: 'up', get: f => f.entryValue.raised.perHand },
  netWhenLimped: { label: 'net per hand when you limped in', unit: 'bb', better: 'up', get: f => f.entryValue.limped.perHand },
  netWhenCalledRaise: { label: 'net per hand when you called a raise', unit: 'bb', better: 'up', get: f => f.entryValue.calledARaise.perHand },
}

const view = hs => {
  const facts = app.heroFacts(hs, heroNames)
  const metrics = {}
  for (const [k, m] of Object.entries(METRICS)) metrics[k] = m.get(facts)
  return { facts, metrics }
}

// ——————————————————————————————————————————————— graded decisions
//
// Read straight out of the precomputed reports — these are the verdicts the
// Review screen shows. Only solved and nash spots carry EV, so only those are
// summed: putting a bb figure on a chart opinion is the one thing this app
// exists not to do.
const SOLVED = new Set(['solved', 'nash'])
function grade(hs) {
  const ids = new Set(hs.map(h => h.id))
  const tally = { good: 0, debatable: 0, mistake: 0 }
  const patterns = new Map()
  let evLoss = 0
  let evGraded = 0
  let covered = 0

  for (const [id, report] of Object.entries(reports)) {
    if (!ids.has(id)) continue
    covered++
    for (const d of report.decisions ?? []) {
      const src = d.solution?.source ?? 'unsolved'
      tally[d.verdict] = (tally[d.verdict] ?? 0) + 1
      if (SOLVED.has(src) && d.evLoss != null) {
        evLoss += d.evLoss
        evGraded++
      }
      if (d.verdict !== 'mistake') continue
      // "JTo: fold from HJ" — the tail is the pattern, the hand is the instance.
      const headline = d.advice?.headline ?? 'unknown'
      const key = `${d.street} · ${headline.includes(': ') ? headline.slice(headline.indexOf(': ') + 2) : headline}`
      const p = patterns.get(key) ?? { key, count: 0, ev: 0, solved: 0, example: null }
      p.count++
      if (SOLVED.has(src)) {
        p.solved++
        if (d.evLoss != null) p.ev += d.evLoss
      }
      if (!p.example) p.example = { id, step: d.step }
      patterns.set(key, p)
    }
  }
  const decisions = tally.good + tally.debatable + tally.mistake
  return {
    tally,
    decisions,
    covered,
    wanted: ids.size,
    evLoss,
    evGraded,
    mistakeRate: decisions ? (tally.mistake / decisions) * 100 : 0,
    patterns: [...patterns.values()].sort((a, b) => b.solved - a.solved || b.count - a.count),
  }
}

// ——————————————————————————————————————————————— focus points
//
// The rules you were given last time, scored against the hands played since.
// A goal nobody measures is a goal you get told about again in three weeks.
const focus = (() => {
  try {
    return JSON.parse(fs.readFileSync(FOCUS_FILE, 'utf8'))
  } catch {
    return null
  }
})()
const handsSince = iso => ordered.filter(h => dayOf(h) >= String(iso ?? '').slice(0, 10))

// ——————————————————————————————————————————————— output
const n1 = v => (Math.round(v * 10) / 10).toFixed(1)
const n2 = v => (Math.round(v * 100) / 100).toFixed(2)
const sgn = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`
const row = (...cells) => `| ${cells.join(' | ')} |`
const L = []
const out = s => L.push(s)

const all = view(hands)
const rec = view(recent)
const ses = lastSession.length ? view(lastSession) : null
const gAll = grade(hands)
const gRec = grade(recent)
const gSes = lastSession.length ? grade(lastSession) : null

if (AS_JSON) {
  console.log(
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        lastDay,
        days: days.slice(-SESSIONS_SHOWN),
        all: { hands: hands.length, metrics: all.metrics, grade: gAll },
        recent: { hands: recent.length, metrics: rec.metrics, grade: gRec },
        session: ses && { day: lastDay, hands: lastSession.length, metrics: ses.metrics, grade: gSes },
        focus,
      },
      null,
      2
    )
  )
  cleanup()
  process.exit(0)
}

out(`# Coaching brief · ${new Date().toISOString().slice(0, 10)}`)
out('')
out(`${hands.length} hands · ${days.length} sessions · heroes ${heroNames.join(', ')}`)
if (offFormat.length) {
  // Name them. A silently narrowed pool is how a scoreboard starts lying.
  const buckets = new Map()
  for (const h of offFormat) {
    const what = h.gameType === 'cashgame' ? 'cash game' : `${h.maxSeats}-max`
    const key = `${what} — ${h.tournamentName ?? h.file}`
    buckets.set(key, (buckets.get(key) ?? 0) + 1)
  }
  out(
    `▶ **${offFormat.length} hands left out** — not 6-max or 8-max tournament poker, which is what the ` +
      `charts, the reg benchmarks and the leak flags are built for. Pass \`--all\` to include them.`
  )
  for (const [k, n] of [...buckets].sort((a, b) => b[1] - a[1])) out(`  - ${n} hands · ${k}`)
}
// Coverage is reported, never acted on. Analysing is the app's job and it does
// it in the background; a coach that stops to run the analyser is a coach that
// makes you wait mid-tournament for hands you already played.
const missing = gAll.wanted - gAll.covered
if (missing > 0) {
  out(
    `${missing} of ${gAll.wanted} hands are not analysed yet and are simply left out below ` +
      `(${gAll.covered} counted). The server analyses in the background — nothing to do.`
  )
}
if (lastDay === new Date().toISOString().slice(0, 10)) {
  out(
    `▶ **You are playing today.** The last session is still open, so its row is a ` +
      `handful of hands and will keep moving. Read the recent window, not the session row.`
  )
}

out('')
out('## Focus points in play')
if (!focus?.items?.length) {
  out("None set — nothing has been agreed as this period's work. Set some at the end of this session.")
} else {
  const since = handsSince(focus.setAt)
  const sinceM = since.length ? view(since).metrics : null
  const base = focus.baseline ?? {}
  out(
    `Set ${focus.setAt}${focus.note ? ` — ${focus.note}` : ''} · ${since.length} hands since ` +
      `(${since.length < 100 ? 'small sample: read as a direction, not a verdict' : 'enough to read'})`
  )
  out('')
  for (const it of focus.items) {
    const m = METRICS[it.metric]
    if (!m || !sinceM) {
      out(`- **${it.rule}** — \`${it.metric}\` ${m ? 'not measurable yet' : 'is not a known metric'}`)
      continue
    }
    const now = sinceM[it.metric]
    const was = base[it.metric]
    // 'near' metrics (VPIP, WTSD) are only better or worse relative to where you want to land,
    // so score them as distance closed to the target rather than raw direction.
    const delta =
      was == null
        ? null
        : m.better === 'near'
          ? it.target == null
            ? null
            : Math.abs(was - it.target) - Math.abs(now - it.target)
          : (now - was) * (m.better === 'down' ? -1 : 1)
    const moved = delta == null ? '—' : delta > 0.5 ? '✓ improving' : delta < -0.5 ? '✗ worse' : '· flat'
    out(
      `- **${it.rule}**\n  ${m.label}: ${was == null ? '?' : n1(was)}${m.unit} when set → ` +
        `${n1(now)}${m.unit} since` +
        (it.target != null ? ` · target ${it.target}${m.unit}` : '') +
        ` · ${moved}`
    )
  }
}

out('')
out('## Last session')
if (!ses) {
  out('No dated hands.')
} else {
  // One line per BUY-IN: a summary file holds a whole summary per entry, and a
  // tournament he busted and re-entered cost him twice.
  const played = tournaments
    .filter(t => String(t.started ?? '').slice(0, 10) === lastDay)
    .flatMap(t => {
      const runs = t.entries?.length ? t.entries : [t]
      return runs.map(
        (e, i) =>
          `${t.name}${runs.length > 1 ? ` (entry ${e.life ?? i + 1} of ${runs.length})` : ''} — ` +
          `${e.finishPlace ? `${e.finishPlace}/${e.registered ?? '?'}` : '?'}, net ${sgn(e.net ?? 0)}€`
      )
    })
  out(`**${lastDay}** · ${lastSession.length} hands`)
  for (const p of played) out(`- ${p}`)
  out('')
  out(row('', 'session', `last ${recent.length}`, 'all time', 'reg'))
  out(row('---', '---', '---', '---', '---'))
  for (const k of ['vpip', 'pfr', 'gap', 'limpShare', 'callRaiseShare', 'threeBet', 'wtsd', 'wsd', 'af', 'netPerHand']) {
    const m = METRICS[k]
    out(
      row(
        m.label,
        n1(ses.metrics[k]) + m.unit,
        n1(rec.metrics[k]) + m.unit,
        n1(all.metrics[k]) + m.unit,
        { vpip: app.REG.vpip, pfr: app.REG.pfr, gap: app.REG.gap, threeBet: app.REG.threeBet,
          wtsd: app.REG.wtsd, wsd: app.REG.wsd, af: app.REG.af }[
          k
        ] ?? ''
      )
    )
  }
  out('')
  out(
    `Decisions graded — session ${gSes.tally.good}✓ / ${gSes.tally.debatable}~ / ${gSes.tally.mistake}✗ ` +
      `(${n1(gSes.mistakeRate)}% mistakes) · all time ${n1(gAll.mistakeRate)}%`
  )
  if (gSes.evGraded) {
    out(
      `EV given up in solved spots: ${n2(gSes.evLoss)}bb over ${gSes.evGraded} decisions — ` +
        `these are real numbers, the rest of the grades are chart opinions.`
    )
  }
}

out('')
out(`## Recurring mistakes, last ${recent.length} hands`)
out(
  'The `solved` column is what carries EV. A high count with 0 solved is a chart ' +
    'disagreement, not a proven leak.'
)
out('')
out(row('pattern', 'times', 'solved', 'EV lost', 'example', 'no.'))
out(row('---', '---', '---', '---', '---', '---'))
for (const p of gRec.patterns.slice(0, 8)) {
  out(
    row(
      p.key,
      String(p.count),
      String(p.solved),
      p.ev ? `${n2(p.ev)}bb` : '—',
      p.example ? `\`#/replayer/${encodeURIComponent(p.example.id)}/${p.example.step}\`` : '',
      p.example ? handNo(p.example.id) : ''
    )
  )
}

out('')
out(`## By seat, last ${recent.length} hands`)
out(row('seat', 'hands', 'VPIP', 'PFR', 'bb/hand'))
out(row('---', '---', '---', '---', '---'))
for (const p of rec.facts.byPosition) {
  out(row(p.pos, String(p.hands), n1(p.vpip) + '%', n1(p.pfr) + '%', n2(p.perHand)))
}

// The dashboard's own leak finder, run over the recent window rather than all time.
out('')
out('## Dashboard leak flags')
for (const l of app.findLeaks(rec.facts.agg)) out(`- **${l.title}** (${l.severity}) — ${l.detail}`)

out('')
out('## Recent sessions')
out(row('day', 'hands', 'VPIP', 'PFR', 'limp%', 'bb/hand', 'mistakes'))
out(row('---', '---', '---', '---', '---', '---', '---'))
for (const d of days.slice(-SESSIONS_SHOWN)) {
  const hs = byDay.get(d)
  const m = view(hs).metrics
  const g = grade(hs)
  out(
    row(
      d,
      String(hs.length),
      n1(m.vpip) + '%',
      n1(m.pfr) + '%',
      n1(m.limpShare) + '%',
      n2(m.netPerHand),
      g.decisions ? `${n1(g.mistakeRate)}%` : '—'
    )
  )
}

// ——————————————————————————————————————————————— where the money came from
//
// Net split by how he got into the pot, plus the hands that actually moved the
// stack. This answers "where did a winning session come from" — and nothing
// more. It is NOT a strategy comparison: the routes carry different cards
// before they carry different play, so a fat limped column means he limped
// aces, not that limping works.
out('')
out(`## Where the money came from${TOURNAMENT ? '' : ', all hands'}`)
const ev = all.facts.entryValue
out(row('you entered by…', 'hands', 'net bb', 'bb/hand'))
out(row('---', '---', '---', '---'))
for (const [label, v] of [
  ['Raising', ev.raised],
  ['Limping', ev.limped],
  ["Calling someone's raise", ev.calledARaise],
  ['Checking the BB option', ev.checked],
  ['Folding preflop', ev.folded],
]) {
  out(row(label, String(v.hands), n1(v.netBB), n2(v.perHand)))
}
out('')
out(
  'Descriptive only — these columns hold different starting hands, not the same ' +
    'hands played two ways. Nothing here says what would have happened had he raised instead.'
)
out('')
out('Biggest swings')
out(row('no.', 'hand', 'entered by', 'net bb', 'replay'))
out(row('---', '---', '---', '---', '---'))
for (const s of all.facts.swings.slice(0, 8)) {
  out(
    row(
      handNo(s.id),
      s.label ?? '?',
      s.entry,
      n1(s.netBB),
      `\`#/replayer/${encodeURIComponent(s.id)}/0\``
    )
  )
}

// ——————————————————————————————————————————————— tournaments
//
// Winamax writes one file per tournament, so the file is the tournament. The
// day rows above blur an evening's three tables into one line — this is the
// smaller slice, for when one tournament is what is being asked about. Read the
// hands column first: plenty of these are too short to mean anything alone.
const byFile = new Map()
for (const h of hands) {
  const f = h.file ?? 'unknown'
  if (!byFile.has(f)) byFile.set(f, [])
  byFile.get(f).push(h)
}
const startOf = hs => {
  let min = Infinity
  for (const h of hs) {
    const t = Date.parse(h.timestamp ?? '')
    if (!Number.isNaN(t)) min = Math.min(min, t)
  }
  return min
}
// Winamax names the summary after the hand file with a _summary suffix, so the
// two only line up once that is stripped.
const summaryKey = f => String(f ?? '').replace(/_summary\.txt$/, '.txt')
const summaryFor = file => tournaments.find(t => summaryKey(t.file) === file) ?? null
const shownFiles = [...byFile.keys()]
  .filter(f => f !== 'unknown')
  .sort((a, b) => startOf(byFile.get(a)) - startOf(byFile.get(b)) || a.localeCompare(b))
  .slice(-TOURNAMENTS_SHOWN)

out('')
out(`## Last ${shownFiles.length} tournaments`)
out(row('day', 'tournament', 'hands', 'VPIP', 'PFR', 'limp%', 'bb/hand', 'finish'))
out(row('---', '---', '---', '---', '---', '---', '---', '---'))
for (const f of shownFiles) {
  const hs = byFile.get(f)
  const m = view(hs).metrics
  const t = summaryFor(f)
  // The hand's own name is the short one — the summary appends "- Late
  // Registration" and the tournament id, which says nothing about the poker.
  const name = hs[0]?.tournamentName ?? t?.name ?? f
  out(
    row(
      dayOf(hs[0]),
      name.length > 30 ? name.slice(0, 29) + '…' : name,
      String(hs.length),
      n1(m.vpip) + '%',
      n1(m.pfr) + '%',
      n1(m.limpShare) + '%',
      n2(m.netPerHand),
      t?.finishPlace ? `${t.finishPlace}/${t.registered ?? '?'}` : '—'
    )
  )
}
// The row above is the whole FILE, and a file can hold two goes at the same
// tournament — the hands are both runs pooled and the finish is the last one.
// Said here rather than left to be inferred from a stat that spans two games.
const reEntered = shownFiles.filter(f => (summaryFor(f)?.entries?.length ?? 1) > 1)
if (reEntered.length) {
  out('')
  out(
    `Note: ${reEntered.length === 1 ? 'one of these' : `${reEntered.length} of these`} he entered more than once — ` +
      'the hands are every run pooled and the finish is the last one. Ask for the tournament by name to get them apart.'
  )
}

// Two records, and the split is the point. The journal is a rolling log whose
// oldest entries fall off the bottom; anything that has to survive that goes in
// established.md, which prints whole. If established.md ever grows past a screen
// it has stopped being the durable set and needs pruning, not a bigger cap.
out('')
out('## Established')
if (fs.existsSync(ESTABLISHED_FILE)) {
  // The file carries its own H1 so it reads standalone; the brief already
  // printed a heading, so drop it here rather than show two.
  const text = fs.readFileSync(ESTABLISHED_FILE, 'utf8').trim().replace(/^#\s+.*\n+/, '')
  out(text || '(empty)')
} else {
  out('(none yet — .coach/established.md holds what must outlive the journal)')
}

out('')
const JOURNAL_LINES = 80
out('## Journal')
if (fs.existsSync(JOURNAL_FILE)) {
  const lines = fs.readFileSync(JOURNAL_FILE, 'utf8').trim().split('\n')
  out(lines.length ? lines.slice(0, JOURNAL_LINES).join('\n') : '(empty)')
  if (lines.length > JOURNAL_LINES) {
    const dropped = lines.length - JOURNAL_LINES
    out('')
    out(
      `_(${dropped} older lines not shown — the journal is ${lines.length} lines. ` +
        `Anything below the cut that still matters belongs in established.md.)_`
    )
  }
} else {
  out('(none yet — .coach/journal.md is written by the coach at the end of a session)')
}

console.log(L.join('\n'))
cleanup()
