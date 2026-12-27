// What a player who just bet postflop actually holds.
//
// Simulating opponents as random cards is the single biggest distortion left in
// the analysis: a random hand connects with the board far less often than a
// hand someone chose to bet with, so hero's equity comes out flattering exactly
// where it matters — facing aggression, deciding whether to continue.
//
// Worked example, hero 5c3c on 8c Ac Ah Jh facing a turn bet needing 28%:
//   vs a random hand         31.6%   -> "close enough, call"
//   vs a real betting range  20.9%   -> a clear fold
//
// This is a rough model on purpose. It is a weighting of what connects with the
// board, not a solve, and it is tuned for LOW-STAKES tournament play: pairs get
// bet relentlessly, draws get bet, and pure air is bet far less often than
// theory says it should be. It will be wrong about any particular opponent. It
// is much less wrong than pretending they hold two random cards.
import { evaluate7, categoryOf } from './evaluator'
import { COMBOS } from './preflopEquity'

/**
 * Relative frequencies, not probabilities — the sampler picks uniformly from the
 * returned list, so a combo repeated n times is n times as likely. Air keeps a
 * weight of 1 rather than 0 because people do bluff; it stays a small share of
 * the range only because the made hands and draws above it are weighted up.
 */
const W = {
  monster: 12, // straight, flush, full house, quads — and trips on a paired board
  twoPair: 10,
  pair: 6, // one of their cards paired the board
  flushDraw: 6,
  openEnded: 4,
  gutshot: 2,
  /**
   * Both pairs are on the board and neither hole card plays.
   *
   * Weighted identically to twoPair on purpose. This class exists because the
   * *fold* model needs it — a board everyone shares is not a hand anyone folds,
   * and lumping it with real two pair drove the continuing range on a board like
   * `6c Th 6d 7d 7s` to 82% twoPair and collapsed fold equity to 4%. Whether the
   * betting range should also weight it down is a separate calibration question
   * with its own cached numbers, so it is deliberately left alone here.
   */
  boardTwoPair: 10,
  boardPairOnly: 2, // the board pairs them, they hold nothing — some of these bet
  air: 1,
} as const

type Weights = { [K in keyof typeof W]: number }

/**
 * Room to move the weights in, since they must stay whole numbers — the sampler
 * repeats a combo `w` times, so a weight of 1.4 is a weight of 1. Multiplying the
 * table through by 8 first lets a tilt shift air from 8 to 16 instead of from 1
 * to 1.
 *
 * Applied ONLY when there is a tilt. Scaling the neutral table would leave the
 * distribution identical but the combo list eight times longer, and the sampler
 * draws from it — so every neutral equity would land on a slightly different
 * number than the one already stored in every cache. The tilt-free path returns
 * the original integers untouched for exactly that reason.
 */
const TILT_SCALE = 8

/**
 * Reweight the table for how loose the bettor is: `tilt` +1 for the widest read
 * we allow, −1 for the tightest, 0 for an unknown or unremarkable opponent.
 *
 * A player who raises a quarter of his hands preflop arrives on the flop with far
 * more air to bet than one who raises 5%, and the difference shows up in the
 * betting range as composition, not width — the loose player is not betting
 * *more* hands here, he is betting worse ones. So made hands come down, draws
 * move a little, and air moves most.
 *
 * Exponential rather than linear so the multipliers stay positive and symmetric:
 * a tilt of −1 divides air by the same factor a tilt of +1 multiplies it by,
 * where `1 + k·tilt` would have gone negative and inverted the range.
 */
function weightsFor(tilt: number, base: Weights = W): { w: Weights; top: number } {
  if (!tilt) return { w: base, top: base.monster }
  const t = Math.max(-1, Math.min(1, tilt))
  const made = Math.exp(-0.35 * t)
  const draw = Math.exp(0.15 * t)
  const air = Math.exp(0.9 * t)
  const at = (b: number, mul: number) => Math.max(1, Math.round(b * TILT_SCALE * mul))
  const w: Weights = {
    monster: at(base.monster, made),
    twoPair: at(base.twoPair, made),
    // mirrors twoPair in both tables, so splitting the class out left every
    // betting range this function has ever produced byte-identical
    boardTwoPair: at(base.boardTwoPair, made),
    pair: at(base.pair, made),
    flushDraw: at(base.flushDraw, draw),
    openEnded: at(base.openEnded, draw),
    gutshot: at(base.gutshot, draw),
    // a board pair the bettor does not share is a hand with nothing in it; it
    // belongs with air, and it is bluff-shaped for the same reason
    boardPairOnly: at(base.boardPairOnly, air),
    air: at(base.air, air),
  }
  return { w, top: w.monster }
}

/** The ten straight windows as rank bitmasks (rank 0 = '2' … 12 = 'A'). */
const STRAIGHT_MASKS: number[] = (() => {
  const out: number[] = [(1 << 12) | 0b1111] // wheel
  for (let i = 0; i <= 8; i++) out.push(0b11111 << i)
  return out
})()
const hasStraight = (mask: number) => STRAIGHT_MASKS.some(m => (mask & m) === m)

