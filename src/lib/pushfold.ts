// Exact chip-EV shove/fold equilibrium.
//
// This is the one part of preflop we can genuinely solve rather than look up:
// when the only live options are all-in or fold, the game is small enough to
// find the fixed point directly. Hero shoves, each player behind calls or
// folds, and we iterate best responses until nobody wants to move.
//
// The model, stated plainly so the output isn't over-trusted:
//   1. Chip EV, no ICM. Winamax histories carry no payout ladder and no count
//      of players remaining, so ICM simply isn't computable from this data.
//   2. Only the first caller is modelled — no multiway all-ins.
//   3. Opponents' hands are treated as independent of each other. Card removal
//      against *hero* is exact (it comes from the combo-level equity table);
//      removal between two opponents is not.
// These are the standard simplifications in push/fold solvers, not shortcuts
// peculiar to us, but they are approximations and the UI should say so.
import {
  COMBOS,
  NUM_COMBOS,
  equityMatrix,
  loadPreflopEquity,
} from './preflopEquity'

export interface PushFoldPlayer {
  /** chips already posted this hand (blind + ante) */
  posted: number
  /** total chips behind at the start of the hand, including what they posted */
  stack: number
}

export interface PushFoldSpot {
  hero: PushFoldPlayer
  /** players yet to act, in the order they will act */
  behind: PushFoldPlayer[]
  /** everything posted by players who are not hero and not still to act */
  deadFolded: number
  bb: number
}

export interface PushFoldSolution {
  /** per-combo shove decision, 1 or 0, indexed like COMBOS */
  shove: Float32Array
  /** per-combo EV of shoving in bb, relative to folding (fold = 0) */
  evShove: Float32Array
  /** each waiting player's calling range, same indexing */
  callRanges: Float32Array[]
  /**
   * Each waiting player's EV of calling the shove, in bb, relative to folding.
   * This is what grades a hero who was facing the all-in rather than making it.
   */
  evCall: Float32Array[]
  /** fraction of all hands hero shoves */
  shoveFrequency: number
  /** fraction of hands each player behind calls with */
  callFrequencies: number[]
  iterations: number
  converged: boolean
}

/**
 * Best-response iteration alone oscillates here — hero widens, the blinds
 * should widen, hero narrows again — and never settles. So we run fictitious
 * play instead: each side computes its best response to the *current* mixture
 * and then moves only part of the way toward it, with a step size that decays
 * as 1/t. That averaging is what converges.
 */
const MAX_ITERS = 300
/**
 * Stop once the aggregate ranges stop moving. Measuring per-hand drift is
 * useless here: the 1/t step means individual hands always creep a little, so
 * that test never fires however converged the solution is.
 *
 * Loose on purpose. Measured: stopping at 144 iterations instead of running all
 * 300 moved a 10bb heads-up solve by 0.6pp of range — far below anything that
 * changes a grade, since the verdict thresholds are 0.1bb and 0.75bb of EV. The
 * solve is on the critical path of a page the user is waiting for, so accuracy
 * we can't act on isn't worth the seconds.
 */
const SETTLED = 1e-4
/** don't declare victory during the early swings */
const MIN_ITERS = 25

/**
 * Hand back to the event loop. A six-handed solve is several seconds of solid
 * arithmetic, which would otherwise lock the page up while it runs.
 */
const yieldToUI = (): Promise<void> => {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
  return s?.yield ? s.yield() : new Promise(r => setTimeout(r, 0))
}

/** Share of all deals that land in this range, ignoring hero's card removal. */
function frequency(range: Float32Array): number {
  let s = 0
  for (let i = 0; i < NUM_COMBOS; i++) s += range[i]
  return s / NUM_COMBOS
}

/**
 * Equity of every combo against `range`, as a percentage.
 * One pass over the matrix; conflicting combos are skipped, which is exactly
 * the card-removal effect that makes a hand play differently against a range
 * containing its own cards.
 */
function equityAgainst(m: Float32Array, range: Float32Array, out: Float32Array): void {
  for (let h = 0; h < NUM_COMBOS; h++) {
    const row = h * NUM_COMBOS
    let num = 0
    let den = 0
    for (let v = 0; v < NUM_COMBOS; v++) {
      const w = range[v]
      if (w === 0) continue
      const e = m[row + v]
      if (e < 0) continue // shares a card with hero's combo
      num += w * e
      den += w
    }
    out[h] = den > 0 ? num / den : -1
  }
}

