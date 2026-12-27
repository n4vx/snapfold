// Where this copy of Snapfold lives, for the links it sends by email.
//
// SNAPFOLD_URL is the site; without it, the address Vercel gives the project.
// The admin page is at /admin of any copy, unless SNAPFOLD_ADMIN_URL gives it
// an address of its own (a subdomain starting with "admin." works too, see
// src/main.tsx).

const trim = (s: string) => s.trim().replace(/\/+$/, '')

export function siteUrl(): string {
  if (process.env.SNAPFOLD_URL?.trim()) return trim(process.env.SNAPFOLD_URL)
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL
  if (vercel) return `https://${trim(vercel)}`
  throw new Error('SNAPFOLD_URL is not set')
}

export const adminUrl = (): string =>
  process.env.SNAPFOLD_ADMIN_URL?.trim() ? trim(process.env.SNAPFOLD_ADMIN_URL) : `${siteUrl()}/admin`
