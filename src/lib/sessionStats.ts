// What a night was worth, and whether it was played the way it was meant to be.
//
// Everything here is read off engines that already exist — handStats and
// aggregate for the play, the precomputed reports for the verdicts, the
// tournament summaries for the results. Nothing is recomputed, because a session
// page that disagreed with the dashboard about the same night would be worse
// than no session page.
//
// The baseline every number is shown against is *the hands before this night*,
// not all-time. "VPIP 38%" says nothing on its own; "38%, against 44% coming in"
// is the whole point of reviewing a session.
import type { Hand, TournamentSummary } from './types'
import type { CachedReport } from './analysisCache'
import { aggregate, handStats, type Aggregate } from './stats'
import { formatOf } from './gameFormat'
import { heroFacts } from '../lessons/heroFacts'
import { resolveAmounts } from './adviceText'
import type { Session } from './session'
import { entriesIn, summaryEntryFor } from './tournamentEntry'
import { SOLVED_SOURCES } from './solution'

/**
 * How he played over some hands, and how that compares with what came before.
 *
 * Lifted out of the night report because a tournament wants the same answer and
 * was getting none — the night page carried VPIP, PFR, 3-bet, WTSD and AF against
 * a running baseline, and the tournament page carried a chart and a list of
 * hands. Two grains of the same question, so one implementation of it.
 *
 * The delta is the point, not the level. A VPIP of 31% means nothing on its own
 * and a great deal against 24% coming in.
 */
export function playVsBaseline(
  hands: Hand[],
  allHands: Hand[],
  heroNames: string[],
  /** Everything before this counts as "coming in". Defaults to the earliest hand given. */
  start?: string
): { play: Aggregate; baseline: Aggregate | null; baselineHands: number } {
  const play = aggregate(handStats(hands, heroNames))
  const from =
    start ??
    hands.reduce((min, h) => (!min || h.timestamp < min ? h.timestamp : min), '' as string)

  // The baseline has to be the same game, and 6-max and 8-max are not the same
  // game: a full-ring session measured against a mostly-6-max baseline reads as
  // "tighter than you have been" when the only thing that changed is the number of
  // players. Matched on the formats actually played, so a mixed set is compared
  // against a mixed baseline rather than against half of itself.
  const playedFormats = new Set(hands.map(formatOf))
  const before = allHands
    .filter(h => h.timestamp < from && playedFormats.has(formatOf(h)))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .slice(-BASELINE_HANDS)
  return {
    play,
    baseline: before.length ? aggregate(handStats(before, heroNames)) : null,
    baselineHands: before.length,
  }
}

/** How many hands before the session count as "coming in". */
export const BASELINE_HANDS = 300

/**
 * One BUY-IN's result, not one file's.
 *
 * He busts a re-entry event and buys in again: one file, two runs, two summaries
 * inside one summary file. Pooling them reported half of what the night cost, so both sides are split and matched on `life` — see lib/tournamentEntry.ts.
 */
export interface TournamentResult {
  /** The tournament's name. Several rows can share it; `label` will not. */
  name: string
  /** `ATOM`, or `ATOM (2nd entry)` when he entered more than once. */
  label: string
  /** The scope string that opens this run on its own — an entry id. */
  scope: string
  /** 1-based buy-in, and how many the file holds. */
  life: number
  of: number
  buyIn: number
  /** null when the summary is missing — he may still be playing it. */
  finishPlace: number | null
  registered: number | null
  winnings: number
  bounty: number
  net: number
  /** The site never gave the result (a CoinPoker or GGPoker file without one): the zeros above mean nothing. */
  unknown?: boolean
  /** hands played in this tournament during this session */
  hands: number
  file: string
}

export interface SessionMoney {
  /** Entries whose result is not known, and so is in none of these. */
  unknown: number
  buyIns: number
  returned: number
  net: number
  /** null when nothing was bought in, rather than a divide-by-zero infinity. */
  roi: number | null
}

