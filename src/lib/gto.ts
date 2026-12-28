// Preflop chart data (GTO-based approximations) + heuristic advice engine.
// Open ranges ≈ modern tournament 2.2–2.5x solver outputs, simplified to full-weight hands.
// Push/fold ≈ Nash equilibrium shove ranges, bucketed by effective stack.
//
// Charts are written on the full-ring seat ladder and read through chartPosition,
// so 6-max and 8-max hands are each graded against the range built for the number
// of players actually behind them.
import { amountToken } from './adviceText'
import { comboLabel } from './cards'
import {
  BET_EDGE_BB,
  edgeIsPrecise,
  explainFoldEquity,
  isMarginalBet,
  recommendsBet,
  type FoldEquityEstimate,
} from './foldEquity'
import { priceDecides } from './odds'
import { parseRange, rangePercent } from './ranges'

export type Position = 'UTG' | 'UTG+1' | 'LJ' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB'

/** Every seat that can open a pot — everything but the big blind. */
export type OpenPos = Exclude<Position, 'BB'>

/**
 * What a seat is worth is how many players still act behind it, not its name.
 *
 * 8-max LJ and 6-max UTG are the same seat: five players left to act, so the same
 * correct opening range under a different label. The charts below are therefore
 * written in full-ring names, and a shorter table maps its earliest seat onto the
 * rung it actually occupies. Six-handed UTG resolves to LJ, which holds the range
 * this app has always used for it — so nothing about a 6-max hand changes here.
 *
 * `seats` is players dealt in, not the table's advertised max: an 8-max table
 * playing 6-handed is 6-max for that hand. See tableSizeOf in replay.ts.
 */
export function chartPosition(pos: Position, seats: number): Position {
  if (pos !== 'UTG') return pos
  if (seats <= 6) return 'LJ'
  if (seats === 7) return 'UTG+1'
  return 'UTG'
}

export const OPEN_RANGES: Record<OpenPos, string> = {
  // Full-ring only: seven and six players behind. No 6-max seat is ever this
  // tight, which is exactly why 8-max hands could not be graded before.
  UTG: '55+, A8s+, A5s-A4s, KTs+, QTs+, JTs, T9s, AJo+, KQo',
  'UTG+1': '44+, A7s+, A5s-A4s, K9s+, QTs+, JTs, T9s, 98s, AJo+, KQo',
  // Five behind: 8-max lojack, and where 6-max "UTG" actually sits.
  LJ: '22+, A9s+, A5s-A4s, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, ATo+, KQo',
  HJ: '22+, A2s+, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, 54s, ATo+, KJo+, QJo',
  CO: '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 76s, 65s, 54s, A9o+, KTo+, QTo+, JTo',
  BTN: '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 75s+, 64s+, 54s, 43s, A2o+, K8o+, Q9o+, J9o+, T9o, 98o, 87o',
  SB: '22+, A2s+, K2s+, Q2s+, J4s+, T6s+, 96s+, 86s+, 75s+, 65s, 54s, A2o+, K7o+, Q9o+, J9o+, T9o, 98o',
}

export const BB_DEFEND_VS_BTN =
  '22+, A2s+, K2s+, Q2s+, J2s+, T4s+, 95s+, 84s+, 74s+, 63s+, 53s+, 43s, A2o+, K5o+, Q8o+, J8o+, T8o+, 97o+, 87o, 76o'

export const BB_3BET_VS_BTN = 'TT+, ATs+, A5s-A2s, KQs, AJo+, KQo'

