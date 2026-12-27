// One shape for "what should have happened here", whoever computed it.
//
// The panel used to contradict itself because two engines — a chart lookup and
// a pot-odds calculation — wrote to the UI independently with no shared
// contract. Everything that grades a decision now produces a Solution, and the
// UI reads only this. A guess and a solve are distinguishable by `source`, so a
// guess can never be rendered as though it were solved.
import type { Advice } from './gto'

export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'shove'

export type SolutionSource =
  /** CFR postflop solve — real strategy, real EV */
  | 'solved'
  /** exact push/fold equilibrium — real strategy, real EV */
  | 'nash'
  /**
   * Real EV arithmetic over *assumed* fold frequencies (see foldEquity.ts).
   *
   * Its own tier on purpose. It produces a number, so it grades and sorts like a
   * solve — but that number inherits every assumption in the fold model, and
   * presenting it with the authority of the push/fold equilibrium would be a
   * lie of exactly the kind this type exists to prevent. Between `nash` and
   * `heuristic`, and never silently folded into either.
   */
  | 'ev-estimate'
  /** charts + rules of thumb. Guidance, not a solution. No EV. */
  | 'heuristic'
  /** we know we can't answer this one (e.g. multiway postflop) */
  | 'unsolved'

/**
 * The sources whose EV is maths rather than arithmetic over assumed frequencies.
 * Anything that adds up "bb given up" counts only these — an ev-estimate loss
 * summed beside a solved one is a guess wearing a solve's units.
 */
export const SOLVED_SOURCES: ReadonlySet<SolutionSource> = new Set<SolutionSource>(['solved', 'nash'])

export interface SolutionAction {
  action: ActionKind
  /** share of the time the solution takes this line, 0..1 */
  frequency: number
  /**
   * bb won relative to this spot's baseline action, which always carries ev 0.
   *
   * The baseline is whichever line risks nothing further: folding when there is
   * a bet to face, checking when there is not. Both are "what hero gets for
   * declining to put more in", which is what makes the numbers comparable — but
   * they are different actions, and a reader who assumes folding is always the
   * zero will misread every postflop estimate by the value of a check.
   */
  ev: number | null
}

export interface Solution {
  actions: SolutionAction[]
  source: SolutionSource
  /** shown in the UI so the reader knows how much to trust it */
  note?: string
}

export type Verdict = 'good' | 'debatable' | 'mistake'

export interface Grade {
  verdict: Verdict
  /** bb given up versus the best available action, when the source knows EV */
  evLoss: number | null
  /** false when this is guidance rather than a solution — UI should say so */
  graded: boolean
}

/**
 * EV-loss thresholds in big blinds. Below a tenth of a blind is noise in any
 * solve we'd run; past three quarters of a blind you are lighting money on
 * fire. Between the two is the genuinely close band.
 */
export const EV_LOSS_DEBATABLE = 0.1
export const EV_LOSS_MISTAKE = 0.75

/**
 * How much EV a source must be able to show before a decision stops being good.
 *
 * One number per source, and the single place either half of the question is
 * answered — the size of edge worth mentioning to the user, and the size of edge
 * worth marking their verdict down for. Those two must be the same number. Set
 * them separately and a spot half a blind under the display threshold prints no
 * explanation while still docking the verdict, which is the "downgraded grade
 * with nothing on screen to justify it" defect wearing a different hat.
 *
 * `ev-estimate` sits at a full blind because its EV rests on assumed fold
 * frequencies: below that the model cannot tell a real edge from its own
 * modelling error, and the user asked to hear only about the substantial spots.
 * Everything else keeps the tenth of a blind that a genuine solve earns.
 */
const DEBATABLE_BAND: Partial<Record<SolutionSource, number>> = {
  'ev-estimate': 1.0,
}

/** The good/debatable boundary for this source, in bb. */
export function debatableBandFor(source: SolutionSource): number {
  return DEBATABLE_BAND[source] ?? EV_LOSS_DEBATABLE
}

export function hasEV(sol: Solution): boolean {
  return sol.actions.some(a => a.ev != null)
}

/** Best action by EV, or null when this source doesn't produce EV. */
export function bestAction(sol: Solution): SolutionAction | null {
  let best: SolutionAction | null = null
  for (const a of sol.actions) {
    if (a.ev == null) continue
    if (!best || a.ev > best.ev!) best = a
  }
  return best
}

/**
 * Grade what the player actually did. With EV we measure the loss directly;
 * without it we fall back to whether the solution ever takes that line, and
 * flag the result as ungraded so the UI can present it as an opinion.
 */
