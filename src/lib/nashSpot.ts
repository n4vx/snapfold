// Bridge between a recorded hand and the shove/fold solver: work out whether a
// hero decision is one we can actually solve, build the spot, and cache the
// answer so the same configuration is never solved twice.
//
// Two shapes are covered, and both come from the same equilibrium:
//   · hero jams or folds with the pot unopened
//   · hero calls or folds facing someone else's jam — here we solve *their*
//     spot, which yields hero's calling range and EV as a by-product
import type { Hand } from './types'
import type { Snapshot } from './replay'
import { dealtIn } from './replay'
import type { DecisionPoint, Verdict } from './report'
import { comboIndexOf } from './preflopEquity'
import { cardToInt } from './cards'
import { solvePushFold, type PushFoldSpot } from './pushfold'
import { gradeAction, type Solution } from './solution'

/** Above this the model is wrong: with real stacks you'd open-raise, not jam. */
const MAX_SHOVE_BB = 25
/** Stacks are rounded to this before solving so near-identical spots share a solve. */
const BUCKET = 0.25

export interface NashGrade {
  solution: Solution
  verdict: Verdict
  evLoss: number | null
}

/** Preflop action order: first to act is the player after the big blind. */
function preflopOrder(hand: Hand): string[] {
  const seats = [...hand.seats].sort((a, b) => a.seat - b.seat)
  const bb = hand.actions.find(a => a.type === 'bb')?.player
  if (!bb) return seats.map(s => s.name)
  const at = seats.findIndex(s => s.name === bb)
  if (at < 0) return seats.map(s => s.name)
  const rotated: string[] = []
  for (let i = 1; i <= seats.length; i++) rotated.push(seats[(at + i) % seats.length].name)
  return rotated // UTG … button, SB, BB
}

/** Everything each player was forced to put in before anyone acted. */
function forcedPosts(hand: Hand): Record<string, number> {
  const posted: Record<string, number> = {}
  for (const a of hand.actions) {
    if (a.type === 'ante' || a.type === 'sb' || a.type === 'bb') {
      posted[a.player] = (posted[a.player] ?? 0) + (a.amount ?? 0)
    }
  }
  return posted
}

/** Voluntary preflop actions taken before snapshot `step`. */
function voluntaryBefore(snaps: Snapshot[], step: number): number {
  let n = 0
  for (let j = 1; j < step; j++) {
    const a = snaps[j].action
    if (a && snaps[j].street === 'preflop' && (a.type === 'raise' || a.type === 'call')) n++
  }
  return n
}

interface BuiltSpot {
  spot: PushFoldSpot
  /** names of the players still to act, in order — indexes match spot.behind */
  behindNames: string[]
}

/**
 * Build the jam-or-fold spot facing `actor` at snapshot `step`.
 * Returns null when the configuration isn't one this model describes.
 */
function spotAt(hand: Hand, snaps: Snapshot[], step: number, actor: string): BuiltSpot | null {
  const prev = snaps[step - 1]
  if (!prev || !hand.bb) return null

  const posted = forcedPosts(hand)
  const stackOf = (name: string) => {
    const remaining = prev.stacks[name]
    const seat = hand.seats.find(s => s.name === name)
    if (remaining == null && !seat) return null
    // prev.stacks is what's left after posting; add the posts back for the total
    return (remaining ?? seat!.stack) + (posted[name] ?? 0)
  }

  const actorStack = stackOf(actor)
  if (actorStack == null || actorStack <= 0) return null
  if (actorStack / hand.bb > MAX_SHOVE_BB) return null

  const order = preflopOrder(hand)
  const at = order.indexOf(actor)
  if (at < 0) return null

  // A sitting-out seat never folds, so without dealtIn it joins `behind` as a
  // live player who must be got through — solving a table with more opponents
  // than were dealt in, which tightens the equilibrium against the actor.
  const dealt = dealtIn(hand)

  const behindNames: string[] = []
  const behind: PushFoldSpot['behind'] = []
  for (const name of order.slice(at + 1)) {
    if (!dealt.has(name) || prev.folded.includes(name)) continue
    const st = stackOf(name)
    if (st == null || st <= 0) continue
    behindNames.push(name)
    behind.push({ posted: posted[name] ?? 0, stack: st })
  }
  if (behind.length === 0) return null

  const stillIn = new Set([actor, ...behindNames])
  let deadFolded = 0
  for (const s of hand.seats) if (!stillIn.has(s.name)) deadFolded += posted[s.name] ?? 0

  const q = (n: number) => Math.round(n / (hand.bb * BUCKET)) * (hand.bb * BUCKET)
  return {
    behindNames,
    spot: {
      hero: { posted: posted[actor] ?? 0, stack: q(actorStack) },
      behind: behind.map(p => ({ posted: p.posted, stack: q(p.stack) })),
      deadFolded,
      bb: hand.bb,
    },
  }
}

