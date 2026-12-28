// Which rules graded a hand — a version he can read.
//
// Grading used to have one notion of "out of date": the code fingerprint
// (keyFor in server/analyze.mjs). Any edit to a grading file moved it, every
// stored grade read as stale, and the next sync regraded his whole history —
// hours of server time, which is what the plan allows in a month. So a
// one-line fix to how one preflop spot is judged meant regrading thousands of
// hands he never looks at again.
//
// Now a rule change is a new GRADING_VERSION, and nothing is regraded because
// of it. Hands graded from then on carry the new version; older ones keep the
// grades they have and say which version made them — a tag on the tournament
// page, a mark on the hand — with a Regrade button for the ones he cares
// about. He reviews his recent tournaments; old ones are for looking at hands.
//
// The two numbers mean different things:
//   GRADING_VERSION   the rules changed. Old grades are still READABLE, just
//                     made by older rules, and are shown as such. Bump it, add
//                     a line to GRADING_CHANGES. Nothing regrades.
//   ANALYSIS_VERSION  (analysisCache.ts) stored grades can no longer be read
//                     correctly — hand ids changed, steps point at different
//                     actions. That still forces a full regrade, so it is for
//                     breakage only, never for a rule change.
//
// Stamped by toCached (analysisCache.ts), so every report written anywhere —
// the server's grader, the browser's own fill-in — says which rules made it.
// A report with no stamp was graded before versions existed: that is 1.0.

/** The rules hands are graded with today. */
export const GRADING_VERSION = '1.2'

/** What a report with no stamp was graded with. */
export const FIRST_GRADING = '1.0'

/** One line per version, newest last — shown beside an older tag. */
export const GRADING_CHANGES: { version: string; note: string }[] = [
  { version: '1.0', note: 'Grading as it stood on 20 December 2026.' },
  { version: '1.1', note: 'A free check in the big blind after limps is good, not debatable (raise only with JJ+, AQs+, AKo).' },
  { version: '1.2', note: 'First to act before the flop, the pot and the price count the blinds and antes. Heads-up, just calling from the small blind is debatable, not a mistake.' },
]

/** The version a stored report was graded with. */
export function gradingOf(report: object | null | undefined): string {
  // Any report shape: a cached one declares the field, a report read back
  // through fromCached carries it without declaring it.
  return (report as { grading?: string } | null | undefined)?.grading || FIRST_GRADING
}

/** Compare two versions like 1.2 and 1.10, numerically. */
export function compareGrading(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d
  }
  return 0
}

/** Graded by older rules than today's. */
export const isOlderGrading = (v: string): boolean => compareGrading(v, GRADING_VERSION) < 0

/** The oldest version among some reports — what a tournament as a whole is graded with. */
export function oldestGrading(reports: Iterable<object | null | undefined>): string | null {
  let oldest: string | null = null
  for (const r of reports) {
    if (!r) continue
    const v = gradingOf(r)
    if (oldest == null || compareGrading(v, oldest) < 0) oldest = v
  }
  return oldest
}

/** What changed after `since`, for the tooltip on an older tag. */
export function changesSince(since: string): string[] {
  return GRADING_CHANGES.filter(c => compareGrading(c.version, since) > 0).map(c => `${c.version}: ${c.note}`)
}
