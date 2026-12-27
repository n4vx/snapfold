// What a postflop bettor holds, read from the WHOLE hand he played — the second
// range model ("v2"), graded beside the first so the two can be compared.
//
// The first model (postflopRange.ts, "v1") gives a bettor every one of the 1,326
// combos, weighted only by how they connect with the board as it is right now,
// and starts again from nothing on every street. It does not know what he did
// preflop, that he bet the street before, or how much he bet. On his ROCKET hand
// of 6 October 2026 — hero As Jh opens the button, a passive small blind (31
// hands, 35% VPIP, 6% PFR) flats, then leads 9d Js 4c, leads the Qd turn and
// shoves the 4d river for 98% of the pot — v1 put the bettor on "about 24% of
// his hands" on the flop, 36% on the turn and 50% on the river. The range got
// WIDER as he kept betting, and the river came out as a 42% call against a 33%
// price. A passive player's third barrel, all in, is about as strong as poker
// ranges get.
//
// So this model follows the line:
//
//   1. Preflop, a starting range from what HE did in this hand from his seat —
//      opened, flatted, 3-bet, limped, checked his option — sized by his read.
//   2. Every action of his after that, street by street, is a weighting on his
//      combos: bets keep value and draws and only a measured share of air,
//      checks lose some of the strongest, calls lose most of the air. Weights,
//      never removals: a hand that "would not" do something sometimes does.
//   3. At the bet hero faces, the share of bluffs in what is left is set to the
//      share MEASURED for bets of that size.
//
// The buckets are v1's own `classify`, re-read per street on that street's
// board, so the two models agree on what a hand is — and so a flush draw on the
// turn becomes air on a bricked river, which is exactly where river bluffs come
// from.
//
// Pure, like everything in src/lib, and kept OUT of the grading engine's export
// list (ENGINE_ENTRY / online/lib/gradingEngine.ts) on purpose: the v1 grading
// fingerprint is computed from that list's import graph, and this file must be
// able to change without making a single v1 grade stale. It is imported through
// its own entry — see keyFor() in server/analyze.mjs.
//
// Grades from this model stay `heuristic` with the same verdict ceilings as v1:
// only the range moves, so only the equity against it — and through that the
// advice and verdict — can.
import type { Hand } from './types'
import type { Snapshot } from './replay'
import { positionsForHand, tableSizeOf } from './replay'
import { cardToInt } from './cards'
import { HAND_STRENGTH_ORDER, comboCountOf, labelToCombos, parseRange } from './ranges'
import { assumedRaiserRange, pushRangeFor, type Position } from './gto'
import { adjustRaiserRange, readOf, PRIOR_PFR, PRIOR_VPIP, type OpponentReads } from './opponentStats'
import { classify, facingRanges, type StreetOpponent } from './postflopRange'

// ——————————————————————————————————————————————— the measured bluff shares

/**
 * How often a river bet turned out to be a bluff, from his own history: 427
 * river bets that somebody called, so the cards were seen (measured 7 October
 * 2026). A bluff here is a hand whose hole cards add nothing — air, a missed
 * draw, a board pair he does not share, playing the board.
 *
 *   all called river bets      16.6%  (71/427)
 *   under 40% of the pot       19.6%
 *   40–80%                     14.7%
 *   80–130%                    14.3%
 *   over 130%                  17.1%
 *   all-in                     11.2%
 *   river raises                8.8%
 *   bet-bet-bet, big river      1/23
 *
 * Theory says a bettor of fraction f of the pot should bluff f/(1+2f) of the
 * time — the share that makes a call break even. The measured shares sit well
 * under that for anything but a small bet, and barely move with size: these
 * players value-bet more and bluff less than theory, at every size. So the
 * model is theory, capped at what was measured.
 */
const BLUFF_CAP = {
  // By how he plays preflop. The measured spread by player type is what moves
  // the cap; the overall figure is what an unread opponent gets.
  passive: 0.13,
  neutral: 0.15,
  aggressive: 0.19,
  unknown: 0.16,
} as const

/**
 * A bet that puts him all in: measured 11.2%. A shove is the point where a bet
 * stops being about size and starts being about commitment.
 */
const ALLIN_CAP = 0.1

