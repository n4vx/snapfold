// Rules about raw history files that the browser and the server must agree on:
// whose file it is, and which files stay when an account is full.
//
// Shared by src/lib/importer.ts (the browser's upload) and
// online/functions/import.ts (the server that stores it). The size limit is
// decided on the server only, so any client — the site, the Mac app — gets the
// same answer without a copy of the rule. Pure, like the rest of src/lib.

import { cpIso } from './cpTime.mjs'
import type { Site } from './site'

/**
 * The player a Winamax file belongs to, from its own text: "Dealt to <name> ["
 * in a hand file, "Player : <name>" in a tournament summary. Null when it says
 * neither. Winamax names the account folder after the same name.
 */
export function heroInText(text: string): string | null {
  const m = /^Dealt to (.+?) \[/m.exec(text) ?? /^Player : (.+?)\s*$/m.exec(text)
  return m ? m[1].trim() : null
}

/**
 * Which stored folder each player's files are under: { player: folder }.
 *
 * What lets a file that arrives without its account folder be stored under the
 * name it already has. Normally the two names are equal; when a player has files
 * in several folders, the one named after them wins, then the fullest.
 */
export function accountsByHero(stored: Record<string, string>): Record<string, string> {
  const counts = new Map<string, Map<string, number>>()
  for (const [key, text] of Object.entries(stored)) {
    const slash = key.indexOf('/')
    const hero = slash > 0 ? heroInText(text) : null
    if (!hero) continue
    const folders = counts.get(hero) ?? new Map<string, number>()
    const folder = key.slice(0, slash)
    folders.set(folder, (folders.get(folder) ?? 0) + 1)
    counts.set(hero, folders)
  }
  return Object.fromEntries(
    [...counts].map(([hero, folders]) => [
      hero,
      folders.has(hero) ? hero : [...folders].sort((a, b) => b[1] - a[1])[0][0],
    ])
  )
}

/** A tournament's hands and its summary are one thing: `x.txt` and `x_summary.txt`. */
export const pairOf = (key: string) => key.replace(/(?:_summary)?\.txt$/, '')

/** The YYYYMMDD a file name starts with (with "GG" or "CP" before it off Winamax); '' (oldest) when it has none. */
const dayOf = (key: string) => /^(?:GG|CP)?(\d{8})/.exec(key.slice(key.indexOf('/') + 1))?.[1] ?? ''

/**
 * The name a GGPoker file is stored under, or null when the text is not one.
 *
 * One folder for all of them: every player is "Hero" there, so the text cannot
 * say whose it is. A result file takes the `_summary.txt` ending that Winamax
 * uses and the server tells the two kinds apart by. A browser's " (1)" is left
 * on: it may be a different game started in the same minute, and the same hands
 * under two names are counted once anyway, by hand id.
 */
export function ggKey(name: string, head: string): string | null {
  const text = head.replace(/^\uFEFF/, '').trimStart()
  const stem = name.replace(/\.txt$/i, '').replace(/_summary$/, '')
  if (/^Poker Hand #[A-Z]{2}\d/.test(text)) return `${GG_FOLDER}/${stem}.txt`
  if (/^Tournament #\d+, /.test(text)) return `${GG_FOLDER}/${stem}_summary.txt`
  return null
}
export const GG_FOLDER = 'ggpoker'
export const CP_FOLDER = 'coinpoker'

/** The sites whose files all go in one folder of the site's name; the rest are Winamax accounts. */
export const siteOfKey = (key: string): Site => (key.startsWith(`${GG_FOLDER}/`) ? 'ggpoker' : key.startsWith(`${CP_FOLDER}/`) ? 'coinpoker' : 'winamax')

const cpBlocks = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/^(?=CoinPoker Hand #)/m).map(b => b.trim()).filter(Boolean)
const cpNumber = (block: string) => /^CoinPoker Hand #(\d+)/.exec(block)?.[1] ?? ''
/** In UTC, so a hand has the same day whichever zone its copy is written in. '' when the date is written some other way. */
const cpTime = (block: string) => {
  const m = /(\d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2}:\d{2})(?: (\S+))?/.exec(block.split('\n', 1)[0])
  return m ? cpIso(m[1], m[2]) : ''
}
const cpText = (blocks: string[]) =>
  blocks.sort((a, b) => cpTime(a).localeCompare(cpTime(b)) || cpNumber(a).localeCompare(cpNumber(b))).join('\n\n') + '\n'

export const isCpText = (head: string) => /^\s*CoinPoker Hand #\d/.test(head.replace(/^\uFEFF/, ''))

/**
 * A CoinPoker download as one file per day of cash, and one per tournament: { key: text }.
 *
 * CoinPoker sends one file for whatever dates were asked for, so the next download
 * holds the same hands again under another name, and a whole history can be bigger
 * than an account. By day, the same hands always have the same name, and the size
 * limit and the grading can take the newest ones, as they do for the other sites.
 *
 * A tournament is named after the day of its first hand here. When another download
 * starts halfway and lands on another day, the server puts the two together by the
 * tournament's number (pairTournaments in server/ggParser.mjs).
 */
export function cpDays(text: string): Record<string, string> {
  const days = new Map<string, Map<string, string>>()
  const first = new Map<string, string>()
  for (const b of cpBlocks(text).sort((x, y) => cpTime(x).localeCompare(cpTime(y)))) {
    if (!cpNumber(b)) continue
    let day = cpTime(b).slice(0, 10).replace(/-/g, '')
    const tournament = /^Tournament '.*' '(\d+)' /m.exec(b)?.[1]
    if (tournament) day = first.get(tournament) ?? (first.set(tournament, day), day)
    // A date written some other way is still sent: the server then counts the hand as not read.
    const key = `${CP_FOLDER}/CP${day || ' undated'} ${tournament ? `T${tournament}` : 'cash'}.txt`
    const hands = days.get(key) ?? new Map<string, string>()
    hands.set(cpNumber(b), b)
    days.set(key, hands)
  }
  return Object.fromEntries([...days].map(([k, v]) => [k, cpText([...v.values()])]))
}

/**
 * Two copies of one file as one, by hand number: a download can stop halfway through a
 * day or a tournament. `held` wins, so nothing stored changes, except over a hand that was stored
 * broken: `reads` says whether one can be read.
 */
export function mergeCpDay(held: string, sent: string, reads: (block: string) => boolean = () => true): string {
  const hands = new Map(cpBlocks(sent).map(b => [cpNumber(b), b]))
  for (const b of cpBlocks(held)) {
    const other = hands.get(cpNumber(b))
    if (other === undefined || other === b || reads(b) || !reads(other)) hands.set(cpNumber(b), b)
  }
  return cpText([...hands.values()])
}

/**
 * A short mark of a text's content. Size tells a Winamax file that grew; two parts of
 * one CoinPoker day can be different hands of the same size.
 */
export function markOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `${text.length}.${(h >>> 0).toString(36)}`
}

/** Newest first by the date in the file name; two of one day in a fixed order. */
export const newestFirst = (a: string, b: string) => dayOf(b).localeCompare(dayOf(a)) || (a < b ? 1 : a > b ? -1 : 0)

/**
 * How many of an account's newest hands the server grades by itself.
 *
 * A second of server time each, on a bill one person pays: a new player's whole
 * history can be many thousands of hands, and most are never opened again. A
 * thousand is about twenty minutes of grading and covers how they play now.
 * Older hands are graded in the browser when they are opened.
 */
export const NEWEST_HANDS = 1000

/**
 * The files that make up the newest `limit` hands, newest first: whole files,
 * stopping once the limit is reached, so the last one may pass it. Worked out
 * from whatever is stored now, so a session just played is always inside.
 */
export function newestHands<T extends { file: string; hands: number }>(files: readonly T[], limit = NEWEST_HANDS): T[] {
  const out: T[] = []
  let hands = 0
  for (const f of [...files].sort((a, b) => newestFirst(a.file, b.file))) {
    if (hands >= limit) break
    out.push(f)
    hands += f.hands
  }
  return out
}

/** Files this new always count as current play, not as backlog. */
export const RECENT_DAYS = 14
export const backlogBytes = (maxBytes: number) => Math.floor(maxBytes / 2)

/**
 * Which of the offered files fit, most recent first.
 *
 * Files already held are never dropped to make room. The offered ones are taken
 * newest first until one does not fit, and everything older is left out with it:
 * a clean cut, not a history with holes wherever a file was too big. That also
 * makes the answer stable — offered again, the same files are left out again,
 * so nothing is sent over and over. A tournament and its summary go together.
 * Only a file bigger than a whole account is stepped over.
 *
 * `held` and `offered` are bytes by key; a key in both is a file that grew.
 *
 * Old hands may fill only half of the space (`backlogBytes`): a first upload that
 * took all of it would leave tonight's session refused. Files from the last
 * RECENT_DAYS, counted back from `now`, may use the rest. `maxFiles` is the same
 * rule for how many files there are: an empty one takes no bytes but is not free.
 */
export function fitMostRecent(
  held: ReadonlyMap<string, number>,
  offered: Record<string, number>,
  maxBytes: number,
  now: number = Date.now(),
  maxFiles = Infinity
): { keep: string[]; leftOut: string[]; usedBytes: number; tooMany?: true } {
  const pairs = new Map<string, string[]>()
  for (const key of Object.keys(offered)) {
    const pair = pairOf(key)
    const keys = pairs.get(pair)
    if (keys) keys.push(key)
    else pairs.set(pair, [key])
  }
  const byAge = [...pairs].sort(([a], [b]) => newestFirst(a, b))
  let usedBytes = [...held.values()].reduce((n, b) => n + b, 0)
  let usedFiles = held.size
  const keep: string[] = []
  const leftOut: string[] = []
  let full = false
  let tooMany = false
  const recentFrom = new Date(now - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '')
  for (const [pair, keys] of byAge) {
    const recent = dayOf(pair).replace(/-/g, '') >= recentFrom
    const room = recent ? maxBytes : backlogBytes(maxBytes)
    const added = keys.filter(k => !held.has(k)).length
    const roomForFiles = !added || usedFiles + added <= (recent ? maxFiles : maxFiles / 2)
    const size = keys.reduce((n, k) => n + offered[k], 0)
    const extra = keys.reduce((n, k) => n + offered[k] - (held.get(k) ?? 0), 0)
    if (roomForFiles && (extra <= 0 || (!full && usedBytes + extra <= room))) {
      keep.push(...keys)
      usedBytes += extra
      usedFiles += added
    } else {
      leftOut.push(...keys)
      if (!roomForFiles) tooMany = true
      if (size <= room) full = true
    }
  }
  return { keep, leftOut, usedBytes, ...(tooMany ? { tooMany } : {}) }
}

/** What an upload over the limit is told. The shape is part of /api/import's protocol. */
export interface CapReport {
  maxBytes: number
  /** What the account holds once the kept files are in. */
  usedBytes: number
  /** Files in the account once the kept ones are in. */
  keptFiles: number
  leftOut: number
  /** Of those, how many are newer than the oldest file kept — an account that is full. */
  leftOutRecent: number
  /** The same thing as a sentence, ready to show. */
  note: string
}

export const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1).replace(/\.0$/, '')} MB`

/** Describe a cut made by fitMostRecent, or null when nothing was left out. */
export function capReport(
  held: ReadonlyMap<string, number>,
  fit: ReturnType<typeof fitMostRecent>,
  maxBytes: number,
  maxFiles = Infinity
): CapReport | null {
  if (!fit.leftOut.length) return null
  const kept = new Set([...held.keys(), ...fit.keep])
  const oldest = [...kept].map(dayOf).filter(Boolean).sort()[0]
  const recent = fit.leftOut.filter(k => held.has(k) || (oldest && dayOf(k) > oldest)).length
  const older = fit.leftOut.length - recent
  const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`
  const max = fit.tooMany ? `${maxFiles.toLocaleString('en')} files` : megabytes(maxBytes)
  const past = fit.tooMany ? `${Math.floor(maxFiles / 2).toLocaleString('en')} files` : megabytes(backlogBytes(maxBytes))
  let note: string
  if (!kept.size) {
    note = `An account can hold ${max} of hands, and these files are bigger than that. Nothing was added.`
  } else if (recent) {
    note =
      `Your account is full (${max}), so ${files(recent)} with newer hands could not be added` +
      `${older ? ` and ${files(older)} with older hands ${older === 1 ? 'was' : 'were'} left out` : ''}. ` +
      'Everything already saved is still there.'
  } else {
    note =
      `Your most recent hands are kept (${files(kept.size)}), with room left for new ones. ` +
      `${files(older)} with older hands ${older === 1 ? 'was' : 'were'} left out, because an account holds ${past} of past hands.`
  }
  return { maxBytes, usedBytes: fit.usedBytes, keptFiles: kept.size, leftOut: fit.leftOut.length, leftOutRecent: recent, note }
}