/** The eight buckets this model sorts every hand into. Keys of the W table. */
export type HandClass = keyof typeof W

/**
 * Which bucket a hand falls in on this board.
 *
 * Split out from the weighting so that foldEquity.ts can ask the same question
 * — "how good is this hand here?" — and get the same answer. Two copies of the
 * flush/straight-draw logic drifting apart would show up as a betting range and
 * a calling range that disagree about what a hand even is.
 */
export function classify(
  hole: readonly [number, number],
  board: readonly number[]
): HandClass {
  const seven = [hole[0], hole[1], ...board]
  const cat = categoryOf(evaluate7(seven))

  if (cat >= 4) return 'monster' // straight or better
  if (cat === 3) return 'monster' // trips: on a paired board this is often a full house draw

  const boardRanks = board.map(c => c >> 2)
  const hits = boardRanks.includes(hole[0] >> 2) || boardRanks.includes(hole[1] >> 2)
  const pocketPair = (hole[0] >> 2) === (hole[1] >> 2)

  if (cat === 2) {
    // Two pair is not always a hand. On a double-paired board every player holds
    // it and nobody has anything, which is the opposite of what `twoPair` means
    // to the models downstream — on `6c Th 6d 7d 7s` it made 82% of the range
    // "two pair" and the calling range stopped filtering anything out.
    const boardPairRanks: number[] = []
    for (const r of new Set(boardRanks)) {
      if (boardRanks.filter(x => x === r).length >= 2) boardPairRanks.push(r)
    }
    // hero contributes if a hole card pairs the board, or holds a pocket pair
    // big enough to displace the lower of the board's two pairs
    const contributes =
      hits || (pocketPair && boardPairRanks.length > 0 && hole[0] >> 2 > Math.min(...boardPairRanks))
    if (boardPairRanks.length >= 2 && !contributes) return 'boardTwoPair'
    return 'twoPair'
  }
  if (cat === 1 && (hits || pocketPair)) return 'pair'

  // draws — only meaningful with a card to come
  if (board.length < 5) {
    const suits = [0, 0, 0, 0]
    for (const c of seven) suits[c & 3]++
    if (Math.max(...suits) === 4) return 'flushDraw'

    let mask = 0
    for (const c of seven) mask |= 1 << (c >> 2)
    if (!hasStraight(mask)) {
      let outs = 0
      for (let r = 0; r < 13; r++) {
        if (mask & (1 << r)) continue
        if (hasStraight(mask | (1 << r))) outs++
      }
      if (outs >= 2) return 'openEnded'
      if (outs === 1) return 'gutshot'
    }
  }

  if (cat === 1) return 'boardPairOnly' // the pair is on the board, not in their hand
  return 'air'
}

function weightOf(
  hole: readonly [number, number],
  board: readonly number[],
  w: Weights
): number {
  return w[classify(hole, board)]
}

/**
 * What a player who RAISED holds, as opposed to one who bet.
 *
 * A raise is the stronger action and the betting table cannot say so: it read
 * Nightowl042 raising over an all-in on 8c 5c Js as "about 28% of the hands he
 * could hold" and graded a fold with middle pair a mistake. He had queen-jack.
 * Raising over a stack that is already all-in cannot buy a fold from it, so the
 * bluffs the betting table keeps are the first thing a raise loses.
 *
 * Same buckets, different weights, plus one split the betting table does not
 * need: a pair is only raise-worthy when it is top pair or an overpair. Middle
 * pair bets for protection all the time; it rarely raises.
 *
 * Tuned like the table above — low-stakes tournaments, where a raise on the flop
 * is value far more often than theory says it should be.
 */
const RAISE_W: Weights = {
  monster: 40,
  twoPair: 32,
  // nothing in their hand plays; raising with it is a bluff
  boardTwoPair: 1,
  pair: 10, // top pair or overpair only — see raiseWeightOf
  flushDraw: 8,
  openEnded: 6,
  gutshot: 2,
  boardPairOnly: 1,
  air: 1,
}
/** weaker pairs, which the raise table otherwise files as `pair` */
const RAISE_WEAK_PAIR = 1

function raiseWeightOf(
  hole: readonly [number, number],
  board: readonly number[],
  w: Weights,
  weakPair: number
): number {
  const cls = classify(hole, board)
  if (cls !== 'pair') return w[cls]
  const top = Math.max(...board.map(c => c >> 2))
  const [a, b] = [hole[0] >> 2, hole[1] >> 2]
  const strong = a === top || b === top || (a === b && a > top)
  return strong ? w.pair : weakPair
}

export interface BettingRange {
  /** combos repeated by weight — feed straight to the equity sampler */
  combos: [number, number][]
  /** how much of all possible hands this represents, for honest labelling */
  fraction: number
}

