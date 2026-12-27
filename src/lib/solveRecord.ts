// A finished solve, as it is stored: checked, compacted and summarised.
//
// Shared by both ends of /api/solves. The browser compacts before it uploads
// (less to send), and the server checks and compacts again before it writes,
// because a request body is whatever arrived — never trusted to be what this
// file would have produced. One implementation, imported by both
// (online/functions/analysis/status.ts and src/lib/solveLibrary.ts), so the two
// cannot disagree about what a stored solve looks like.
//
// Why compact at all: the solver hands back full-precision floats for every
// combo in the acting range, ~1,000 combos × 2–5 actions for strategy and EV.
// Measured in test/solves.test.mjs: about 200KB a solve raw, about 70KB after
// rounding — and the Neon free plan has been suspended before by transfer.
// Three decimals of a frequency is 0.1%; three decimals of a bb is far below
// anything a 2€ buy-in can feel. A combo the range holds at zero weight carries
// no information at this node, so it is dropped — except hero's own, which the
// review always shows.
import type { SolveSpot, SolverResult, SolverNodeAction } from './solverTypes'
import type { Game } from './gameFormat'
// The spot builder's effort rule — a request may not ask for more than it would.
import { MAX_ITERATIONS, TARGET_FLOOR_BB, TARGET_SHARE } from './solveEffort'

/**
 * At or above this frequency his action is part of the solver's mix, and it
 * gave up nothing. At equilibrium mixed actions are worth the same; a gap in
 * EV between them is how far the solve had got, not a mistake. One constant,
 * read by the library row, the card and the coach (solveReading.ts).
 */
export const MIXED_FREQ = 0.1

/** A body bigger than this is refused rather than stored. */
export const MAX_SOLVE_BYTES = 200_000

export type SolveStreet = 'flop' | 'turn' | 'river'

/** What the library lists: enough to show a row, never the result itself. */
export interface SolveSummary {
  key: string
  handId: string
  /** DecisionPoint.step: the snapshot index of his action — what the replayer seeks to */
  step: number
  street: SolveStreet
  game: Game | null
  heroAction: string
  /** the action with the highest EV for hero's combo, or null if hero's combo is not in the result */
  bestAction: string | null
  /** bb hero gave up against the best action — 0 when the solver mixes his action
   *  (heroFreq >= MIXED_FREQ); null when it cannot be measured */
  evLossBb: number | null
  /** how often the solver plays the action he took with his exact hand; null when unknown */
  heroFreq: number | null
  chipEvOnly: boolean
  /** set when the tree started after a multiway flop, from estimated ranges (SolveSpot.startStreet) */
  startStreet?: 'turn' | 'river'
  exploitability: number
  createdAt: string
}

/** What the browser posts. */
export interface SolveUpload {
  handId: string
  step: number
  game?: Game | null
  spot: SolveSpot
  result: SolverResult
}

const round = (x: number, d: number) => {
  const f = 10 ** d
  const r = Math.round(x * f) / f
  return Object.is(r, -0) ? 0 : r
}

/** The result with three decimals everywhere and zero-weight combos dropped (hero's kept). */
export function compactResult(result: SolverResult, heroCombo: string): SolverResult {
  const { node } = result
  const strategy: Record<string, number[]> = {}
  const ev: Record<string, number[]> = {}
  const weights: Record<string, number> = {}
  for (const combo of Object.keys(node.strategy)) {
    const w = round(node.weights[combo] ?? 0, 3)
    if (w === 0 && combo !== heroCombo) continue
    strategy[combo] = node.strategy[combo].map(x => round(x, 3))
    if (node.ev[combo]) ev[combo] = node.ev[combo].map(x => round(x, 3))
    weights[combo] = w
  }
  // Named fields only: whatever else was sent is not stored.
  return {
    node: { player: node.player, actions: node.actions, strategy, ev, weights, overall: node.overall.map(x => round(x, 4)) },
    approximations: result.approximations,
    iterations: result.iterations,
    ms: result.ms,
    exploitability: round(result.exploitability, 4),
    memoryMB: round(result.memoryMB, 1),
  }
}

const AGGRESSIVE = new Set<SolverNodeAction['kind']>(['bet', 'raise', 'allin'])

/**
 * Which of the node's actions hero took: same kind, and the nearest size for a
 * bet. solveSpot.ts labels a bet that covers the shorter stack 'allin' (the
 * room does not, when hero is the bigger stack), which matches the tree's own
 * all-in. Should the tree still name it differently — the solver folding a
 * near-stack bet into all-in, or the reverse — any aggressive action is the
 * fallback, nearest size first, rather than no match at all.
 */
export function heroActionIndex(actions: SolverNodeAction[], hero: SolverNodeAction): number {
  const nearest = (fits: (a: SolverNodeAction) => boolean) => {
    let best = -1
    let gap = Infinity
    actions.forEach((a, i) => {
      if (!fits(a)) return
      const d = a.to == null || hero.to == null ? 0 : Math.abs(a.to - hero.to)
      if (d < gap) {
        gap = d
        best = i
      }
    })
    return best
  }
  const same = nearest(a => a.kind === hero.kind)
  if (same >= 0 || !AGGRESSIVE.has(hero.kind)) return same
  return nearest(a => AGGRESSIVE.has(a.kind))
}

