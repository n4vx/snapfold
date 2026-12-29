// Which poker site is on screen, when an account holds hands from more than one.
//
// One at a time, on purpose. Winamax pays in euros, the others in dollars, and
// every total in this app is a plain sum, so showing both together would print a
// number that is neither. Switching is in Settings; the browser filters once in
// App.tsx and the coach once in online/lib/coach.ts, both through onSite().
//
// The choice is a cookie rather than localStorage so that the coach's requests
// carry it: the coach must read the same hands the screen shows.
import type { Hand, HistoryData, TournamentSummary } from './types'

export type Site = 'winamax' | 'ggpoker' | 'coinpoker'
export const SITES: Site[] = ['winamax', 'ggpoker', 'coinpoker']
export const SITE_NAME: Record<Site, string> = { winamax: 'Winamax', ggpoker: 'GGPoker', coinpoker: 'CoinPoker' }
/** What its cash and results are in. CoinPoker's USDT is shown as dollars. */
export const SITE_MONEY: Record<Site, '€' | '$'> = { winamax: '€', ggpoker: '$', coinpoker: '$' }
export const SITE_COOKIE = 'snapfold_site'

export const isSite = (s: unknown): s is Site => (SITES as unknown[]).includes(s)
export const siteOfHand = (h: Pick<Hand, 'site'>): Site => (isSite(h.site) ? h.site : 'winamax')
const siteOfSummary = (t: TournamentSummary): Site => (isSite(t.site) ? t.site : 'winamax')

/** The sites this history has hands from. */
export const sitesIn = (hands: Pick<Hand, 'site'>[]): Site[] => SITES.filter(s => hands.some(h => siteOfHand(h) === s))

/** The one asked for when there are hands from it; otherwise the one played most. */
export function pickSite(hands: Pick<Hand, 'site'>[], wanted: unknown): Site {
  const there = sitesIn(hands)
  if (isSite(wanted) && there.includes(wanted)) return wanted
  if (there.length < 2) return there[0] ?? 'winamax'
  const count = (s: Site) => hands.filter(h => siteOfHand(h) === s).length
  return there.reduce((most, s) => (count(s) > count(most) ? s : most))
}

/** One site's part of a history: its hands, its results, and the names played under there. */
export function onSite<T extends Pick<HistoryData, 'hands' | 'tournaments' | 'heroNames'>>(data: T, site: Site): T {
  if (data.hands.every(h => siteOfHand(h) === site) && data.tournaments.every(t => siteOfSummary(t) === site)) return data
  const hands = data.hands.filter(h => siteOfHand(h) === site)
  const names = new Set(hands.map(h => h.heroName))
  const heroNames = data.heroNames.filter(n => names.has(n))
  return { ...data, hands, tournaments: data.tournaments.filter(t => siteOfSummary(t) === site), heroNames, heroName: heroNames[0] ?? null }
}
