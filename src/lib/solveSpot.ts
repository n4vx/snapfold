// A hand + one of hero's postflop decisions → what the solver needs, or why not.
//
// The first half of the on-demand solver (see solverTypes.ts for the contract;
// postflopSolver.ts is the other half). Everything here is read from the hand
// itself: the flop, the pot when the flop came (antes, blinds, preflop bets and
// any Escape bonus included), who is in position, every action from the flop to
// just before his decision, and the ranges flopRanges.ts gives both players.
//
// The bet-size tree is a default by stack-to-pot ratio, plus every size actually
// used in the hand, injected on the street and for the player that used it. A
// tree without his villain's 40% flop bet would have to round it to 33% or 75%,
// and the turn he is asking about would be a turn that never happened.
//
// Refusals are plain sentences, rendered to him as the reason — never as an
// empty panel.
//
// Where the tree starts. A pot two players saw the flop in starts at the flop,
// from flopRanges.ts's theory ranges. A pot that was multiway on the flop and
// heads-up by the start of the turn (or river) starts THERE instead (see
// solveStartStreet): nothing can solve the multiway street, so both players'
// ranges at that point are the app's ESTIMATE from each player's line —
// rangeLine.ts's lineRange, the model that already reads a player's preflop
// action and every action after it — and the spot says so in `startNote` and
// in both provenance strings. Estimated, not solved: the reader is told.
import type { Hand } from './types'
import { buildReplay, dealtIn, type Snapshot } from './replay'
import { gameOf } from './gameFormat'
import { comboKey, flopRanges, FORCED_WEIGHT } from './flopRanges'
import { lineRange } from './rangeLine'
import { cardToInt, comboLabel, intToCard } from './cards'
import { labelToCombos } from './ranges'
import { MAX_ITERATIONS, TARGET_FLOOR_BB, TARGET_SHARE } from './solveEffort'

export { comboKey }
import type {
  LineStep,
  SolveRefusal,
  SolveSpot,
  SolverInput,
  SolverNodeAction,
  TreeSizes,
} from './solverTypes'

type Side = 'oop' | 'ip'
type PostStreet = 'flop' | 'turn' | 'river'

const refuse = (reason: SolveRefusal['reason'], message: string): SolveRefusal => ({ reason, message })

export function isRefusal(x: SolveSpot | SolveRefusal): x is SolveRefusal {
  return 'reason' in x
}

/** One decimal, no trailing zero: 2.4, 7, 18.5 */
const bbText = (n: number) => String(Math.round(n * 10) / 10)
/** Chips → bb without float dust (0.33 / 0.02 is 16.500000000000004). */
const r4 = (n: number) => Math.round(n * 1e4) / 1e4

/**
 * Default sizes. Sized for the browser, which can address 4GB at most: a "3x"
 * raise option alone took a 100bb flop tree to 24GB, raise "a" only to 4.3GB.
 * So one or two bets a street, raises are all-in only — and the sizes actually
 * used in the hand are injected on top (see addSize), which is what makes the
 * line replay exactly.
 */
export function defaultSizes(spr: number): TreeSizes {
  if (spr < 2) {
    const s = () => ({ bet: '50%, a', raise: 'a' })
    return { oop: { flop: s(), turn: s(), river: s() }, ip: { flop: s(), turn: s(), river: s() } }
  }
  const side = () => ({
    flop: { bet: '33%, 75%', raise: 'a' },
    turn: { bet: '66%', raise: 'a' },
    river: { bet: '75%', raise: 'a' },
  })
  return { oop: side(), ip: side() }
}

/** Solve effort (precision target, iteration cap): see solveEffort.ts. */
export { MAX_ITERATIONS, TARGET_FLOOR_BB, TARGET_SHARE }

/**
 * Add an actual size to a street's list. A default within 3% of pot (or 0.2x)
 * of it is REPLACED rather than kept beside it — 33.3% next to 33% doubles that
 * branch of the tree for no information.
 */
function addSize(list: string, size: string): string {
  const parts = list.split(',').map(s => s.trim()).filter(Boolean)
  if (parts.includes(size)) return parts.join(', ')
  const unit = size.slice(-1)
  const value = parseFloat(size)
  const near = parts.findIndex(
    p => p.slice(-1) === unit && unit !== 'a' && Math.abs(parseFloat(p) - value) <= (unit === '%' ? 3 : 0.2)
  )
  if (near >= 0) parts[near] = size
  else parts.push(size)
  return parts.join(', ')
}

/** cyrb53 — a pure, stable 53-bit string hash. */
function hash(str: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}

const STREETS: PostStreet[] = ['flop', 'turn', 'river']