export interface VerdictTally {
  good: number
  debatable: number
  mistake: number
  decisions: number
  /** Only solved and nash spots carry EV, so only those are summed. */
  evLost: number
  evGraded: number
  /** decisions with no precomputed report — the tally is over the rest */
  uncovered: number
}

export interface CostlyDecision {
  handId: string
  step: number
  street: string
  headline: string
  verdict: string
  source: string
  evLoss: number | null
  /** bb won or lost across the whole hand, for sorting by what it actually cost */
  handNetBB: number
}

export interface SessionStats {
  session: Session
  tournaments: TournamentResult[]
  money: SessionMoney
  play: Aggregate
  /** The same aggregate over the hands before this night. Null when it is the first. */
  baseline: Aggregate | null
  baselineHands: number
  verdicts: VerdictTally
  /** Worst decisions of the night, by EV where it exists and by pot size where it does not. */
  costly: CostlyDecision[]
  netBB: number
}

/**
 * The metrics a focus point can be scored against — the same keys the coach
 * writes into .coach/focus.json, and the same accessors the CLI brief uses.
 * Accessors, not calculations: every number here is one heroFacts already
 * computed, so a focus point and the dashboard cannot disagree about whether
 * he kept it.
 */
export const FOCUS_METRICS: Record<string, { label: string; unit: string; better: 'up' | 'down' | 'near' }> = {
  vpip: { label: 'VPIP', unit: '%', better: 'near' },
  pfr: { label: 'PFR', unit: '%', better: 'up' },
  gap: { label: 'VPIP−PFR gap', unit: 'pts', better: 'down' },
  limpShare: { label: 'limp share of pots entered', unit: '%', better: 'down' },
  callRaiseShare: { label: 'cold-call share of pots entered', unit: '%', better: 'down' },
  raiseShare: { label: 'raise share of pots entered', unit: '%', better: 'up' },
  threeBet: { label: '3-bet', unit: '%', better: 'near' },
  wtsd: { label: 'WTSD', unit: '%', better: 'near' },
  af: { label: 'aggression factor', unit: '', better: 'up' },
  netPerHand: { label: 'net per hand', unit: 'bb', better: 'up' },
}

export interface FocusScore {
  rule: string
  metric: string
  label: string
  unit: string
  /** what it was when the rule was set, from focus.json */
  baseline: number | null
  /** what it is over this session's hands */
  now: number
  target: number | null
  /** improving / worse / flat, by the metric's own direction. Null with no baseline. */
  moved: 'better' | 'worse' | 'flat' | null
  /**
   * The rule was set after this session was played.
   *
   * Scoring it anyway grades him on advice he had not been given yet — which
   * the coach spotted the first time this page ran, correctly. The number is
   * still shown, because it is the baseline the rule was written from; it just
   * is not a pass or a fail.
   */
  predatesRule: boolean
}

/** Every metric in FOCUS_METRICS, over one set of hands. */
export function focusMetrics(hands: Hand[], heroNames: string[]): Record<string, number> {
  const f = heroFacts(hands, heroNames)
  const entered = f.entries.raised + f.entries.limped + f.entries.calledARaise
  const share = (n: number) => (entered ? (n / entered) * 100 : 0)
  return {
    vpip: f.agg.vpip,
    pfr: f.agg.pfr,
    gap: f.agg.vpip - f.agg.pfr,
    limpShare: share(f.entries.limped),
    callRaiseShare: share(f.entries.calledARaise),
    raiseShare: share(f.entries.raised),
    threeBet: f.agg.threeBet,
    wtsd: f.agg.wtsd,
    af: f.agg.af,
    netPerHand: f.agg.hands ? f.agg.netBB / f.agg.hands : 0,
  }
}

/**
 * Score the coach's focus points against this session.
 *
 * Computed, never asserted. If the coach wrote "you stopped limping" it could
 * be wrong; a measured 22% against a 50% baseline cannot be.
 */
