// The URL is the app's state, and the browser is allowed to know it.
//
// Every screen already had an address — `#/replayer/<hand>/<step>?scope=<…>` —
// but the app only ever wrote it with `replaceState`, which overwrites the
// current history entry instead of adding one. So Chrome had exactly one entry
// to show for a whole session and Back left the app entirely. And because every
// row was a `<div onClick>`, there was no link for Chrome to offer "open in new
// tab" on. Both are fixed here rather than in each view, so they cannot drift.
import type { MouseEvent } from 'react'
import { isGame, type Game } from './gameFormat'

/**
 * The places you can go.
 *
 * The coach is not one of them: it is a window you open over wherever you
 * already are, and it was listed here as well, so the app had a Coach tab and a
 * Coach button meaning two different things at once. The calculator is gone
 * because it was never opened.
 *
 * Dashboard, Sessions and Review were one place too — the same question over a
 * career, a night and a tournament — so they are one Report whose grain follows
 * the session picker. See lib/scope.ts.
 */
export type Tab = 'report' | 'trends' | 'replayer' | 'ranges' | 'lessons' | 'quiz'

/**
 * Trends sits next to Report because it is the same question along a different
 * axis — Report says how you play, Trends says how that has been moving.
 */
/**
 * Quiz sits after Lessons: the lessons teach, the quiz checks what stuck.
 */
export const TABS: Tab[] = ['report', 'trends', 'replayer', 'ranges', 'lessons', 'quiz']

/**
 * Addresses that used to be their own tabs.
 *
 * They are in his history and in links the coach has written into the diary, so
 * they land on the report rather than nowhere. The scope in the query still
 * says which slice, so an old `#/review?scope=<file>` opens exactly the
 * tournament report it always did.
 */
const MOVED: Record<string, Tab> = {
  dashboard: 'report',
  sessions: 'report',
  review: 'report',
  coach: 'report',
  calculator: 'report',
}

/**
 * The coach running in its own window, for the second screen.
 *
 * A query flag rather than its own tab, so the popout and the in-app tab are the
 * same route and cannot drift apart. Read before the app mounts: the popout has
 * no top bar, no session picker and no history to load — it only needs the
 * server, which holds the conversation.
 */
