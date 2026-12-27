// How well he plays the spot that decides an expresso: all-in, or fold.
//
// Nothing here computes a solve. Every number below is read off analyses that
// already exist — `nashSpot.ts` has been feeding these hands to the exact
// equilibrium in `pushfold.ts` since long before expressos had a screen of their
// own, because that solver was never format-gated. It takes the stacks and the
// seats as it finds them and solves them. So this file is arithmetic over
// verdicts that were already sitting in `.analysis/`, and that is the point:
// the expresso dashboard is not a new claim about his play, it is the first
// place the app shows one it had already made.
//
// Why this rather than a chart. Three-handed at 25 big blinds with the blinds
// climbing every three minutes, most preflop decisions have exactly two live
// options, and a game with two options is small enough to solve outright. There
// is no approximation to grade against — the answer is the answer, in big
// blinds, for those exact stacks. That makes it the most trustworthy grading in
// this app, and it lands on the format that used to have none.
//
// What it is not: chip EV, no ICM. An expresso's prize is a multiplier drawn
// before the cards, and the hand history carries no payout ladder — so the
// bubble factor that should tighten his calling ranges is not in these numbers.
// The panel says so. See pushfold.ts, which states the same limits at source.
import type { DecisionPoint } from './report'
import type { Verdict } from './solution'

/**
 * The parts of a decision this file reads, and no more.
 *
 * Deliberately not `DecisionPoint`. A stored decision is a `CachedDecision`,
 * which is a DecisionPoint minus `reAdvise` — the one field that cannot survive
 * JSON, and one this file has no use for. Asking for the full type would force
 * every caller to rehydrate a closure so that it could be ignored, which is a
 * conversion done to satisfy a signature rather than to produce anything. Naming
 * the four fields instead means both shapes fit as they are.
 */
type GradedDecision = Pick<DecisionPoint, 'step' | 'actionType' | 'solution' | 'verdict' | 'evLoss'>

/**
 * Below this many spots the accuracy figure is noise and is not shown.
 *
 * Thirty is low for a percentage, deliberately: this is a per-decision measure
 * rather than a per-hand one, so thirty spots is already a few hundred hands of
 * expressos, and holding the number back much past that would mean never showing
 * it at all for the format it was built for.
 */
export const SPOT_FLOOR = 30

export interface PushFoldSpot {
  handId: string
  /** Snapshot index of hero's action — what the replayer needs to open here. */
  step: number
  /** Hero jamming, or hero facing someone else's jam. Different skills. */
  kind: 'jam' | 'call'
  /** What hero did: put the chips in, or got out of the way. */
  took: 'in' | 'fold'
  /** What the equilibrium preferred, by EV. */
  best: 'in' | 'fold'
  verdict: Verdict
  /** Big blinds given up against the better action. Never negative. */
  evLoss: number
}

export interface PushFoldSummary {
  /** Hands of this game that had a stored analysis to read. */
  handsAnalysed: number
  /** Hands of this game there are, analysed or not. */
  handsTotal: number
  /** Solvable all-in-or-fold decisions found inside them. */
  spots: number
  correct: number
  /** Percent, or null below SPOT_FLOOR where it would be noise. */
  accuracy: number | null
  /**
   * Big blinds given up, split by which mistake it was.
   *
   * Kept apart because they are opposite errors with opposite fixes, and a
   * single total hides which way he leans. Folding a jam that was +EV and
   * jamming one that was −EV both cost him, and being told "you lost 5bb" tells
   * him nothing about whether to loosen or tighten.
   */
  evLostFolding: number
  evLostGettingIn: number
  evLost: number
  /** Big blinds per hundred of these spots, or null below the floor. */
  evLostPer100: number | null
  /** Costliest first — the ones worth actually opening. */
  worst: PushFoldSpot[]
}

/** Hero put the chips in, whether by jamming or by calling one. */
const wentIn = (actionType: string): boolean => actionType !== 'fold'

/**
 * Which way the equilibrium leaned.
 *
 * By EV rather than by frequency: a spot the solve takes 55% of the time is a
 * coin flip he cannot get meaningfully wrong, and calling that a mistake because
 * he landed on the 45% side would be grading him against a dice roll. The EV
 * gap is the thing that costs money, and `evLoss` already measures it.
 */
