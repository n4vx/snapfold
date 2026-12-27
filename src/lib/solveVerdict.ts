// A decision he solved is graded by the solve.
//
// The app grades a postflop decision with a chart opinion or an EV estimate
// over assumed fold frequencies. Once he has run the solver on it, there is a
// real equilibrium for that exact spot, and the grade follows it: on 21 Dec 2026
// the app called a turn check "debatable" (an estimate said betting was worth
// 2.46bb more) while the solve checked 100% with the whole range.
//
// The scale is the one every solved spot in the app uses (solution.ts):
//   good       the solver plays his action at least MIXED_FREQ of the time,
//              or it gives up less than EV_LOSS_DEBATABLE against the best one;
//   debatable  it gives up less than EV_LOSS_MISTAKE;
//   mistake    more than that.
// "Gives up" is against the solver's best action, never an absolute EV: in a
// solve every action's EV is the hand's whole value from there (+47bb for both
// a bet and a check), so "is it +EV" would call nearly everything good.
//
// Like the coach's changed verdicts (verdictOverride.ts), applied at read time
// and never written into the stored analysis, so every count downstream follows
// it and a regrade cannot undo it. And never hidden: the decision carries what
// the app said, so every surface can show both.
import type { Verdict } from './solution'
import { EV_LOSS_DEBATABLE, EV_LOSS_MISTAKE } from './solution'
import { MIXED_FREQ } from './solveRecord'

/** The parts of a saved solve's summary (solveRecord.ts SolveSummary) a grade needs. */
export interface SolvedSpotRef {
  handId: string
  step: number
  street: 'flop' | 'turn' | 'river'
  evLossBb: number | null
  heroFreq: number | null
  bestAction: string | null
  heroAction: string
  createdAt: string
  /** null when the solve could not measure his exact hand (it never reaches the spot) */
  /** set when the tree started at a later street from the app's ESTIMATED ranges */
  startStreet?: 'turn' | 'river'
}

/** Carried on a decision graded by a solve. */
export interface SolverVerdict {
  /** what the app's own grading said, which the solve replaced */
  appVerdict: Verdict
  evLossBb: number | null
  heroFreq: number | null
  bestAction: string | null
  /** YYYY-MM-DD the solve was run */
  at: string
  /**
   * The solve started at this street from the app's estimated ranges (the
   * flop was multiway) — still the grade, but every surface says so.
   */
  estimatedFrom?: 'turn' | 'river'
}

/** The grade a solve gives his action, or null when the solve cannot measure it. */
export function verdictFromSolve(s: Pick<SolvedSpotRef, 'evLossBb' | 'heroFreq'>): Verdict | null {
  if (s.heroFreq != null && s.heroFreq >= MIXED_FREQ) return 'good'
  if (s.evLossBb == null || !Number.isFinite(s.evLossBb)) return null
  if (s.evLossBb < EV_LOSS_DEBATABLE) return 'good'
  if (s.evLossBb < EV_LOSS_MISTAKE) return 'debatable'
  return 'mistake'
}

const BOARD_LEN = { flop: 3, turn: 4, river: 5 } as const

/**
 * Whether the solve's action ("Check", "Bet 2.4", "Raise to 9", "All-in 30")
 * is the decision's. Coarse on purpose — sizes are written differently on the
 * two sides — but enough that a step which moved onto his other action on the
 * same street (a check, then a call of the bet behind it) grades nothing.
 */
function sameAction(label: string, actionType: string | undefined, allIn: boolean | undefined): boolean {
  if (!actionType) return true
  const w = label.trim().split(/\s+/)[0].toLowerCase()
  const solved = w === 'all-in' ? 'aggressive' : w === 'bet' || w === 'raise' ? 'aggressive' : w
  const took = actionType === 'bet' || actionType === 'raise' ? 'aggressive' : actionType
  // An all-in call is labelled "All-in" by the solve when it is his whole stack.
  if (solved === 'aggressive' && took === 'call' && allIn) return true
  return solved === took
}

