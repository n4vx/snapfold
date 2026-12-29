// How he has changed, rather than what he is.
//
// Every other number in this app is a verdict on a pool: here is your VPIP over
// 1,911 hands, here is the band, you are outside it. That answers "how do I
// play" and cannot answer "am I getting better", which is the question anyone
// actually studying asks — and the one this history can answer, because it
// covers a period in which he changed a great deal. Over his tournament career
// so far he has gone from VPIP 42 / PFR 13 to 34 / 22. A single career average
// reports the mean of those two players and describes neither.
//
// Everything here is a ROLLING window, never a cumulative average. A cumulative
// line is dominated by its own past: by hand 1,500 a run of good play moves it
// by a fraction of a point, so the chart flattens exactly as the story gets
// interesting and reads as "nothing is happening". A trailing window forgets, so
// it can show a change.
//
// Two things this file refuses to do, both for the same reason — a chart is
// believed more readily than a number, so it has to be at least as honest:
//
//   · It draws nothing below MIN_POINTS hands. A trend line over 60 hands is a
//     picture of variance with a shape the eye will read as intent.
//   · A window whose denominator is too thin yields null rather than a number,
//     and the chart breaks the line rather than interpolating it. 3-bet is the
//     one that bites: it is measured on opportunities, not hands, so a 300-hand
//     window can hold thirty of them.
import type { HandStat } from './stats'
import { SOLVED_SOURCES, type SolutionSource, type Verdict } from './solution'

/**
 * How many hands each point looks back over.
 *
 * Scaled to the pool rather than fixed, because the same number cannot serve
 * 1,911 tournament hands and 329 expressos — 400 would give the expressos a
 * single point, and 80 would make the tournament line jitter. A sixth of the
 * pool gives roughly six independent windows across the chart, which is enough
 * to see a direction and not so many that each is noise.
 */
export const trendWindow = (n: number): number => Math.max(80, Math.min(400, Math.round(n / 6)))

/** Below this there is no trend to draw, only variance with a shape. */
export const MIN_POINTS = 150

/**
 * Fewest 3-bet opportunities a window needs before its percentage is drawn.
 *
 * 3-bet is the only one of these measured on opportunities rather than on hands
 * dealt, and facing exactly one raise is uncommon — so its denominator inside a
 * window is a fraction of the others. Under this many, one extra 3-bet moves the
 * line several points and the chart invents a trend out of arithmetic.
 */
const MIN_3BET_OPPS = 25

export interface TrendPoint {
  /** Hand number within this pool — the x axis. */
  i: number
  /** When, for the axis labels. */
  t: string
  vpip: number
  pfr: number
  /** Null when the window held too few opportunities to mean anything. */
  threeBet: number | null
  /** Null when too few hands in the window reached a flop. */
  wtsd: number | null
}

export interface StatTrend {
  points: TrendPoint[]
  /** Hands each point looks back over — the chart says this out loud. */
  window: number
  /** Total hands in the pool, so a view can explain an empty chart. */
  hands: number
}

/**
 * VPIP, PFR, 3-bet and WTSD over a trailing window.
 *
 * `stats` must be in time order; callers pass handStats output, which follows
 * the hands as parsed. Sorted here anyway rather than trusted, because a caller
 * that concatenates two accounts gets a plausible-looking chart with a fold in
 * the middle of it, and nothing downstream would catch that.
 */
export function statTrend(stats: HandStat[], windowSize?: number): StatTrend {
  const rows = [...stats].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  const w = windowSize ?? trendWindow(rows.length)
  if (rows.length < MIN_POINTS) return { points: [], window: w, hands: rows.length }

  const points: TrendPoint[] = []
  // One point per hand once the first full window exists. The chart draws far
  // more points than pixels, which is the cheap way to get a smooth line
  // without smoothing it — every point is a real measurement.
  for (let end = w; end <= rows.length; end++) {
    const win = rows.slice(end - w, end)
    const opps = win.filter(s => s.threeBetOpp).length
    const saw = win.filter(s => s.sawFlop).length
    points.push({
      i: end,
      t: win[win.length - 1].timestamp,
      vpip: (win.filter(s => s.vpip).length / w) * 100,
      pfr: (win.filter(s => s.pfr).length / w) * 100,
      threeBet: opps >= MIN_3BET_OPPS ? (win.filter(s => s.threeBet).length / opps) * 100 : null,
      wtsd: saw >= 20 ? (win.filter(s => s.wentToSD).length / saw) * 100 : null,
    })
  }
  return { points, window: w, hands: rows.length }
}