function preferred(d: GradedDecision): 'in' | 'fold' | null {
  let bestIn = -Infinity
  for (const a of d.solution.actions) {
    if (a.action === 'fold') continue
    if (a.ev != null && a.ev > bestIn) bestIn = a.ev
  }
  if (bestIn === -Infinity) return null
  // Folding is the baseline and always carries EV 0 — see solution.ts.
  return bestIn > 0 ? 'in' : 'fold'
}

/**
 * Read the shove/fold record out of analyses that already exist.
 *
 * `analysed` holds only the hands that have one. A hand with no stored analysis
 * is absent rather than counted as zero mistakes: `handsTotal` against
 * `handsAnalysed` is what lets the panel say "of the 340 analysed" instead of
 * quietly reporting a fraction of his play as though it were all of it.
 */
export function pushFoldStats(
  handsTotal: number,
  analysed: { handId: string; decisions: readonly GradedDecision[] }[]
): PushFoldSummary {
  const spots: PushFoldSpot[] = []
  for (const { handId, decisions } of analysed) {
    for (const d of decisions) {
      // Only the exact equilibrium. A chart opinion and an assumed-fold-frequency
      // estimate both have their place, and neither belongs in a number this
      // page presents as solved — see the source tiers in solution.ts.
      if (d.solution.source !== 'nash') continue
      const best = preferred(d)
      if (!best) continue
      const took = wentIn(d.actionType) ? 'in' : 'fold'
      spots.push({
        handId,
        step: d.step,
        // A jam spot offers hero the shove; a call spot offers hero the call.
        kind: d.solution.actions.some(a => a.action === 'shove') ? 'jam' : 'call',
        took,
        best,
        verdict: d.verdict,
        // Negative EV loss would mean he beat the equilibrium, which the model
        // cannot mean — clamp rather than let a rounding artefact read as edge.
        evLoss: Math.max(0, d.evLoss ?? 0),
      })
    }
  }

  const correct = spots.filter(s => s.verdict === 'good').length
  const evLostFolding = spots.filter(s => s.took === 'fold').reduce((t, s) => t + s.evLoss, 0)
  const evLostGettingIn = spots.filter(s => s.took === 'in').reduce((t, s) => t + s.evLoss, 0)
  const enough = spots.length >= SPOT_FLOOR

  return {
    handsAnalysed: analysed.length,
    handsTotal,
    spots: spots.length,
    correct,
    accuracy: enough ? (correct / spots.length) * 100 : null,
    evLostFolding,
    evLostGettingIn,
    evLost: evLostFolding + evLostGettingIn,
    evLostPer100: enough ? ((evLostFolding + evLostGettingIn) / spots.length) * 100 : null,
    worst: [...spots].sort((a, b) => b.evLoss - a.evLoss).slice(0, 8),
  }
}

/**
 * Which way he leans, in a sentence, or null when he does not lean.
 *
 * The two EV totals are the useful output of this whole file and they are
 * useless as a pair of raw numbers — "4.2 and 1.1" is not a conclusion. This
 * turns them into the one thing he can act on tonight: fold less, or jam less.
 *
 * Null below the floor, and null when the two sides are close, because inventing
 * a lean out of a two-tenths-of-a-blind difference is how a real finding gets
 * lost among invented ones.
 */
export function pushFoldLean(s: PushFoldSummary): string | null {
  if (s.accuracy == null) return null
  const gap = s.evLostFolding - s.evLostGettingIn
  // A quarter of a big blind across every spot measured. Below that the two
  // errors are the same size and he has no lean worth correcting.
  if (Math.abs(gap) < 0.25) return null
  return gap > 0
    ? `Most of what you give up here is in folds — ${s.evLostFolding.toFixed(1)}bb passing on jams that were profitable, against ${s.evLostGettingIn.toFixed(1)}bb getting in when you should not have. You are too tight in these spots.`
    : `Most of what you give up here is in the chips you put in — ${s.evLostGettingIn.toFixed(1)}bb on jams and calls that were not profitable, against ${s.evLostFolding.toFixed(1)}bb in folds you should have taken. You are too loose in these spots.`
}
