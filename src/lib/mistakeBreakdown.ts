// Where the mistakes were, in one month or across all of them — the two
// breakdowns beside the Trends chart.
//
// Pure: a pass over the flat GradedDecision rows the Trends page already builds
// out of the cached reports (trends.ts). Those reports arrive with his own grade
// corrections and the coach's changed verdicts already applied (finalReports in
// api.ts → applyVerdictOverrides), so a hand he re-graded counts here the way he
// graded it, and these numbers agree with the replayer and the month table.
//
// "Mistake rate" is mistakes / graded decisions in that slice: a street, or a
// stack bucket. Debatable decisions count in the denominator and not the
// numerator — they are graded, and they are not mistakes.
//
// Honesty rule, the same one trends.ts keeps: a slice with fewer than
// MIN_SLICE_DECISIONS graded decisions gets a null rate, never a percentage. A
// month with four river decisions and one mistake is not "25% on the river".
// The row stays, with its count, so the page can say "too few" rather than drop
// the street as if nothing happened there.
//
// The good-decision rate per month is here too, because the Trends cards and
// chart read it month by month and MonthRow (trends.ts) only carries the
// mistake rate. Its rule is monthlyProgress's: null only when nothing was graded
// that month — the month table shows every month however thin, by his request.
import type { GradedDecision } from './trends'

/** Fewest graded decisions a slice needs before its rate is a number. Same floor as trends.ts. */
export const MIN_SLICE_DECISIONS = 30

export interface MistakeSlice {
  key: string
  label: string
  /** Graded decisions in the slice. */
  decisions: number
  mistakes: number
  /** mistakes / decisions × 100, or null under MIN_SLICE_DECISIONS. */
  rate: number | null
}

const monthOf = (t: string) => t.slice(0, 7)

function slice(key: string, label: string, rows: GradedDecision[]): MistakeSlice {
  const mistakes = rows.filter(d => d.verdict === 'mistake').length
  return {
    key,
    label,
    decisions: rows.length,
    mistakes,
    rate: rows.length >= MIN_SLICE_DECISIONS ? (mistakes / rows.length) * 100 : null,
  }
}

/** Only one month's decisions, or all of them when `month` is null. Month is 'YYYY-MM'. */
function inMonth(rows: GradedDecision[], month: string | null): GradedDecision[] {
  return month == null ? rows : rows.filter(d => monthOf(d.t) === month)
}

const STREETS: [string, string][] = [
  ['preflop', 'Preflop'],
  ['flop', 'Flop'],
  ['turn', 'Turn'],
  ['river', 'River'],
]

/** Mistake rate on each street. Always four rows, in street order. */
export function mistakesByStreet(rows: GradedDecision[], month: string | null = null): MistakeSlice[] {
  const r = inMonth(rows, month)
  return STREETS.map(([k, label]) => slice(k, label, r.filter(d => d.street === k)))
}

/**
 * Stack buckets, in big blinds, from `startBB` — hero's stack at the start of
 * the hand, which is what a stored report records. Not the stack at the moment
 * of the decision: the report does not keep that, and within one hand the two
 * rarely cross a bucket boundary.
 */
export const STACK_BUCKETS: { key: string; label: string; lo: number; hi: number }[] = [
  { key: 'sub10', label: 'Under 10 bb', lo: 0, hi: 10 },
  { key: '10-25', label: '10–25 bb', lo: 10, hi: 25 },
  { key: '25-50', label: '25–50 bb', lo: 25, hi: 50 },
  { key: '50+', label: 'Over 50 bb', lo: 50, hi: Infinity },
]

/** Mistake rate by stack depth. Always four rows, shallow to deep. */
export function mistakesByStack(rows: GradedDecision[], month: string | null = null): MistakeSlice[] {
  const r = inMonth(rows, month)
  return STACK_BUCKETS.map(b => slice(b.key, b.label, r.filter(d => d.startBB >= b.lo && d.startBB < b.hi)))
}

export interface MonthGood {
  decisions: number
  good: number
  /** good / decisions × 100; null when nothing was graded that month. */
  rate: number | null
}

/** Share of decisions graded good, per month ('YYYY-MM'). */
export function goodByMonth(rows: GradedDecision[]): Map<string, MonthGood> {
  const out = new Map<string, MonthGood>()
  for (const d of rows) {
    const m = monthOf(d.t)
    const cur = out.get(m) ?? { decisions: 0, good: 0, rate: null }
    cur.decisions++
    if (d.verdict === 'good') cur.good++
    out.set(m, cur)
  }
  for (const v of out.values()) v.rate = v.decisions ? (v.good / v.decisions) * 100 : null
  return out
}

/**
 * The last `n` calendar months ending at `last` ('YYYY-MM'), oldest first.
 * Every month in the run, including ones with no hands — the chart shows a gap
 * there rather than joining two months that were not next to each other.
 */
export function monthWindow(last: string, n: number): string[] {
  const [y, m] = last.split('-').map(Number)
  const out: string[] = []
  for (let k = n - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(y, m - 1 - k, 1))
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

/** The slice with the highest rate, ignoring nulls — for "Highest rate · River 12%". */
export function worstSlice(slices: MistakeSlice[]): MistakeSlice | null {
  let best: MistakeSlice | null = null
  for (const s of slices) if (s.rate != null && (best == null || s.rate > best.rate!)) best = s
  return best
}