// ——— decision quality ———

/**
 * One graded decision, flattened out of a stored analysis.
 *
 * Carries the hand's timestamp and stack depth rather than a reference to the
 * hand, so every breakdown below is a pass over a flat array. `startBB` is hero's
 * stack at the start of the hand, which is what the report already records.
 */
export interface GradedDecision {
  t: string
  street: string
  startBB: number
  verdict: Verdict
  /** Big blinds given up, when the source knew EV. Null for chart guidance. */
  evLoss: number | null
  /** Who graded it — only a solve's evLoss is added up. */
  source?: SolutionSource
}

export interface QualityPoint {
  i: number
  t: string
  /** Share of decisions in the window graded good, 0..100. */
  good: number
  /** Share graded an outright mistake. The line worth watching. */
  mistake: number
}

export interface QualityTrend {
  points: QualityPoint[]
  window: number
  decisions: number
}

/**
 * Is he getting better?
 *
 * Measured on decisions rather than on money, and that is the whole point of
 * having it. Money over a few thousand tournament hands is mostly a record of
 * which flips came in — a losing month and a winning month can hold identical
 * play. A mistake rate over thousands of graded decisions moves when the play
 * moves and not otherwise, which makes it the one line here that answers the
 * question honestly.
 */
export function qualityTrend(rows: GradedDecision[], windowSize?: number): QualityTrend {
  const sorted = [...rows].sort((a, b) => a.t.localeCompare(b.t))
  const w = windowSize ?? trendWindow(sorted.length)
  if (sorted.length < MIN_POINTS) return { points: [], window: w, decisions: sorted.length }

  const points: QualityPoint[] = []
  for (let end = w; end <= sorted.length; end++) {
    const win = sorted.slice(end - w, end)
    points.push({
      i: end,
      t: win[win.length - 1].t,
      good: (win.filter(d => d.verdict === 'good').length / w) * 100,
      mistake: (win.filter(d => d.verdict === 'mistake').length / w) * 100,
    })
  }
  return { points, window: w, decisions: sorted.length }
}

// ——— where the mistakes are ———

export interface Breakdown {
  key: string
  label: string
  decisions: number
  /** Percent graded good, and percent graded an outright mistake. */
  good: number
  mistake: number
  /** Big blinds given up across this slice, where the grader knew EV. */
  evLost: number
}

const tally = (key: string, label: string, rows: GradedDecision[]): Breakdown => ({
  key,
  label,
  decisions: rows.length,
  good: rows.length ? (rows.filter(d => d.verdict === 'good').length / rows.length) * 100 : 0,
  mistake: rows.length ? (rows.filter(d => d.verdict === 'mistake').length / rows.length) * 100 : 0,
  evLost: rows.reduce((t, d) => t + Math.max(0, d.evLoss ?? 0), 0),
})

/** Slices thinner than this are dropped rather than drawn as a percentage. */
const MIN_SLICE = 30

const STREETS: [string, string][] = [
  ['preflop', 'Preflop'],
  ['flop', 'Flop'],
  ['turn', 'Turn'],
  ['river', 'River'],
]

/**
 * Which street the mistakes happen on.
 *
 * The finding this was built to show is stark enough to be worth stating here:
 * across his graded decisions, preflop runs about 16% mistakes against 3–4% on
 * every street after it. That is not because he plays flops well — it is because
 * preflop is where the volume is and where a chart can call an action wrong.
 * Read it as "this is where the decisions are", not as a compliment about turns.
 */
