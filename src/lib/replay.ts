// Rebuilds a hand action-by-action into renderable snapshots.
import type { Hand, HandAction } from './types'
import type { Position } from './gto'
import { fmtAmount } from './format'

export interface Snapshot {
  step: number
  street: string
  label: string
  board: string[]
  pot: number // chips already collected from prior streets (incl. antes)
  bets: Record<string, number> // current-street commitment per player
  stacks: Record<string, number>
  folded: string[]
  allIn: string[]
  actor: string | null // player who acts in THIS step's action (null for markers)
  action: HandAction | null
  revealed: Record<string, string[]> // known hole cards at this point
  isHeroDecision: boolean // hero is the one acting at this step
  toCall: number // amount hero would need to call at this point
  winner: string | null // set on pot-award steps
  contrib: Record<string, number> // cumulative chips each player has put in
}

/**
 * Who posted which blind, according to the hand history itself.
 *
 * "posts big blind out of position" is a returning player paying a dead blind,
 * not the actual big blind, so it is excluded — anchoring on it would rotate the
 * whole table by however many seats away the returning player sat.
 */
function postedBlinds(hand: Hand): { sb: string | null; bb: string | null } {
  let sb: string | null = null
  let bb: string | null = null
  for (const a of hand.actions) {
    if (a.street !== 'blinds') continue
    if (a.type === 'sb' && sb == null) sb = a.player
    if (a.type === 'bb' && !a.oop && bb == null) bb = a.player
  }
  return { sb, bb }
}

/**
 * Seat labels for one hand.
 *
 * Anchored on the blinds the hand actually posted, over the players actually
 * dealt in. Walking the seat list from the button is not enough, and got this
 * wrong in 22 of 368 hands, in two different ways:
 *
 *   Someone is sitting out. They hold a seat and a stack but post nothing and
 *   never act, so the dealer skips them — and a walk that counts them shifts
 *   every seat after them by one. That is how a big blind came to be labelled
 *   UTG, which is about as wrong as a position label can be: it is the widest
 *   range in the game read as the tightest.
 *
 *   The small blind is dead. In a tournament the player who owed it can bust
 *   out, and the next hand is dealt with a big blind and no small blind at all.
 *   The walk hands the SB label to the button and rotates everything behind it.
 *
 * The postings are unambiguous where they exist, so they win. The button walk
 * stays as the fallback for a hand with no blinds recorded.
 */
export function positionsForHand(hand: Hand): Record<string, Position> {
  const live = dealtIn(hand)
  const seats = [...hand.seats].filter(s => live.has(s.name)).sort((a, b) => a.seat - b.seat)
  const n = seats.length
  if (!n) return {}

  const { sb, bb } = postedBlinds(hand)
  const bbIdx = bb ? seats.findIndex(s => s.name === bb) : -1
  const hasSB = sb != null && seats.some(s => s.name === sb)

  let btnIdx: number
  if (bbIdx >= 0) {
    // The big blind sits one seat after the small blind — so two after the
    // button, except heads-up, where the button *is* the small blind, and when
    // the small blind is dead and there is no seat between them at all.
    const gap = n === 2 || !hasSB ? 1 : 2
    btnIdx = (bbIdx - gap + n * 2) % n
  } else {
    btnIdx = seats.findIndex(s => s.seat === hand.buttonSeat)
    if (btnIdx < 0) {
      // dead button (empty seat holds the button): anchor on the closest occupied
      // seat counter-clockwise so blinds still land on the right players
      const lower = seats.filter(s => s.seat < hand.buttonSeat)
      btnIdx = seats.indexOf(lower.length ? lower[lower.length - 1] : seats[n - 1])
    }
  }

  const order: string[] = []
  for (let i = 0; i < n; i++) order.push(seats[(btnIdx + i) % n].name) // BTN first, then SB, BB, ...
  const result: Record<string, Position> = {}
  if (n === 2) {
    result[order[0]] = 'SB' // HU: button is SB
    result[order[1]] = 'BB'
    return result
  }
  // No small blind was posted, so no seat holds it — the big blind follows the
  // button directly and the label list is one shorter.
  const labels: Position[] = hasSB || bbIdx < 0 ? ['BTN', 'SB', 'BB'] : ['BTN', 'BB']
  // Named backwards from the button, because that is what fixes a seat's meaning:
  // CO always has one player behind it, HJ two, whatever the table size. At 8
  // handed there are five seats between the blinds and the button, and they used
  // to collapse into three labels — UTG, UTG and UTG — so a full-ring under-the-gun
  // open and a lojack open were graded against the same chart.
  const late: Position[] = ['CO', 'HJ', 'LJ', 'UTG+1'] // filled from latest to earliest
  const afterBlinds = n - labels.length
  for (let i = 0; i < n; i++) {
    if (i < labels.length) {
      result[order[i]] = labels[i]
      continue
    }
    // seats after the blinds; i = n-1 is CO (just before BTN)
    const fromEnd = n - 1 - i // 0 = CO
    // First to act is under the gun at any table size, so the earliest seat takes
    // that name rather than whatever the backwards count lands on. Below three
    // such seats there is no early position to name — 5-handed is CO and HJ — and
    // the ladder is left alone, so no existing 6-max-or-shorter label moves.
    result[order[i]] =
      afterBlinds >= 3 && fromEnd === afterBlinds - 1
        ? 'UTG'
        : late[Math.min(fromEnd, late.length - 1)]
  }
  return result
}

