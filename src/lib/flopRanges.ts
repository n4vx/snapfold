// Both players' ranges at the start of the flop, for the on-demand solver.
//
// What the solver is handed as "who holds what when the flop comes", read from
// the preflop action alone: who opened, who called, who 3-bet, from which seats,
// how deep. THEORY ranges, not reads. rangeLine.ts / postflopRange.ts model a
// specific villain from his VPIP and his line — that is the right question for
// grading, and the wrong one here: a solve answers "what does the equilibrium
// do", and feeding it a read makes it a solve of a different game.
//
// HONEST APPROXIMATION. Nothing in this file was solved. The opening charts are
// the app's own (OPEN_RANGES, BB_DEFEND_VS_BTN, BB_3BET_VS_BTN in gto.ts —
// reused, never copied, so the solver and the grader cannot disagree about what
// a BTN open is). Everything else — flats, 3-bets, calls of 3-bets, limps — was
// written from general knowledge of published solver outputs, simplified to
// a handful of tiers: opener seat early (UTG..HJ) or late (CO, BTN, SB), and
// effective stack ≤20bb, 20–40bb, over 40bb. Mixed hands carry a weight (0.5 =
// "half the time"). At 2€ buy-ins this is the right precision: a sane range
// moves the answer far less than a wrong line would, and the provenance label
// says which tier was used every time.
//
// Stack depth moves three things here, and only these: hands that would 3-bet
// or jam leave the FLAT ranges (a short-stacked BB jams TT, it does not flat
// it); cold calls and calls of 3-bets get tighter as stacks shrink (3-bet-or-
// fold); and a non-all-in 3-bet or 4-bet at short depth is value-heavy. By the
// time there is a flop nobody jammed preflop, so no range here contains a jam.
//
// Two rules:
//   - a villain's shown cards never enter his range (they are not an input);
//   - hero's actual hand is always in hero's range. When his chart folds it, it
//     is added at a small weight and the label says so — a solve with his combo
//     missing has no answer for the hand he actually played.
import type { Hand } from './types'
import { positionsForHand, tableSizeOf } from './replay'
import {
  BB_3BET_VS_BTN,
  BB_DEFEND_VS_BTN,
  chartPosition,
  openRangeFor,
  type Position,
} from './gto'
import { HAND_STRENGTH_ORDER, parseRange } from './ranges'

export interface FlopRange {
  /** Pio-style weighted range, every label explicit: "AA,KK,AQo:0.5" */
  range: string
  /** where it came from, for display: "BTN open (chart, 25bb)" */
  label: string
}

export type DepthBucket = 'short' | 'mid' | 'deep'

/** ≤20bb, 20–40bb, over 40bb — effective stack at the start of the hand. */
export function depthBucket(effectiveBB: number): DepthBucket {
  return effectiveBB <= 20 ? 'short' : effectiveBB <= 40 ? 'mid' : 'deep'
}

/** Weight given to hero's exact combo when his chart folds his hand. */
export const FORCED_WEIGHT = 0.05

// ——— weighted ranges ———————————————————————————————————————————————

type Weighted = Map<string, number>

/** "TT+, AQs:0.5" → label → weight. Later tokens override earlier ones. */
function weighted(spec: string): Weighted {
  const out: Weighted = new Map()
  for (const raw of spec.split(',')) {
    const tok = raw.trim()
    if (!tok) continue
    const [notation, w] = tok.split(':')
    const weight = w == null ? 1 : Number(w)
    for (const label of parseRange(notation)) out.set(label, weight)
  }
  return out
}

/** Hands in `spec` keep only `factor` of their weight — what leaves a flat range to 3-bet or jam. */
function scaleDown(base: Weighted, spec: string, factor: number): Weighted {
  const out = new Map(base)
  for (const label of parseRange(spec)) {
    const w = out.get(label)
    if (w != null) out.set(label, w * factor)
  }
  return out
}

const ALL_HANDS = HAND_STRENGTH_ORDER.join(',')

/**
 * What the BB checks behind a limp: every hand, minus the 20 weakest offsuit
 * hands (240 combos, ~18% — 72o, 82o, 62o, 32o…). He does hold them, but they
 * check and give up on any bet, and in a limped pot both ranges are near 100%,
 * which made this the heaviest solve the app asks for (3.1GB, ~12 min). Cutting
 * them buys speed at a known, small cost: BB's checking range reads a little
 * stronger than it is, so the SB's bets get slightly less credit than they
 * should.
 */
