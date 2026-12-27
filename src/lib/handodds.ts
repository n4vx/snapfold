// "What can I flop?" — the shape your hand is likely to take, before any board
// exists. Exact enumeration of all C(50,3) = 19,600 flops, no Monte Carlo, so
// these are the true numbers rather than a simulation of them.
//
// Cheap enough to run on demand: one hand evaluation per flop plus a few bit
// operations for draws, and results are cached per 169-grid label, so any given
// starting hand is computed at most once per session.
import { evaluate7, categoryOf, CAT_NAMES } from './evaluator'
import { comboLabel, FULL_DECK } from './cards'

export interface FlopOdds {
  label: string // 169-grid label, e.g. "KQs"
  total: number // flops enumerated
  /** made-hand distribution at the flop, in category order, zeroes dropped */
  categories: { name: string; pct: number }[]
  /** flops containing at least one card of your rank(s) — you "hit" it yourself */
  hitMine: number
  /** pocket pairs hit a set; everything else pairs one of its cards */
  hitLabel: string
  flushDraw: number
  openEnded: number
  gutshot: number
  isPocketPair: boolean
}

/** The ten straight windows as rank bitmasks (rank 0 = '2' … 12 = 'A'). */
const STRAIGHT_MASKS: number[] = (() => {
  const out: number[] = [(1 << 12) | 0b1111] // wheel: A-2-3-4-5
  for (let i = 0; i <= 8; i++) out.push(0b11111 << i)
  return out
})()

const hasStraight = (mask: number) => STRAIGHT_MASKS.some(m => (mask & m) === m)

const cache = new Map<string, FlopOdds>()

export function flopOdds(hole: [number, number]): FlopOdds {
  const label = comboLabel(hole[0], hole[1])
  const hit = cache.get(label)
  if (hit) return hit

  const deck = FULL_DECK.filter(c => c !== hole[0] && c !== hole[1])
  const holeRanks = [hole[0] >> 2, hole[1] >> 2]
  const holeSuits = [hole[0] & 3, hole[1] & 3]
  const isPocketPair = holeRanks[0] === holeRanks[1]

  const counts = new Array(CAT_NAMES.length).fill(0)
  let total = 0
  let hitMine = 0
  let flushDraw = 0
  let openEnded = 0
  let gutshot = 0

  // reused so the hot loop doesn't allocate 19,600 arrays
  const buf = [hole[0], hole[1], 0, 0, 0]

  for (let i = 0; i < deck.length; i++) {
    for (let j = i + 1; j < deck.length; j++) {
      for (let k = j + 1; k < deck.length; k++) {
        buf[2] = deck[i]
        buf[3] = deck[j]
        buf[4] = deck[k]
        total++

        const cat = categoryOf(evaluate7(buf))
        counts[cat]++

        const r2 = buf[2] >> 2, r3 = buf[3] >> 2, r4 = buf[4] >> 2
        if (r2 === holeRanks[0] || r3 === holeRanks[0] || r4 === holeRanks[0] ||
            r2 === holeRanks[1] || r3 === holeRanks[1] || r4 === holeRanks[1]) {
          hitMine++
        }

        // flush draw: four to a suit without the flush already there
        if (cat < 5) {
          const s = [0, 0, 0, 0]
          s[holeSuits[0]]++; s[holeSuits[1]]++
          s[buf[2] & 3]++; s[buf[3] & 3]++; s[buf[4] & 3]++
          if (s[0] === 4 || s[1] === 4 || s[2] === 4 || s[3] === 4) flushDraw++
        }

        // straight draw: how many distinct ranks would complete one?
        const mask =
          (1 << holeRanks[0]) | (1 << holeRanks[1]) | (1 << r2) | (1 << r3) | (1 << r4)
        if (!hasStraight(mask)) {
          let outs = 0
          for (let r = 0; r < 13; r++) {
            if (mask & (1 << r)) continue
            if (hasStraight(mask | (1 << r))) outs++
          }
          // two completing ranks is eight cards — open-ended or double gutshot
          if (outs >= 2) openEnded++
          else if (outs === 1) gutshot++
        }
      }
    }
  }

  const out: FlopOdds = {
    label,
    total,
    categories: CAT_NAMES.map((name, i) => ({ name, pct: (counts[i] / total) * 100 }))
      .filter(c => c.pct > 0),
    hitMine: (hitMine / total) * 100,
    hitLabel: isPocketPair ? 'Flopped your set' : 'Paired one of yours',
    flushDraw: (flushDraw / total) * 100,
    openEnded: (openEnded / total) * 100,
    gutshot: (gutshot / total) * 100,
    isPocketPair,
  }
  cache.set(label, out)
  return out
}
