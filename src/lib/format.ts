// Money and counts, printed the way they read on screen.
//
// Small and shared: a euro figure formatted one way in the report and another in
// the picker reads as two different numbers about the same tournament. The minus
// is U+2212, not a hyphen — it aligns under digits.
export function fmtMoney(n: number): string {
  const sign = n < 0 ? '−' : n > 0 ? '+' : ''
  return `${sign}${Math.abs(n).toFixed(2)}€`
}

export function fmtChips(n: number): string {
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M'
  if (Math.abs(n) >= 10_000) return (n / 1000).toFixed(1) + 'k'
  return Math.round(n).toLocaleString('en-US')
}

export function fmtAmount(n: number, currency: 'chips' | '€'): string {
  return currency === '€' ? n.toFixed(2) + '€' : fmtChips(n)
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