// Nash-style push ranges by position and effective stack (bb). Buckets: hand
// is a push at any stack ≤ the bucket key.
export const PUSH_RANGES: Record<OpenPos, Record<number, string>> = {
  // Full-ring early seats: same ladder as the open charts. Seven live players
  // behind a jam is roughly one bucket's worth of tightening over five.
  UTG: {
    5: '22+, A4s+, A9o+, KTs+, KQo, QJs',
    8: '33+, A8s+, A5s, AJo+, KJs+, QJs',
    10: '44+, ATs+, AJo+, KQs',
    12: '66+, AJs+, AQo+, KQs',
    15: '77+, AQs+, AQo+',
    20: '99+, AKs, AKo',
  },
  'UTG+1': {
    5: '22+, A2s+, A8o+, A5o, K9s+, KJo+, QTs+, JTs',
    8: '22+, A8s+, A5s-A4s, AJo+, KJs+, KQo, QJs',
    10: '33+, A9s+, A5s, AJo+, KJs+, QJs',
    12: '55+, ATs+, AJo+, KQs',
    15: '66+, AQs+, AQo+, KQs',
    20: '88+, AQs+, AKo',
  },
  // Five behind — the chart 6-max UTG has always used.
  LJ: {
    5: '22+, A2s+, A7o+, A5o, K9s+, KJo+, QTs+, JTs',
    8: '22+, A7s+, A5s-A4s, ATo+, KTs+, KQo, QJs',
    10: '33+, A9s+, A5s, AJo+, KTs+, QJs',
    12: '55+, ATs+, AJo+, KQs',
    15: '66+, AJs+, AQo+',
    20: '88+, AQs+, AKo',
  },
  HJ: {
    5: '22+, A2s+, A2o+, K7s+, K9o+, Q9s+, QJo, J9s+, T9s',
    8: '22+, A2s+, A8o+, A5o-A4o, K9s+, KJo+, QTs+, JTs',
    10: '22+, A7s+, A5s-A4s, ATo+, KTs+, KQo, QJs, JTs',
    12: '44+, A9s+, A5s, AJo+, KJs+, QJs',
    15: '66+, ATs+, AJo+, KQs',
    20: '77+, AJs+, AQo+',
  },
  CO: {
    5: '22+, A2s+, A2o+, K2s+, K7o+, Q7s+, Q9o+, J8s+, JTo, T8s+, 98s',
    8: '22+, A2s+, A4o+, K7s+, K9o+, Q9s+, QJo, J9s+, T9s',
    10: '22+, A2s+, A8o+, A5o-A4o, K9s+, KTo+, QTs+, QJo, JTs',
    12: '33+, A7s+, A5s-A4s, ATo+, KTs+, KQo, QJs',
    15: '55+, A9s+, AJo+, KJs+',
    20: '77+, ATs+, AQo+, KQs',
  },
  BTN: {
    5: '22+, A2s+, A2o+, K2s+, K5o+, Q4s+, Q8o+, J7s+, J9o+, T7s+, T9o, 97s+, 87s, 76s',
    8: '22+, A2s+, A2o+, K5s+, K9o+, Q8s+, QTo+, J8s+, JTo, T8s+, 98s, 87s',
    10: '22+, A2s+, A4o+, K7s+, KTo+, Q9s+, QJo, J9s+, T9s, 98s',
    12: '22+, A2s+, A8o+, A5o, K9s+, KJo+, QTs+, JTs, T9s',
    15: '33+, A7s+, A5s-A4s, ATo+, KTs+, KQo, QJs, JTs',
    20: '55+, A9s+, AJo+, KJs+, QJs',
  },
  SB: {
    5: '22+, A2s+, A2o+, K2s+, K2o+, Q2s+, Q5o+, J4s+, J8o+, T6s+, T8o+, 96s+, 98o, 86s+, 76s, 65s',
    8: '22+, A2s+, A2o+, K2s+, K7o+, Q4s+, Q9o+, J7s+, J9o+, T7s+, T9o, 97s+, 87s, 76s',
    10: '22+, A2s+, A2o+, K4s+, K9o+, Q8s+, QTo+, J8s+, JTo, T8s+, 98s, 87s',
    12: '22+, A2s+, A5o+, K8s+, KTo+, Q9s+, QJo, J9s+, T9s',
    15: '22+, A4s+, A9o+, K9s+, KJo+, QTs+, JTs',
    20: '44+, A7s+, ATo+, KTs+, KQo, QJs',
  },
}

const PUSH_BUCKETS = [5, 8, 10, 12, 15, 20]

