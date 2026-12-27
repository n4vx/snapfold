// Fast 7-card hand evaluator. Returns a number — higher is better.
// Score layout: category << 20 | tiebreak. Categories:
export const CAT = {
  HIGH: 0, PAIR: 1, TWO_PAIR: 2, TRIPS: 3, STRAIGHT: 4,
  FLUSH: 5, FULL_HOUSE: 6, QUADS: 7, STRAIGHT_FLUSH: 8,
} as const

export const CAT_NAMES = [
  'High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
]

/** Highest straight top-rank in a rank bitmask, or -1. Wheel returns 3 (five-high). */
function bestStraight(mask: number): number {
  for (let hi = 12; hi >= 4; hi--) {
    const window = 0b11111 << (hi - 4)
    if ((mask & window) === window) return hi
  }
  // wheel: A,2,3,4,5
  const wheel = (1 << 12) | 0b1111
  if ((mask & wheel) === wheel) return 3
  return -1
}

/** Keep only the n highest set bits of a mask. */
function topBits(mask: number, n: number): number {
  let out = 0, count = 0
  for (let r = 12; r >= 0 && count < n; r--) {
    if (mask & (1 << r)) { out |= 1 << r; count++ }
  }
  return out
}

export function evaluate7(cards: number[]): number {
  const rankCount = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  const suitCount = [0, 0, 0, 0]
  let rankMask = 0
  for (const c of cards) {
    rankCount[c >> 2]++
    suitCount[c & 3]++
    rankMask |= 1 << (c >> 2)
  }

  let flushSuit = -1
  for (let s = 0; s < 4; s++) if (suitCount[s] >= 5) flushSuit = s
  if (flushSuit >= 0) {
    let flushMask = 0
    for (const c of cards) if ((c & 3) === flushSuit) flushMask |= 1 << (c >> 2)
    const sf = bestStraight(flushMask)
    if (sf >= 0) return (CAT.STRAIGHT_FLUSH << 20) | sf
    // note: quads/full house impossible when 5+ of one suit in 7 cards? Not true —
    // 7 cards can hold a flush AND a full house? 5 same suit + 2 others: pairs only.
    // A full house needs 3+2 of ranks; with 5 cards of one suit all distinct ranks,
    // max count of any rank is 3 (1 in flush + 2 off-suit) — trips + pair possible!
    // So check quads/boat before returning flush.
    const boat = quadsOrBoat(rankCount)
    if (boat > (CAT.FLUSH << 20)) return boat
    return (CAT.FLUSH << 20) | topBits(flushMask, 5)
  }

  const qb = quadsOrBoat(rankCount)
  if (qb >= 0 && qb >= (CAT.FULL_HOUSE << 20)) return qb

  const st = bestStraight(rankMask)
  if (st >= 0) return (CAT.STRAIGHT << 20) | st

  if (qb >= 0) return qb // trips / two pair / pair from helper? helper only returns quads/boat

  // pairs / trips / high card
  let trips = -1
  const pairs: number[] = []
  for (let r = 12; r >= 0; r--) {
    if (rankCount[r] === 3 && trips < 0) trips = r
    else if (rankCount[r] >= 2) pairs.push(r)
  }
  if (trips >= 0) {
    const kickers = topBits(rankMask & ~(1 << trips), 2)
    return (CAT.TRIPS << 20) | (trips << 13) | kickers
  }
  if (pairs.length >= 2) {
    const p1 = pairs[0], p2 = pairs[1]
    const kicker = topBits(rankMask & ~(1 << p1) & ~(1 << p2), 1)
    return (CAT.TWO_PAIR << 20) | (((1 << p1) | (1 << p2)) << 4) | (kicker ? 31 - Math.clz32(kicker) : 0)
  }
  if (pairs.length === 1) {
    const p = pairs[0]
    const kickers = topBits(rankMask & ~(1 << p), 3)
    return (CAT.PAIR << 20) | (p << 13) | kickers
  }
  return (CAT.HIGH << 20) | topBits(rankMask, 5)
}

/** Returns quads or full-house score, or -1 if neither. */
function quadsOrBoat(rankCount: number[]): number {
  let quad = -1, trips = -1, trips2 = -1, pair = -1
  for (let r = 12; r >= 0; r--) {
    if (rankCount[r] === 4) quad = quad < 0 ? r : quad
    else if (rankCount[r] === 3) { if (trips < 0) trips = r; else if (trips2 < 0) trips2 = r }
    else if (rankCount[r] === 2 && pair < 0) pair = r
  }
  if (quad >= 0) {
    let kicker = -1
    for (let r = 12; r >= 0; r--) if (r !== quad && rankCount[r] > 0) { kicker = r; break }
    return (CAT.QUADS << 20) | (quad << 4) | Math.max(kicker, 0)
  }
  const boatPair = Math.max(trips2, pair)
  if (trips >= 0 && boatPair >= 0) return (CAT.FULL_HOUSE << 20) | (trips << 4) | boatPair
  return -1
}

export function categoryOf(score: number): number {
  return score >> 20
}

export function evaluateBest(hole: number[], board: number[]): number {
  return evaluate7([...hole, ...board])
}
