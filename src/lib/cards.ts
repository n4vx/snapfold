// Card model: integer 0..51, rank = c >> 2 (0 = deuce … 12 = ace), suit = c & 3.
export const RANK_CHARS = '23456789TJQKA'
export const SUIT_CHARS = 'shdc'

export const SUIT_SYMBOL: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' }
// 4-color deck, standard poker-tool convention
export const SUIT_COLOR: Record<string, string> = {
  s: 'var(--suit-spade)',
  h: 'var(--suit-heart)',
  d: 'var(--suit-diamond)',
  c: 'var(--suit-club)',
}

export function cardToInt(card: string): number {
  const r = RANK_CHARS.indexOf(card[0])
  const s = SUIT_CHARS.indexOf(card[1])
  if (r < 0 || s < 0) throw new Error(`bad card: ${card}`)
  return r * 4 + s
}

export function intToCard(c: number): string {
  return RANK_CHARS[c >> 2] + SUIT_CHARS[c & 3]
}

export function rankOf(c: number): number {
  return c >> 2
}

export function suitOf(c: number): number {
  return c & 3
}

export const FULL_DECK: number[] = Array.from({ length: 52 }, (_, i) => i)

/** 169-grid label for two hole cards, e.g. "AKs", "T9o", "88" */
export function comboLabel(a: number, b: number): string {
  const ra = a >> 2, rb = b >> 2
  const hi = Math.max(ra, rb), lo = Math.min(ra, rb)
  if (hi === lo) return RANK_CHARS[hi] + RANK_CHARS[lo]
  const suited = (a & 3) === (b & 3)
  return RANK_CHARS[hi] + RANK_CHARS[lo] + (suited ? 's' : 'o')
}