/**
 * The worst a source is allowed to call a decision.
 *
 * `ev-estimate` produces a real EV number over *assumed* fold frequencies. That
 * is enough to say "there was probably more value in betting here"; it is not
 * enough to tell someone they were wrong. Across six tournaments the unclamped
 * version produced 50 new `mistake` verdicts, only 9 of which survived scrutiny
 * — and the one thing this tool has to be is trustworthy when it says `mistake`.
 *
 * The cap costs nothing the change was actually for: every "you missed value
 * here" nudge still lands, and every upgrade out of `debatable` still lands.
 * Lift it when the flip rate under parameter perturbation has been measured
 * rather than assumed.
 */
const VERDICT_CEILING: Partial<Record<SolutionSource, Verdict>> = {
  'ev-estimate': 'debatable',
}

/**
 * Sources whose `frequency` marks a preferred line rather than a mixed strategy.
 *
 * For a real equilibrium, "the solution never takes your action" is evidence.
 * For an estimate that priced some sizes and declined to price others, it is
 * nothing of the kind — and treating it as evidence produced the worst kind of
 * verdict: hero shoved a size past the calibrated domain, the model refused to
 * price it, no rung matched, and the fall-through graded him down on the chart's
 * tone with a null EV loss and a headline that said something else entirely.
 * Declining to have an opinion and then marking someone down for it is not a
 * position this tool is allowed to take.
 */
const PREFERENCE_ONLY: Partial<Record<SolutionSource, true>> = {
  'ev-estimate': true,
}

const RANK: Record<Verdict, number> = { good: 0, debatable: 1, mistake: 2 }

/**
 * Hold a verdict to what its source is allowed to claim.
 *
 * Exported because `gradeAction` applying it internally is not enough. Every
 * caller discards `grade.verdict` when `graded` is false and falls back to
 * `judgeDecision`, which knows nothing about sources and would hand back
 * `mistake` — so the ceiling has to be reapplied on that path too. It does not
 * leak today only because the fold-equity branch never emits the one tone that
 * reaches it, which is a guarantee resting on a coincidence rather than on
 * anything structural. This makes it structural.
 */
export function capVerdict(verdict: Verdict, source: SolutionSource): Verdict {
  const ceiling = VERDICT_CEILING[source]
  return ceiling && RANK[verdict] > RANK[ceiling] ? ceiling : verdict
}

const capped = capVerdict

export function gradeAction(sol: Solution, taken: ActionKind): Grade {
  const best = bestAction(sol)
  const mine = sol.actions.find(a => a.action === taken)

  if (best && mine?.ev != null) {
    const evLoss = Math.max(0, best.ev! - mine.ev)
    const good = debatableBandFor(sol.source)
    // A source whose good/debatable boundary sits above the mistake threshold
    // would otherwise skip `debatable` entirely and jump straight to `mistake`.
    const bad = Math.max(EV_LOSS_MISTAKE, good)
    const raw: Verdict = evLoss < good ? 'good' : evLoss < bad ? 'debatable' : 'mistake'
    return { verdict: capped(raw, sol.source), evLoss, graded: true }
  }

  // An estimate that never priced hero's line makes no claim about it. `graded`
  // is true so the caller does not fall through to grading on the chart's tone,
  // which is a different model answering a question this one declined.
  if (PREFERENCE_ONLY[sol.source] && !mine) {
    return { verdict: 'good', evLoss: null, graded: true }
  }

  // no EV: the most we can honestly say is whether this line is in the plan
  const freq = mine?.frequency ?? 0
  const verdict: Verdict = freq >= 0.5 ? 'good' : freq > 0 ? 'debatable' : 'mistake'
  return { verdict: capped(verdict, sol.source), evLoss: null, graded: false }
}

/** What the hero's recorded action maps to in Solution terms. */
export function actionKindOf(actionType: string, allIn: boolean): ActionKind {
  if (allIn && (actionType === 'raise' || actionType === 'bet')) return 'shove'
  switch (actionType) {
    case 'fold':
    case 'check':
    case 'call':
    case 'bet':
    case 'raise':
      return actionType
    default:
      return 'call'
  }
}

/** The action a chart's tone is recommending. */
const TONE_ACTION: Record<Advice['tone'], ActionKind | null> = {
  push: 'shove',
  raise: 'raise',
  call: 'call',
  check: 'check',
  fold: 'fold',
  mixed: null,
}

/**
 * Wrap the existing chart advice as a Solution so everything flows through one
 * type. Deliberately carries no EV — the charts don't know any, and inventing
 * one here is exactly the kind of false precision this layer exists to prevent.
 */
export function solutionFromAdvice(advice: Advice): Solution {
  const want = TONE_ACTION[advice.tone]
  return {
    source: 'heuristic',
    note: 'Chart guidance, not a solve — no EV behind it.',
    actions: want ? [{ action: want, frequency: 1, ev: null }] : [],
  }
}