/**
 * How many players were actually dealt this hand.
 *
 * Not `maxSeats`: an 8-max table playing 6-handed *is* 6-max for one hand, and the
 * charts that describe it are the 6-max charts. This is the number the position
 * labels above were assigned from, so it is the number the charts must be looked
 * up with — see chartPosition in gto.ts.
 */
export function tableSizeOf(hand: Hand): number {
  const live = dealtIn(hand)
  return hand.seats.filter(s => live.has(s.name)).length
}

/**
 * Who was actually dealt into this hand.
 *
 * `hand.seats` is who was *sitting*, which is not the same thing: a player who
 * is away, disconnected or newly seated is listed with a stack and then takes no
 * part. They post nothing and never act, so they never fold either — and code
 * that asks "who hasn't folded?" counts them as live for the whole hand. That
 * put a phantom in the opponent count of 9 decisions in one 102-hand tournament,
 * and since a phantom is simulated as an extra random hand, every equity it
 * touched came out too low.
 *
 * The action log is the source of truth: posting an ante or a blind is an entry
 * in it, so anyone dealt in appears there even if they never voluntarily act.
 *
 * Held cards count too, and they have to. A player already all-in for less than
 * the ante is dealt cards and then appears nowhere in the log — nothing left to
 * post, nothing left to decide. One such hand exists in this history: hero at
 * 550 chips against a 1,000 ante, dealt Qh9c, contesting the pot without a
 * single line of his own. The log alone would say he was not in the hand.
 *
 * Falls back to the seats when the log names fewer than two players. That cannot
 * happen for a real hand — there is always a small and a big blind — so it means
 * the actions are missing rather than the players. Trusting an empty log would
 * quietly turn every hand heads-up and inflate every equity in the app, which is
 * exactly the kind of silent, plausible-looking wrongness worth a guard.
 */
export function dealtIn(hand: Hand): Set<string> {
  const out = new Set<string>()
  for (const a of hand.actions) out.add(a.player)
  if (hand.heroName && hand.heroCards) out.add(hand.heroName)
  for (const s of hand.showdown) out.add(s.player)
  if (out.size < 2) return new Set(hand.seats.map(s => s.name))
  return out
}

const STREET_BOARD: Record<string, number> = { preflop: 0, flop: 3, turn: 4, river: 5, showdown: 5 }

