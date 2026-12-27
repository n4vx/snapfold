// A jam-or-fold spot described the way a person would, solved the way the app does.
//
// `pushfold.ts` finds the equilibrium but speaks in posted blinds and chip
// stacks, because it is fed by `nashSpot.ts` out of a real hand history. The
// Ranges page has no hand — it has a table size, a seat, a stack and an ante,
// which is how a player describes a spot out loud. This turns one into the other
// and shapes the answer into the 169-square grid everything preflop is drawn on.
//
// What comes back is a real chip-EV equilibrium, not a chart: every square
// carries how often that hand jams and what jamming is worth in big blinds. The
// modelling caveats are pushfold.ts's, stated in its header, and the UI repeats
// them — chip EV with no ICM, only the first caller modelled.
//
// Pure, like everything here: the browser runs it in a worker (rangeWorker.ts)
// and the coach runs it in node (server/coach/tools.mjs). Neither forks it.
import { comboIndexOf } from './preflopEquity'
import { solvePushFold, type PushFoldPlayer, type PushFoldSpot } from './pushfold'
import { gridLabels, labelToCombos } from './ranges'

export type TableSize = 3 | 6 | 8 | 10

/**
 * Where the ante comes from, because it changes the answer rather than the
 * decoration. Antes are dead money that only the jammer is playing for when
 * everyone folds, so they widen a jamming range sharply — and a big-blind ante
 * sits in front of exactly one player, which is not the same as everyone paying.
 */
export type AnteStyle = 'none' | 'each' | 'bb'

export interface RangeParams {
  seats: TableSize
  /** Hero's seat. Anything in `seatLadder` except the big blind. */
  seat: string
  /** Effective stack, in big blinds. Everyone is assumed to cover everyone. */
  bb: number
  anteStyle: AnteStyle
  /** Ante size in big blinds: per player for 'each', the whole thing for 'bb'. */
  ante: number
}

export interface RangeCell {
  /** 'AKs', 'QQ', 'T9o' — one of the 169. */
  label: string
  /** Share of this hand's combos that jam at equilibrium, 0..1. Mixed is normal. */
  freq: number
  /** What jamming is worth, in big blinds, against folding. Folding is 0. */
  ev: number
  combos: number
}

export interface CallingRange {
  seat: string
  /** Share of all hands this seat calls the jam with. */
  pct: number
  cells: RangeCell[]
}

export interface RangeSolution {
  params: RangeParams
  /** Hero's jamming range, 169 cells in `gridLabels` order. */
  cells: RangeCell[]
  /** What each player behind calls with, in the order they act. */
  calls: CallingRange[]
  /** Share of all hands hero jams. */
  shovePct: number
  converged: boolean
  iterations: number
}

/**
 * Every seat, in the order it acts before the flop.
 *
 * Named by how many players are still behind, which is the only thing that
 * actually fixes a range — a 6-max "UTG" and a 10-max "LJ" both have five
 * players left to act and play nearly the same. The names are the ones he
 * would use at each table size.
 */