/** Hero jams or folds with nobody yet in the pot. */
export function pushFoldSpotFor(hand: Hand, snaps: Snapshot[], d: DecisionPoint): PushFoldSpot | null {
  if (d.street !== 'preflop' || d.boardLen !== 0) return null
  if (d.committedOpponents !== 0) return null // limpers or a raise — not this model
  if (d.actionType !== 'fold' && !(d.actionType === 'raise' && d.allIn)) return null
  if (!hand.heroName) return null
  return spotAt(hand, snaps, d.step, hand.heroName)?.spot ?? null
}

/**
 * Hero calls or folds facing a single all-in. We solve the *shover's* spot —
 * hero is one of the players behind in it — so hero's calling range and EV fall
 * out of the same equilibrium rather than needing an assumed range.
 */
function shoveCallSpotFor(
  hand: Hand,
  snaps: Snapshot[],
  d: DecisionPoint
): { spot: PushFoldSpot; heroIndex: number } | null {
  if (d.street !== 'preflop' || d.boardLen !== 0) return null
  if (d.actionType !== 'call' && d.actionType !== 'fold') return null
  if (d.committedOpponents !== 1) return null // exactly one opponent in the pot
  if (!hand.heroName) return null

  // find the jam, and require it to be the only voluntary action before hero
  let shoveStep = -1
  for (let j = 1; j < d.step; j++) {
    const a = snaps[j].action
    if (!a || snaps[j].street !== 'preflop') continue
    if (a.type === 'raise' && a.allIn) shoveStep = j
    else if (a.type === 'raise' || a.type === 'call') return null // re-raise or caller
  }
  if (shoveStep < 0) return null
  const shover = snaps[shoveStep].action!.player
  if (shover === hand.heroName) return null
  // the shover's own spot must have been unopened for the model to describe it
  if (voluntaryBefore(snaps, shoveStep) !== 0) return null

  const built = spotAt(hand, snaps, shoveStep, shover)
  if (!built) return null
  const heroIndex = built.behindNames.indexOf(hand.heroName)
  if (heroIndex < 0) return null
  return { spot: built.spot, heroIndex }
}

const signature = (s: PushFoldSpot) =>
  [
    s.bb,
    s.hero.posted,
    s.hero.stack,
    s.behind.map(p => `${p.posted}:${p.stack}`).join(','),
    s.deadFolded,
  ].join('|')

const cache = new Map<string, Promise<Awaited<ReturnType<typeof solvePushFold>>>>()

function solveCached(spot: PushFoldSpot) {
  const sig = signature(spot)
  let pending = cache.get(sig)
  if (!pending) {
    pending = solvePushFold(spot)
    cache.set(sig, pending)
  }
  return pending
}

/**
 * Solve (or reuse) the equilibrium and grade hero's actual action by EV loss.
 * Returns null when the spot isn't solvable — callers keep the chart guidance.
 */
export async function nashGradeFor(
  hand: Hand,
  snaps: Snapshot[],
  d: DecisionPoint
): Promise<NashGrade | null> {
  if (!hand.heroCards || hand.straddle) return null // a straddle is a blind this model has no seat for
  const [c1, c2] = hand.heroCards.map(cardToInt)
  const idx = comboIndexOf(c1, c2)
  if (idx < 0) return null

  const jam = pushFoldSpotFor(hand, snaps, d)
  if (jam) {
    const sol = await solveCached(jam)
    if (!sol) return null
    const freq = sol.shove[idx]
    const ev = sol.evShove[idx]
    if (!Number.isFinite(ev)) return null
    return grade(
      {
        source: 'nash',
        note:
          'Exact shove/fold equilibrium for this stack and these positions. ' +
          'Chip EV — no ICM, since the hand history carries no payout structure.',
        actions: [
          { action: 'shove', frequency: freq, ev },
          { action: 'fold', frequency: 1 - freq, ev: 0 },
        ],
      },
      d.actionType === 'fold' ? 'fold' : 'shove'
    )
  }

  const facing = shoveCallSpotFor(hand, snaps, d)
  if (facing) {
    const sol = await solveCached(facing.spot)
    if (!sol) return null
    const freq = sol.callRanges[facing.heroIndex][idx]
    const ev = sol.evCall[facing.heroIndex][idx]
    if (!Number.isFinite(ev)) return null
    return grade(
      {
        source: 'nash',
        note:
          'Exact call/fold equilibrium against this jam — the shoving range is ' +
          'solved, not assumed. Chip EV, and players behind you are treated as folding.',
        actions: [
          { action: 'call', frequency: freq, ev },
          { action: 'fold', frequency: 1 - freq, ev: 0 },
        ],
      },
      d.actionType === 'fold' ? 'fold' : 'call'
    )
  }

  return null
}

function grade(solution: Solution, took: 'fold' | 'call' | 'shove'): NashGrade {
  const g = gradeAction(solution, took)
  return { solution, verdict: g.verdict, evLoss: g.evLoss }
}