const rangeCache = new Map<string, Set<string>>()
export function cachedRange(str: string): Set<string> {
  let s = rangeCache.get(str)
  if (!s) { s = parseRange(str); rangeCache.set(str, s) }
  return s
}

export function inRange(rangeStr: string, hole: [number, number]): boolean {
  return cachedRange(rangeStr).has(comboLabel(hole[0], hole[1]))
}

export function pushRangeFor(pos: Position, bb: number, seats: number): { range: string; bucket: number } | null {
  if (pos === 'BB') return null
  const table = PUSH_RANGES[chartPosition(pos, seats) as OpenPos]
  for (const bucket of PUSH_BUCKETS) {
    if (bb <= bucket) return { range: table[bucket], bucket }
  }
  return null
}

export function openRangeFor(pos: Position, seats: number): string | null {
  if (pos === 'BB') return null
  return OPEN_RANGES[chartPosition(pos, seats) as OpenPos]
}

export function describeRangePct(str: string): string {
  return rangePercent(cachedRange(str)).toFixed(0) + '%'
}

// ——— Heuristic advice for a hero decision point ———

export interface AdviceInput {
  street: string
  position: Position | null
  hole: [number, number]
  bbSize: number
  effectiveBB: number // hero stack in big blinds at decision time
  toCall: number
  pot: number
  facingRaise: boolean
  unopened: boolean // no raise before hero preflop
  isTournament: boolean
  equityVsRandom: number | null // filled in async by caller
  numOpponents: number
  /**
   * Players dealt into the hand — which chart `position` refers to.
   *
   * Without it every seat was read on the 6-max ladder, so an 8-max UTG open was
   * graded against a range built for five players behind instead of seven.
   */
  tableSeats: number
  aggressorPos?: Position | null // who raised before hero (preflop)
  raisesBefore?: number // preflop raises before hero acts (1 = open, 2 = 3-bet, 3 = 4-bet…)
  /** Hero's action is all-in — with the money in, the price is the whole answer. */
  allIn?: boolean
  /**
   * The all-in in front of hero, when there is one: what it committed in bb and
   * the seat it came from.
   *
   * A jam is not a re-raise however many raises precede it. Without this the
   * advice counted raises and applied the 3-bet model to a player who was out of
   * chips, folding hands at 6:1 against "JJ+, AQs+, AKo".
   */
  facingAllIn?: { bb: number; pos: Position | null } | null
  /**
   * What betting is worth here, when anyone can still fold. Only ever set for a
   * postflop decision with nothing to call — see foldEquity.ts. Absent means the
   * advice falls back to the hand-strength wording it has always used.
   */
  foldEquity?: FoldEquityEstimate | null
}

const RANGE_ARCHETYPE: Record<Position, string> = {
  UTG: 'medium pairs up, big aces and the best broadways',
  'UTG+1': 'small pairs up, strong suited aces and broadways',
  LJ: 'pairs, big aces and broadways',
  HJ: 'pairs, suited aces and broadways',
  CO: 'pairs, any suited ace, broadways and suited connectors',
  BTN: 'any pair, any ace, most suited hands and broadways',
  SB: 'any pair, any ace, most suited hands',
  BB: 'a wide mix',
}

/** "BTN opens ~44%: any pair, any ace, …" */
export function describeOpener(p: Position, seats: number): string {
  const r = openRangeFor(p, seats)
  const pct = r ? describeRangePct(r) : '~25%'
  return `${p} opens ~${pct}: ${RANGE_ARCHETYPE[chartPosition(p, seats)]}.`
}

/** Model the raiser: raiseNumber 1 = open, 2 = 3-bet, ≥3 = 4-bet+. */
export function assumedRaiserRange(
  p: Position | null,
  raiseNumber: number,
  seats: number
): { name: string; range: string } | null {
  if (raiseNumber >= 3) return { name: '4-bet range', range: 'QQ+, AKs, AKo' }
  if (raiseNumber === 2) return { name: '3-bet range', range: 'TT+, AQs+, AQo+, KQs' }
  if (!p || p === 'BB') return { name: 'raising range', range: '22+, A2s+, K9s+, QTs+, JTs, T9s, ATo+, KJo+' }
  return { name: `${p} open range`, range: openRangeFor(p, seats)! }
}