export function isPopout(hash = window.location.hash): boolean {
  const [path, query] = hash.replace(/^#\/?/, '').split('?')
  return path.split('/')[0] === 'coach' && /(?:^|&)popout=1(?:&|$)/.test(query ?? '')
}

export interface NavState {
  tab: Tab
  /**
   * Which of the three games the whole app is showing — see lib/gameFormat.ts.
   *
   * In the address rather than only in memory, for the same reason the scope is:
   * a link he sends himself, a refresh, or a Back press has to land on the game
   * he was actually looking at. A dashboard that silently reverts to tournaments
   * on reload is one he cannot trust to still be showing expressos.
   *
   * Null means "whichever he plays most", resolved once the hands are loaded —
   * the app cannot know the answer before then, and writing a guess into the URL
   * would make the guess permanent.
   */
  game: Game | null
  scope: string
  /**
   * The second path segment: whatever the tab is showing one of. A hand id in
   * the replayer, a lesson id in lessons, a topic id in quiz, and in the report
   * the close-calls review (`close`, or `close:<hand>@<step>`) — opaque here. Generic because the address is
   * `#/<tab>/<item>` for both, and giving it a hand-shaped name is how the next
   * tab ends up smuggling its id through a field called handId.
   */
  item: string | null
  step: number
}

export function hrefFor({ tab, game, scope, item, step }: NavState): string {
  let path = `#/${tab}`
  if (tab === 'replayer' && item) path += `/${encodeURIComponent(item)}/${step}`
  if ((tab === 'lessons' || tab === 'quiz' || tab === 'report') && item) path += `/${encodeURIComponent(item)}`
  const query: string[] = []
  // 'latest' is the default, so leaving it out keeps the common URL short
  if (scope !== 'latest') query.push(`scope=${encodeURIComponent(scope)}`)
  // Null is "not chosen yet", which is a state the URL should not fix in place.
  if (game) query.push(`game=${game}`)
  return query.length ? `${path}?${query.join('&')}` : path
}

/**
 * An old `#/coach` link, from when the coach was a tab.
 *
 * Those addresses are in his history and in at least one popout window, and
 * dropping them on the review page with no coach in sight would look like the
 * feature had been deleted. The app opens the coach window instead. The popout
 * flag is excluded: that one is handled before the app mounts.
 */
/**
 * The coach in its own window, addressed.
 *
 * One definition because three places need it: the two buttons that open the
 * window, and the window itself, which rewrites this as the conversation
 * changes so that a refresh lands on the conversation he is actually in. It
 * used to read its scope once and never write one back, so the address stayed
 * frozen on whatever was open at the moment it was popped — and every reload of
 * a window that lives on his second screen all evening went back there.
 */
export function popoutHref(scope: string): string {
  return `#/coach/${encodeURIComponent(scope)}?popout=1`
}

export function wantsCoachDock(hash = window.location.hash): boolean {
  const path = hash.replace(/^#\/?/, '').split('?')[0]
  return path.split('/')[0] === 'coach' && !isPopout(hash)
}

/**
 * Settings and Upload hands have an address but are not tabs: they open over
 * whichever tab he was on, and "Back to report" returns there. So they are asked
 * separately from the NavState, which always names a tab.
 */
export type Panel = 'settings' | 'upload'
export const PANEL_HREF: Record<Panel, string> = { settings: '#/settings', upload: '#/upload' }
export function panelIn(hash = window.location.hash): Panel | null {
  const first = hash.replace(/^#\/?/, '').split(/[/?]/)[0]
  return first === 'settings' || first === 'upload' ? first : null
}

export function parseHash(hash = window.location.hash): NavState {
  const raw = hash.replace(/^#\/?/, '')
  const [path, query] = raw.split('?')
  const parts = path.split('/').filter(Boolean)
  const tab = TABS.includes(parts[0] as Tab) ? (parts[0] as Tab) : MOVED[parts[0]] ?? 'report'
  const item = parts[1] ? decodeURIComponent(parts[1]) : null
  const step = parts[2] ? Math.max(0, parseInt(parts[2], 10) || 0) : 0
  let scope = 'latest'
  let game: Game | null = null
  if (query) {
    const m = query.match(/(?:^|&)scope=([^&]+)/)
    if (m) scope = decodeURIComponent(m[1])
    const g = query.match(/(?:^|&)game=([^&]+)/)
    // Anything that is not one of the three is dropped rather than trusted: an
    // old link, a typo or a renamed game all land on his busiest game, which is
    // a working app rather than an empty one.
    if (g && isGame(decodeURIComponent(g[1]))) game = decodeURIComponent(g[1]) as Game
  }
  return { tab, game, scope, item, step }
}

/**
 * What counts as a different screen, for deciding push vs replace.
 *
 * Step is deliberately absent: stepping through a hand replaces the entry, so
 * Back leaves the hand instead of walking you backwards through forty streets
 * one arrow-press at a time.
 */
export function screenKey({ tab, game, scope, item }: Omit<NavState, 'step'>): string {
  // The report's close calls, one decision at a time (`close:<hand>@<step>`),
  // are one screen: stepping through them rewrites the entry the way stepping
  // through a hand does, so Back leaves the list instead of walking it.
  const it = tab === 'report' && item?.startsWith('close:') ? 'close:*' : item ?? ''
  return `${tab}|${game ?? ''}|${scope}|${it}`
}

/**
 * Wrap an in-app navigation so the browser keeps the clicks that belong to it.
 *
 * cmd/ctrl/shift/middle click fall through untouched — that is the whole reason
 * these rows are anchors, and swallowing them would put us back where we were.
 */
export function navClick(go: () => void) {
  return (e: MouseEvent) => {
    if (e.defaultPrevented) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    go()
  }
}