/**
 * A raise, all in or not: river raises were bluffs 6 times in 68 (8.8%).
 *
 * Its own cap, and the lower one, since grading every hand against showdowns
 * (8 October 2026: 457 heads-up spots where the aggressor's cards were shown)
 * found raises the one place v2 was worse than v1. Against 116 postflop
 * raises, check-raises and all-in raises hero's true equity was 34% and v2 said
 * 45%; against the 54 that were not all in, 26% against 42%. A raise was being
 * read as a big bet, and it is much more than that.
 */
const RAISE_CAP = 0.09

/**
 * Three streets of betting ending in a big river bet. Measured at 1 bluff in
 * 23, which is 4% — but 23 is a tiny sample, so it is shrunk halfway to the
 * overall 16.6% (as many pseudo-observations as real ones): (1 + 0.166·23) / 46
 * ≈ 10%. It lands on the all-in cap, which is the honest reading of the data:
 * a third big barrel is a commitment in the same way a shove is.
 */
const TRIPLE_BARREL_CAP = 0.1
/** What counts as "big" for the triple barrel — the 40–80% band and up. */
const BIG_BET = 0.6

export type PlayerType = keyof typeof BLUFF_CAP

/**
 * Below this many hands the read is not used to TYPE a player.
 *
 * Higher than opponentStats.ts needs, because there the read is shrunk toward
 * the field and moves a range a little; here it picks a bucket outright, and a
 * 10-hand 0%-PFR cameo is not a passive player, it is ten folds.
 */
const TYPE_MIN_HANDS = 20

/**
 * Passive, neutral or aggressive, from how much of what he plays he raises —
 * the same share and the same cut points as `styleOf` in opponentStats.ts, so
 * the label he sees and the type this model uses cannot disagree.
 */
export function playerTypeOf(reads: OpponentReads | null | undefined, name: string): PlayerType {
  const r = reads?.[name]
  if (!r || r.hands < TYPE_MIN_HANDS) return 'unknown'
  const share = r.vpip > 0 ? r.pfr / r.vpip : 0
  if (share <= 0.35) return 'passive'
  if (share >= 0.55) return 'aggressive'
  return 'neutral'
}

/**
 * The share of a betting range that is bluffs, for a bet of fraction `f` of
 * the pot.
 */
export function bluffShare(
  f: number,
  type: PlayerType,
  opts: { raise?: boolean; allIn?: boolean; tripleBarrel?: boolean } = {}
): number {
  let s = Math.min(f / (1 + 2 * f), BLUFF_CAP[type])
  if (opts.allIn) s = Math.min(s, ALLIN_CAP)
  if (opts.raise) s = Math.min(s, RAISE_CAP)
  if (opts.tripleBarrel) s = Math.min(s, TRIPLE_BARREL_CAP)
  return Math.max(0, s)
}

// ——————————————————————————————————————————————— what a hand is, per street

/**
 * Four tiers, built on v1's buckets.
 *
 *   strong  top pair or an overpair, and anything better
 *   medium  a pair below top pair
 *   draw    a flush or straight draw, with a card to come
 *   bluff   nothing of his own: air, a missed draw, a board pair he does not
 *           share, two pair that is all on the board
 *
 * One refinement of v1's `twoPair`: on a paired board, a single hole card
 * pairing the board is filed by v1 as two pair, because the evaluator counts
 * the board's pair. It is one pair of his own, and it is tiered by that pair —
 * jack-x on 9 J 4 Q 4 is a pair of jacks under a queen, not two pair.
 */
export type Tier = 'strong' | 'medium' | 'draw' | 'bluff'

export function tierOf(hole: readonly [number, number], board: readonly number[]): Tier {
  const cls = classify(hole, board)
  if (cls === 'monster') return 'strong'
  if (cls === 'flushDraw' || cls === 'openEnded' || cls === 'gutshot') return 'draw'
  if (cls === 'air' || cls === 'boardPairOnly' || cls === 'boardTwoPair') return 'bluff'

  // `pair` or `twoPair`: what his own cards make
  const count = new Map<number, number>()
  for (const c of board) count.set(c >> 2, (count.get(c >> 2) ?? 0) + 1)
  const top = Math.max(...count.keys())
  const [a, b] = [hole[0] >> 2, hole[1] >> 2]
  if (a === b) return a > top ? 'strong' : 'medium'
  const own = [a, b].filter(r => count.get(r) === 1)
  if (own.length >= 2) return 'strong'
  if (own.length === 1) return own[0] === top ? 'strong' : 'medium'
  return 'bluff'
}

// ——————————————————————————————————————————————— preflop