/** Verb for the recommendation line. */
const ACTION_VERB: Record<ActionKind, string> = {
  shove: 'Shove',
  fold: 'Fold',
  call: 'Call',
  check: 'Check',
  bet: 'Bet',
  raise: 'Raise',
}

const ACTION_GERUND: Record<ActionKind, string> = {
  shove: 'shoving',
  fold: 'folding',
  call: 'calling',
  check: 'checking',
  bet: 'betting',
  raise: 'raising',
}

/** Back the other way: the tone that matches what a solve concluded. */
const ACTION_TONE: Record<ActionKind, Advice['tone']> = {
  shove: 'push',
  fold: 'fold',
  call: 'call',
  check: 'check',
  bet: 'raise',
  raise: 'raise',
}

const bbStr = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}bb`

/**
 * A frequency worth mentioning. The solver leaves a fraction of a percent on the
 * losing action rather than driving it to zero, so "99% of the time" is an
 * artefact of the equilibrium, not a mixed strategy anyone should play.
 */
const isMixed = (freq: number) => freq >= 0.05 && freq <= 0.95

/**
 * Restate the recommendation in the solve's own terms.
 *
 * A verdict from a solve used to be shown beside the chart's sentence, because
 * the two are computed independently and only the verdict was replaced. That put
 * "A7s: fold (or rare 3-bet bluff)" next to a green GOOD badge on a call the
 * equilibrium makes 99.8% of the time for +0.77bb. The badge was right and the
 * sentence was right about a different question, and the reader has no way to
 * know that — so the app looked like it was contradicting itself precisely on
 * the decisions it understands best.
 *
 * The chart's reasoning survives as supporting detail. It is still worth reading
 * ("A7s is not a profitable open from here") — it just cannot be the headline
 * when something authoritative disagrees with it.
 *
 * Returns the chart advice untouched when the source carries no EV, so a
 * heuristic solution keeps exactly the wording it has today.
 *
 * Only ever called with a nash solution. The fold-equity estimate writes its own
 * wording in postflopAdvice, where it has the candidate ladder to talk about;
 * branches here for `ev-estimate` were dead code pretending to be coverage.
 */
export function adviceFromSolution(sol: Solution, chart: Advice): Advice {
  const best = bestAction(sol)
  if (!best || best.ev == null) return chart

  const alt = sol.actions.find(a => a.action !== best.action && a.ev != null)
  const gap = alt?.ev != null ? best.ev - alt.ev : null
  const mix = isMixed(best.frequency) ? `, ${Math.round(best.frequency * 100)}% of the time` : ''

  // EV here is measured relative to folding, so a solved fold is worth exactly
  // zero by construction and "Fold — worth +0.00bb" tells the reader nothing.
  // What a fold is worth is what the alternative would have cost.
  const headline =
    best.action === 'fold' && alt && gap != null
      ? `Fold — ${ACTION_GERUND[alt.action]} costs ${gap.toFixed(2)}bb${mix}`
      : `${ACTION_VERB[best.action]} — worth ${bbStr(best.ev)}${mix}`

  const detail: string[] = []
  if (alt && gap != null) {
    detail.push(
      best.action === 'fold'
        ? `Solved: ${ACTION_GERUND[alt.action]} is worth ${bbStr(alt.ev!)} here, and folding is the ` +
          `break-even line — so folding wins by ${gap.toFixed(2)}bb.`
        : `Solved: ${ACTION_GERUND[best.action]} is worth ${bbStr(best.ev)} against ` +
          `${ACTION_GERUND[alt.action]}'s ${bbStr(alt.ev!)} — a ${gap.toFixed(2)}bb edge.`
    )
  } else {
    detail.push(`Solved: ${ACTION_GERUND[best.action]} is worth ${bbStr(best.ev)}.`)
  }

  // The chart's own sentence is kept rather than dropped — it is still the best
  // short explanation of *why*, and on the decisions where the two disagree the
  // reader deserves to see both rather than wonder which one the app believes.
  // Three cases, not two. A `mixed` tone maps to no action at all, and calling
  // that agreement is how "Chart agrees" ended up printed under a solved call
  // whose chart sentence read "fold (or rare 3-bet bluff)".
  const chartWants = TONE_ACTION[chart.tone]
  detail.push(
    !chartWants
      ? `Chart guidance: "${chart.headline}"`
      : chartWants === best.action
        ? `Chart agrees: "${chart.headline}"`
        : `The chart says "${chart.headline}" — it knows neither the stacks nor the shoving ` +
          `range, so where it disagrees with a solve, the solve is the answer.`
  )
  detail.push(...chart.detail)

  return { headline, detail, tone: ACTION_TONE[best.action] }
}
