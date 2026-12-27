// When the coach and the app disagree about a decision, and he sided with the coach.
//
// The grading is a model, and a model is wrong about particular hands in ways a
// conversation can see: it read a raise over an all-in as an ordinary bet, and
// called a fold with middle pair a mistake against a player holding two pair.
// The coach agreed, and could only write the disagreement into its diary — so
// the tournament review went on counting a mistake that both of them had just
// agreed was not one.
//
// An override replaces the verdict itself, so every count downstream (the
// review's tallies, trends, the coach's own session readings) follows it with no
// code of its own. What it never does is hide: the decision carries what the app
// said and why the coach changed it, and every surface that shows a verdict
// shows that it was changed.
//
// Applied at read time and never written into the stored analysis. The analysis
// is recomputed from scratch whenever the engine moves, and a verdict he agreed
// to must survive that — so it lives with the coach's memory, beside the lessons.
import type { Verdict } from './solution'

export interface VerdictOverride {
  /** hand id, `wx:…` */
  hand: string
  /** the decision's snapshot step */
  step: number
  /**
   * The decision's label when the change was made, e.g. "rioplays folds". A step
   * is an index into the replay, and a change to how replays are built moves
   * every step — checked on read so a stale override lands nowhere rather than
   * on a different action.
   */
  action: string
  verdict: Verdict
  /** what the app said when he agreed to change it — history, not the comparison */
  was: Verdict
  /** the coach's reason, in a line */
  why: string
  /** YYYY-MM-DD */
  at: string
}

/** Carried on a decision the coach has re-graded. */
export interface CoachVerdict {
  /** what the app's grading says today, which the override replaced */
  appVerdict: Verdict
  why: string
  at: string
}

/**
 * Only verdicts with no solve behind them can be changed.
 *
 * A `solved` or `nash` verdict is arithmetic over a real equilibrium, and the
 * coach does not do arithmetic — if it disagrees with one, the conversation is
 * about what the solve assumed, not a vote on its answer.
 */
export const OVERRIDABLE_SOURCES: ReadonlySet<string> = new Set(['heuristic', 'ev-estimate', 'unsolved'])

type Graded = {
  step: number
  actionLabel: string
  verdict: Verdict
  solution: { source: string }
  coachVerdict?: CoachVerdict | null
  /** graded by a solve he ran (solveVerdict.ts): maths, which a coach's change does not overrule */
  solverVerdict?: unknown
}
type Tallied<D extends Graded> = { decisions: D[]; mistakes: number; debatable: number }

/**
 * One decision with the coach's verdict applied, or the same object when it does
 * not apply. Idempotent: a decision already carrying it comes back unchanged.
 */
export function overrideDecision<D extends Graded>(d: D, o: VerdictOverride): D {
  if (o.step !== d.step || o.action !== d.actionLabel || !OVERRIDABLE_SOURCES.has(d.solution.source) || d.solverVerdict) return d
  // The engine may since have come round to the coach's view; then there is
  // nothing to say, and marking it "changed by the coach" would be untrue.
  if (o.verdict === d.verdict) return d
  return { ...d, verdict: o.verdict, coachVerdict: { appVerdict: d.verdict, why: o.why, at: o.at } }
}

/**
 * The report with the coach's verdicts applied, or the SAME object when none
 * apply — callers key memoised work off report identity, and a fresh copy of
 * every report on every read would restart all of it.
 */
export function applyVerdictOverrides<D extends Graded, R extends Tallied<D>>(
  report: R,
  overrides: readonly VerdictOverride[] | undefined
): R {
  if (!overrides?.length) return report
  let changed = false
  const decisions = report.decisions.map(d => {
    const o = overrides.find(x => x.step === d.step)
    const next = o ? overrideDecision(d, o) : d
    if (next !== d) changed = true
    return next
  })
  if (!changed) return report
  return {
    ...report,
    decisions,
    mistakes: decisions.filter(d => d.verdict === 'mistake').length,
    debatable: decisions.filter(d => d.verdict === 'debatable').length,
  }
}

/** Overrides grouped by hand, which is how every reader looks them up. */
export function overridesByHand(list: readonly VerdictOverride[]): Map<string, VerdictOverride[]> {
  const m = new Map<string, VerdictOverride[]>()
  for (const o of list) {
    const arr = m.get(o.hand)
    if (arr) arr.push(o)
    else m.set(o.hand, [o])
  }
  return m
}

/** Every report in a map, overrides applied; untouched reports keep their identity. */
export function applyAllOverrides<D extends Graded, R extends Tallied<D>>(
  reports: Record<string, R>,
  list: readonly VerdictOverride[]
): Record<string, R> {
  if (!list.length) return reports
  const out: Record<string, R> = { ...reports }
  for (const [hand, os] of overridesByHand(list)) {
    if (out[hand]) out[hand] = applyVerdictOverrides(out[hand], os)
  }
  return out
}
