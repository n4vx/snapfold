// One tournament file can hold more than one go at the tournament.
//
// Bust a re-entry event and buy in again and Winamax keeps writing to the same
// file under the same tournament id, so the app read two separate runs as one:
// a stack chart that fell to nothing and jumped back to twenty thousand, stats
// pooled across two different games, and a "what it cost" list mixing hands from
// a run that ended with hands from a run that had not started.
//
// Splitting them needs a signal, and the obvious one is wrong. "Hero has more
// chips than he ended the last hand with" fires constantly in knockout formats,
// where part of a bounty lands in your stack: measured across his history, 20 of
// 30 files, with jumps of +50, +100, +125. Chips genuinely do appear between
// hands here.
//
// What does not happen twice in one run is a FULL STARTING STACK appearing after
// the stack was gone. That is a buy-in, and it is the only thing that is. Both
// halves are load-bearing — the size of the jump alone would catch a bounty on a
// big stack, and an empty stack alone would catch a bust with no re-entry after
// it (there is no "after": the file ends).
import { handStats } from './stats'
import type { HeroRef } from './hero'
import type { Hand, TournamentSummary, TournamentSummaryEntry } from './types'

export interface TournamentEntry {
  /**
   * `<file>` for the first entry and `<file>#2` for the second.
   *
   * The first keeps the bare file on purpose. Scope strings, coach thread names
   * and every link he has already made are that string, so a tournament nobody
   * re-entered is untouched by any of this — and his existing conversation about
   * one still opens.
   */
  id: string
  file: string
  /** 1-based. */
  life: number
  /** How many entries the file holds, so a label knows whether to say anything. */
  of: number
  hands: Hand[]
  /**
   * `OUTERSPACE`, or `OUTERSPACE (1st entry)` / `(2nd entry)` when there are
   * several. The first is labelled too: "OUTERSPACE" beside "OUTERSPACE (2nd
   * entry)" reads as the whole tournament beside part of it, which is backwards.
   */
  label: string
}

/** A stack this close to the first hand's counts as a fresh buy-in. */
const FULL = 0.95
/** And this is what counts as having been busted out before it. */
const GONE = 0.5

const ORDINALS = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th']
const ordinal = (n: number) => ORDINALS[n] ?? `${n}th`

export function entryIdOf(file: string, life: number): string {
  return life <= 1 ? file : `${file}#${life}`
}

/**
 * Split an entry id back up.
 *
 * A history file cannot itself end in `#<digits>` — Winamax names them
 * `<date>_<tournament>(<id>)_real_holdem_no-limit.txt` — so the suffix is
 * unambiguous. Anything unrecognised is a first entry, which is what every
 * scope string written before this existed is.
 */
export function parseEntryId(id: string): { file: string; life: number } {
  const m = /^(.*)#(\d+)$/.exec(String(id ?? ''))
  return m ? { file: m[1], life: Number(m[2]) } : { file: String(id ?? ''), life: 1 }
}

/**
 * Where each buy-in begins, as indexes into `hands` (which must be one file's,
 * in time order). Always starts with 0.
 */
function boundaries(hands: Hand[], hero: HeroRef): number[] {
  const at = [0]
  if (hands.length < 2) return at
  const heroNames = Array.isArray(hero) ? hero : hero ? [hero] : []
  const stackOf = (h: Hand) => h.seats.find(s => heroNames.includes(s.name))?.stack ?? null
  const net = new Map(handStats(hands, hero).map(s => [s.id, s.netChips]))

  const first = stackOf(hands[0])
  if (!first) return at

  for (let i = 1; i < hands.length; i++) {
    const prevStart = stackOf(hands[i - 1])
    const start = stackOf(hands[i])
    if (prevStart == null || start == null) continue
    const prevEnd = prevStart + (net.get(hands[i - 1].id) ?? 0)
    if (start >= first * FULL && prevEnd < first * GONE) at.push(i)
  }
  return at
}

/** Every buy-in in one file's hands, oldest first. */
export function entriesIn(fileHands: Hand[], hero: HeroRef): TournamentEntry[] {
  const hands = [...fileHands].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  if (!hands.length) return []
  const file = hands[0].file
  const name = hands[0].tournamentName ?? file
  const cuts = boundaries(hands, hero)
  return cuts.map((from, i) => {
    const life = i + 1
    return {
      id: entryIdOf(file, life),
      file,
      life,
      of: cuts.length,
      hands: hands.slice(from, cuts[i + 1] ?? hands.length),
      label: cuts.length > 1 ? `${name} (${ordinal(life)} entry)` : name,
    }
  })
}

/** Every buy-in across a whole history, grouped by file. */
export function allEntries(hands: Hand[], hero: HeroRef): TournamentEntry[] {
  const byFile = new Map<string, Hand[]>()
  for (const h of hands) {
    const list = byFile.get(h.file)
    if (list) list.push(h)
    else byFile.set(h.file, [h])
  }
  return [...byFile.values()].flatMap(hs => entriesIn(hs, hero))
}

/** The one an id names, or null. */
export function findEntry(hands: Hand[], hero: HeroRef, id: string): TournamentEntry | null {
  const { file, life } = parseEntryId(id)
  const inFile = hands.filter(h => h.file === file)
  if (!inFile.length) return null
  return entriesIn(inFile, hero).find(e => e.life === life) ?? null
}

/**
 * A summary's buy-ins, oldest first — the money side of the same split.
 *
 * A payload uploaded before the parser read past the first block has no
 * `entries`, so the file's own figures stand in as a single run. For a
 * tournament he entered once that is exactly right; for one he entered twice it
 * is what the app was already showing him, which is better than a blank.
 */
export function summaryEntries(t: TournamentSummary | null | undefined): TournamentSummaryEntry[] {
  if (!t) return []
  if (t.entries?.length) return t.entries
  return [{
    life: 1,
    buyInTotal: t.buyInTotal,
    buyInText: t.buyInText,
    registered: t.registered,
    prizepool: t.prizepool,
    finishPlace: t.finishPlace,
    winnings: t.winnings,
    bounty: t.bounty,
    net: t.net,
  }]
}

/**
 * The one that describes a given buy-in, or null.
 *
 * Null rather than a fallback when the summary has fewer blocks than the hands
 * have runs: a second entry still in progress has no summary yet, and inventing
 * one for it would report a finish he has not reached. See the rule in
 * CLAUDE.md — never report a failure, or an absence, as a fact.
 */
export function summaryEntryFor(
  t: TournamentSummary | null | undefined,
  life: number
): TournamentSummaryEntry | null {
  return summaryEntries(t).find(e => e.life === life) ?? null
}
