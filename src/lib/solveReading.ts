// What a finished postflop solve says about his decision, in one shape.
//
// Read by three surfaces that must not disagree: the solve card in the
// replayer, the same card in a coach conversation, and the coach's `read_solve`
// tool (server/coach/tools.mjs, through the engine bundle). The headline figure
// — the EV he gave up against the solver's best action — is summarizeSolve's in
// solveRecord.ts, the same function that fills the library row, so the row and
// the card are one number.
//
// A MIXED action (the solver plays it at least MIXED_FREQ of the time) gave
// up nothing — decided once, in summarizeSolve, so the row and the card agree.
import { cardToInt, comboLabel } from './cards'
import { gridLabels } from './ranges'
import { heroActionIndex, MIXED_FREQ, summarizeSolve } from './solveRecord'
import type { SolveSpot, SolverResult, TreeSizes } from './solverTypes'

export { MIXED_FREQ }

export interface SolveReading {
  /** the node's actions, by label: "Check", "Bet 2.4" */
  actions: string[]
  heroCombo: string
  /** which of `actions` he took; -1 when his action is not in the tree */
  heroIndex: number
  /** his exact hand's strategy and EVs; null when his combo is not in the result */
  hero: { freq: number[]; ev: number[] } | null
  bestIndex: number | null
  bestAction: string | null
  /** his action is one the solver plays at least MIXED_FREQ of the time */
  mixed: boolean
  /** what he gave up against the best action, bb — summarizeSolve's figure (0 when mixed) */
  givenUpBb: number | null
  /** the whole range's frequency per action */
  overall: number[]
  /** exploitability as a share of the starting pot, in % — lower is more exact */
  precisionPct: number
  chipEvOnly: boolean
  approximations: string[]
}

/** Exploitability (bb) as % of the starting pot. */
export function precisionPct(exploitabilityBb: number, startingPot: number): number {
  if (!(startingPot > 0) || !Number.isFinite(exploitabilityBb)) return NaN
  return (Math.max(0, exploitabilityBb) / startingPot) * 100
}

export function readSolveFor(spot: SolveSpot, result: SolverResult): SolveReading {
  const { actions, strategy, ev, overall } = result.node
  const summary = summarizeSolve({ handId: '', step: 0, spot, result }, '')
  const freq = strategy[spot.heroCombo]
  const evs = ev[spot.heroCombo]
  const hero = freq && evs && freq.length === actions.length && evs.length === actions.length ? { freq, ev: evs } : null
  const heroIndex = heroActionIndex(actions, spot.heroAction)
  let bestIndex: number | null = null
  if (hero) {
    bestIndex = 0
    hero.ev.forEach((x, i) => {
      if (x > hero.ev[bestIndex!]) bestIndex = i
    })
  }
  const mixed = !!hero && heroIndex >= 0 && hero.freq[heroIndex] >= MIXED_FREQ
  return {
    actions: actions.map(a => a.label),
    heroCombo: spot.heroCombo,
    heroIndex,
    hero,
    bestIndex,
    bestAction: summary.bestAction,
    mixed,
    givenUpBb: summary.evLossBb,
    overall,
    precisionPct: precisionPct(result.exploitability, spot.input.startingPot),
    chipEvOnly: !!spot.chipEvOnly,
    approximations: result.approximations ?? [],
  }
}

/** One square of the 13×13: the range's strategy over the combos of that hand. */
export interface SolveGridCell {
  label: string
  /** summed range weight of its combos at this node (0..6 / 4 / 12) */
  weight: number
  /** weighted average frequency per action; empty when the range holds none of it */
  mix: number[]
  /**
   * Weighted average EV per action (bb), over the combos the range holds and
   * the solver priced — what a square's hover card quotes. Null when none.
   */
  evMix: number[] | null
  /** how many of its combos the range holds at all at this point */
  inRange: number
  combos: { combo: string; weight: number; freq: number[]; ev: number[] | null }[]
}

/** "AhKd" → "AKo" */
export function comboGridLabel(combo: string): string | null {
  try {
    return comboLabel(cardToInt(combo.slice(0, 2)), cardToInt(combo.slice(2, 4)))
  } catch {
    return null
  }
}

