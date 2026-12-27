// Which slice of the history the app is looking at, and at what grain.
//
// There used to be three tabs answering "how did I do" over three different
// spans — the dashboard over a career, sessions over a night, review over one
// tournament — plus a picker in the top bar that narrowed some of them and not
// others. Four controls for one question, and the app had to paper over it:
// picking a tournament on the dashboard silently threw you onto the review tab,
// because narrowing a career view to one tournament changed almost nothing.
//
// So the picker is the only control now, and its grain decides which report you
// get. Picking a tournament means "show me that tournament", which is what it
// always meant.
import type { HeroRef } from './hero'
import { entriesIn, findEntry, type TournamentEntry } from './tournamentEntry'
import type { Session } from './session'
import type { Hand } from './types'

/** A night is prefixed; a tournament is just its history file. */
export const NIGHT = 'night:'

export type Scope = string

export type Resolved =
  | { kind: 'all' }
  | { kind: 'night'; session: Session }
  /**
   * One buy-in, not one file. Bust a re-entry event and play it again and the
   * file holds two runs; they are two tournaments to everything downstream —
   * see lib/tournamentEntry.ts.
   */
  | { kind: 'tournament'; file: string; entry: TournamentEntry }

export const nightScope = (id: string): Scope => NIGHT + id

/**
 * What the scope string actually points at.
 *
 * Falls back to the career view rather than to an error: a scope can name a
 * tournament that has since been archived, or a night that no longer groups the
 * same way, and neither is worth a broken screen.
 */
export function resolveScope(
  scope: Scope,
  sessions: Session[],
  latestEntryId: string | null,
  hands: Hand[] = [],
  hero: HeroRef = null
): Resolved {
  if (scope === 'all') return { kind: 'all' }
  if (scope.startsWith(NIGHT)) {
    const id = scope.slice(NIGHT.length)
    const session = sessions.find(s => s.id === id)
    return session ? { kind: 'night', session } : { kind: 'all' }
  }
  const want = scope === 'latest' ? latestEntryId : scope
  if (!want) return { kind: 'all' }
  const entry = findEntry(hands, hero, want)
  // An id that resolves to nothing falls back to the career view rather than to
  // an error: a scope can name a tournament that has since been archived, and a
  // link from before re-entries were split names a file that now has two runs
  // in it — the first of which keeps the bare file as its id, so it still hits.
  return entry ? { kind: 'tournament', file: entry.file, entry } : { kind: 'all' }
}

/** The history files in scope, or null for "everything". */
export function filesFor(r: Resolved): string[] | null {
  if (r.kind === 'all') return null
  if (r.kind === 'night') return r.session.files
  return [r.file]
}

/**
 * The coach thread this slice of history belongs to.
 *
 * A conversation about last night and a conversation about one tournament are
 * different conversations, and both should be there when he comes back to them —
 * so the thread is named after the thing, not opened fresh each time.
 *
 * The spelling has to match SCOPES in server/coach/memory.mjs, because this
 * string *is* the thread's file name once it gets there. CoachPanel builds a
 * hand's scope the same way, for the same reason.
 *
 * Null for the career view: "everything you have played" is not a subject, it is
 * the absence of one, and the coach already has a general thread for that.
 */
export function coachScopeFor(r: Resolved): string | null {
  if (r.kind === 'night') return `session_${threadSafe(r.session.id)}`
  // The entry id, which for a tournament played once IS the file — so every
  // conversation he has already had about one still opens.
  if (r.kind === 'tournament') return `tournament_${threadSafe(r.entry.id)}`
  return null
}

/**
 * The conversation about one hand.
 *
 * Here rather than spelled out wherever a button needs it: the string IS the
 * file the coach stores the thread in (`SCOPES.hand` in server/coach/memory.mjs),
 * so a second spelling of this flattening is a second, empty conversation about
 * a hand he has already discussed.
 */
export const coachScopeForHand = (id: string): string => `hand_${threadSafe(id)}`

/**
 * Where "Open in coach" on a hand should land, given what the coach has open.
 *
 * Normally the hand's own conversation. But if the coach is already on the
 * tournament that hand was played in — or the night — the question he has about
 * it is a follow-up to that conversation, not a new one. The open thread follows
 * the replayer, so bringing it forward is enough: the hand is already the one
 * it is looking at. Starting a fresh hand thread instead split one review into
 * two and left the coach without everything it had just said.
 */
export function coachScopeForHandIn(
  current: string | null,
  handId: string,
  hands: Hand[],
  hero: HeroRef,
  sessions: Session[]
): string {
  const own = coachScopeForHand(handId)
  if (!current || current === own) return own
  const hand = hands.find(h => h.id === handId)
  if (!hand) return own
  if (current.startsWith('tournament_')) {
    const entry = entriesIn(
      hands.filter(h => h.file === hand.file),
      hero
    ).find(e => e.hands.some(h => h.id === handId))
    if (entry && coachScopeFor({ kind: 'tournament', file: entry.file, entry }) === current) return current
  }
  if (current.startsWith('session_')) {
    const session = sessions.find(s => s.hands.some(h => h.id === handId))
    if (session && coachScopeFor({ kind: 'night', session }) === current) return current
  }
  return own
}

/** Same flattening the coach applies to a thread name. Lossy, and not reversed. */
const threadSafe = (s: string): string => s.replace(/[^\w.-]/g, '_')