/** A range as weights on the 169 starting hands. Absent means weight 0. */
type LabelWeights = Map<string, number>

/**
 * How much of his raising range's top a caller keeps — the hands he "should"
 * have 3-bet, by how often he raises at all.
 *
 * A passive player flats aces: someone who raises 6% of hands has a raising
 * range that is mostly the opens he makes himself, and when someone else opens
 * he calls with most of what an aggressive player would 3-bet. So the top of
 * the range is thinned, never removed, and least for the passive.
 */
const PREMIUM_KEEP: Record<PlayerType, number> = {
  passive: 0.5,
  neutral: 0.25,
  aggressive: 0.1,
  unknown: 0.25,
}

/** Weight left on premiums for a big blind who only checked his option. */
const CHECKED_OPTION_PREMIUM = 0.3

/**
 * The strongest `pct`% of hands, by HAND_STRENGTH_ORDER, counted in combos.
 *
 * Stops at the first hand that would overshoot rather than skipping it for a
 * smaller one further down — the same rule as scaleRangeWidth in ranges.ts, for
 * the same reason: skipping would take a weaker hand in ahead of a stronger.
 */
function topPercent(pct: number): string[] {
  const target = (pct / 100) * 1326
  const out: string[] = []
  let have = 0
  for (const label of HAND_STRENGTH_ORDER) {
    if (have + comboCountOf(label) > target) break
    out.push(label)
    have += comboCountOf(label)
  }
  return out
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** His VPIP and PFR, shrunk toward the field exactly as opponentStats.ts does. */
function estimates(reads: OpponentReads | null | undefined, name: string): { vpip: number; pfr: number } {
  const r = reads?.[name]
  if (!r) return { vpip: PRIOR_VPIP, pfr: PRIOR_PFR }
  return {
    vpip: r.vpip * r.weight + r.fieldVpip * (1 - r.weight),
    pfr: r.pfr * r.weight + r.fieldPfr * (1 - r.weight),
  }
}

/**
 * How wide the hands he would 3-bet are: about a third of his raising width.
 * Clamped so a 0% PFR read still has aces at the top and a maniac's does not
 * swallow a fifth of the deck.
 */
const threeBetPct = (pfr: number) => clamp(pfr * 0.3, 1.5, 8)

const fromNotation = (range: string, w = 1): LabelWeights => {
  const out: LabelWeights = new Map()
  for (const l of parseRange(range)) out.set(l, w)
  return out
}

export interface PreflopStart {
  weights: LabelWeights
  /** prose, for the breakdown — what he did and what that was read as */
  label: string
}

/**
 * His starting range, from what he did preflop in this hand from his seat.
 *
 * Built from the charts the app already has (gto.ts) wherever he raised, and
 * from his VPIP width wherever he called — there is no chart for "what a 35%
 * player flats with", and inventing one would be a second opinion about
 * preflop that nothing else in the app shares.
 */
export function preflopStart(
  hand: Hand,
  snaps: Snapshot[],
  step: number,
  villain: string,
  reads?: OpponentReads | null
): PreflopStart {
  const positions = positionsForHand(hand)
  const pos = (positions[villain] as Position | undefined) ?? null
  const seats = tableSizeOf(hand)
  const type = playerTypeOf(reads, villain)
  const { vpip, pfr } = estimates(reads, villain)
  const keep = PREMIUM_KEEP[type]
  const tb = threeBetPct(pfr)
  const who = pos ?? 'he'

  let raises = 0
  let last: { type: string; raisesBefore: number; raiseNumber: number; allIn: boolean; to: number } | null = null
  let raisedEarlier = 0
  for (let j = 1; j < step && j < snaps.length; j++) {
    const s = snaps[j]
    const a = s.action
    if (!a || s.street !== 'preflop') continue
    if (a.player === villain && (a.type === 'call' || a.type === 'raise' || a.type === 'check')) {
      if (last?.type === 'raise') raisedEarlier = last.raiseNumber
      last = {
        type: a.type,
        raisesBefore: raises,
        raiseNumber: a.type === 'raise' ? raises + 1 : 0,
        allIn: !!a.allIn,
        to: a.to ?? 0,
      }
    }
    if (a.type === 'raise') raises++
  }

  /** a raiser's chart range, moved by his read the way v1 moves it */
  const raiserRange = (n: number) => {
    const base = assumedRaiserRange(pos, n, seats)
    return base ? adjustRaiserRange(base, readOf(reads, villain)) : null
  }

  /** `pct`% wide, with the hands he would have 3-bet thinned to `premium` */
  const thinnedTop = (pct: number, premium: number): LabelWeights => {
    const out: LabelWeights = new Map()
    const top = new Set(topPercent(tb))
    for (const l of topPercent(pct)) out.set(l, top.has(l) ? premium : 1)
    // a premium below his VPIP width is still a premium he might hold
    for (const l of top) if (!out.has(l)) out.set(l, premium)
    return out
  }

  if (last?.type === 'raise') {
    if (last.allIn && pos) {
      const push = pushRangeFor(pos, hand.bb ? last.to / hand.bb : 0, seats)
      if (push) return { weights: fromNotation(push.range), label: `${who} jam ≤${push.bucket}bb` }
    }
    const r = raiserRange(last.raiseNumber)
    if (r) return { weights: fromNotation(r.range), label: r.name }
  }

  if (last?.type === 'call') {
    if (last.raisesBefore === 0) {
      // A limp, or the small blind completing. Wider and weaker than what he
      // calls a raise with — nobody has made him pay — and short of premiums,
      // which most players raise when the pot is theirs to open.
      const pct = clamp(vpip * 1.5, 15, 70)
      return { weights: thinnedTop(pct, keep), label: `${who} limp, ~${pct.toFixed(0)}% of hands` }
    }
    if (raisedEarlier) {
      // He raised, was re-raised, and called: the top of his raising range
      // without the bottom, which folds, and without most of the very top,
      // which re-raises again.
      const r = raiserRange(raisedEarlier)
      if (r) {
        const labels = [...parseRange(r.range)]
        labels.sort((x, y) => HAND_STRENGTH_ORDER.indexOf(x) - HAND_STRENGTH_ORDER.indexOf(y))
        const out: LabelWeights = new Map()
        const total = labels.reduce((n, l) => n + comboCountOf(l), 0)
        let have = 0
        for (const l of labels) {
          if (have > total * 0.45) break
          out.set(l, have < total * 0.06 ? keep : 1)
          have += comboCountOf(l)
        }
        return { weights: out, label: `${r.name}, called a re-raise` }
      }
    }
    if (last.raisesBefore >= 2) {
      // Cold-calling two raises is a strong, narrow range; the 3-bet chart is
      // the closest thing the app has to it.
      const r = assumedRaiserRange(null, 2, seats)!
      return { weights: fromNotation(r.range), label: `${who} cold-call of a re-raise` }
    }
    // Flatting an open. The big blind closes the action at a discount and
    // defends wider than his VPIP across all seats; everyone else flats about
    // his VPIP width, minus what he would have 3-bet.
    const pct = pos === 'BB' ? clamp(vpip * 1.5, 15, 65) : clamp(vpip, 8, 60)
    return {
      weights: thinnedTop(pct, keep),
      label:
        `${who} flat-call vs an open, ~${pct.toFixed(0)}% of hands` +
        (type === 'passive' ? ' (passive: keeps some premiums)' : ''),
    }
  }

  // Checked his option, or never acted voluntarily: any two cards, but a big
  // blind holding aces mostly raises a limp, so they are thinned.
  const out: LabelWeights = new Map()
  const top = new Set(topPercent(tb))
  for (const l of HAND_STRENGTH_ORDER) out.set(l, top.has(l) ? CHECKED_OPTION_PREMIUM : 1)
  return { weights: out, label: `${who} checked preflop — any two cards` }
}

// ——————————————————————————————————————————————— postflop, action by action

interface Combo {
  c: [number, number]
  w: number
}

/** One action of his after the flop, as the walk applies it. */
interface LineStep {
  street: string
  type: 'bet' | 'raise' | 'call' | 'check'
  /** bet or raise size as a fraction of the pot it went into; 0 otherwise */
  f: number
  allIn: boolean
  board: number[]
}

const sumOf = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)