/** The acting player's strategy, as 13 rows of 13 squares (AA top left, suited above the diagonal). */
export function solveGrid(result: SolverResult): SolveGridCell[][] {
  const { strategy, ev, weights, actions } = result.node
  const n = actions.length
  const byLabel = new Map<string, SolveGridCell>()
  const rows = gridLabels().map(row =>
    row.map(label => {
      const cell: SolveGridCell = { label, weight: 0, mix: [], evMix: null, inRange: 0, combos: [] }
      byLabel.set(label, cell)
      return cell
    })
  )
  for (const combo of Object.keys(strategy)) {
    const label = comboGridLabel(combo)
    const cell = label ? byLabel.get(label) : null
    if (!cell) continue
    const w = weights[combo] ?? 0
    cell.combos.push({ combo, weight: w, freq: strategy[combo], ev: ev[combo] ?? null })
  }
  for (const cell of byLabel.values()) {
    const sum = cell.combos.reduce((s, c) => s + c.weight, 0)
    cell.weight = sum
    cell.inRange = cell.combos.filter(c => c.weight > 0).length
    if (sum > 0) {
      cell.mix = Array.from({ length: n }, (_, i) => cell.combos.reduce((s, c) => s + c.weight * (c.freq[i] ?? 0), 0) / sum)
      const priced = cell.combos.filter(c => c.weight > 0 && c.ev && c.ev.length >= n)
      const pw = priced.reduce((s, c) => s + c.weight, 0)
      if (pw > 0) cell.evMix = Array.from({ length: n }, (_, i) => priced.reduce((s, c) => s + c.weight * c.ev![i], 0) / pw)
    }
    cell.combos.sort((a, b) => b.weight - a.weight)
  }
  return rows
}

/** The bet sizes in the tree, one line per player and street: "OOP flop: bet 33%, 75% · raise 3x, a". */
export function sizesText(sizes: TreeSizes): string[] {
  const out: string[] = []
  for (const side of ['oop', 'ip'] as const) {
    for (const st of ['flop', 'turn', 'river'] as const) {
      const s = sizes[side][st]
      out.push(`${side.toUpperCase()} ${st}: bet ${s.bet || 'none'} · raise ${s.raise || 'none'}`)
    }
  }
  if (sizes.donk) out.push(`OOP leads: turn ${sizes.donk.turn || 'none'} · river ${sizes.donk.river || 'none'}`)
  return out
}

const pct = (x: number) => `${Math.round(x * 100)}%`
const bb = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}bb`

/**
 * The solve, read out for the coach. Every figure here comes off the stored
 * solve; the coach quotes it and does no arithmetic of its own.
 */
export function describeSolve(spot: SolveSpot, result: SolverResult): string {
  const r = readSolveFor(spot, result)
  const L: string[] = []
  const who = spot.hero === 'oop' ? 'out of position' : 'in position'
  L.push(`Solver reading for his decision (${who}, holding ${spot.heroCombo}). He chose: ${spot.heroAction.label}.`)
  if (r.hero) {
    L.push(`His exact hand: ${r.actions.map((a, i) => `${a} ${pct(r.hero!.freq[i])} (EV ${bb(r.hero!.ev[i])})`).join(' · ')}.`)
    L.push(`Best action for this hand: ${r.bestAction}.`)
    if (r.heroIndex < 0) L.push('His action is not one of the tree\'s options, so what it gave up cannot be measured.')
    else if (r.mixed)
      L.push(`His action is part of the solver's mix (${pct(r.hero.freq[r.heroIndex])}), so it gave up nothing — mixed, both fine.`)
    else L.push(`He gave up ${r.givenUpBb!.toFixed(2)}bb against the best action.`)
  } else {
    L.push(
      'His exact hand never reaches this point in the solve: it was put in his starting range on purpose, but on an ' +
        'earlier street of this hand the solver plays it differently from how he did, so here it carries no weight and ' +
        'the solve cannot grade this decision for his hand. Do not read that as a mistake HERE, and do not say his hand ' +
        '"is not in his range" as if the app left it out. The useful point: he left the solver\'s line earlier in the ' +
        'hand — offer to solve his earliest decision in it to find where. The whole-range figures below still hold.'
    )
  }
  L.push(`Whole range at this decision: ${r.actions.map((a, i) => `${a} ${pct(r.overall[i] ?? 0)}`).join(' · ')}.`)
  if (spot.startStreet) {
    L.push(
      `The solve STARTS AT THE ${spot.startStreet.toUpperCase()}: ${spot.startNote ?? 'the pot was multiway before it'}. ` +
        'Both starting ranges are the app\'s estimate from each player\'s line, not solved — say so when quoting it.'
    )
  }
  L.push(
    `Assumptions: ranges — OOP ${spot.provenance.oop}; IP ${spot.provenance.ip}. ` +
      `Pot at the ${spot.startStreet ?? 'flop'} ${spot.input.startingPot}bb, effective stack ${spot.input.effectiveStack}bb.`
  )
  L.push(`Bet sizes in the tree: ${sizesText(spot.input.sizes).join('; ')}.`)
  if (r.approximations.length) L.push(`Approximations: ${r.approximations.join('; ')}.`)
  L.push(
    Number.isFinite(r.precisionPct)
      ? `Precision reached: within ${r.precisionPct.toFixed(2)}% of the pot of a perfect solve.`
      : 'Precision reached: unknown.'
  )
  if (r.chipEvOnly) L.push('CHIP EV ONLY — this is a tournament hand and the solve ignores payouts; near a pay jump it can be wrong.')
  return L.join('\n')
}