/**
 * Combos a bettor plausibly holds on this board, weighted by how well they
 * connect. `dead` removes hero's cards and the board from consideration.
 *
 * `tilt` is the per-opponent read (see opponentStats.ts): +1 models the loosest
 * bettor we are willing to assume, −1 the tightest. It defaults to 0, and 0 runs
 * the original weights on the original code path, so an unknown opponent gets
 * the identical range — down to the order of the combo list, which the sampler
 * walks — that this function has always returned.
 */
export function bettingRange(
  board: readonly number[],
  dead: readonly number[],
  tilt = 0
): BettingRange {
  const { w, top } = weightsFor(tilt)
  const blocked = new Set<number>([...dead, ...board])
  const combos: [number, number][] = []
  let live = 0
  let weighted = 0

  for (const [a, b] of COMBOS) {
    if (blocked.has(a) || blocked.has(b)) continue
    live++
    const weight = weightOf([a, b], board, w)
    weighted += weight
    for (let i = 0; i < weight; i++) combos.push([a, b])
  }

  // average weight vs the top of the table: how much narrower than "any two"
  return { combos, fraction: live ? weighted / (live * top) : 0 }
}

/**
 * Combos a raiser plausibly holds. Same shape and contract as bettingRange —
 * `fraction` is measured against the same "top of the table" so the two labels
 * are comparable — but weighted toward two pair and better. See RAISE_W.
 */
export function raisingRange(
  board: readonly number[],
  dead: readonly number[],
  tilt = 0
): BettingRange {
  const { w, top } = weightsFor(tilt, RAISE_W)
  // a weak pair raising is raising as a bluff, so it moves with air
  const weakPair = tilt ? Math.round((w.air / RAISE_W.air) * RAISE_WEAK_PAIR) : RAISE_WEAK_PAIR
  const blocked = new Set<number>([...dead, ...board])
  const combos: [number, number][] = []
  let live = 0
  let weighted = 0
  for (const [a, b] of COMBOS) {
    if (blocked.has(a) || blocked.has(b)) continue
    live++
    const weight = raiseWeightOf([a, b], board, w, weakPair)
    weighted += weight
    for (let i = 0; i < weight; i++) combos.push([a, b])
  }
  return { combos, fraction: live ? weighted / (live * top) : 0 }
}

/**
 * Someone who has put chips in on this street before hero acts, and how.
 *
 * Stored on the decision (it is plain data) so the browser and
 * server/analyze.mjs build the same ranges from the same list — the two paths
 * used to each decide "the bettor gets a range, everyone else is random", and
 * that rule is where this hand went wrong twice over: the raiser was read as a
 * bettor, and the player who had shoved in front of him was two random cards.
 */
export interface StreetOpponent {
  player: string
  /** their last action this street: `call` means they called a bet or raise */
  role: 'bet' | 'raise' | 'call'
  /** their read, see opponentStats.ts. 0 = no read */
  tilt: number
}

/**
 * One range per opponent who has committed chips on this street, the last
 * aggressor first. A raiser gets the raising range; a bettor or a caller gets
 * the betting range — a caller facing a bet holds roughly what a bettor does,
 * and is far closer to it than to two random cards.
 *
 * `lead` describes the first range, which is the one the panel names.
 */
export function facingRanges(
  board: readonly number[],
  dead: readonly number[],
  lineup: readonly StreetOpponent[]
): { ranges: [number, number][][]; lead: { role: StreetOpponent['role']; fraction: number } | null } {
  const ranges: [number, number][][] = []
  let lead: { role: StreetOpponent['role']; fraction: number } | null = null
  for (const o of lineup) {
    const r = o.role === 'raise' ? raisingRange(board, dead, o.tilt) : bettingRange(board, dead, o.tilt)
    ranges.push(r.combos)
    if (!lead) lead = { role: o.role, fraction: r.fraction }
  }
  return { ranges, lead }
}

/**
 * The words the panel and the coach see for the lead range. Prose, not notation
 * — see the comment on `villainRange` in report.ts for why that is safe and why
 * it matters.
 */
export function facingRangeLabel(
  lead: { role: StreetOpponent['role']; fraction: number },
  others: readonly StreetOpponent['role'][]
): { name: string; range: string } {
  const raise = lead.role === 'raise'
  const raisers = others.filter(r => r === 'raise').length
  const bettors = others.length - raisers
  const who = (n: number, kind: string) =>
    n ? `${n === 1 ? 'one other player' : `${n} other players`} on a ${kind} range` : ''
  const also = [who(raisers, 'raising'), who(bettors, 'betting')].filter(Boolean).join(', ')
  return {
    name: raise ? 'raising range' : 'betting range',
    range:
      (raise
        ? `weighted toward two pair and better — about `
        : `weighted by how this board hits him — about `) +
      `${(lead.fraction * 100).toFixed(0)}% of the hands he could hold` +
      (also ? ` · ${also}` : ''),
  }
}
