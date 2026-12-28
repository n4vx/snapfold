// "#96" in the coach's prose, turned into the hand it names.
//
// The chips under an answer come from the hands the coach OPENED. When it answers
// from a tournament's summary it opens none, and names three hands he then has to
// go and find. So the numbers themselves are resolved here.
//
// A number alone names nothing: every tournament has a #96. What settles it is the
// tournament written before it, the cards written beside it, and what the
// conversation is about. Where those leave more than one hand, or none, the text
// stays text: a link to the wrong hand reads exactly like a link to the right one.
import { comboOf, handCard, type HandCard } from './handCard'
import type { HeroRef } from './hero'
import { kindOf, nightOf } from './session'
import type { Hand } from './types'

/** One turn of a conversation, cut down to what resolving needs. Crosses windows, so plain data. */
export interface MentionTurn {
  role: string
  content: string
  viewing?: string | null
  actions?: { name: string; input?: unknown; card?: { id: string } | null }[]
}

export interface MentionedHand {
  id: string
  card: HandCard | null
}

export interface LinkedText {
  /** The same text with each resolved number as `[#96](hand:<id>)`, which lib/mdLite draws. */
  text: string
  hands: MentionedHand[]
}

export interface MentionIndex {
  hero: HeroRef
  byNumber: Map<number, Hand[]>
  byId: Map<string, Hand>
  fileOfSafe: Map<string, string>
  /** Lower case, longest first, so "SPACE KO" never wins over "PLASMA - SPACE KO". */
  names: string[]
}

const safe = (s: string) => s.replace(/[^\w.-]/g, '_')

export function mentionIndex(hands: Hand[], hero: HeroRef): MentionIndex {
  const byNumber = new Map<number, Hand[]>()
  const byId = new Map<string, Hand>()
  const fileOfSafe = new Map<string, string>()
  const names = new Set<string>()
  for (const h of hands) {
    byId.set(h.id, h)
    byId.set(safe(h.id), h)
    fileOfSafe.set(safe(h.file), h.file)
    if (h.tournamentName) names.add(h.tournamentName.toLowerCase())
    if (!Number.isInteger(h.index)) continue
    const list = byNumber.get(h.index + 1)
    if (list) list.push(h)
    else byNumber.set(h.index + 1, [h])
  }
  return { hero, byNumber, byId, fileOfSafe, names: [...names].sort((a, b) => b.length - a.length) }
}

/** A tournament id in any spelling, with or without its re-entry suffix, to its file. */
function fileOf(ix: MentionIndex, id: unknown): string | null {
  if (typeof id !== 'string') return null
  const s = safe(id)
  return ix.fileOfSafe.get(s) ?? ix.fileOfSafe.get(s.replace(/_\d+$/, '')) ?? null
}

type Test = (h: Hand) => boolean

/** What a conversation's own name says it is about. */
function scopeTest(ix: MentionIndex, scope: string): Test | null {
  if (scope.startsWith('tournament_')) {
    const file = fileOf(ix, scope.slice(11))
    return file ? h => h.file === file : null
  }
  if (scope.startsWith('hand_')) {
    const file = ix.byId.get(scope.slice(5))?.file
    return file ? h => h.file === file : null
  }
  const night = /^session_(\d{4}-\d\d-\d\d)_(tournament|cash)/.exec(scope)
  return night ? h => kindOf(h) === night[2] && nightOf(h.timestamp) === night[1] : null
}

/** What one question and its answer were looking at. */
function turnTest(ix: MentionIndex, turn: MentionTurn, asked: MentionTurn | undefined): Test {
  const files = new Set<string>()
  const ids = new Set<string>()
  const viewed = asked?.viewing ? ix.byId.get(asked.viewing) : undefined
  if (viewed) files.add(viewed.file)
  for (const a of turn.actions ?? []) {
    const input = (a.input ?? {}) as { file?: unknown; id?: unknown; hand?: unknown }
    const file = fileOf(ix, input.file)
    if (file) files.add(file)
    for (const id of [a.card?.id, input.id, input.hand]) {
      const h = typeof id === 'string' ? ix.byId.get(id) : undefined
      if (h) ids.add(h.id)
    }
  }
  return h => ids.has(h.id) || files.has(h.file)
}

