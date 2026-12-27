// The contract between the two halves of the on-demand postflop solver.
//
//   solveSpot.ts      a hand + a decision  ->  SolverInput   (or a refusal)
//   postflopSolver.ts SolverInput          ->  SolverResult  (runs in a Worker,
//                                              WASM build of b-inary's
//                                              postflop-solver, in the browser)
//
// Neither side knows about the other's internals; both are written against this
// file. Every amount is in big blinds (floats); the solver wrapper scales to the
// integers the engine wants. Cards are two-char strings: rank in
// "23456789TJQKA", suit in "cdhs" — "Kh", "Td".
//
// The tree starts at the FLOP whenever two players saw it, whatever street the
// decision is on. A turn or river decision is reached by replaying `line`
// through the solved tree, which is what gives both ranges the narrowing the
// actual action earned — solving a river spot from guessed river ranges would
// be a solve of a different hand.
//
// The one exception: a pot that was multiway on the flop (nothing can solve
// that street) and heads-up when the turn or river is dealt. Then the tree
// starts at THAT street — `turn` (and `river`) set, pot, stack and line all
// measured from there — and both ranges are the app's estimate from each
// player's line (rangeLine.ts), not a solve. SolveSpot.startStreet/startNote
// carry that to the reader. Absent `turn` = a flop start, exactly as before.
//
// Chip EV only. Tournament payouts are not modelled; the UI says so on every
// tournament solve (`chipEvOnly`).

/** One player's options on one street, in postflop-solver's size syntax:
 *  "33%, 75%" (of pot), "2.5x" (of the previous bet, raises only), "a" (all-in),
 *  "e" (geometric). Comma-separated; may be empty ("") for "no bets". */
export interface StreetSizes {
  bet: string
  raise: string
}

export interface TreeSizes {
  oop: { flop: StreetSizes; turn: StreetSizes; river: StreetSizes }
  ip: { flop: StreetSizes; turn: StreetSizes; river: StreetSizes }
  /** OOP leading into the previous street's aggressor; "" disables. Absent =
   *  NO donk bets at all (not the engine's "lead with your normal sizes"). */
  donk?: { turn: string; river: string }
}

export type LineStep =
  | { kind: 'action'; player: 'oop' | 'ip'; action: 'check' | 'call' | 'fold' }
  /** `to` = the player's TOTAL committed on this street after the action, in bb */
  | { kind: 'action'; player: 'oop' | 'ip'; action: 'bet' | 'raise' | 'allin'; to: number }
  | { kind: 'deal'; card: string }

export interface SolverInput {
  /** Pio-style weighted ranges: "AA,KK,AKs,AQo:0.5,T9s:0.25". Weights 0..1. */
  oopRange: string
  ipRange: string
  /** exactly three cards */
  flop: [string, string, string]
  /** set when the tree starts at the turn: the turn card, already dealt */
  turn?: string
  /** set (with `turn`) when the tree starts at the river: the river card */
  river?: string
  /** pot at the start of the tree's first street, bb (antes and blinds included) */
  startingPot: number
  /** smallest stack behind among the two players at the start of the tree's first street, bb */
  effectiveStack: number
  sizes: TreeSizes
  /** collapse a bet to all-in when it would leave less than this share of the
   *  pot behind (postflop-solver's add_allin_threshold); default 1.5 */
  allInThreshold?: number
  /** from the tree's first street to the decision, in order (deal steps only
   *  for LATER streets); ends just BEFORE hero acts */
  line: LineStep[]
  /** stop when exploitability falls below this share of the starting pot; default 0.005 */
  targetExploitability?: number
  maxIterations?: number
}

export interface SolverNodeAction {
  /** 'bet' | 'raise' | 'allin' carry `to`, the street total in bb */
  kind: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
  to?: number
  /** short human label: "Check", "Bet 2.4", "Raise to 7", "All-in 18.5" */
  label: string
}

export interface SolverResult {
  /** the node reached by replaying `line` — the decision being reviewed */
  node: {
    player: 'oop' | 'ip'
    actions: SolverNodeAction[]
    /** combo ("AhKd", higher rank first, suit order c<d<h<s on ties) -> frequency per action, sums to 1 */
    strategy: Record<string, number[]>
    /** combo -> EV per action, bb, measured from the start of the decision (chips already in the pot count as won) */
    ev: Record<string, number[]>
    /** combo -> weight of that combo in the acting player's range AT this node, 0..1 */
    weights: Record<string, number>
    /** whole-range frequency per action, weighted by `weights` */
    overall: number[]
  }
  /** where an actual bet in `line` had no exact match in the tree and the
   *  nearest size was used — shown to the reader, never hidden */
  approximations: string[]
  exploitability: number
  iterations: number
  ms: number
  memoryMB: number
}

/** Why a spot cannot be solved — rendered to him as the reason, never as absence. */
export interface SolveRefusal {
  reason:
    | 'preflop'
    | 'multiway'
    | 'no-flop'
    | 'all-in-before-decision'
    | 'unsupported'
  message: string
}

export interface SolveSpot {
  input: SolverInput
  /** which side of the tree hero is on */
  hero: 'oop' | 'ip'
  /** hero's hole cards as a combo key, same format as SolverResult.strategy */
  heroCombo: string
  /** what hero actually did at the decision, for grading against the solve */
  heroAction: SolverNodeAction
  /** where each range came from, for display: "BTN open (chart, 100bb)" */
  provenance: { oop: string; ip: string }
  chipEvOnly: boolean
  /** set only when the tree starts after the flop (absent = flop, as every
   *  solve saved before this existed) */
  startStreet?: 'turn' | 'river'
  /** with startStreet: "Started at the turn: ranges estimated from a 5-way flop
   *  (the app's range model from each player's line, not solved)" */
  startNote?: string
  /** stable key: same hand + decision + inputs -> same key (storage, caching) */
  key: string
}
