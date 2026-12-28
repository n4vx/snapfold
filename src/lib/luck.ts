// All-in EV ("run good/bad") analysis — compares hero's equity at the moment
// everyone is committed to the pot against what actually happened on the runout.
import type { Hand } from './types'
import { heroAliases, heroIn, type HeroRef } from './hero'
import { buildReplay, dealtIn } from './replay'
import { cardToInt } from './cards'
import { computeEquity } from './equity'

export interface AllInLuck {
  handId: string
  street: string
  equity: number
  potBB: number
  expectedBB: number
  actualBB: number
  heroCards: string[]
  villainCards: string[][]
}

export interface LuckSummary {
  items: AllInLuck[]
  totalExpectedBB: number
  totalActualBB: number
  diffBB: number
  /**
   * The oldest showdown looked at, when older ones were left out to keep this
   * fast; null when every showdown was. Anything placing these items on a
   * calendar needs it — a month before this point is not "no all-ins", it is
   * "not measured", and the two must not render the same.
   */
  coveredFrom: string | null
}

const MAX_HANDS = 200
const ITERS = 8000

export async function computeLuck(hands: Hand[], hero: HeroRef): Promise<LuckSummary> {
  const aliases = heroAliases(hero)
  // cheap pre-filter: hero must have reached a real showdown (≥2 hands shown)
  // before we do any replay/equity work
  const showdowns = hands
    .filter(h => {
      const name = heroIn(h, aliases)
      return (
        !!name &&
        // Cashed out: the room paid the odds, so there was no luck in it.
        !h.cashouts?.some(c => c.player === name) &&
        h.bb > 0 &&
        h.totalPot != null &&
        h.showdown.length >= 2 &&
        h.showdown.some(s => s.player === name && s.cards.length === 2)
      )
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  const candidates = showdowns.slice(0, MAX_HANDS)
  const coveredFrom =
    showdowns.length > MAX_HANDS ? candidates[candidates.length - 1].timestamp : null

  const items: AllInLuck[] = []

  for (const hand of candidates) {
    // Non-null by construction: the filter above kept only hands hero played.
    const heroName = hand.heroName!
    const snaps = buildReplay(hand)
    const shown = new Map(hand.showdown.map(s => [s.player, s.cards]))
    // Without this a sitting-out seat counts as a live villain who is not
    // all-in, so `allVillainsAllIn` is never true and the hand is skipped
    // entirely — the phantom hides a real all-in rather than inventing one.
    const dealt = dealtIn(hand)

    // first point where hero is still live and either hero, or every other
    // live player, is committed all-in — and we actually have revealed hands
    // for hero plus at least one live opponent to price the pot
    const target = snaps.find(snap => {
      if (snap.folded.includes(heroName)) return false
      const liveVillains = hand.seats
        .map(s => s.name)
        .filter(n => n !== heroName && dealt.has(n) && !snap.folded.includes(n))
      if (!liveVillains.length) return false
      const heroAllIn = snap.allIn.includes(heroName)
      const allVillainsAllIn = liveVillains.every(n => snap.allIn.includes(n))
      if (!heroAllIn && !allVillainsAllIn) return false
      const revealedLiveVillains = liveVillains.filter(n => shown.has(n))
      return shown.has(heroName) && revealedLiveVillains.length >= 1
    })
    if (!target) continue

    const heroCards = shown.get(heroName)
    if (!heroCards || heroCards.length !== 2) continue

    const liveVillains = hand.seats
      .map(s => s.name)
      .filter(n => n !== heroName && dealt.has(n) && !target.folded.includes(n))
    const villainCards = liveVillains
      .map(n => shown.get(n))
      .filter((c): c is string[] => !!c && c.length === 2)
    if (!villainCards.length) continue

    const heroInts = heroCards.map(cardToInt)
    const boardInts = target.board.map(cardToInt)
    const villainSpecs = villainCards.map(vc => ({ hand: vc.map(cardToInt) as [number, number] }))

    const result = await computeEquity(heroInts, boardInts, villainSpecs, ITERS)

    const potBB = hand.totalPot! / hand.bb
    const expectedBB = result.equity * potBB
    const actualBB = hand.winners
      .filter(w => w.player === heroName)
      .reduce((s, w) => s + w.amount, 0) / hand.bb

    items.push({
      handId: hand.id,
      street: target.street,
      equity: result.equity,
      potBB,
      expectedBB,
      actualBB,
      heroCards,
      villainCards,
    })
  }

  const totalExpectedBB = items.reduce((s, i) => s + i.expectedBB, 0)
  const totalActualBB = items.reduce((s, i) => s + i.actualBB, 0)

  return {
    items,
    totalExpectedBB,
    totalActualBB,
    diffBB: totalActualBB - totalExpectedBB,
    coveredFrom,
  }
}