export async function solvePushFold(spot: PushFoldSpot): Promise<PushFoldSolution | null> {
  await loadPreflopEquity()
  const m = equityMatrix()
  if (!m) return null

  const { hero, behind, deadFolded, bb } = spot
  const postedBehind = behind.reduce((n, p) => n + p.posted, 0)
  /** money in the pot that isn't hero's, if everyone folds */
  const deadAll = deadFolded + postedBehind

  // effective all-in size against each waiting player, and the dead money left
  // over once that player is the caller
  const effective = behind.map(p => Math.min(hero.stack, p.stack))
  const deadIfCaller = behind.map(p => deadAll - p.posted)

  // strategies are mixtures, not yes/no: equilibrium here genuinely involves
  // hands that shove some of the time
  const shove = new Float32Array(NUM_COMBOS).fill(0.5)
  const callRanges = behind.map(() => new Float32Array(NUM_COMBOS).fill(0.5))
  const brShove = new Float32Array(NUM_COMBOS)
  const brCall = behind.map(() => new Float32Array(NUM_COMBOS))
  const evShove = new Float32Array(NUM_COMBOS)
  const eqBuf = new Float32Array(NUM_COMBOS)
  const eqVsCaller = behind.map(() => new Float32Array(NUM_COMBOS))

  /** EV in chips of hero shoving combo h, given the current calling mixtures */
  const heroEV = (h: number, callFreq: number[]): number => {
    let ev = 0
    let survive = 1 // everyone so far has folded
    for (let k = 0; k < behind.length; k++) {
      const p = callFreq[k]
      if (p > 0) {
        const eq = eqVsCaller[k][h]
        const E = effective[k]
        const pot = 2 * E + deadIfCaller[k]
        const called = eq < 0 ? 0 : (eq / 100) * pot - E + hero.posted
        ev += survive * p * called
      }
      survive *= 1 - p
    }
    // nobody called: hero takes the blinds and antes
    return ev + survive * (deadAll + hero.posted)
  }

  let iterations = 0
  let converged = false
  let prevShoveFreq = frequency(shove)
  const prevCallFreq = callRanges.map(frequency)

  for (let it = 0; it < MAX_ITERS; it++) {
    iterations = it + 1
    const step = 1 / (it + 2)
    let drift = 0

    // ——— best responses, both computed against the CURRENT mixtures ———
    equityAgainst(m, shove, eqBuf)
    for (let k = 0; k < behind.length; k++) {
      const E = effective[k]
      const pot = 2 * E + deadIfCaller[k]
      const br = brCall[k]
      for (let h = 0; h < NUM_COMBOS; h++) {
        const eq = eqBuf[h]
        // calling is +EV when the share of the pot beats what it costs
        const ev = eq < 0 ? -1 : (eq / 100) * pot - E + behind[k].posted
        br[h] = ev > 0 ? 1 : 0
      }
    }

    for (let k = 0; k < behind.length; k++) {
      equityAgainst(m, callRanges[k], eqVsCaller[k])
    }
    const callFreq = callRanges.map(frequency)
    for (let h = 0; h < NUM_COMBOS; h++) {
      brShove[h] = heroEV(h, callFreq) > 0 ? 1 : 0
    }

    // ——— move part-way toward them ———
    for (let k = 0; k < behind.length; k++) {
      const r = callRanges[k]
      const br = brCall[k]
      for (let h = 0; h < NUM_COMBOS; h++) r[h] += step * (br[h] - r[h])
    }
    for (let h = 0; h < NUM_COMBOS; h++) shove[h] += step * (brShove[h] - shove[h])

    // convergence on the aggregate ranges, which is what actually settles
    const sf = frequency(shove)
    drift = Math.abs(sf - prevShoveFreq)
    prevShoveFreq = sf
    for (let k = 0; k < behind.length; k++) {
      const cf = frequency(callRanges[k])
      drift = Math.max(drift, Math.abs(cf - prevCallFreq[k]))
      prevCallFreq[k] = cf
    }

    if (it >= MIN_ITERS && drift < SETTLED) {
      converged = true
      break
    }
    if ((it & 1) === 1) await yieldToUI()
  }

  // final EVs against the settled calling mixtures
  for (let k = 0; k < behind.length; k++) {
    equityAgainst(m, callRanges[k], eqVsCaller[k])
  }
  const finalCallFreq = callRanges.map(frequency)
  for (let h = 0; h < NUM_COMBOS; h++) {
    evShove[h] = heroEV(h, finalCallFreq) / bb
  }

  // and what calling is worth to each waiting player, against the settled shove
  const evCall = behind.map(() => new Float32Array(NUM_COMBOS))
  equityAgainst(m, shove, eqBuf)
  for (let k = 0; k < behind.length; k++) {
    const E = effective[k]
    const pot = 2 * E + deadIfCaller[k]
    for (let h = 0; h < NUM_COMBOS; h++) {
      const eq = eqBuf[h]
      evCall[k][h] = eq < 0 ? NaN : ((eq / 100) * pot - E + behind[k].posted) / bb
    }
  }

  return {
    shove,
    evShove,
    callRanges,
    evCall,
    shoveFrequency: frequency(shove),
    callFrequencies: callRanges.map(frequency),
    iterations,
    converged,
  }
}

/** Human-readable 169-grid summary of a per-combo range, for display/debug. */
export function rangeToLabels(range: Float32Array): string[] {
  const RANKS = '23456789TJQKA'
  const seen = new Map<string, { on: number; total: number }>()
  for (let i = 0; i < NUM_COMBOS; i++) {
    const [a, b] = COMBOS[i]
    const ra = a >> 2, rb = b >> 2
    const hi = Math.max(ra, rb), lo = Math.min(ra, rb)
    const label =
      hi === lo
        ? RANKS[hi] + RANKS[lo]
        : RANKS[hi] + RANKS[lo] + ((a & 3) === (b & 3) ? 's' : 'o')
    const e = seen.get(label) ?? { on: 0, total: 0 }
    e.on += range[i]
    e.total++
    seen.set(label, e)
  }
  return [...seen.entries()].filter(([, v]) => v.on / v.total >= 0.5).map(([k]) => k)
}