export const byStreet = (rows: GradedDecision[]): Breakdown[] =>
  STREETS.map(([k, label]) => tally(k, label, rows.filter(d => d.street === k))).filter(
    b => b.decisions >= MIN_SLICE
  )

/**
 * Stack-depth buckets, in the places the game actually changes shape.
 *
 * Not even bands: the boundaries are where the correct strategy moves. Under
 * 10bb it is shove-or-fold and the app solves it exactly; 10–20 is the awkward
 * middle where a chart stops being right and the solver has not taken over;
 * past 40 it is ordinary deep poker.
 */
const DEPTHS: [string, string, number, number][] = [
  ['sub10', 'Under 10bb', 0, 10],
  ['10-20', '10–20bb', 10, 20],
  ['20-40', '20–40bb', 20, 40],
  ['40-80', '40–80bb', 40, 80],
  ['80+', '80bb and up', 80, Infinity],
]

/**
 * How deep he was when it went wrong.
 *
 * His mistake rate climbs with the stack — around 7% short to 13% at 80bb and
 * up — which is the opposite of the shape most players expect and makes sense:
 * short stacks have fewer legal moves and a solver behind them, deep ones have
 * every move available and only a chart's opinion.
 */
export const byStackDepth = (rows: GradedDecision[]): Breakdown[] =>
  DEPTHS.map(([k, label, lo, hi]) =>
    tally(k, label, rows.filter(d => d.startBB >= lo && d.startBB < hi))
  ).filter(b => b.decisions >= MIN_SLICE)

// ——— the 169 ———

export interface GridCell {
  /** 'AKs', 'QQ', 'T9o' — one of the 169. */
  label: string
  /** Times dealt this hand. */
  dealt: number
  /** Times he put money in with it voluntarily. */
  played: number
  /** Share of the times dealt that he played it, 0..100. */
  playedPct: number
  /** Net big blinds across every time it was dealt, played or folded. */
  net: number
}

/**
 * What he actually plays, on the grid every poker player already reads.
 *
 * `net` counts folded hands too, and deliberately: they cost the blinds he was
 * posting, and a grid of only the played ones would show 72o as costless rather
 * than as the small steady leak that folding the blind actually is.
 *
 * Nothing here is graded. It is a picture of his range, not a verdict on it —
 * the two are next to each other on the page and the reader can do the
 * comparison, which is more honest than an app colouring 96s red.
 */
export function handGrid(entries: { combo: string | null; vpip: boolean; netBB: number }[]): Map<string, GridCell> {
  const out = new Map<string, GridCell>()
  for (const e of entries) {
    if (!e.combo) continue
    const cur =
      out.get(e.combo) ?? { label: e.combo, dealt: 0, played: 0, playedPct: 0, net: 0 }
    cur.dealt++
    if (e.vpip) cur.played++
    cur.net += e.netBB
    out.set(e.combo, cur)
  }
  for (const c of out.values()) c.playedPct = c.dealt ? (c.played / c.dealt) * 100 : 0
  return out
}

// ——— luck ———

export interface LuckPoint {
  i: number
  t: string
  /** Cumulative big blinds his equity said he should have won. */
  expected: number
  /** Cumulative big blinds he actually won. */
  actual: number
}

/**
 * Two lines that separate by exactly how much he has run above or below his
 * equity, all-in by all-in.
 *
 * The most-requested chart in any tracker, and the most misread: the gap is not
 * a measure of how unlucky he has been in general, only across the pots that got
 * all-in and were shown down. It says nothing about the folds. A view drawing it
 * should say so rather than let a widening gap stand as a general excuse — which
 * is the exact job this chart gets used for everywhere it exists.
 */
export function luckTrend(
  items: { handId: string; expectedBB: number; actualBB: number }[],
  timeOf: (handId: string) => string | null
): LuckPoint[] {
  const dated = items
    .map(x => ({ ...x, t: timeOf(x.handId) }))
    .filter((x): x is typeof x & { t: string } => !!x.t)
    .sort((a, b) => a.t.localeCompare(b.t))

  let expected = 0
  let actual = 0
  return dated.map((x, idx) => {
    expected += x.expectedBB
    actual += x.actualBB
    return { i: idx + 1, t: x.t, expected, actual }
  })
}