/** The decision's street: the tree's first street, plus a street per card dealt in the line. */
export const streetOf = (spot: SolveSpot): SolveStreet => {
  const start = spot.input.river ? 2 : spot.input.turn ? 1 : 0
  const n = start + spot.input.line.filter(s => s.kind === 'deal').length
  return n >= 2 ? 'river' : n === 1 ? 'turn' : 'flop'
}

/** The listing row for one solve. */
export function summarizeSolve(up: SolveUpload, createdAt: string): SolveSummary {
  const { spot, result } = up
  const { actions, ev } = result.node
  const heroEv = ev[spot.heroCombo]
  let bestAction: string | null = null
  let evLossBb: number | null = null
  let heroFreq: number | null = null
  if (heroEv && heroEv.length === actions.length) {
    let b = 0
    heroEv.forEach((x, i) => {
      if (x > heroEv[b]) b = i
    })
    bestAction = actions[b].label
    const h = heroActionIndex(actions, spot.heroAction)
    if (h >= 0) {
      const freq = result.node.strategy[spot.heroCombo]?.[h]
      heroFreq = typeof freq === 'number' ? round(freq, 3) : null
      evLossBb = heroFreq != null && heroFreq >= MIXED_FREQ ? 0 : round(Math.max(0, heroEv[b] - heroEv[h]), 3)
    }
  }
  return {
    key: spot.key,
    handId: up.handId,
    step: up.step,
    street: streetOf(spot),
    game: up.game ?? null,
    heroAction: spot.heroAction.label,
    bestAction,
    evLossBb,
    heroFreq,
    chipEvOnly: !!spot.chipEvOnly,
    // From the input the solver actually got, never the label riding beside it.
    ...(spot.input.river ? { startStreet: 'river' as const } : spot.input.turn ? { startStreet: 'turn' as const } : {}),
    exploitability: result.exploitability,
    createdAt,
  }
}

const GAMES = new Set(['mtt', 'expresso', 'cash'])
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numArrays = (m: unknown, n: number) =>
  isObj(m) && Object.values(m).every(a => Array.isArray(a) && a.length === n && a.every(isNum))

/**
 * A posted body, checked and compacted — or the reason it is refused.
 * `bytes` is the size of the body as received (or as stringified, when the
 * platform already parsed it).
 */
export function checkSolveUpload(
  body: unknown,
  bytes: number
): { ok: true; upload: SolveUpload } | { ok: false; error: string } {
  if (bytes > MAX_SOLVE_BYTES) return { ok: false, error: `solve too large: ${bytes} bytes (limit ${MAX_SOLVE_BYTES})` }
  if (!isObj(body)) return { ok: false, error: 'expected a JSON object' }
  const { handId, step, game, spot, result } = body
  if (typeof handId !== 'string' || !handId || handId.length > 80) return { ok: false, error: 'handId is required' }
  if (!Number.isInteger(step) || step < 0) return { ok: false, error: 'step must be a non-negative integer' }
  if (game != null && !GAMES.has(game)) return { ok: false, error: 'unknown game' }
  if (!isObj(spot) || typeof spot.key !== 'string' || !spot.key || spot.key.length > 200)
    return { ok: false, error: 'spot.key is required' }
  if (!isObj(spot.input) || !Array.isArray(spot.input.line)) return { ok: false, error: 'spot.input is malformed' }
  if (typeof spot.heroCombo !== 'string' || !isObj(spot.heroAction) || typeof spot.heroAction.label !== 'string')
    return { ok: false, error: 'spot hero fields are malformed' }
  if (!isObj(result) || !isObj(result.node)) return { ok: false, error: 'result.node is required' }
  const node = result.node
  if (!Array.isArray(node.actions) || !node.actions.length || !node.actions.every((a: any) => isObj(a) && typeof a.label === 'string'))
    return { ok: false, error: 'result.node.actions is malformed' }
  const n = node.actions.length
  if (!numArrays(node.strategy, n) || !numArrays(node.ev, n)) return { ok: false, error: 'result strategy/ev do not match the actions' }
  if (!isObj(node.weights) || !Object.values(node.weights).every(isNum)) return { ok: false, error: 'result.node.weights is malformed' }
  if (!Array.isArray(node.overall) || node.overall.length !== n || !node.overall.every(isNum))
    return { ok: false, error: 'result.node.overall is malformed' }
  if (!isNum(result.exploitability)) return { ok: false, error: 'result.exploitability is required' }
  if (result.ms != null && !(isNum(result.ms) && result.ms >= 0 && result.ms <= 3_600_000)) return { ok: false, error: 'result.ms is malformed' }
  const sol = result as SolverResult
  return {
    ok: true,
    upload: {
      handId,
      step,
      game: game ?? null,
      spot: spot as SolveSpot,
      result: compactResult({ ...sol, approximations: Array.isArray(sol.approximations) ? sol.approximations : [] }, spot.heroCombo),
    },
  }
}