export interface Advice {
  headline: string
  detail: string[]
  tone: 'push' | 'raise' | 'call' | 'check' | 'fold' | 'mixed'
}

/** Why a heads-up limp is never called a mistake (buildReport holds the verdict to it). */
const HEADS_UP_LIMP = 'Heads-up you act last after the flop, so just calling is a normal play here too.'

export function preflopAdvice(a: AdviceInput): Advice {
  const label = comboLabel(a.hole[0], a.hole[1])
  const detail: string[] = []
  const pos = a.position

  // Completing the small blind is not an opening decision, and the charts below
  // have no concept of it: they answer "raise or fold" at a full blind, when hero
  // owes a fraction of one at a price no opening range reflects. Running 53s for
  // 0.5bb into 5.2bb through them returned "fold from SB" and graded a routine
  // completion as a mistake.
  //
  // It is a real judgement call — the price is excellent, the cost is playing the
  // whole hand out of position — so it grades as one instead of pretending either
  // choice is clearly right.
  //
  // Not heads-up. There the small blind has the button and acts LAST after the
  // flop, so the argument above is backwards: it is the best seat at the table,
  // and folding or raising from it is judged on the charts below.
  const headsUp = pos === 'SB' && a.tableSeats === 2
  if (pos === 'SB' && !headsUp && a.unopened && a.toCall > 0 && a.toCall < a.bbSize) {
    const price = a.toCall > 0 ? (a.pot + a.toCall) / a.toCall : 0
    detail.push(
      `Completing costs ${amountToken(a.toCall)} to see a flop at ${price.toFixed(1)}:1 — cheap enough that almost any hand is getting a price.`
    )
    detail.push(
      'What it costs you is position: you act first on every street that follows. That, not the price, is what makes small-blind completes arguable.'
    )
    return {
      headline: `${label}: complete or fold — judgement call, not a chart spot`,
      detail,
      tone: 'mixed',
    }
  }

  if (pos && pos !== 'BB' && a.unopened) {
    if (headsUp) detail.push(HEADS_UP_LIMP)
    if (a.isTournament && a.effectiveBB <= 15) {
      const push = pushRangeFor(pos, a.effectiveBB, a.tableSeats)
      if (push) {
        const isPush = inRange(push.range, a.hole)
        detail.push(
          // Deliberately not "Nash": this is a bucketed chart, and nashSpot.ts owns
          // the real solve. Calling both Nash is how a guess gets read as equilibrium.
          `Short stack (${a.effectiveBB.toFixed(1)}bb) from ${pos}: push chart ≤${push.bucket}bb covers ~${describeRangePct(push.range)} of hands.`
        )
        return {
          headline: isPush ? `${label}: shove (in push-chart range)` : `${label}: fold (below push-chart range)`,
          detail,
          tone: isPush ? 'push' : 'fold',
        }
      }
    }
    const open = openRangeFor(pos, a.tableSeats)
    if (open) {
      const isOpen = inRange(open, a.hole)
      detail.push(`${pos} open range ≈ ${describeRangePct(open)} of hands (2.2–2.5x raise).`)
      return {
        headline: isOpen ? `${label}: open-raise from ${pos}` : `${label}: fold from ${pos}`,
        detail,
        tone: isOpen ? 'raise' : 'fold',
      }
    }
  }

  // ——— facing an all-in ———
  //
  // Checked before the re-raise branch, because a jam counts as a raise and used
  // to be judged as one: a player shoving 3.7bb was credited with "JJ+, AQs+,
  // AKo" and hero folded at better than 6:1. nashSpot.ts solves the clean
  // version of this spot exactly; it declines when someone limped or called
  // first, and this is the fallback for when it does — so it must not be the
  // re-raise chart.
  //
  // The reasoning here is the price, which is arithmetic, rather than a range,
  // which would be invented. It is labelled that way and never grades a call
  // worse than debatable: at a good price the app cannot justify a fold it has
  // no range to support.
  if (a.facingRaise && a.facingAllIn) {
    const jam = a.facingAllIn
    const need = a.toCall > 0 ? (a.toCall / (a.pot + a.toCall)) * 100 : 0
    detail.push(
      `${jam.pos ?? 'They'} moved all-in for ${jam.bb.toFixed(1)}bb — a jam, not a re-raise. ` +
        `At that depth the range is about running out of chips, not about strength, ` +
        `so the re-raise chart does not describe it.`
    )
    const push = jam.pos ? pushRangeFor(jam.pos, jam.bb, a.tableSeats) : null
    if (push) {
      detail.push(
        `Push chart ≤${push.bucket}bb from ${jam.pos} covers ~${describeRangePct(push.range)} of hands — far wider than any 3-bet range.`
      )
    }
    detail.push(`You are being asked for ${need.toFixed(0)}% — that is the price, and against a jam nothing follows it.`)
    if (need <= 25) {
      detail.push('At this price the pot is laying you odds almost any holding beats against a jamming range.')
      return { headline: `${label}: call the ${jam.bb.toFixed(1)}bb jam on price`, detail, tone: 'call' }
    }
    if (need >= 40 && !inRange(CALL_SHOVE_TIGHT, a.hole)) {
      detail.push('A steep price: without a premium this is a fold even against a wide jam.')
      return { headline: `${label}: fold to the ${jam.bb.toFixed(1)}bb jam`, detail, tone: 'fold' }
    }
    if (inRange(CALL_SHOVE_TIGHT, a.hole)) {
      detail.push('Premium enough to stack off against almost any jamming range.')
      return { headline: `${label}: call the jam`, detail, tone: 'call' }
    }
    detail.push('In between: the app has no jamming range for this seat and stack, so it will not call this either way.')
    return { headline: `${label}: judgement call vs the jam`, detail, tone: 'mixed' }
  }

  // re-raised pot (facing a 3-bet or 4-bet): position charts no longer apply
  if (a.facingRaise && (a.raisesBefore ?? 1) >= 2) {
    const n = a.raisesBefore!
    const word = n === 2 ? '3-bet' : n === 3 ? '4-bet' : `${n + 1}-bet`
    const valueRange = n >= 3 ? 'QQ+, AKs, AKo' : 'JJ+, AQs+, AKo'
    const borderRange = n >= 3 ? 'JJ, TT, AQs' : 'TT-99, AJs+, KQs, AQo'
    detail.push(`${word}s come from very tight ranges — think ${valueRange} plus a few bluffs.`)
    if (inRange(valueRange, a.hole)) {
      detail.push('You are at the top of your own range here: continue, and getting it in is fine.')
      return { headline: `${label}: continue vs the ${word}`, detail, tone: 'call' }
    }
    if (inRange(borderRange, a.hole)) {
      detail.push('Borderline: fine against aggressive opponents who do this light, a fold against tight ones.')
      return { headline: `${label}: borderline vs the ${word}`, detail, tone: 'mixed' }
    }
    detail.push(`${label} is dominated everywhere in that range — money in from here mostly ships the wrong way.`)
    return { headline: `${label}: fold to the ${word}`, detail, tone: 'fold' }
  }

  if (pos === 'BB' && a.facingRaise) {
    const threebet = inRange(BB_3BET_VS_BTN, a.hole)
    const defend = inRange(BB_DEFEND_VS_BTN, a.hole)
    if (a.aggressorPos) detail.push(describeOpener(a.aggressorPos, a.tableSeats))
    if (threebet) {
      detail.push('Raise: worse hands call you, and he loses his cheap flop.')
      return { headline: `${label}: 3-bet for value/semi-bluff`, detail, tone: 'raise' }
    }
    if (defend) {
      detail.push("Call, don't raise: a 3-bet folds out the junk you beat and gets action only from hands that dominate you. This hand wants a cheap flop.")
      return { headline: `${label}: defend by calling`, detail, tone: 'call' }
    }
    detail.push(foldReason(a.hole))
    return { headline: `${label}: fold to the raise`, detail, tone: 'fold' }
  }

  if (a.facingRaise) {
    const need = a.toCall > 0 ? (a.toCall / (a.pot + a.toCall)) * 100 : 0
    if (a.aggressorPos) detail.push(describeOpener(a.aggressorPos, a.tableSeats))

    const stackChips = a.effectiveBB * a.bbSize
    const facingShove = a.toCall >= stackChips * 0.7 || (a.bbSize > 0 && a.toCall >= a.bbSize * 12)
    if (facingShove) {
      if (inRange(CALL_SHOVE_TIGHT, a.hole)) {
        detail.push('Premium enough to stack off against almost any shoving range.')
        return { headline: `${label}: call the shove`, detail, tone: 'call' }
      }
      if (inRange(CALL_SHOVE_WIDE, a.hole) && need <= 45) {
        detail.push('Profitable vs wide/short-stack shoves, a fold vs tight early-position jams. Judge the shover.')
        return { headline: `${label}: borderline call vs the shove`, detail, tone: 'mixed' }
      }
      detail.push('Calling an all-in needs a premium — shoving ranges are full of pairs and big aces that dominate this.')
      return { headline: `${label}: fold to the shove`, detail, tone: 'fold' }
    }

    if (inRange(THREEBET_VALUE, a.hole)) {
      detail.push('This dominates the hands that raised — build the pot now instead of letting the field in cheap.')
      return { headline: `${label}: 3-bet for value`, detail, tone: 'raise' }
    }
    if (inRange(FLAT_VS_OPEN, a.hole)) {
      detail.push('Good playability: set value or strong suited/connected structure. Fold the weakest of these when out of position or facing a big raise.')
      return { headline: `${label}: call the raise`, detail, tone: 'call' }
    }
    if (inRange(BLUFF_3BET_CANDIDATES, a.hole)) {
      detail.push('Default fold — but its blockers make it the right candidate for an occasional 3-bet bluff in position.')
      return { headline: `${label}: fold (or rare 3-bet bluff)`, detail, tone: 'mixed' }
    }
    detail.push(foldReason(a.hole))
    return { headline: `${label}: clear fold vs the raise`, detail, tone: 'fold' }
  }

  // ——— the big blind's free option after limps ———
  //
  // Nobody raised and checking costs nothing. This used to fall through to the
  // "standard spot" below, whose tone is mixed — and mixed grades every action
  // debatable, so checking 53o behind a button limp was a close call. It is
  // the easiest decision in poker. Raise the limpers with hands that dominate
  // a limping range; otherwise take the free flop. (Grading 1.1.)
  if (pos === 'BB' && !a.facingRaise && a.toCall === 0) {
    if (inRange(THREEBET_VALUE, a.hole)) {
      detail.push('Limpers are capped — they would have raised their best hands. This one is well ahead of them: raise and charge them to see a flop.')
      return { headline: `${label}: raise the limpers`, detail, tone: 'raise' }
    }
    detail.push('Nobody raised, so the flop is free. Take it — raising builds a pot out of position with a hand that does not want one.')
    return { headline: `${label}: check your option`, detail, tone: 'check' }
  }

  return {
    headline: `${label}: standard spot`,
    detail: ['No raise in front — check your position chart in the Ranges tab.'],
    tone: 'mixed',
  }
}

