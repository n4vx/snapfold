// Which build this page is.
//
// A deploy that went out and a browser still holding the old bundle look
// identical, and "is this the new one?" was otherwise answered by hunting for
// the feature. The top bar prints VERSION; the build time and commit, stamped
// by vite.config.ts, are in its hover for when the number is not enough.
//
// VERSION is bumped by hand, +0.01 with every production deploy — he reads it
// as "v1.01, then v1.02", so it is a plain counter, not semver. Forgetting to
// bump it makes a new deploy claim to be the old one.

export const VERSION = '2.57'
declare const __BUILT_AT__: string
declare const __COMMIT__: string

export const BUILT_AT: string = typeof __BUILT_AT__ === 'string' ? __BUILT_AT__ : ''
export const COMMIT: string = typeof __COMMIT__ === 'string' ? __COMMIT__ : ''

/** "built 5 Oct 01:12 · d45a75f", in his clock — the detail behind the version. */
export function buildDetail(): string {
  if (!BUILT_AT) return ''
  const d = new Date(BUILT_AT)
  const when = d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return `built ${when}${COMMIT ? ` · ${COMMIT}` : ''}`
}
