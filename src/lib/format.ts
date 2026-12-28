// Money and counts, printed the way they read on screen.
//
// Small and shared: a euro figure formatted one way in the report and another in
// the picker reads as two different numbers about the same tournament. The minus
// is U+2212, not a hyphen — it aligns under digits.

import type { Currency } from './types'

/** Unsigned money, the symbol on the side each currency puts it. */
export const money = (n: number, currency: Currency = shown): string =>
  currency === '$' ? `$${n.toFixed(2)}` : `${n.toFixed(2)}€`

/**
 * The money of the site on screen, for totals, which come with no hand to ask.
 *
 * One value for the page because only one site is ever shown (lib/site.ts). Set
 * by App.tsx. Browser only: a server answers several accounts at once and must
 * pass the hand's own currency instead.
 */
let shown: Currency = '€'
export const showMoneyIn = (c: '€' | '$') => {
  shown = c
}
export const moneySign = () => shown

export function fmtMoney(n: number, currency: Currency = shown): string {
  const sign = n < 0 ? '−' : n > 0 ? '+' : ''
  return `${sign}${money(Math.abs(n), currency)}`
}

export function fmtChips(n: number): string {
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (Math.abs(n) >= 10_000) return (n / 1000).toFixed(1) + 'k'
  return Math.round(n).toLocaleString('en-US')
}

export function fmtAmount(n: number, currency: Currency): string {
  return currency === 'chips' ? fmtChips(n) : money(n, currency)
}

export function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function fmtPct(n: number, digits = 1): string {
  return n.toFixed(digits) + '%'
}
