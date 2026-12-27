// How a hand reads when it is a link rather than a screen.
//
// A hand id is `wx:4969711164441688497-27-1786911870`. That is the right thing
// to key on and the wrong thing to show a person: it names no tournament, and
// the digits in the middle are the room's own counter, which is not this app's
// hand number and only usually agrees with it. A row of those under an answer
// is what the coach's links looked like before this file existed.
//
// So a reference carries what he would recognise instead: which hand, which
// cards, what it cost. Computed from the hand, never parsed out of the id.
//
// It lives in src/lib rather than in the coach server because both need it and
// they must not disagree — the chip under an answer and the label in the coach's
// header are the same sentence about the same hand. The coach reaches it through
// the engine bundle; see ENGINE_ENTRY in server/coach/data.mjs.
import { cardToInt, comboLabel } from './cards'
import type { HeroRef } from './hero'
import { handStats } from './stats'
import type { Hand } from './types'

export interface HandCard {
  id: string
  /** The app's own hand number — `index + 1`, the one the Replayer prints. */
  n: number | null
  tournament: string | null
  /** 169-grid notation, e.g. `J7s` — the spelling the coach uses in its prose. */
  cards: string | null
  /** Hero's result. Null when hero was not dealt in, which is not the same as 0. */
  netBB: number | null
  netChips: number | null
}

export function handCard(hand: Hand, hero: HeroRef): HandCard {
  const [stat] = handStats([hand], hero)
  return {
    id: hand.id,
    n: Number.isInteger(hand.index) ? hand.index + 1 : null,
    tournament: hand.tournamentName ?? null,
    cards: comboOf(hand.heroCards),
    // Carried raw and rounded once, at the point of printing, by the same
    // toFixed(2) the coach's own tools use. Rounding it here instead put the
    // chip 0.01bb away from the figure in the sentence directly above it — one
    // hand, two numbers, and no way for him to tell which was the real one.
    netBB: stat ? stat.netBB : null,
    netChips: stat ? Math.round(stat.netChips) : null,
  }
}

/** The same, from an id — for the surfaces that hold the history rather than the hand. */
export function handCardById(hands: Hand[], hero: HeroRef, id: string | null): HandCard | null {
  if (!id) return null
  const hand = hands.find(h => h.id === id)
  return hand ? handCard(hand, hero) : null
}

/** `['Js','7h']` -> `J7s`. Null for a hand hero was not shown cards in. */
/**
 * The 169-grid spelling of two cards — 'AKs', 'QQ', 'T9o'.
 *
 * Exported for the hand grid in lib/trends.ts, which needs exactly this and had
 * no business spelling it a second time: a second rank ordering is a grid whose
 * suited half is somebody else'''s.
 */
export function comboOf(cards: string[] | null): string | null {
  if (!cards || cards.length !== 2) return null
  try {
    return comboLabel(cardToInt(cards[0]), cardToInt(cards[1]))
  } catch {
    // cardToInt throws on anything it does not recognise. A reference that
    // cannot name the cards is still a working link.
    return null
  }
}

/**
 * `−9.13bb`, `+2.50bb`, `0bb`.
 *
 * The typographic minus, matching what the coach writes in its sentences — the
 * chip sits directly under the paragraph that mentions the same number, and two
 * spellings of one figure read as two figures.
 */
export function bbText(net: number | null | undefined): string | null {
  if (net == null || !Number.isFinite(net)) return null
  if (Math.abs(net) < 0.005) return '0bb'
  return `${net > 0 ? '+' : '−'}${Math.abs(net).toFixed(2)}bb`
}

/**
 * The chip's text: `#13 · J7s · −9.13bb`.
 *
 * `withTournament` is for a conversation that ranges across several — inside one
 * tournament's thread the name is on every chip and distinguishes nothing.
 */
export function handCardText(card: HandCard, withTournament = false): string {
  const bits = [
    withTournament && card.tournament ? `${card.tournament} #${card.n ?? '?'}` : `#${card.n ?? '?'}`,
    card.cards,
    bbText(card.netBB),
  ]
  return bits.filter(Boolean).join(' · ')
}

/** The same hand spelled out in full, for a tooltip. */
export function handCardTitle(card: HandCard): string {
  const head = [card.tournament, card.n != null ? `#${card.n}` : null].filter(Boolean).join(' ')
  const chips =
    card.netChips != null && card.netChips !== 0
      ? ` (${card.netChips > 0 ? '+' : '−'}${Math.abs(card.netChips).toLocaleString('en-GB')} chips)`
      : ''
  return [head || 'hand', card.cards, bbText(card.netBB)].filter(Boolean).join(' · ') + chips
}
