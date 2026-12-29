// A session is a night, not a date.
//
// He starts around 21:00 and plays past midnight, so a calendar day cuts one
// sitting in half and reports it as two. Shifting the clock back before taking
// the date fixes that: everything from 07:00 one morning to 06:59 the next
// belongs to the night that started on the earlier date.
//
// 07:00 is not a guess. Across the history he has never played between 02:00
// and 20:59, so the boundary sits in a gap several hours wide on both sides and
// cannot split a sitting. It also handles the case he named — starting at 01:00
// with nothing earlier that evening still belongs to the previous night.
//
// Cash and tournaments never share a session. They are different games with
// different correct play, and pooling them makes every aggregate meaningless;
// a night with both produces two sessions.
import type { Hand } from './types'
import type { HeroRef } from './hero'
import { findEntry } from './tournamentEntry'

/** Hour of the morning a new session may begin. Before this, it is last night. */
export const SESSION_CUTOFF_HOUR = 7

export type SessionKind = 'tournament' | 'cash'

export interface Session {
  /** `<night>|<kind>` — unique, stable, and safe in a URL. */
  id: string
  /** The date the night started, `YYYY-MM-DD`, local time. */
  night: string
  kind: SessionKind
  /** "7–8 Aug 2026" when it crossed midnight, "7 Aug 2026" when it did not. */
  label: string
  hands: Hand[]
  /** First and last hand, as timestamps. */
  start: string
  end: string
  /** Distinct history files, which for tournaments is one per tournament. */
  files: string[]
}

const pad = (n: number) => String(n).padStart(2, '0')
const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/**
 * The night a hand belongs to, as a local `YYYY-MM-DD`.
 *
 * Deliberately built from local date parts rather than an ISO slice: toISOString
 * is UTC, and for a player two hours ahead of it every hand before 02:00 would
 * land on the wrong night — the exact hands this function exists to place.
 */
export function nightOf(timestamp: string): string | null {
  const t = new Date(timestamp)
  if (Number.isNaN(t.getTime())) return null
  const shifted = new Date(t.getTime() - SESSION_CUTOFF_HOUR * 3600_000)
  return dateKey(shifted)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * "7–8 Aug 2026", or "7 Aug 2026" when the night stayed inside one date.
 *
 * Anchored on the *night*, not on the first hand. A sitting that does not begin
 * until 00:15 still belongs to the evening before, so it reads "1–2 Aug" — which
 * is how he refers to it — where labelling from the hands alone would call it
 * "2 Aug" and collide with the genuine 2 Aug session in the same list.
 */
export function sessionLabel(night: string, last: string): string {
  const [y, m, d] = night.split('-').map(Number)
  const a = new Date(y, m - 1, d)
  const b = new Date(last)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 'unknown'
  if (dateKey(a) === dateKey(b)) return `${a.getDate()} ${MONTHS[a.getMonth()]} ${b.getFullYear()}`
  // Same month is the common case and reads better without repeating it.
  const left = a.getMonth() === b.getMonth() ? `${a.getDate()}` : `${a.getDate()} ${MONTHS[a.getMonth()]}`
  return `${left}–${b.getDate()} ${MONTHS[b.getMonth()]} ${b.getFullYear()}`
}

export const kindOf = (h: Hand): SessionKind => (h.gameType === 'tournament' ? 'tournament' : 'cash')

/**
 * Every session in the history, oldest first.
 *
 * Hands with an unreadable timestamp are dropped rather than bucketed into a
 * fake night — a session that silently contains hands from nowhere is worse
 * than one that is missing them.
 */
export function groupSessions(hands: Hand[]): Session[] {
  const byId = new Map<string, Hand[]>()
  for (const h of hands) {
    const night = nightOf(h.timestamp)
    if (!night) continue
    // The site is named for the others only: conversations are filed under this id, and
    // every Winamax one already has the short form.
    const id = `${night}|${kindOf(h)}${h.site === 'ggpoker' ? '|gg' : h.site === 'coinpoker' ? '|cp' : ''}`
    const list = byId.get(id)
    if (list) list.push(h)
    else byId.set(id, [h])
  }

  const sessions: Session[] = []
  for (const [id, list] of byId) {
    const sorted = [...list].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    const [night, kind] = id.split('|') as [string, SessionKind]
    sessions.push({
      id,
      night,
      kind,
      label: sessionLabel(night, sorted[sorted.length - 1].timestamp),
      hands: sorted,
      start: sorted[0].timestamp,
      end: sorted[sorted.length - 1].timestamp,
      files: [...new Set(sorted.map(h => h.file))],
    })
  }
  return sessions.sort((a, b) => a.start.localeCompare(b.start))
}

/**
 * One tournament, in the shape everything that reviews a night already reads.
 *
 * A night is the unit the review machinery was built around, and a tournament is
 * a subset of one. Rather than write a second implementation of "how did this go"
 * at the smaller grain — which is how the screen and the coach come to disagree
 * about the same tournament — the tournament is handed to sessionStats as a
 * session of its own, and gets the same aggregate, the same baseline, the same
 * verdict tally and the same ranked list of what it cost.
 *
 * `start` being the tournament's first hand is what makes the baseline mean
 * "the 300 hands he came in on", exactly as the tournament report page computes
 * it. `night` and `kind` are the real ones: it is a real tournament, played on a
 * real night, and only its boundaries are narrower.
 */
export function tournamentSession(allHands: Hand[], id: string, hero: HeroRef = null): Session | null {
  // `id` is an ENTRY id, so a file he busted and re-entered gives two sessions
  // rather than one that starts over halfway through — see tournamentEntry.ts.
  const entry = findEntry(allHands, hero, id)
  if (!entry) return null
  const hands = entry.hands
  const first = hands[0]
  const last = hands[hands.length - 1]
  const night = nightOf(first.timestamp)
  return {
    id: entry.id,
    night: night ?? '',
    kind: kindOf(first),
    label: entry.label,
    hands,
    start: first.timestamp,
    end: last.timestamp,
    files: [entry.file],
  }
}

/** The session a given hand belongs to, for deep-linking from a hand. */
export function sessionIdOf(h: Hand): string | null {
  const night = nightOf(h.timestamp)
  return night ? `${night}|${kindOf(h)}` : null
}