/** His postflop actions before hero's decision at `step`, with their sizes. */
function lineOf(snaps: Snapshot[], step: number, villain: string): LineStep[] {
  const out: LineStep[] = []
  for (let j = 1; j < step && j < snaps.length; j++) {
    const s = snaps[j]
    const a = s.action
    if (!a || a.player !== villain || s.board.length < 3) continue
    if (a.type !== 'bet' && a.type !== 'raise' && a.type !== 'call' && a.type !== 'check') continue
    const prev = snaps[j - 1]
    const potBefore = prev.pot + sumOf(prev.bets)
    const maxBet = Math.max(0, ...Object.values(prev.bets))
    let f = 0
    if (a.type === 'bet') f = potBefore > 0 ? (a.amount ?? 0) / potBefore : 1
    else if (a.type === 'raise') {
      // the raise measured the way a bet is: what he added beyond calling, as a
      // share of the pot after his call
      const call = maxBet - (prev.bets[villain] ?? 0)
      const by = (a.to ?? 0) - maxBet
      f = potBefore + call > 0 ? by / (potBefore + call) : 1
    }
    out.push({ street: s.street, type: a.type, f, allIn: !!a.allIn, board: s.board.map(cardToInt) })
  }
  return out
}

/**
 * What a bet keeps of a medium hand. Medium hands bet small for protection and
 * thin value; the bigger the bet the fewer of them it holds, and on the river
 * there is nothing left to protect against, so fewer again.
 */