// Not "txt#2" (a re-entry's id), not "/#59" (an address).
const NUMBER = /(?<![\w#&/.[])#(\d{1,5})(?![\w%]|\.\d)/g
const RANKING = /^\*{0,2}\s+(?:leak|priority|mistake|thing|habit|problem|issue|goal|rule|focus|reason|lesson|cause|seed|spot to)\b/i
const COMBO = '([2-9TJQKA])([2-9TJQKA])([so]?)'
const AFTER = new RegExp(`^\\*{0,2}\\s?[,:(·–—-]?\\s?\\*{0,2}${COMBO}(?![\\w%+]|\\.\\d)`)
const BEFORE = new RegExp(`(?<!\\w)${COMBO}\\*{0,2}\\s\\(\\*{0,2}$`)

/** The cards written next to a number, as `A9o` is spelled on the grid, or null. */
function cardsBeside(before: string, after: string): string | null {
  const m = AFTER.exec(after) ?? BEFORE.exec(before)
  if (!m) return null
  const [, a, b, suit] = m
  if (a === b) return suit ? null : a + b
  // "76" without its letter may be a percentage, so it is not read as cards.
  if (!suit) return null
  const order = 'AKQJT98765432'
  return (order.indexOf(a) < order.indexOf(b) ? a + b : b + a) + suit
}

function nameBefore(ix: MentionIndex, before: string): string | null {
  const s = before.replace(/[*_\s,(]+$/, '').toLowerCase()
  return ix.names.find(n => s.endsWith(n)) ?? null
}

/**
 * Every coach answer in a conversation with its hand numbers linked. Turns that
 * name none (and all of his own) come back null.
 */
export function linkHands(ix: MentionIndex, scope: string, turns: MentionTurn[]): (LinkedText | null)[] {
  const about = scopeTest(ix, scope)
  const tests = turns.map((t, i) =>
    t.role === 'assistant' ? turnTest(ix, t, turns[i - 1]?.role === 'user' ? turns[i - 1] : undefined) : null
  )

  return turns.map((turn, i) => {
    if (turn.role !== 'assistant' || !turn.content.includes('#')) return null
    const text = turn.content
    const code = [...text.matchAll(/`[^`]*`/g)].map(m => [m.index!, m.index! + m[0].length])

    const found = [...text.matchAll(NUMBER)]
      .filter(m => !code.some(([a, b]) => m.index! >= a && m.index! < b))
      .filter(m => !RANKING.test(text.slice(m.index! + m[0].length)))
      .map(m => {
        const before = text.slice(Math.max(0, m.index! - 120), m.index!)
        const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 12)
        const cards = cardsBeside(before, after)
        const all = (ix.byNumber.get(Number(m[1])) ?? []).filter(h => !cards || comboOf(h.heroCards) === cards)
        const name = nameBefore(ix, before)
        const pool = name ? all.filter(h => h.tournamentName?.toLowerCase() === name) : all
        // A tournament named in full can stand alone; a bare number needs the conversation.
        let hits = name && pool.length === 1 ? pool : pool.filter(h => about?.(h) || tests[i]!(h))
        // Nothing here: it may be going on about what an earlier answer looked at.
        for (let j = i - 1; !hits.length && j >= 0; j--) if (tests[j]) hits = pool.filter(tests[j]!)
        return { at: m.index!, raw: m[0], hits }
      })

    // Several tournaments in play: a number that fits two of them belongs with the
    // rest of the answer, when the rest of the answer is all one tournament.
    const sure = new Set(found.filter(f => f.hits.length === 1).map(f => f.hits[0].file))
    if (sure.size === 1) {
      const [file] = sure
      for (const f of found) if (f.hits.length > 1) f.hits = f.hits.filter(h => h.file === file)
    }

    const hands: MentionedHand[] = []
    let out = ''
    let last = 0
    for (const f of found) {
      if (f.hits.length !== 1) continue
      const h = f.hits[0]
      if (!hands.some(x => x.id === h.id)) hands.push({ id: h.id, card: handCard(h, ix.hero) })
      out += `${text.slice(last, f.at)}[${f.raw}](hand:${encodeURIComponent(h.id).replace(/[()*_]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)})`
      last = f.at + f.raw.length
    }
    return hands.length ? { text: out + text.slice(last), hands } : null
  })
}