/**
 * On a decision he solved where the solve could not grade his exact hand: it
 * never reaches this spot in the solver's strategy. Kept on the decision so no
 * reader (the coach first) can say "no solve was run".
 */
export interface SolveNote {
  at: string
  estimatedFrom?: 'turn' | 'river'
}

type Graded = {
  step: number
  solveNote?: SolveNote | null
  evLoss?: number | null
  actionType?: string
  allIn?: boolean
  boardLen: number
  verdict: Verdict
  solution: { source: string }
  coachVerdict?: { appVerdict: Verdict } | null
  solverVerdict?: SolverVerdict | null
}
type Tallied<D extends Graded> = { decisions: D[]; mistakes: number; debatable: number }

/**
 * One decision graded by its solve, or the same object when none applies.
 *
 * Matched on the step AND the street: a step is an index into the replay, and
 * a solve whose step now lands on another street (the replay was rebuilt)
 * grades nothing rather than the wrong action. A solved or nash decision is
 * already graded by maths and keeps its grade. Several solves of one spot
 * (the range model changed between them): the newest wins.
 */
export function solveDecision<D extends Graded>(d: D, solves: readonly SolvedSpotRef[] | undefined): D {
  if (!solves?.length || d.solverVerdict) return d
  if (d.solution.source === 'solved' || d.solution.source === 'nash') return d
  let s: SolvedSpotRef | null = null
  for (const x of solves) {
    if (x.step !== d.step || BOARD_LEN[x.street] !== d.boardLen || !sameAction(x.heroAction, d.actionType, d.allIn)) continue
    if (!s || x.createdAt > s.createdAt) s = x
  }
  if (!s) return d
  const verdict = verdictFromSolve(s)
  if (!verdict) {
    if (d.solveNote) return d
    return { ...d, solveNote: { at: String(s.createdAt).slice(0, 10), ...(s.startStreet ? { estimatedFrom: s.startStreet } : {}) } }
  }
  // The app's own grade, even when the coach had changed it: the solve
  // supersedes both, and the coach's change is no longer what decides it.
  const appVerdict = d.coachVerdict?.appVerdict ?? d.verdict
  return {
    ...d,
    verdict,
    // What it gave up, by the solve — every list that ranks by cost (a
    // session's costly decisions) must agree with the grade.
    evLoss: s.evLossBb ?? (verdict === 'good' ? 0 : null),
    coachVerdict: null,
    solverVerdict: {
      appVerdict,
      evLossBb: s.evLossBb,
      heroFreq: s.heroFreq,
      bestAction: s.bestAction,
      at: String(s.createdAt).slice(0, 10),
      ...(s.startStreet ? { estimatedFrom: s.startStreet } : {}),
    },
  }
}

/** The report with its solves applied, or the SAME object when none apply (callers memoise on identity). */
export function applySolveVerdicts<D extends Graded, R extends Tallied<D>>(report: R, solves: readonly SolvedSpotRef[] | undefined): R {
  if (!solves?.length) return report
  let changed = false
  const decisions = report.decisions.map(d => {
    const next = solveDecision(d, solves)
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

/** Solves grouped by hand, which is how every reader looks them up. */
export function solvesByHand<S extends { handId: string }>(list: readonly S[]): Map<string, S[]> {
  const m = new Map<string, S[]>()
  for (const s of list) {
    const arr = m.get(s.handId)
    if (arr) arr.push(s)
    else m.set(s.handId, [s])
  }
  return m
}

/** Every report in a map, solves applied; untouched reports keep their identity. */
export function applyAllSolveVerdicts<D extends Graded, R extends Tallied<D>>(
  reports: Record<string, R>,
  list: readonly SolvedSpotRef[]
): Record<string, R> {
  if (!list.length) return reports
  const out: Record<string, R> = { ...reports }
  for (const [hand, ss] of solvesByHand(list)) {
    if (out[hand]) out[hand] = applySolveVerdicts(out[hand], ss)
  }
  return out
}