const mediumKept = (f: number, river: boolean) => clamp(0.65 - 0.35 * f, 0.1, 0.6) * (river ? 0.6 : 1)

/** Draws are the semi-bluffs: kept by most flop bets, fewer turn bets. */
const DRAW_KEPT_BET: Record<string, number> = { flop: 0.75, turn: 0.6 }
/**
 * A raise is narrower than a bet in everything but the nuts — by much more
 * than this model first assumed (see RAISE_CAP for what the showdowns said).
 * Draws raise on the flop now and then, rarely on the turn, and there are none
 * on the river; a pair below top pair almost never raises. So the strong tier
 * is what a raise is made of, and these are what that measured as.
 */
const RAISE_KEPT = {
  draw: { flop: 0.3, turn: 0.15, river: 0 } as Record<string, number>,
  medium: { flop: 0.1, turn: 0.05, river: 0.05 } as Record<string, number>,
}
/** Checking: some of the strongest hands bet instead. Passive players check more of them. */
const CHECK_KEPT = { strong: { passive: 0.65, other: 0.5 }, draw: 0.8 }
/**
 * Calling: some of the strongest raise instead — far fewer for a passive
 * player, who calls with almost everything he likes — and most of the air
 * folds. A river call has no draws to float with, so it keeps less air.
 */
const CALL_KEPT = {
  strong: { passive: 0.9, neutral: 0.6, aggressive: 0.45, unknown: 0.6 } as Record<PlayerType, number>,
  medium: 0.85,
  draw: 0.9,
  air: { river: 0.05, other: 0.12 },
}

/**
 * Scale the bluffs, or everything else, so that bluffs are `target` of the
 * total. Only ever scales DOWN: if he has too few bluffs for the target it is
 * the value that thins, not the air that grows — so the range can only narrow
 * as the hand goes on, never widen.
 */
function setBluffShare(range: Combo[], tiers: Tier[], target: number): void {
  let b = 0
  let n = 0
  for (let i = 0; i < range.length; i++) {
    if (tiers[i] === 'bluff') b += range[i].w
    else n += range[i].w
  }
  if (b <= 0 || n <= 0) return
  if (b / (b + n) > target) {
    const k = (target * n) / ((1 - target) * b)
    for (let i = 0; i < range.length; i++) if (tiers[i] === 'bluff') range[i].w *= k
  } else {
    const k = (b * (1 - target)) / (target * n)
    for (let i = 0; i < range.length; i++) if (tiers[i] !== 'bluff') range[i].w *= k
  }
}

/** The breakdown stored on the decision — plain data, for the replayer. */
export interface RangeV2 {
  model: 'v2'
  player: string
  playerType: PlayerType
  /** how his preflop range was read */
  preflop: string
  /** his line after the flop, in words: "bets 35% · bets 65% · all-in 98%" */
  line: string
  /** weighted share of all hands still possible, after each street's actions */
  widthByStreet: { street: string; width: number }[]
  /** composition at the decision, as shares of the range (they sum to 1) */
  strong: number
  medium: number
  draws: number
  bluff: number
  /** the bluff share the bet he made was held to */
  bluffShareUsed: number
  /** the bet hero faced, as a fraction of the pot */
  betFraction: number
}

/**
 * Integer copies per combo for the sampler, which picks uniformly from a list.
 *
 * Largest-remainder rounding into a fixed number of slots, so the list's
 * composition matches the weights to within a slot — a plain `round(w · k)`
 * would round a river's hundreds of lightly-weighted bluffs to nothing each and
 * quietly take the bluff share from 10% to 0.
 */