// vs a standard open raise
const THREEBET_VALUE = 'JJ+, AQs+, AKo'
const FLAT_VS_OPEN = '22+, AJs, ATs, KQs, KJs, QJs, JTs, T9s, 98s, 87s, 76s, AQo'
const BLUFF_3BET_CANDIDATES = 'A5s-A2s, A9s-A6s, KTs, QTs, J9s'
// vs an all-in shove
const CALL_SHOVE_TIGHT = 'TT+, AQs+, AKo'
const CALL_SHOVE_WIDE = '77+, ATs+, KQs, AJo+'

/** One-line reason why this hand folds vs a raise. */
function foldReason(hole: [number, number]): string {
  const ra = hole[0] >> 2, rb = hole[1] >> 2
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb)
  const suited = (hole[0] & 3) === (hole[1] & 3)
  const gap = hi - lo
  // Domination, not junk: this is the hand that flops top pair and loses to a
  // better kicker. The test used to require lo < 8, so a ten counted as a
  // broadway partner rather than a kicker and ATo, AJo, KTo, KJo and QTo all
  // fell through to the "no pair strength" line below — which is the opposite
  // of their problem. Any offsuit broadway with a clearly weaker second card
  // belongs here. (T=8 index.)
  if (hi >= 8 && gap >= 2 && !suited) {
    return 'One big card with a weak kicker, offsuit — when you hit top pair you are usually dominated by the raiser’s better kickers.'
  }
  if (suited && gap > 3) {
    return 'Suited but disconnected — flush potential alone is not worth paying a raise; you make a flush by the river ~6% of the time.'
  }
  // Reached only with no broadway card at all, which is what "no pair strength"
  // is actually true of.
  if (!suited && gap > 2) {
    return 'Offsuit and disconnected: no pair strength, no straight potential, no flush potential. These hands lose money in raised pots.'
  }
  return 'Too weak to continue vs a raise — it flops well under 30% of the time and is dominated when it does.'
}