const BB_CHECK_HANDS = (() => {
  const trash = new Set(HAND_STRENGTH_ORDER.filter(l => l.endsWith('o')).slice(-20))
  return HAND_STRENGTH_ORDER.filter(l => !trash.has(l)).join(',')
})()
const RANK = new Map(HAND_STRENGTH_ORDER.map((l, i) => [l, i]))

/** Strongest first, one label per token, weight 1 left implicit, zeros dropped. */
function weightedToString(w: Weighted): string {
  return [...w.entries()]
    .filter(([, x]) => x > 0)
    .sort((a, b) => (RANK.get(a[0]) ?? 999) - (RANK.get(b[0]) ?? 999))
    .map(([label, x]) => (x >= 1 ? label : `${label}:${+Math.min(1, x).toFixed(3)}`))
    .join(',')
}

// ——— the charts this file adds ———————————————————————————————————————
// Each is the TOTAL range that reaches the flop in that role; the removal of
// 3-bet/jam hands is applied on top (see flat()).

type Tier = 'early' | 'late'

/** BB continuing vs an open, 3-bets included — removed by flat(). Vs BTN is gto.ts's. */
const BB_DEFEND: Record<'early' | 'HJ' | 'CO' | 'SB', string> = {
  early:
    '22+, A2s+, K7s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 64s+, 54s, A9o+, KTo+, QTo+, JTo',
  HJ: '22+, A2s+, K5s+, Q7s+, J7s+, T7s+, 96s+, 86s+, 75s+, 64s+, 53s+, A7o+, K9o+, Q9o+, J9o+, T9o',
  CO: '22+, A2s+, K3s+, Q5s+, J7s+, T7s+, 96s+, 85s+, 74s+, 63s+, 53s+, 43s, A4o+, K9o+, Q9o+, J9o+, T8o+, 98o',
  SB:
    '22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 72s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q5o+, J7o+, T7o+, 97o+, 86o+, 76o, 65o',
}

/** What a caller 3-bets or jams instead of flatting, by depth: [premiums, the rest]. */
const RERAISE: Record<DepthBucket, [string, string]> = {
  short: ['TT+, AQs+, AKo, AQo', '77-99, AJs, ATs, KQs, AJo, KQo'],
  mid: ['QQ+, AKs, AKo', 'JJ-TT, AQs, AJs, KQs, AQo, A5s-A4s'],
  deep: ['QQ+, AKs, AKo', 'JJ-TT, AQs, AJs, KQs, AQo, A5s-A4s'],
}

/** SB flatting an open (not completing). 3-max SB vs BTN flats a lot; full tables 3-bet or fold. */
const SB_FLAT = {
  threeMax: '22+, A2s+, A2o+, K2s+, K8o+, Q5s+, Q9o+, J7s+, J9o+, T7s+, T9o, 96s+, 98o, 86s+, 75s+, 64s+, 54s',
  late: '22-JJ:0.5, A9s-AQs:0.5, KTs+:0.5, QTs+:0.5, JTs:0.5, T9s:0.5, 98s:0.5, AQo:0.3, KQo:0.3',
  early: '22-JJ:0.5, AJs-AQs:0.5, KQs:0.5, QJs:0.3, JTs:0.3',
}

/** A non-blind seat cold-calling an open. */
const COLD_CALL: Record<DepthBucket, Record<Tier, string>> = {
  deep: {
    late: '22-TT, A9s-AQs, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, AJo-AQo, KQo, JJ:0.5',
    early: '22-JJ, ATs-AQs, KJs+, QJs, JTs, T9s, 98s, AQo, KQo:0.5, QQ:0.3',
  },
  mid: {
    late: '22-99:0.5, TT-JJ, AJs-AQs, KQs, QJs:0.5, JTs:0.5, AQo:0.5',
    early: '55-99:0.5, TT-JJ, AQs, AJs:0.5, KQs:0.5, AQo:0.3',
  },
  short: {
    late: '55-JJ:0.5, AJs-AQs:0.5, KQs:0.5, AQo:0.3',
    early: '77-JJ:0.5, AQs:0.5, KQs:0.3',
  },
}