const SLOTS = 20000

function toSamplerList(range: Combo[]): [number, number][] {
  const total = range.reduce((n, x) => n + x.w, 0)
  if (total <= 0) return []
  const exact = range.map(x => (x.w / total) * SLOTS)
  const counts = exact.map(Math.floor)
  let left = SLOTS - counts.reduce((a, b) => a + b, 0)
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((x, y) => y[0] - x[0] || x[1] - y[1])
  for (let k = 0; k < order.length && left > 0; k++, left--) counts[order[k][1]]++
  const out: [number, number][] = []
  for (let i = 0; i < range.length; i++) for (let k = 0; k < counts[i]; k++) out.push(range[i].c)
  return out
}

const r4 = (x: number) => Math.round(x * 10000) / 10000
const pct = (x: number) => `${(x * 100).toFixed(0)}%`

/**
 * The aggressor's range at hero's decision, from his whole line.
 *
 * `dead` is hero's cards; the board is read off the snapshots street by street.
 * Combos that hold a dead card or any card of the decision's board are left out
 * from the start, so every street's width is measured against the same set of
 * hands and the widths can be compared with each other.
 */
export function lineRange(
  hand: Hand,
  snaps: Snapshot[],
  step: number,
  villain: string,
  dead: readonly number[],
  reads?: OpponentReads | null
): {
  combos: [number, number][]
  /** the same range as exact weights, before the sampler's rounding — what
   *  the solver is handed when a spot starts after a multiway street (solveSpot.ts) */
  weights: { c: [number, number]; w: number }[]
  breakdown: RangeV2
} {
  const decisionBoard = snaps[step - 1].board.map(cardToInt)
  const blocked = new Set<number>([...dead, ...decisionBoard])
  const type = playerTypeOf(reads, villain)
  const start = preflopStart(hand, snaps, step, villain, reads)

  const range: Combo[] = []
  for (const [label, w] of start.weights) {
    if (w <= 0) continue
    for (const c of labelToCombos(label)) {
      if (blocked.has(c[0]) || blocked.has(c[1])) continue
      range.push({ c, w })
    }
  }
  const live = (() => {
    let n = 0
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) if (!blocked.has(a) && !blocked.has(b)) n++
    return n
  })()
  const width = () => (live ? range.reduce((n, x) => n + x.w, 0) / live : 0)

  const line = lineOf(snaps, step, villain)
  const decisionStreet = snaps[step].street
  // The bet hero is facing: his last bet or raise on this street.
  let finalIdx = -1
  for (let i = line.length - 1; i >= 0; i--) {
    if (line[i].street !== decisionStreet) break
    if (line[i].type === 'bet' || line[i].type === 'raise') {
      finalIdx = i
      break
    }
  }
  const barrels = new Set(line.filter(s => s.type === 'bet' || s.type === 'raise').map(s => s.street)).size

  const widthByStreet: RangeV2['widthByStreet'] = [{ street: 'preflop', width: r4(width()) }]
  const tierCache = new Map<string, Tier[]>()
  const tiersOn = (board: number[]) => {
    const key = board.join(',')
    let t = tierCache.get(key)
    if (!t) {
      t = range.map(x => tierOf(x.c, board))
      tierCache.set(key, t)
    }
    return t
  }

  let bluffShareUsed = 0
  for (let i = 0; i < line.length; i++) {
    const s = line[i]
    const tiers = tiersOn(s.board)
    const river = s.board.length >= 5
    if (s.type === 'bet' || s.type === 'raise') {
      const raise = s.type === 'raise'
      const keepDraw = raise ? RAISE_KEPT.draw[s.street] ?? 0 : DRAW_KEPT_BET[s.street] ?? 0.6
      const keepMedium = raise ? RAISE_KEPT.medium[s.street] ?? 0.05 : mediumKept(s.f, river)
      for (let k = 0; k < range.length; k++) {
        if (tiers[k] === 'medium') range[k].w *= keepMedium
        else if (tiers[k] === 'draw') range[k].w *= keepDraw
      }
      const target = bluffShare(s.f, type, {
        raise,
        allIn: s.allIn,
        tripleBarrel: i === finalIdx && barrels >= 3 && s.f >= BIG_BET,
      })
      setBluffShare(range, tiers, target)
      if (i === finalIdx) bluffShareUsed = target
    } else if (s.type === 'check') {
      // A check he raises later on the same street is a check-raise, and the
      // check in it is the trap, not a strong hand declining to bet — thinning
      // the strongest here would make a check-raise read WEAKER than a raise.
      if (line.some((x, j) => j > i && x.street === s.street && x.type === 'raise')) continue
      const keepStrong = type === 'passive' ? CHECK_KEPT.strong.passive : CHECK_KEPT.strong.other
      for (let k = 0; k < range.length; k++) {
        if (tiers[k] === 'strong') range[k].w *= keepStrong
        else if (tiers[k] === 'draw') range[k].w *= CHECK_KEPT.draw
      }
    } else {
      for (let k = 0; k < range.length; k++) {
        const t = tiers[k]
        range[k].w *=
          t === 'strong' ? CALL_KEPT.strong[type]
          : t === 'medium' ? CALL_KEPT.medium
          : t === 'draw' ? CALL_KEPT.draw
          : river ? CALL_KEPT.air.river : CALL_KEPT.air.other
      }
    }
    if (i === line.length - 1 || line[i + 1].street !== s.street) {
      widthByStreet.push({ street: s.street, width: r4(width()) })
    }
  }

  const final = tiersOn(decisionBoard)
  const share = { strong: 0, medium: 0, draw: 0, bluff: 0 }
  let total = 0
  for (let k = 0; k < range.length; k++) {
    share[final[k]] += range[k].w
    total += range[k].w
  }
  const of = (x: number) => (total ? r4(x / total) : 0)
  const words = line.map(s =>
    s.type === 'check' ? 'checks'
    : s.type === 'call' ? 'calls'
    : `${s.allIn ? 'all-in' : s.type === 'raise' ? 'raises' : 'bets'} ${pct(s.f)}`
  )

  return {
    combos: toSamplerList(range),
    weights: range,
    breakdown: {
      model: 'v2',
      player: villain,
      playerType: type,
      preflop: start.label,
      line: words.join(' · '),
      widthByStreet,
      strong: of(share.strong),
      medium: of(share.medium),
      draws: of(share.draw),
      bluff: of(share.bluff),
      bluffShareUsed: r4(bluffShareUsed),
      betFraction: finalIdx >= 0 ? r4(line[finalIdx].f) : 0,
    },
  }
}