/**
 * Whether raising is even an option here.
 *
 * Facing an all-in with no other opponent still in the hand, it is not: there is
 * nobody with chips left to raise. With a third player live it is, and it is
 * often the right move — raising to isolate the short stack — so this asks about
 * the table rather than about the all-in alone.
 */
function cannotRaise(a: AdviceInput): boolean {
  return !!a.facingAllIn && a.numOpponents <= 1
}

export function postflopAdvice(a: AdviceInput, madeHand: string, hasStrongDraw: boolean): Advice {
  const detail: string[] = []
  const eq = a.equityVsRandom
  if (a.toCall > 0) {
    const need = (a.toCall / (a.pot + a.toCall)) * 100
    if (cannotRaise(a)) {
      detail.push('He is all-in and there is nobody else in the hand, so this is call or fold — there is nothing to raise.')
    }
    // "Need" claims sufficiency, and short of the money going in it is a floor:
    // there are streets left to realise the equity through. Same predicate the
    // panel draws its bar from, so the words and the picture cannot drift.
    detail.push(
      priceDecides(a.street, a.allIn ?? false)
        ? `Pot odds: calling ${amountToken(a.toCall)} into ${amountToken(a.pot)} — you need ${need.toFixed(0)}% equity, and nothing follows this call.`
        : `Pot odds: calling ${amountToken(a.toCall)} into ${amountToken(a.pot)} — ${need.toFixed(0)}% equity is the floor, not the bar: with betting still to come you have to realise it too.`
    )
    if (eq != null) {
      detail.push(`Simulated equity against their betting range: ${(eq * 100).toFixed(0)}%.`)
      const margin = eq * 100 - need
      // These bands used to be wide because the equity fed in was measured against
      // a RANDOM hand, which overstates hero by several points whenever someone has
      // actually bet. The slack was absorbing that known bias. The input now models
      // a betting range, so the slack is double-counting and has to come out —
      // otherwise clear folds keep reading as judgement calls.
      // You cannot raise a player who has no chips left. Facing an all-in with
      // nobody else still in the hand, call and fold are the only two things
      // that exist — so "consider raising for value" is not bad advice, it is
      // advice to do something the table will not let him do. Worse, the tone
      // is what the grader compares his action against, so a correct call was
      // being measured against an action he could not have taken.
      if (margin > 12) {
        return cannotRaise(a)
          ? { headline: 'Clear call — well ahead of the price', detail, tone: 'call' }
          : { headline: 'Clear continue — consider raising for value', detail, tone: 'raise' }
      }
      if (margin > 1) return { headline: 'Profitable call against their range', detail, tone: 'call' }
      if (margin > -2) return { headline: 'Marginal — close either way at this price', detail, tone: 'mixed' }
      return { headline: 'Fold — equity short of the price', detail, tone: 'fold' }
    }
    return { headline: 'Compare your equity to the price', detail, tone: 'mixed' }
  }
  // ——— no bet to call: hero chooses whether to put money in ———

  // With an EV estimate in hand this stops being a hand-strength question. The
  // rules below can only read hero's cards; they cannot see that folding two
  // players out wins a pot that hero's equity alone would lose.
  const fe = a.foldEquity
  if (fe) {
    detail.push(...explainFoldEquity(fe))
    if (recommendsBet(fe)) {
      const size = amountToken(fe.best.bet)
      // A big edge is mostly a statement about the assumed fold frequency, which
      // is the weakest part of this model — so past a point the figure is
      // dropped rather than dressed up to two decimals. See EDGE_PRECISION_BB.
      const precise = edgeIsPrecise(fe)
      const gap = precise ? `${fe.edgeBB.toFixed(2)}bb better than checking` : 'clearly better than checking'
      detail.push(
        precise
          ? `Betting ${fe.best.label} is worth ${fe.edgeBB.toFixed(2)}bb more than checking (${madeHand}).`
          : `Betting ${fe.best.label} is worth clearly more than checking here (${madeHand}). ` +
            `No figure is quoted because at this size the answer turns almost entirely on how ` +
            `often they fold, and that is the part of this model with the least evidence behind it.`
      )
      return {
        headline: fe.best.allIn ? `Shove — ${gap}` : `Bet ${fe.best.label} (${size}) — ${gap}`,
        detail,
        tone: fe.best.allIn ? 'push' : 'raise',
      }
    }
    // The bet is ahead but inside the band: say so, and say why it is not a
    // recommendation. The old text ran `Math.abs` over the edge and reported it
    // as checking's margin, which stated the opposite of the EV printed next to
    // it whenever the edge was positive.
    if (isMarginalBet(fe)) {
      detail.push(
        `Betting ${fe.best.label} is worth ${fe.edgeBB.toFixed(2)}bb more than checking (${madeHand}) — ` +
          `a real edge, but a small one resting on assumed fold frequencies. Under ` +
          `${BET_EDGE_BB.toFixed(0)}bb this model cannot tell an edge that size from its own error, ` +
          `so it is a lean, not an instruction.`
      )
      return { headline: 'Debatable — a slight edge to betting', detail, tone: 'mixed' }
    }
    detail.push(
      edgeIsPrecise(fe)
        ? `Checking is worth more than the best bet here, by ${Math.abs(fe.edgeBB).toFixed(2)}bb ` +
          `(${madeHand}). Not enough of their range folds to pay for the bet.`
        : `Checking is worth clearly more than the best bet here (${madeHand}). Not enough of ` +
          `their range folds to pay for it.`
    )
    return { headline: 'Check — betting does not pay here', detail, tone: 'check' }
  }

  if (eq != null && eq > 0.7) {
    detail.push(`You likely have the best hand (${madeHand}). Bet for value — around 50–75% pot.`)
    return { headline: 'Value bet', detail, tone: 'raise' }
  }
  if (hasStrongDraw) {
    detail.push('Strong draw: semi-bluffing builds the pot for when you hit and can win the pot now.')
    return { headline: 'Good semi-bluff spot', detail, tone: 'raise' }
  }
  detail.push(`Made hand: ${madeHand}. With medium strength, checking controls the pot; bet when better hands fold or worse hands call.`)
  return { headline: 'Check or small bet', detail, tone: 'check' }
}

function fmtChips(n: number): string {
  return n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(Math.round(n * 100) / 100)
}

/**
 * Advice text is generated here and then cached, so it cannot follow the bb/chips
 * toggle the way the panels around it do — the numbers are already strings by the
 * time the UI sees them. Big blinds is the one unit that stays meaningful across
 * levels, and it is what the rest of the app leads with, so these read in bb
 * rather than sitting in a bb sentence quoting raw chips.
 */
function fmtBB(n: number, bbSize: number): string {
  if (!bbSize) return fmtChips(n)
  const v = n / bbSize
  return (v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '')) + 'bb'
}