/** Snapshot index where `street` is dealt, before any action on it; -1 if never. */
const streetStartAt = (snaps: Snapshot[], street: PostStreet) =>
  snaps.findIndex(s => s.street === street && !s.action)

/**
 * Who was still in when `street` was dealt: dealt in (sitting-out seats
 * excluded) and not folded — or null when the hand never reached it.
 */
export function playersAt(hand: Hand, street: PostStreet, snaps: Snapshot[] = buildReplay(hand)): string[] | null {
  const at = streetStartAt(snaps, street)
  if (at < 0) return null
  return [...dealtIn(hand)].filter(p => !snaps[at].folded.includes(p))
}

/** Who saw the flop — playersAt(hand, 'flop'). */
export function playersAtFlop(hand: Hand, snaps: Snapshot[] = buildReplay(hand)): string[] | null {
  return playersAt(hand, 'flop', snaps)
}

/**
 * The street the solver tree starts at for hero's decision at `step`, or null
 * when it cannot be solved as a heads-up pot: the first street, up to the
 * decision's, dealt with exactly two players left, hero one of them. A flop
 * two saw starts at the flop, as always; a flop five saw that is heads-up when
 * the turn comes starts at the turn. This is what decides whether a Solve
 * button is offered for a decision — cheap, one pass over the replay.
 */
export function solveStartStreet(hand: Hand, step: number, snaps: Snapshot[] = buildReplay(hand)): PostStreet | null {
  const hero = hand.heroName
  const upto = STREETS.indexOf(snaps[step]?.street as PostStreet)
  if (!hero || upto < 0) return null
  for (const street of STREETS.slice(0, upto + 1)) {
    const at = streetStartAt(snaps, street)
    if (at < 0 || at >= step) return null
    const left = playersAt(hand, street, snaps) ?? []
    if (!left.includes(hero) || left.length < 2) return null
    if (left.length === 2) return street
  }
  return null
}

/**
 * Both players' ranges when the turn or river is dealt, from the app's line
 * model (rangeLine.ts's lineRange): each player's preflop action, then every
 * action of his up to that card, weighted the way the grader reads a line.
 * No reads are passed — the solver's spot is built from the hand alone, so
 * every player gets the model's unread default. Weights are scaled so the
 * strongest combo is 1; a label is written whole when all its live combos
 * share a weight, combo by combo otherwise. Hero's exact combo is always in.
 */
function estimatedRanges(
  hand: Hand,
  snaps: Snapshot[],
  at: number,
  players: [string, string],
  hero: { name: string; cards: string[] }
): Record<string, { range: string; label: string }> {
  const out: Record<string, { range: string; label: string }> = {}
  const board = new Set(snaps[at].board.map(cardToInt))
  for (const p of players) {
    // at + 1: the first step after the card, so the card itself is blocked
    // and no action on this street is read.
    const { weights, breakdown: b } = lineRange(hand, snaps, at + 1, p, [], null)
    const max = Math.max(0, ...weights.map(x => x.w))
    const byLabel = new Map<string, { key: string; w: number }[]>()
    for (const { c, w } of weights) {
      const x = max > 0 ? +(w / max).toFixed(3) : 0
      if (x <= 0) continue
      const label = comboLabel(c[0], c[1])
      const list = byLabel.get(label) ?? []
      list.push({ key: comboKey([intToCard(c[0]), intToCard(c[1])]), w: x })
      byLabel.set(label, list)
    }
    const isHero = p === hero.name
    const heroKey = comboKey(hero.cards)
    let forced = false
    if (isHero && ![...byLabel.values()].some(l => l.some(x => x.key === heroKey))) {
      forced = true
      byLabel.set('__hero', [{ key: heroKey, w: FORCED_WEIGHT }])
    }
    const live = (label: string) =>
      labelToCombos(label).filter(c => !board.has(c[0]) && !board.has(c[1])).length
    const tokens: string[] = []
    for (const [label, list] of byLabel) {
      const w = list[0].w
      const whole = label !== '__hero' && list.length === live(label) && list.every(x => x.w === w)
      const fmt = (t: string, x: number) => (x >= 1 ? t : `${t}:${x}`)
      if (whole) tokens.push(fmt(label, w))
      else for (const x of list) tokens.push(fmt(x.key, x.w))
    }
    const who = isHero ? 'your' : 'his'
    out[p] = {
      range: tokens.join(','),
      label:
        `Estimated from ${who} line, not solved: ${b.preflop}${b.line ? `, then ${b.line}` : ''}` +
        (forced ? ', plus your hand, which this estimate leaves out' : ''),
    }
  }
  return out
}

/**
 * `step` is the snapshot index of hero's action — DecisionPoint.step in
 * report.ts. `snaps` defaults to a fresh replay; pass the one you have.
 */