export function scoreFocus(
  focus: {
    setAt?: string
    baseline?: Record<string, number>
    items?: { rule: string; metric: string; target?: number }[]
  } | null,
  hands: Hand[],
  heroNames: string[],
  /** When this session was played, so a rule set afterwards is not graded. */
  sessionStart?: string
): FocusScore[] {
  if (!focus?.items?.length) return []
  const predatesRule =
    !!focus.setAt && !!sessionStart && sessionStart.slice(0, 10) < focus.setAt.slice(0, 10)
  const now = focusMetrics(hands, heroNames)
  return focus.items.map(it => {
    const m = FOCUS_METRICS[it.metric]
    const base = focus.baseline?.[it.metric] ?? null
    const value = now[it.metric] ?? 0
    let moved: FocusScore['moved'] = null
    if (base != null && m && m.better !== 'near') {
      const delta = (value - base) * (m.better === 'up' ? 1 : -1)
      moved = delta > 0.5 ? 'better' : delta < -0.5 ? 'worse' : 'flat'
    } else if (base != null) {
      // A 'near' metric has no good direction — only distance from the target.
      moved = it.target != null
        ? Math.abs(value - it.target) < Math.abs(base - it.target) - 0.5
          ? 'better'
          : Math.abs(value - it.target) > Math.abs(base - it.target) + 0.5
            ? 'worse'
            : 'flat'
        : null
    }
    return {
      rule: it.rule,
      metric: it.metric,
      label: m?.label ?? it.metric,
      unit: m?.unit ?? '',
      baseline: base,
      now: value,
      target: it.target ?? null,
      moved: predatesRule ? null : moved,
      predatesRule,
    }
  })
}

/**
 * A tournament summary belongs to a hand file when they share a base name —
 * Winamax writes `X.txt` and `X_summary.txt`. Matching on the name rather than
 * on the start time is what keeps a late-registered tournament, whose summary
 * says it began before the session did, attached to the night it was played in.
 */
const baseOf = (file: string) => file.replace(/_summary\.txt$/, '').replace(/\.txt$/, '')