const LADDERS: Record<TableSize, string[]> = {
  3: ['BTN', 'SB', 'BB'],
  6: ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'],
  8: ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'],
  10: ['UTG', 'UTG+1', 'UTG+2', 'UTG+3', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'],
}

export const TABLE_SIZES: TableSize[] = [3, 6, 8, 10]

export const seatLadder = (seats: TableSize): string[] => LADDERS[seats]

/**
 * Seats hero can be first in from — everyone except the big blind, who is never
 * first in: if it folds to the BB the hand is already over.
 */
export const jammableSeats = (seats: TableSize): string[] => LADDERS[seats].slice(0, -1)

/**
 * Above this, jamming is not the game any more — you would open-raise, and a
 * chart that answers "jam or fold" is answering a question nobody asked. Same
 * ceiling `nashSpot.ts` applies before it grades a real hand as a jam.
 */
export const MAX_JAM_BB = 25

/** What each seat has put in before anyone acts. */
function postedAt(seats: TableSize, seat: string, style: AnteStyle, ante: number): number {
  const ladder = LADDERS[seats]
  const isSB = seat === ladder[ladder.length - 2]
  const isBB = seat === ladder[ladder.length - 1]
  const blind = isBB ? 1 : isSB ? 0.5 : 0
  if (style === 'none') return blind
  if (style === 'bb') return blind + (isBB ? ante : 0)
  return blind + ante
}

/**
 * The spot, in the solver's terms.
 *
 * Chips are big blinds — `bb: 1` — so the EV that comes back is already in the
 * unit the page prints. Everyone is given the same stack, which is what an
 * effective-stack chart means: the interesting variable is depth, and a table of
 * mixed stacks is a different question the page is not asking.
 */
export function buildSpot(p: RangeParams): PushFoldSpot | null {
  const ladder = LADDERS[p.seats]
  const at = ladder.indexOf(p.seat)
  if (at < 0 || at >= ladder.length - 1) return null
  if (!(p.bb > 0)) return null

  const player = (seat: string): PushFoldPlayer => ({
    posted: postedAt(p.seats, seat, p.anteStyle, p.ante),
    stack: p.bb,
  })

  return {
    hero: player(p.seat),
    behind: ladder.slice(at + 1).map(player),
    // Everyone in front folded, and whatever they had already posted stays.
    deadFolded: ladder.slice(0, at).reduce((n, s) => n + postedAt(p.seats, s, p.anteStyle, p.ante), 0),
    bb: 1,
  }
}

/**
 * Which of the 1326 combos each of the 169 squares owns.
 *
 * Built once. `labelToCombos` is the app's single definition of that mapping and
 * this is a cache of it, not a second one.
 */
const COMBOS_OF = (() => {
  const out = new Map<string, number[]>()
  for (const label of gridLabels().flat()) {
    const ix: number[] = []
    for (const [a, b] of labelToCombos(label)) {
      const i = comboIndexOf(a, b)
      if (i >= 0) ix.push(i)
    }
    out.set(label, ix)
  }
  return out
})()

/** Collapse a per-combo answer onto the grid every preflop chart is drawn on. */
function toCells(freqs: Float32Array, evs: Float32Array): RangeCell[] {
  return gridLabels()
    .flat()
    .map(label => {
      const ix = COMBOS_OF.get(label) ?? []
      let f = 0
      let ev = 0
      let n = 0
      for (const i of ix) {
        f += freqs[i]
        // NaN is how the solver reports a combo that cannot be dealt against
        // this caller — it shares a card. Skipped rather than averaged in.
        if (Number.isFinite(evs[i])) {
          ev += evs[i]
          n++
        }
      }
      return {
        label,
        freq: ix.length ? f / ix.length : 0,
        ev: n ? ev / n : 0,
        combos: ix.length,
      }
    })
}

/** Share of all 1326 combos in a per-combo mixture. */
const share = (r: Float32Array): number => {
  let s = 0
  for (let i = 0; i < r.length; i++) s += r[i]
  return s / r.length
}

/**
 * Solve it. Several seconds at a full table — the caller is expected to be a
 * worker or a CLI, never a click handler.
 */
export async function solveRange(params: RangeParams): Promise<RangeSolution | null> {
  const spot = buildSpot(params)
  if (!spot) return null
  const sol = await solvePushFold(spot)
  if (!sol) return null

  const behindSeats = seatLadder(params.seats).slice(seatLadder(params.seats).indexOf(params.seat) + 1)
  return {
    params,
    cells: toCells(sol.shove, sol.evShove),
    calls: behindSeats.map((seat, k) => ({
      seat,
      pct: sol.callFrequencies[k] * 100,
      cells: toCells(sol.callRanges[k], sol.evCall[k]),
    })),
    shovePct: sol.shoveFrequency * 100,
    converged: sol.converged,
    iterations: sol.iterations,
  }
}

/**
 * The name of the conversation about this spot.
 *
 * Unlike every other scope in this app, this one is meant to be read back. A
 * `hand_` scope is an identity and the rule is never to parse a label out of it;
 * this is not an identity, it is the four parameters, and the spot has no
 * existence apart from them. The coach reconstructs and re-solves from this
 * string rather than being handed numbers to repeat — which is the same rule as
 * everywhere else: the app does the maths at the moment it is quoted.
 *
 * Kept in `[\w.-]` so it survives `threadSafe` and is its own filename.
 */
export function rangeScope(p: RangeParams): string {
  return `range_${p.seats}_${p.seat.replace(/\+/g, 'p')}_${p.bb}_${p.anteStyle}_${p.ante}`
}

export function parseRangeScope(scope: string): RangeParams | null {
  const m = /^range_(\d+)_([\w]+)_([\d.]+)_(none|each|bb)_([\d.]+)$/.exec(scope)
  if (!m) return null
  const seats = Number(m[1]) as TableSize
  if (!TABLE_SIZES.includes(seats)) return null
  const seat = m[2].replace(/p/g, '+')
  if (!jammableSeats(seats).includes(seat)) return null
  const bb = Number(m[3])
  const ante = Number(m[5])
  if (!(bb > 0) || !Number.isFinite(ante)) return null
  return { seats, seat, bb, anteStyle: m[4] as AnteStyle, ante }
}

/** How a spot reads in a heading, a coach question or a URL's worth of prose. */
export function describeSpot(p: RangeParams): string {
  const ante =
    p.anteStyle === 'none'
      ? 'no ante'
      : p.anteStyle === 'bb'
        ? `${p.ante}bb big-blind ante`
        : `${p.ante}bb ante each`
  return `${p.seats}-handed, ${p.seat}, ${p.bb}bb effective, ${ante}`
}

/** The subset of squares a range actually contains, for a compact summary. */
export function jammingLabels(cells: RangeCell[], at = 0.5): string[] {
  return cells.filter(c => c.freq >= at).map(c => c.label)
}