// ——— month by month ———

/**
 * One calendar month, every measure on this page read over just that month.
 *
 * The rolling charts above answer "which way is it moving"; this answers "was
 * October better than August", which is how people actually ask it.
 *
 * No minimum sample, unlike the charts, and on purpose: he asked for every
 * month's figure however few hands are behind it ("even if there is 1 hand
 * played and it makes 100% vpip"). A figure is null only when its denominator
 * is zero — no hands, no 3-bet spots, nothing graded — because then there is
 * no number at all, not a small one. The table carries the sample size in each
 * figure's hover so a thin month can still be read for what it is.
 */
export interface MonthRow {
  /** '2026-08' — the room's clock, as the timestamps are. */
  month: string
  /** The month is still going; its figures are a part-month. */
  soFar: boolean
  hands: number
  vpip: number | null
  pfr: number | null
  threeBet: number | null
  /** Times he faced exactly one raise — what the 3-bet figure is out of. */
  threeBetOpps: number
  /** Graded decisions inside the month's analysed hands. */
  decisions: number
  mistake: number | null
  analysedHands: number
  /** Solved or nash decisions — the only ones evLostPer100 adds up. */
  evKnown: number
  /** bb given up per 100 analysed hands, in solved spots only — the night report's rule. */
  evLostPer100: number | null
  wonPer100: number | null
  /** Null when not measured — luck still computing, or the month predates it. */
  luckBB: number | null
  allIns: number
}

export interface MonthInput {
  stats: HandStat[]
  decisions: GradedDecision[]
  /** Timestamps of the hands that have an analysis. */
  analysed: string[]
  /** All-in items with their time; null while luck is still being worked out. */
  luck: { t: string; expectedBB: number; actualBB: number }[] | null
  /** LuckSummary.coveredFrom — months before this one were not looked at. */
  luckFrom: string | null
  /** Today, so the current month can say it is a part-month. */
  now: string
}

const monthOf = (t: string) => t.slice(0, 7)

export function monthlyProgress(input: MonthInput): MonthRow[] {
  const months = new Set(input.stats.map(s => monthOf(s.timestamp)))
  const nowMonth = monthOf(input.now)
  // The month the luck window starts in is only partly covered, so it counts as
  // unmeasured along with everything before it. A half-measured month would
  // print a confident number for a fraction of its all-ins.
  const luckStart = input.luckFrom ? monthOf(input.luckFrom) : null

  return [...months].sort().map(month => {
    const st = input.stats.filter(s => monthOf(s.timestamp) === month)
    const dec = input.decisions.filter(d => monthOf(d.t) === month)
    const analysedHands = input.analysed.filter(t => monthOf(t) === month).length
    const opps = st.filter(s => s.threeBetOpp).length
    const known = dec.filter(d => d.evLoss != null && d.source != null && SOLVED_SOURCES.has(d.source))
    const luckMeasured = input.luck != null && (luckStart == null || month > luckStart)
    const allIns = luckMeasured ? input.luck!.filter(x => monthOf(x.t) === month) : []

    return {
      month,
      soFar: month === nowMonth,
      hands: st.length,
      vpip: st.length ? (st.filter(s => s.vpip).length / st.length) * 100 : null,
      pfr: st.length ? (st.filter(s => s.pfr).length / st.length) * 100 : null,
      threeBetOpps: opps,
      threeBet: opps ? (st.filter(s => s.threeBet).length / opps) * 100 : null,
      decisions: dec.length,
      mistake: dec.length
        ? (dec.filter(d => d.verdict === 'mistake').length / dec.length) * 100
        : null,
      analysedHands,
      evKnown: known.length,
      evLostPer100: analysedHands
        ? (known.reduce((t, d) => t + Math.max(0, d.evLoss!), 0) / analysedHands) * 100
        : null,
      wonPer100: st.length ? (st.reduce((t, s) => t + s.netBB, 0) / st.length) * 100 : null,
      luckBB: luckMeasured ? allIns.reduce((t, x) => t + x.actualBB - x.expectedBB, 0) : null,
      allIns: allIns.length,
    }
  })
}