export function buildSolveSpot(
  hand: Hand,
  step: number,
  snaps: Snapshot[] = buildReplay(hand)
): SolveSpot | SolveRefusal {
  const hero = hand.heroName
  const cur = snaps[step]
  if (!hero || !cur || !cur.isHeroDecision || !cur.action || step === 0) {
    return refuse('unsupported', 'That is not one of your decisions in this hand.')
  }
  if (!hand.heroCards || hand.heroCards.length !== 2) {
    return refuse('unsupported', 'Your hole cards are not in this hand history, so there is nothing to solve for.')
  }
  if (cur.street === 'preflop') {
    return refuse('preflop', 'The solver works from the flop on. Preflop decisions are graded by the charts and the push/fold solver instead.')
  }
  if (hand.board.length < 3) return refuse('no-flop', 'This hand never reached a flop.')
  const flopAt = snaps.findIndex(s => s.street === 'flop' && !s.action)
  if (flopAt < 0 || flopAt >= step) return refuse('no-flop', 'This hand never reached a flop.')

  const startStreet = solveStartStreet(hand, step, snaps)
  if (!startStreet) {
    // Multiway at the start of the decision's own street (or never heads-up
    // before it): nothing to start the tree from.
    const street = cur.street as PostStreet
    const left = playersAt(hand, street, snaps) ?? []
    if (left.length > 2) {
      return refuse('multiway', `${left.length} players saw this ${street}. The solver handles heads-up pots only.`)
    }
    return refuse('unsupported', `Could not tell who was in the pot at the ${street}.`)
  }
  if (hand.board.length < STREETS.indexOf(startStreet) + 3) {
    return refuse('unsupported', `The ${startStreet} card is missing from this hand history.`)
  }
  const startAt = streetStartAt(snaps, startStreet)
  const startSnap = snaps[startAt]
  const sawStart = playersAt(hand, startStreet, snaps)!
  // Facing a shove IS a decision — call or fold, one of the most valuable
  // spots to check. Only hero already being all-in leaves nothing to decide.
  const before = snaps[step - 1]
  if (before.allIn.includes(hero)) {
    return refuse('all-in-before-decision', 'You were already all-in before this point, so there is no decision left to solve.')
  }

  // Out of position = first to act on the flop.
  // Out of position = first to act on the street the tree starts at.
  const firstAct = snaps.slice(startAt + 1).find(s => s.action && s.street === startStreet)
  if (!firstAct?.action) return refuse('unsupported', `No ${startStreet} action to read positions from.`)
  const oopName = firstAct.action.player
  const ipName = sawStart.find(p => p !== oopName)!
  const sideOf = (p: string): Side => (p === oopName ? 'oop' : 'ip')
  const bb = hand.bb

  const startingPot = r4((startSnap.pot + (hand.escapePot ?? 0)) / bb)
  const effectiveStack = r4(Math.min(startSnap.stacks[oopName], startSnap.stacks[ipName]) / bb)
  const sizes = defaultSizes(effectiveStack / startingPot)
  let donkSeen = false
  const prevStreet = (st: PostStreet): PostStreet => (st === 'river' ? 'turn' : 'flop')
  const lastAggressor: Partial<Record<PostStreet, Side>> = {}

  /**
   * The most either player can have in on this street: the shorter of the two
   * stacks as the street stood before action i. A bet reaching it is an all-in
   * in the solver's tree even when the room does not say so — Winamax writes
   * "and is all-in" only when the BETTOR runs out, so the bigger stack
   * covering the smaller one reads as an ordinary bet.
   */
  const streetCap = (i: number): number => {
    const prev = snaps[i - 1]
    const room = (p: string) => (prev.stacks[p] ?? 0) + (prev.bets[p] ?? 0)
    return Math.min(room(oopName), room(ipName))
  }
  const isAllIn = (i: number): boolean => {
    const s = snaps[i]
    const a = s.action!
    if (a.type !== 'bet' && a.type !== 'raise') return false
    return !!a.allIn || (s.bets[a.player] ?? 0) >= streetCap(i) - 1e-9
  }
  /** Street total in bb; an all-in is capped at what the shorter stack can match. */
  const streetTo = (i: number): number => {
    const s = snaps[i]
    const own = s.bets[s.action!.player] ?? 0
    return r4((isAllIn(i) ? Math.min(own, streetCap(i)) : own) / bb)
  }
  // Escape tables' dead money: in the solver's pot (startingPot) but not in
  // the replay's, which ignores it. Sizes are measured against the solver's pot.
  const escape = hand.escapePot ?? 0

  /** The tree size that lands exactly on this action, as the solver writes it. */
  const sizeOf = (i: number): string | null => {
    const s = snaps[i]
    const a = s.action!
    const prev = snaps[i - 1]
    if (isAllIn(i)) return 'a'
    if (a.type === 'bet') {
      const potBefore = escape + prev.pot + Object.values(prev.bets).reduce((x, y) => x + y, 0)
      return `${+((a.amount! / potBefore) * 100).toFixed(1)}%`
    }
    if (a.type === 'raise') {
      const facing = Math.max(0, ...Object.values(prev.bets))
      return facing > 0 ? `${+(a.to! / facing).toFixed(2)}x` : null
    }
    return null
  }
  const inject = (i: number) => {
    const s = snaps[i]
    const a = s.action!
    if (a.type !== 'bet' && a.type !== 'raise') return
    const size = sizeOf(i)
    if (!size) return
    const street = s.street as PostStreet
    const side = sideOf(a.player)
    const slot = sizes[side][street]
    if (a.type === 'bet') slot.bet = addSize(slot.bet, size)
    else slot.raise = addSize(slot.raise, size)
    if (side === 'oop' && a.type === 'bet' && street !== 'flop' && lastAggressor[prevStreet(street)] === 'ip') {
      donkSeen = true
    }
  }

  const line: LineStep[] = []
  for (let i = startAt + 1; i < step; i++) {
    const s = snaps[i]
    if (!s.action) {
      if (s.street === 'turn') line.push({ kind: 'deal', card: hand.board[3] })
      else if (s.street === 'river') line.push({ kind: 'deal', card: hand.board[4] })
      continue
    }
    const a = s.action
    const player = sideOf(a.player)
    if (a.type === 'check' || a.type === 'call' || a.type === 'fold') {
      line.push({ kind: 'action', player, action: a.type })
    } else if (a.type === 'bet' || a.type === 'raise') {
      inject(i)
      lastAggressor[s.street as PostStreet] = player
      line.push({ kind: 'action', player, action: isAllIn(i) ? 'allin' : a.type, to: streetTo(i) })
    }
  }
  inject(step)

  if (donkSeen) sizes.donk = { turn: sizes.oop.turn.bet, river: sizes.oop.river.bet }

  const ha = cur.action
  const to = ha.type === 'bet' || ha.type === 'raise' ? streetTo(step) : 0
  const heroAction: SolverNodeAction =
    ha.type === 'fold'
      ? { kind: 'fold', label: 'Fold' }
      : ha.type === 'check'
        ? { kind: 'check', label: 'Check' }
        : ha.type === 'call'
          ? { kind: 'call', label: 'Call' }
          : isAllIn(step)
            ? { kind: 'allin', to, label: `All-in ${bbText(to)}` }
            : ha.type === 'bet'
              ? { kind: 'bet', to, label: `Bet ${bbText(to)}` }
              : { kind: 'raise', to, label: `Raise to ${bbText(to)}` }

  const heroHand = { name: hero, cards: hand.heroCards }
  const ranges =
    startStreet === 'flop'
      ? flopRanges(hand, [oopName, ipName], heroHand)
      : estimatedRanges(hand, snaps, startAt, [oopName, ipName], heroHand)
  if (!ranges) {
    return refuse('unsupported', 'The preflop action in this hand is not one the range model covers yet.')
  }
  if (!ranges[oopName].range || !ranges[ipName].range) {
    return refuse('unsupported', `The range model left a player with no hands at the start of the ${startStreet}.`)
  }

  const input: SolverInput = {
    oopRange: ranges[oopName].range,
    ipRange: ranges[ipName].range,
    flop: [hand.board[0], hand.board[1], hand.board[2]],
    ...(startStreet !== 'flop' ? { turn: hand.board[3] } : {}),
    ...(startStreet === 'river' ? { river: hand.board[4] } : {}),
    startingPot,
    effectiveStack,
    sizes,
    line,
    targetExploitability: Math.max(TARGET_SHARE, TARGET_FLOOR_BB / startingPot),
    maxIterations: MAX_ITERATIONS,
  }
  return {
    input,
    hero: sideOf(hero),
    heroCombo: comboKey(hand.heroCards),
    heroAction,
    provenance: { oop: ranges[oopName].label, ip: ranges[ipName].label },
    chipEvOnly: gameOf(hand) !== 'cash',
    ...(startStreet !== 'flop'
      ? {
          startStreet,
          startNote:
            `Started at the ${startStreet}: ranges estimated from a ` +
            `${playersAt(hand, STREETS[STREETS.indexOf(startStreet) - 1], snaps)?.length ?? 'multi'}-way ` +
            `${STREETS[STREETS.indexOf(startStreet) - 1]} (the app's range model from each player's line, not solved)`,
        }
      : {}),
    key: `${hand.id}@${step}:${hash(`${hand.id}|${step}|${JSON.stringify(input)}`)}`,
  }
}