/** SB completing when folded to — a limp strategy with traps at reduced weight. */
const SB_LIMP =
  'AA-JJ:0.15, TT-22:0.6, AKs-AQs:0.2, AJs-A2s:0.5, AKo-AJo:0.25, ATo-A2o:0.6, ' +
  'K2s+, K2o+, Q2s+, Q3o+, J2s+, J5o+, T2s+, T6o+, 92s+, 96o+, 82s+, 85o+, 72s+, 74o+, 62s+, 63o+, 52s+, 53o+, 42s+, 43o, 32s'

/** SB limp-calling a BB raise: the limp range minus its weakest third. */
const SB_LIMP_CALL =
  'AA-JJ:0.15, TT-22:0.6, AKs-AQs:0.2, AJs-A2s:0.5, AKo-AJo:0.25, ATo-A2o:0.6, ' +
  'K2s+, K7o+, Q4s+, Q9o+, J6s+, J9o+, T6s+, T9o, 96s+, 98o, 85s+, 87o, 75s+, 64s+, 54s'

/** BB raising over a limp, by depth. Its complement (any two, these at low weight) is the check. */
const BB_RAISE_VS_LIMP: Record<DepthBucket, string> = {
  short: '66+, A7s+, A9o+, KTs+, KJo+, QJs, A5s:0.5, K9s:0.5',
  mid: '55+, A5s+, ATo+, K9s+, KJo+, QTs+, JTs, 76s:0.5, 65s:0.5, K5s:0.5',
  deep: '44+, A2s+, A9o+, K8s+, KTo+, Q9s+, QJo, J9s+, T8s+, 97s+, 86s+, 75s+, 64s:0.5, K4s:0.5',
}

/** A non-all-in 3-bet, by depth and the opener's tier. BB vs BTN deep is gto.ts's. */
const THREE_BET: Record<DepthBucket, Record<Tier, string>> = {
  deep: {
    late: 'TT+, AJs+, KQs, AQo+, A5s-A2s:0.5, KJs:0.5, QJs:0.3, JTs:0.3, T9s:0.3, 76s:0.3',
    early: 'QQ+, AKs, AKo, JJ:0.5, AQs:0.5, KQs:0.3, A5s-A4s:0.5',
  },
  mid: {
    late: 'TT+, AJs+, KQs, AQo+, A5s-A4s:0.5',
    early: 'QQ+, AKs, AKo, JJ:0.5',
  },
  short: {
    late: 'TT+, AQs+, AKo, AQo:0.5',
    early: 'QQ+, AKs, AKo:0.5',
  },
}

/** The opener calling a 3-bet, by depth and his own tier. */
const CALL_THREE_BET: Record<DepthBucket, Record<Tier, string>> = {
  deep: {
    late: '22-JJ, A9s-AQs, A5s:0.5, KTs+, QTs+, JTs, T9s, 98s, 87s, AJo-AQo, KQo:0.5, QQ:0.5, AKs:0.5, AKo:0.5',
    early: '77-QQ, 55-66:0.5, AJs-AQs, KQs, KJs:0.5, QJs:0.5, JTs:0.5, AQo, AKs:0.5, AKo:0.5, KK:0.3',
  },
  mid: {
    late: '55-TT, JJ-QQ:0.5, A9s-AQs, KTs+, QJs, JTs, AJo-AQo, AKs:0.3, AKo:0.3',
    early: '77-TT, JJ-QQ:0.5, ATs-AQs, KQs, AQo, AKs:0.3, AKo:0.3',
  },
  short: {
    late: '66-99:0.5, TT-JJ, QQ+:0.3, ATs:0.5, AJs-AQs, KQs, AJo:0.5, AQo, KQo:0.5, AKs:0.5, AKo:0.5',
    early: '88-99:0.5, TT-JJ, QQ+:0.3, AJs-AQs, KQs:0.5, AQo, AKs:0.5, AKo:0.5',
  },
}

const FOUR_BET: Record<DepthBucket, string> = {
  deep: 'QQ+, AKs, AKo, A5s:0.5, A4s:0.5',
  mid: 'QQ+, AKs, AKo',
  short: 'QQ+, AKs, AKo',
}
const CALL_FOUR_BET = 'QQ-JJ, AKs, AKo, TT:0.5, AQs:0.5, KK:0.3, AA:0.3'
const FIVE_BET = 'KK+, AKs, AKo:0.5'
const CALL_FIVE_BET = 'QQ+, AKs, AKo'

// ——— reading the preflop action ——————————————————————————————————————

const EARLY = new Set<Position>(['UTG', 'UTG+1', 'LJ', 'HJ'])
const tierOf = (pos: Position, seats: number): Tier =>
  EARLY.has(chartPosition(pos, seats)) ? 'early' : 'late'

