// Outs & draw probabilities — exact enumeration over unseen cards.
import { FULL_DECK, intToCard } from './cards'
import { evaluate7, categoryOf, CAT_NAMES } from './evaluator'

export interface OutGroup {
  toCategory: string
  outs: number
  cards: string[]
  pctNext: number
  pctByRiver: number | null
}

/**
 * For flop (3 board cards) or turn (4): which unseen cards improve the hand
 * category, grouped by the category they make.
 */
export function improvementOuts(hero: number[], board: number[]): OutGroup[] {
  if (board.length < 3 || board.length >= 5) return []
  const known = new Set([...hero, ...board])
  const unseen = FULL_DECK.filter(c => !known.has(c))
  const currentCat = categoryOf(evaluate7([...hero, ...board]))

  const groups = new Map<number, number[]>()
  for (const c of unseen) {
    const cat = categoryOf(evaluate7([...hero, ...board, c]))
    if (cat > currentCat) {
      if (!groups.has(cat)) groups.set(cat, [])
      groups.get(cat)!.push(c)
    }
  }

  const nUnseen = unseen.length // 47 on flop, 46 on turn
  const result: OutGroup[] = []
  for (const [cat, cards] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
    const o = cards.length
    const pctNext = (o / nUnseen) * 100
    const pctByRiver =
      board.length === 3
        ? (1 - ((nUnseen - o) / nUnseen) * ((nUnseen - 1 - o) / (nUnseen - 1))) * 100
        : null
    result.push({
      toCategory: CAT_NAMES[cat],
      outs: o,
      cards: cards.map(intToCard),
      pctNext,
      pctByRiver,
    })
  }
  return result
}

export interface RunoutOdds {
  category: string
  /** Exact chance this is the hand you show down. Categories are exclusive. */
  pct: number
  /** Cards that get there with the very next card; null when only runners do. */
  outs: number | null
  pctNext: number | null
  /** True when no single card gets there — a backdoor. */
  runnerOnly: boolean
  current: boolean
}

/**
 * What you actually end up with, by exact enumeration of every runout.
 *
 * This answers the question people mean when they ask "what are my odds of a
 * flush": not "will I hit one of my nine outs", but "how often do I show down a
 * flush". The difference is real — the outs-based figure counts a runout twice
 * when both cards are outs, ignores the times an out arrives and the river then
 * beats it, and cannot see a backdoor at all.
 *
 * 1,081 runouts from the flop and 46 from the turn, so it is exact and cheap.
 */
export function runoutOdds(hero: number[], board: number[]): RunoutOdds[] {
  if (board.length < 3 || board.length >= 5) return []
  const known = new Set([...hero, ...board])
  const unseen = FULL_DECK.filter(c => !known.has(c))
  const currentCat = categoryOf(evaluate7([...hero, ...board]))

  const counts = new Array(CAT_NAMES.length).fill(0)
  let total = 0
  const buf = [...hero, ...board, 0, 0]
  if (board.length === 3) {
    for (let i = 0; i < unseen.length; i++) {
      for (let j = i + 1; j < unseen.length; j++) {
        buf[buf.length - 2] = unseen[i]
        buf[buf.length - 1] = unseen[j]
        counts[categoryOf(evaluate7(buf))]++
        total++
      }
    }
  } else {
    const one = [...hero, ...board, 0]
    for (const c of unseen) {
      one[one.length - 1] = c
      counts[categoryOf(evaluate7(one))]++
      total++
    }
  }

  const byOuts = new Map(improvementOuts(hero, board).map(o => [o.toCategory, o]))
  const rows: RunoutOdds[] = []
  for (let cat = CAT_NAMES.length - 1; cat >= 0; cat--) {
    if (!counts[cat]) continue
    const name = CAT_NAMES[cat]
    const o = byOuts.get(name)
    rows.push({
      category: name,
      pct: (counts[cat] / total) * 100,
      outs: o ? o.outs : null,
      pctNext: o ? o.pctNext : null,
      runnerOnly: !o && cat > currentCat,
      current: cat === currentCat,
    })
  }
  return rows
}

export interface Fact { label: string; value: string }

/** Static preflop probabilities relevant to the hero's exact hand. */
export function preflopFacts(hero: number[]): Fact[] {
  const [a, b] = hero
  const ra = a >> 2, rb = b >> 2
  const pair = ra === rb
  const suited = (a & 3) === (b & 3)
  const gap = Math.abs(ra - rb)
  const facts: Fact[] = []
  if (pair) {
    facts.push({ label: 'Flop a set or better', value: '11.8%' })
    facts.push({ label: 'Set by the river', value: '19%' })
    facts.push({ label: 'Vs two overcards (flip)', value: '~52–55%' })
  } else {
    facts.push({ label: 'Pair at least one card on flop', value: '32.4%' })
    facts.push({ label: 'Pair by the river', value: '~49%' })
    if (suited) {
      facts.push({ label: 'Flop a flush', value: '0.8%' })
      facts.push({ label: 'Flop a flush draw', value: '10.9%' })
      facts.push({ label: 'Flush by the river', value: '6.4%' })
    }
    if (gap === 1) {
      facts.push({ label: 'Flop OESD or better (connector)', value: '~10%' })
      facts.push({ label: 'Straight by the river (max connector)', value: '~9%' })
    }
  }
  return facts
}

/**
 * Does the price settle this decision, or is it only a floor?
 *
 * Pot odds answer "is this call profitable" exactly when no further betting can
 * follow: the money is in and the cards decide it. Anywhere else the comparison
 * is a floor — clearing it is necessary, not sufficient — because you still have
 * to realise the equity through streets where you can be bet off the hand, and
 * position and later value are not in the number.
 *
 * Every surface used to decide this for itself, which is how four of them ended
 * up disagreeing: the panel drew a bar sweeping past a needle labelled "need",
 * the advice text said "you need X% equity" on any street, and a river call —
 * where the price really is the whole answer — was hedged as if streets were
 * still to come.
 *
 * The river approximation: a call there ends the hand, bar the rare multiway
 * spot with a player behind who can still raise. Treating it as decisive is
 * right far more often than treating it as open.
 */
export function priceDecides(street: string, allIn: boolean): boolean {
  return allIn || street === 'river'
}

export function potOdds(toCall: number, pot: number): { pct: number; ratio: string } {
  const pct = (toCall / (pot + toCall)) * 100
  return { pct, ratio: `${(pot / toCall).toFixed(1)} : 1` }
}