export function sessionStats(
  session: Session,
  allHands: Hand[],
  tournaments: TournamentSummary[],
  reports: Record<string, CachedReport>,
  heroNames: string[]
): SessionStats {
  // ——— results ———
  //
  // One row per buy-in. A tournament he busted and re-entered is two runs in one
  // history file and two summaries in one summary file; reading either as one
  // charged him for a single entry and dropped whatever the second one won.
  const summaryFor = (file: string) => tournaments.find(x => baseOf(x.file) === baseOf(file)) ?? null
  const nameOf = (t: TournamentSummary | null, file: string) =>
    t?.name ?? baseOf(file).replace(/^\d{8}_/, '').replace(/^GG\d{8}-\d{4} - /, '').replace(/^CP\d{8} cash$/, 'CoinPoker cash').replace(/_real_holdem_no-limit$/, '')

  const results: TournamentResult[] = []
  if (session.kind === 'tournament') {
    // Split over the WHOLE file, not over the session's slice of it: a re-entry
    // is found by a full starting stack appearing after the stack was gone, and
    // a slice that begins after that moment has nothing to find.
    const fileHands = new Map<string, Hand[]>()
    for (const h of allHands) {
      const list = fileHands.get(h.file)
      if (list) list.push(h)
      else fileHands.set(h.file, [h])
    }
    const inSession = new Set(session.hands.map(h => h.id))
    for (const file of new Set(session.hands.map(h => h.file))) {
      const t = summaryFor(file)
      for (const e of entriesIn(fileHands.get(file) ?? [], heroNames)) {
        const hands = e.hands.filter(h => inSession.has(h.id)).length
        if (!hands) continue
        const sum = summaryEntryFor(t, e.life)
        const elsewhere = !!e.hands[0].site && e.hands[0].site !== 'winamax'
        results.push({
          name: (elsewhere && !t && e.hands[0].tournamentName) || nameOf(t, file),
          label: e.label,
          scope: e.id,
          life: e.life,
          of: e.of,
          buyIn: sum?.buyInTotal ?? 0,
          finishPlace: sum?.finishPlace ?? null,
          registered: sum?.registered ?? null,
          winnings: sum?.winnings ?? 0,
          bounty: sum?.bounty ?? 0,
          net: sum?.net ?? 0,
          ...(!sum && elsewhere ? { unknown: true } : {}),
          hands,
          file: baseOf(file),
        })
      }
    }
  } else {
    // Cash: no buy-in, no summary, and no such thing as a re-entry. One row per
    // table file, which is the grain the night table has always shown.
    const handsPerFile = new Map<string, number>()
    for (const h of session.hands) handsPerFile.set(h.file, (handsPerFile.get(h.file) ?? 0) + 1)
    for (const [file, hands] of handsPerFile) {
      const t = summaryFor(file)
      results.push({
        name: nameOf(t, file),
        label: nameOf(t, file),
        scope: file,
        life: 1,
        of: 1,
        buyIn: t?.buyInTotal ?? 0,
        finishPlace: t?.finishPlace ?? null,
        registered: t?.registered ?? null,
        winnings: t?.winnings ?? 0,
        bounty: t?.bounty ?? 0,
        net: t?.net ?? 0,
        hands,
        file: baseOf(file),
      })
    }
  }
  results.sort((a, b) => b.hands - a.hands)

  const money: SessionMoney = {
    unknown: results.filter(r => r.unknown).length,
    buyIns: results.reduce((n, r) => n + r.buyIn, 0),
    returned: results.reduce((n, r) => n + r.winnings + r.bounty, 0),
    net: results.reduce((n, r) => n + r.net, 0),
    roi: null,
  }
  money.roi = money.buyIns > 0 ? (money.net / money.buyIns) * 100 : null

  // ——— play, against the hands before this night ———
  const stats = handStats(session.hands, heroNames)
  const { play, baseline, baselineHands } = playVsBaseline(
    session.hands,
    allHands,
    heroNames,
    session.start
  )

  // ——— verdicts ———
  const verdicts: VerdictTally = {
    good: 0, debatable: 0, mistake: 0, decisions: 0, evLost: 0, evGraded: 0, uncovered: 0,
  }
  const costly: CostlyDecision[] = []
  const netById = new Map(stats.map(s => [s.id, s.netBB]))

  for (const h of session.hands) {
    const report = reports[h.id]
    if (!report) { verdicts.uncovered++; continue }
    for (const d of report.decisions ?? []) {
      verdicts.decisions++
      verdicts[d.verdict as 'good' | 'debatable' | 'mistake']++
      const src = d.solution?.source ?? 'unsolved'
      if (SOLVED_SOURCES.has(src) && d.evLoss != null) {
        verdicts.evLost += d.evLoss
        verdicts.evGraded++
      }
      if (d.verdict === 'mistake' || (d.evLoss ?? 0) > 0) {
        costly.push({
          handId: h.id,
          step: d.step,
          street: d.street,
          // Headlines carry {amt:N} tokens; a bet recommendation names its size.
          // Resolved to bb here because this page speaks bb throughout — leaving
          // it to the view is how the token reached the screen in the first place.
          headline: resolveAmounts(
            d.advice?.headline ?? '',
            chips => (h.bb ? `${(chips / h.bb).toFixed(1)}bb` : String(Math.round(chips)))
          ),
          verdict: d.verdict,
          source: src,
          evLoss: SOLVED_SOURCES.has(src) ? d.evLoss ?? null : null,
          handNetBB: netById.get(h.id) ?? 0,
        })
      }
    }
  }

  // A proven EV loss outranks a chart disagreement, however big the pot: the
  // first is money, the second is an opinion. Within each, the hand that moved
  // the most chips goes first.
  costly.sort((a, b) => (b.evLoss ?? -1) - (a.evLoss ?? -1) || Math.abs(b.handNetBB) - Math.abs(a.handNetBB))

  return {
    session,
    tournaments: results,
    money,
    play,
    baseline,
    baselineHands,
    verdicts,
    costly: costly.slice(0, 8),
    netBB: stats.reduce((n, s) => n + s.netBB, 0),
  }
}