/**
 * v2's answer to facingRanges: the same `{ ranges, lead }` shape, so the
 * equity simulation is fed exactly as v1 feeds it, plus the label and the
 * breakdown.
 *
 * Multiway, only the aggressor — the first of the lineup, which report.ts
 * sorts to the front — is read from his line. Everyone else who put chips in
 * keeps v1's range: a caller's line is mostly calls, which this model says
 * little about, and keeping the change to one player is what keeps a v1/v2
 * comparison readable. With no aggressor in the lineup (nobody bet or raised)
 * the whole thing is v1, and the breakdown is null.
 */
export function facingRangesV2(
  hand: Hand,
  snaps: Snapshot[],
  step: number,
  board: readonly number[],
  dead: readonly number[],
  lineup: readonly StreetOpponent[],
  reads?: OpponentReads | null
): {
  ranges: [number, number][][]
  lead: { role: StreetOpponent['role']; fraction: number } | null
  label: { name: string; range: string } | null
  breakdown: RangeV2 | null
} {
  const head = lineup[0]
  if (!head || head.role === 'call') {
    return { ...facingRanges(board, dead, lineup), label: null, breakdown: null }
  }
  const mine = lineRange(hand, snaps, step, head.player, dead, reads)
  const rest = facingRanges(board, dead, lineup.slice(1))
  const b = mine.breakdown
  const w = b.widthByStreet[b.widthByStreet.length - 1]?.width ?? 0
  const others = lineup.length - 1
  return {
    ranges: [mine.combos, ...rest.ranges],
    lead: { role: head.role, fraction: w },
    label: {
      name: 'line range',
      range:
        `read from his whole hand — ${b.preflop}, then ${b.line || 'no postflop action'}: ` +
        `about ${pct(w)} of hands, ${pct(b.strong)} strong, ${pct(b.medium)} medium` +
        (b.draws ? `, ${pct(b.draws)} draws` : '') +
        `, ${pct(b.bluff)} bluffs` +
        (others ? ` · ${others === 1 ? 'one other player' : `${others} other players`} on v1 ranges` : ''),
    },
    breakdown: b,
  }
}