/** "the opener's" flat range: total continue, with what 3-bets/jams instead scaled away. */
function flat(total: Weighted, depth: DepthBucket): Weighted {
  const [premium, rest] = RERAISE[depth]
  return scaleDown(scaleDown(total, premium, 0.2), rest, 0.5)
}

function bbDefend(opener: Position, seats: number, depth: DepthBucket): { w: Weighted; src: string } {
  const p = chartPosition(opener, seats)
  if (p === 'BTN') {
    // gto.ts's own pair: the defend chart, with its own 3-bet chart scaled away
    // (premiums mostly, the rest half the time). Short, the jams of RERAISE apply.
    const base = weighted(BB_DEFEND_VS_BTN)
    const w =
      depth === 'deep'
        ? scaleDown(scaleDown(base, 'QQ+, AKs, AKo', 0.2), BB_3BET_VS_BTN, 0.5)
        : flat(base, depth)
    return { w, src: 'chart' }
  }
  const key = p === 'SB' ? 'SB' : p === 'CO' ? 'CO' : p === 'HJ' ? 'HJ' : 'early'
  return { w: flat(weighted(BB_DEFEND[key]), depth), src: 'approximation' }
}

interface Role {
  w: Weighted
  label: string
}

/**
 * The two players' flop ranges, keyed by player name. Null when the preflop
 * action is something this file has no model for (it says so via the caller).
 *
 * `players` are the two who saw the flop. `hero`, when one of them, gets his
 * hand forced in (see the header).
 */