export function buildReplay(hand: Hand): Snapshot[] {
  const snaps: Snapshot[] = []
  const stacks: Record<string, number> = {}
  const bets: Record<string, number> = {}
  const contrib: Record<string, number> = {}
  const folded = new Set<string>()
  const allIn = new Set<string>()
  const revealed: Record<string, string[]> = {}
  let pot = 0
  let currentStreet = 'blinds'

  for (const s of hand.seats) { stacks[s.name] = s.stack; contrib[s.name] = 0 }
  if (hand.heroName && hand.heroCards) revealed[hand.heroName] = hand.heroCards

  const fmt = (n: number) => (hand.currency === 'chips' ? n.toLocaleString('en-US') : fmtAmount(n, hand.currency))

  const snap = (
    label: string,
    actor: string | null,
    action: HandAction | null,
    street: string,
    winner: string | null = null
  ): Snapshot => {
    const boardN = STREET_BOARD[street] ?? 0
    const hero = hand.heroName
    const maxBet = Math.max(0, ...Object.values(bets))
    const heroBet = hero ? bets[hero] || 0 : 0
    const s: Snapshot = {
      step: snaps.length,
      street,
      label,
      board: hand.board.slice(0, boardN),
      pot,
      bets: { ...bets },
      stacks: { ...stacks },
      folded: [...folded],
      allIn: [...allIn],
      actor,
      action,
      revealed: { ...revealed },
      isHeroDecision:
        !!hero &&
        actor === hero &&
        !!action &&
        ['fold', 'check', 'call', 'bet', 'raise'].includes(action.type),
      // Capped at what hero has left. Facing a jam from a bigger stack the
      // difference is the whole spot: hand #41 of BUSTER(1111052206) printed
      // "to call 79.9bb" to a player holding 25.6bb, pricing a call against
      // money he could not put in. It errs one way every time — the call looks
      // far too expensive — so correct call-offs get marked as mistakes.
      toCall:
        hero && !folded.has(hero)
          ? Math.min(Math.max(0, maxBet - heroBet), stacks[hero] ?? 0)
          : 0,
      winner,
      contrib: { ...contrib },
    }
    snaps.push(s)
    return s
  }

  // Taken once the antes and blinds are in, not before: this is the state the first
  // player to act decides from. It used to be taken with nothing posted, so whoever
  // opened the action saw a pot of 0 and nothing to call. Still step 0, and the posts
  // still get no step of their own: stored reports, solves and links name steps.
  const dealSnap = () =>
    snap(`Hand dealt — ${hand.heroName ?? 'hero'} has ${hand.heroCards?.join(' ') ?? '??'}`, null, null, 'preflop')

  const collectStreet = () => {
    for (const p of Object.keys(bets)) { pot += bets[p]; delete bets[p] }
  }

  for (const a of hand.actions) {
    if (!snaps.length && a.type !== 'ante' && a.type !== 'sb' && a.type !== 'bb') dealSnap()
    const actionStreet = a.street === 'blinds' ? 'preflop' : a.street
    if (actionStreet !== currentStreet && a.street !== 'blinds') {
      if (currentStreet !== 'blinds') {
        collectStreet()
        const streetName = actionStreet[0].toUpperCase() + actionStreet.slice(1)
        const boardN = STREET_BOARD[actionStreet] ?? 0
        // marker snapshot happens BEFORE the action, showing the new street
        currentStreet = actionStreet
        snap(`${streetName}: ${hand.board.slice(0, boardN).join(' ')}`, null, null, actionStreet)
      } else {
        currentStreet = actionStreet
      }
    }

    switch (a.type) {
      case 'ante':
        stacks[a.player] -= a.amount!
        contrib[a.player] = (contrib[a.player] || 0) + a.amount!
        pot += a.amount!
        break
      case 'sb':
      case 'bb': {
        stacks[a.player] -= a.amount!
        contrib[a.player] = (contrib[a.player] || 0) + a.amount!
        bets[a.player] = (bets[a.player] || 0) + a.amount!
        break
      }
      case 'fold':
        folded.add(a.player)
        snap(`${a.player} folds`, a.player, a, currentStreet)
        continue
      case 'check':
        snap(`${a.player} checks`, a.player, a, currentStreet)
        continue
      case 'call':
        stacks[a.player] -= a.amount!
        contrib[a.player] = (contrib[a.player] || 0) + a.amount!
        bets[a.player] = (bets[a.player] || 0) + a.amount!
        if (a.allIn) allIn.add(a.player)
        snap(`${a.player} calls ${fmt(a.amount!)}${a.allIn ? ' — ALL IN' : ''}`, a.player, a, currentStreet)
        continue
      case 'bet':
        stacks[a.player] -= a.amount!
        contrib[a.player] = (contrib[a.player] || 0) + a.amount!
        bets[a.player] = (bets[a.player] || 0) + a.amount!
        if (a.allIn) allIn.add(a.player)
        snap(`${a.player} bets ${fmt(a.amount!)}${a.allIn ? ' — ALL IN' : ''}`, a.player, a, currentStreet)
        continue
      case 'raise': {
        const delta = a.to! - (bets[a.player] || 0)
        stacks[a.player] -= delta
        contrib[a.player] = (contrib[a.player] || 0) + delta
        bets[a.player] = a.to!
        if (a.allIn) allIn.add(a.player)
        snap(`${a.player} raises to ${fmt(a.to!)}${a.allIn ? ' — ALL IN' : ''}`, a.player, a, currentStreet)
        continue
      }
    }
  }
  if (!snaps.length) dealSnap() // nobody acted: everyone but the big blind was absent
  collectStreet()

  // An uncalled bet goes back before the pot is won: it was never at risk.
  for (const r of hand.returned ?? []) {
    stacks[r.player] = (stacks[r.player] || 0) + r.amount
    contrib[r.player] = (contrib[r.player] || 0) - r.amount
    pot = Math.max(0, pot - r.amount)
  }

  for (const sd of hand.showdown) {
    revealed[sd.player] = sd.cards
    snap(`${sd.player} shows ${sd.cards.join(' ')}${sd.desc ? ` (${sd.desc})` : ''}`, null, null, 'showdown')
  }

  const wonSoFar: Record<string, number> = {}
  for (const w of hand.winners) {
    stacks[w.player] = (stacks[w.player] || 0) + w.amount
    pot = Math.max(0, pot - w.amount)
    wonSoFar[w.player] = (wonSoFar[w.player] || 0) + w.amount
    const net = wonSoFar[w.player] - (contrib[w.player] || 0)
    const netLabel = `${net >= 0 ? '+' : '−'}${fmt(Math.abs(net))}`
    snap(
      `${w.player} wins the ${fmt(w.amount)} pot (net ${netLabel})`,
      null, null, hand.board.length ? 'showdown' : 'preflop', w.player
    )
  }
  for (const c of hand.cashouts ?? []) {
    stacks[c.player] = (stacks[c.player] || 0) + c.amount
    snap(
      c.amount >= 0 ? `${c.player} cashed out for ${fmt(c.amount)}` : `${c.player} pays ${fmt(-c.amount)} for the cashout`,
      null, null, hand.board.length ? 'showdown' : 'preflop'
    )
  }

  return snaps
}

/**
 * For a snapshot where the NEXT applied action is hero's decision, we want the
 * state BEFORE hero acts. Since each action snapshot captures state AFTER the
 * action, the decision context for snapshot i (hero action) is snapshot i-1.
 */
export function decisionContext(snaps: Snapshot[], i: number) {
  const cur = snaps[i]
  if (!cur.isHeroDecision || i === 0) return null
  const prev = snaps[i - 1]
  const maxBet = Math.max(0, ...Object.values(prev.bets))
  return {
    before: prev,
    facing: maxBet,
    potBefore: prev.pot + Object.values(prev.bets).reduce((a, b) => a + b, 0),
  }
}