/** What the browser posts to run a solve on the server (/api/solves?run=1): an upload without a result yet. */
export type SolveRequest = Omit<SolveUpload, 'result'>

/** A request body bigger than this is refused: a spot is ranges and a line, a few KB. */
export const MAX_SOLVE_REQUEST_BYTES = 100_000

/** A posted solve request, checked — or the reason it is refused. Same rules as an upload's spot. */
export function checkSolveRequest(
  body: unknown,
  bytes: number
): { ok: true; request: SolveRequest } | { ok: false; error: string } {
  if (bytes > MAX_SOLVE_REQUEST_BYTES) return { ok: false, error: `spot too large: ${bytes} bytes (limit ${MAX_SOLVE_REQUEST_BYTES})` }
  if (!isObj(body)) return { ok: false, error: 'expected a JSON object' }
  const { handId, step, game, spot } = body
  if (typeof handId !== 'string' || !handId || handId.length > 80) return { ok: false, error: 'handId is required' }
  if (!Number.isInteger(step) || step < 0) return { ok: false, error: 'step must be a non-negative integer' }
  if (game != null && !GAMES.has(game)) return { ok: false, error: 'unknown game' }
  if (!isObj(spot) || typeof spot.key !== 'string' || !spot.key || spot.key.length > 200)
    return { ok: false, error: 'spot.key is required' }
  const input = spot.input
  if (!isObj(input) || !Array.isArray(input.line) || typeof input.oopRange !== 'string' || typeof input.ipRange !== 'string' ||
      !Array.isArray(input.flop) || input.flop.length !== 3 || !isNum(input.startingPot) || !isNum(input.effectiveStack) || !isObj(input.sizes) ||
      (input.turn != null && typeof input.turn !== 'string') || (input.river != null && (typeof input.river !== 'string' || input.turn == null)))
    return { ok: false, error: 'spot.input is malformed' }
  if (typeof spot.heroCombo !== 'string' || !isObj(spot.heroAction) || typeof spot.heroAction.label !== 'string')
    return { ok: false, error: 'spot hero fields are malformed' }
  // Every start is paid compute on the solver service, and the body is
  // whatever arrived: bound what decides the cost (tree width, depth, effort).
  if (!(input.startingPot > 0 && input.startingPot <= 2000 && input.effectiveStack > 0 && input.effectiveStack <= 2000))
    return { ok: false, error: 'spot pot or stack is out of range' }
  if (input.line.length > MAX_LINE_STEPS) return { ok: false, error: `spot line is longer than ${MAX_LINE_STEPS} steps` }
  const sizesError = checkSizes(input.sizes)
  if (sizesError) return { ok: false, error: sizesError }
  // Effort: never more iterations, nor a finer target, than the spot builder's rule.
  const floor = Math.max(TARGET_SHARE, TARGET_FLOOR_BB / input.startingPot)
  const given = input.targetExploitability
  const clamped = {
    ...input,
    targetExploitability: isNum(given) ? Math.max(given, floor) : floor,
    maxIterations: isNum(input.maxIterations) ? Math.max(1, Math.min(Math.floor(input.maxIterations), MAX_ITERATIONS)) : MAX_ITERATIONS,
  }
  return { ok: true, request: { handId, step, game: game ?? null, spot: { ...(spot as SolveSpot), input: clamped as unknown as SolveSpot['input'] } } }
}

/** A real line is a dozen steps; 40 is room for a capped-out four-bet pot on every street. */
export const MAX_LINE_STEPS = 40
/** Sizes per option string: the spot builder writes 2–3 plus his actual size. */
export const MAX_SIZES_PER_STREET = 4

function checkSizes(sizes: unknown): string | null {
  const bad = (what: string) => `spot sizes are malformed: ${what}`
  const str = (v: unknown, what: string) => {
    if (typeof v !== 'string' || v.length > 60) return bad(what)
    if (v.split(',').filter(x => x.trim()).length > MAX_SIZES_PER_STREET) return `spot sizes: more than ${MAX_SIZES_PER_STREET} sizes for ${what}`
    return null
  }
  if (!isObj(sizes)) return bad('sizes')
  for (const p of ['oop', 'ip'] as const) {
    if (!isObj(sizes[p])) return bad(p)
    for (const st of ['flop', 'turn', 'river'] as const) {
      const s = sizes[p][st]
      if (!isObj(s)) return bad(`${p} ${st}`)
      const e = str(s.bet, `${p} ${st} bet`) ?? str(s.raise, `${p} ${st} raise`)
      if (e) return e
    }
  }
  if (sizes.donk != null) {
    if (!isObj(sizes.donk)) return bad('donk')
    const e = str(sizes.donk.turn, 'turn donk') ?? str(sizes.donk.river, 'river donk')
    if (e) return e
  }
  return null
}