export function flopRanges(
  hand: Hand,
  players: [string, string],
  hero?: { name: string; cards: string[] } | null
): Record<string, FlopRange> | null {
  const positions = positionsForHand(hand)
  const seats = tableSizeOf(hand)
  const stackOf = (p: string) => (hand.seats.find(s => s.name === p)?.stack ?? 0) / hand.bb
  const effBB = Math.min(stackOf(players[0]), stackOf(players[1]))
  const depth = depthBucket(effBB)
  const depthText = `${Math.round(effBB)}bb`
  const pos = (p: string) => positions[p] as Position | undefined
  const [a, b] = players
  if (!pos(a) || !pos(b)) return null

  const pre = hand.actions.filter(x => x.street === 'preflop')
  const raisers: string[] = [] // raisers[i] = who made raise #i+1
  const limped = new Set<string>() // called before any raise
  for (const x of pre) {
    if (x.type === 'raise') raisers.push(x.player)
    else if (x.type === 'call' && raisers.length === 0) limped.add(x.player)
  }
  const raises = raisers.length
  const tag = (s: string) => `(${s}, ${depthText})`

  let ra: Role
  let rb: Role
  if (raises === 0) {
    // Limped pot. The checker is the big blind; the other limped or completed.
    const checker = pos(a) === 'BB' ? a : pos(b) === 'BB' ? b : null
    if (!checker) return null
    const limper = checker === a ? b : a
    const lp = pos(limper)!
    const limpRole: Role =
      lp === 'SB'
        ? { w: weighted(SB_LIMP), label: `SB complete ${tag('approximation')}` }
        : {
            w: weighted(openRangeFor(lp, seats) ?? ALL_HANDS),
            label: `${lp} limp (no theory chart: its open chart used, ${depthText})`,
          }
    const checkRole: Role = {
      w: scaleDown(weighted(BB_CHECK_HANDS), BB_RAISE_VS_LIMP[depth], 0.25),
      label: `BB check vs ${lp} limp (approximation, worst offsuit trash left out, ${depthText})`,
    }
    ;[ra, rb] = limper === a ? [limpRole, checkRole] : [checkRole, limpRole]
  } else {
    const last = raisers[raises - 1]
    if (last !== a && last !== b) return null
    const caller = last === a ? b : a
    const lp = pos(last)!
    const cp = pos(caller)!
    let agg: Role
    let call: Role
    if (raises === 1 && limped.has(caller)) {
      // A raise over his limp, which he called.
      if (lp === 'BB' && cp === 'SB') {
        agg = { w: weighted(BB_RAISE_VS_LIMP[depth]), label: `BB raise vs SB limp ${tag('approximation')}` }
        call = { w: weighted(SB_LIMP_CALL), label: `SB limp-call ${tag('approximation')}` }
      } else {
        agg = {
          w: weighted(openRangeFor(lp, seats) ?? BB_RAISE_VS_LIMP[depth]),
          label: `${lp} raise over a limp (its open chart used, ${depthText})`,
        }
        call = {
          w: weighted(cp === 'SB' ? SB_LIMP_CALL : openRangeFor(cp, seats) ?? ALL_HANDS),
          label: `${cp} limp-call (approximation, ${depthText})`,
        }
      }
    } else if (raises === 1) {
      const open = openRangeFor(lp, seats)
      if (!open) return null
      agg = { w: weighted(open), label: `${lp} open ${tag('chart')}` }
      if (cp === 'BB') {
        const d = bbDefend(lp, seats, depth)
        call = { w: d.w, label: `BB defend vs ${lp} ${tag(d.src)}` }
      } else if (cp === 'SB') {
        const spec = seats <= 3 ? SB_FLAT.threeMax : SB_FLAT[tierOf(lp, seats)]
        const w = seats <= 3 ? flat(weighted(spec), depth) : weighted(spec)
        call = { w, label: `SB flat vs ${lp} ${tag('approximation')}` }
      } else {
        call = {
          w: weighted(COLD_CALL[depth][tierOf(lp, seats)]),
          label: `${cp} cold call vs ${lp} ${tag('approximation')}`,
        }
      }
    } else if (raises === 2) {
      const opener = raisers[0]
      const op = pos(opener)
      const opTier = op ? tierOf(op, seats) : 'late'
      const chart = lp === 'BB' && op && chartPosition(op, seats) === 'BTN' && depth === 'deep'
      agg = chart
        ? { w: weighted(BB_3BET_VS_BTN), label: `BB 3-bet vs BTN ${tag('chart')}` }
        : {
            w: weighted(THREE_BET[depth][opTier]),
            label: `${lp} 3-bet vs ${op ?? 'open'} ${tag('approximation')}`,
          }
      const own = opener === caller
      call = {
        w: weighted(CALL_THREE_BET[depth][own && cp ? tierOf(cp, seats) : 'early']),
        label: own
          ? `${cp} open, call vs 3-bet ${tag('approximation')}`
          : `${cp} cold call of a 3-bet (approximation: tight call-a-3-bet range, ${depthText})`,
      }
    } else if (raises === 3) {
      agg = { w: weighted(FOUR_BET[depth]), label: `${lp} 4-bet ${tag('approximation')}` }
      call = { w: weighted(CALL_FOUR_BET), label: `${cp} call vs 4-bet ${tag('approximation')}` }
    } else {
      agg = { w: weighted(FIVE_BET), label: `${lp} ${raises + 1}-bet ${tag('approximation')}` }
      call = { w: weighted(CALL_FIVE_BET), label: `${cp} call vs ${raises + 1}-bet ${tag('approximation')}` }
    }
    ;[ra, rb] = last === a ? [agg, call] : [call, agg]
  }

  const out: Record<string, FlopRange> = {}
  for (const [p, r] of [[a, ra], [b, rb]] as const) {
    let range = weightedToString(r.w)
    let label = r.label
    if (hero && hero.name === p && hero.cards.length === 2 && !((r.w.get(handLabel(hero.cards)) ?? 0) > 0)) {
      // His exact two cards only, not the whole class: 72o at 0.05 would add
      // eleven hands he did not hold to the range his opponent plays against.
      range = [range, `${comboKey(hero.cards)}:${FORCED_WEIGHT}`].filter(Boolean).join(',')
      label += ', plus your hand, which this chart folds'
    }
    out[p] = { range, label }
  }
  return out
}

/**
 * Hole cards in the solver's combo format: higher card first, where a card
 * ranks by rank then suit c<d<h<s ("AhKd", "KsKh").
 */
export function comboKey(cards: string[]): string {
  const id = (c: string) => '23456789TJQKA'.indexOf(c[0]) * 4 + 'cdhs'.indexOf(c[1])
  return [...cards].sort((x, y) => id(y) - id(x)).join('')
}

/** ["Kd","Ah"] → "AKo" */
export function handLabel(cards: string[]): string {
  const R = '23456789TJQKA'
  const [x, y] = [...cards].sort((c1, c2) => R.indexOf(c2[0]) - R.indexOf(c1[0]))
  if (x[0] === y[0]) return x[0] + y[0]
  return x[0] + y[0] + (x[1] === y[1] ? 's' : 'o')
}