// ——— money by month ———

export interface MonthMoney {
  /** Buy-ins paid, re-entries and fee included, as the room charged them. */
  spent: number
  /** Prizes and bounties together. */
  won: number
  bounties: number
  /** Won minus spent, plus cash results — what the month did to his account. */
  net: number
  /** Net over spent, 0..100-ish. Null when nothing was bought — cash has no ROI. */
  roi: number | null
  /** Buy-ins counted, so a 300% ROI on two entries says it is two entries. */
  entries: number
}

/**
 * What each month cost and paid, in euros.
 *
 * Per buy-in, not per tournament: one file can hold two goes at it, and each is
 * money paid on its own (see tournamentEntry.ts). A run is filed under the day
 * the tournament started — a late MTT that pays out at 2am on the 1st was played
 * in the month he sat down to it.
 *
 * Money is the noisiest thing on the page, and the table says so by putting it
 * last; nothing here pretends otherwise.
 */
export function monthlyMoney(input: {
  runs: { t: string | null; buyIn: number; winnings: number; bounty: number }[]
  /** Cash hands: the € result of each. */
  cash: { t: string; net: number }[]
}): { months: Map<string, MonthMoney>; undated: number } {
  const months = new Map<string, MonthMoney>()
  const at = (m: string) => {
    let cur = months.get(m)
    if (!cur) months.set(m, (cur = { spent: 0, won: 0, bounties: 0, net: 0, roi: null, entries: 0 }))
    return cur
  }
  let undated = 0
  for (const r of input.runs) {
    // Left out rather than guessed into a month, and counted so the page can say so.
    if (!r.t) { undated++; continue }
    const cur = at(monthOf(r.t))
    cur.spent += r.buyIn
    cur.won += r.winnings + r.bounty
    cur.bounties += r.bounty
    cur.net += r.winnings + r.bounty - r.buyIn
    cur.entries++
  }
  for (const c of input.cash) at(monthOf(c.t)).net += c.net
  for (const m of months.values()) m.roi = m.spent > 0 ? ((m.won - m.spent) / m.spent) * 100 : null
  return { months, undated }
}

export interface CashSession {
  t: string
  net: number
  label: string
  hands: number
  table: string
}

/**
 * The money line: every result in the order it was played, and the running total.
 *
 * One definition because two pages draw it (Report over everything, Trends over
 * its months), and two that disagreed about the same euros would both be wrong.
 * A tournament with no start date has no place on the line and is left off it.
 */
export function profitLine(input: {
  tournaments: { started: string | null; net: number; name: string }[]
  hands: { id: string; file: string; gameType: string; tableName?: string | null; timestamp: string }[]
  /** Per hand; netChips is money at a cash table. */
  stats: { id: string; netChips: number }[]
}): { points: { t: string; cum: number; label: string }[]; cashSessions: CashSession[] } {
  const events: { t: string; net: number; label: string }[] = []
  for (const t of input.tournaments) if (t.started) events.push({ t: t.started, net: t.net, label: t.name })
  // Cash: one event per session file.
  const cash = new Map<string, CashSession>()
  const statById = new Map(input.stats.map(s => [s.id, s]))
  for (const h of input.hands) {
    if (h.gameType !== 'cashgame') continue
    const s = statById.get(h.id)
    if (!s) continue
    const cur = cash.get(h.file) ?? { t: h.timestamp, net: 0, label: `Cash · ${h.tableName}`, hands: 0, table: h.tableName ?? '—' }
    cur.net += s.netChips
    cur.hands++
    cash.set(h.file, cur)
  }
  events.push(...cash.values())
  events.sort((a, b) => a.t.localeCompare(b.t))
  let cum = 0
  const points = events.map(e => {
    cum += e.net
    return { t: e.t, cum: Math.round(cum * 100) / 100, label: e.label }
  })
  return { points, cashSessions: [...cash.values()] }
}
