// Winamax hand-history parser (tournaments, Expresso, cash games). A GGPoker file
// is recognised here and read by ggParser.mjs, a CoinPoker one by coinPokerParser.mjs.
// Produces plain JSON consumed by the frontend.
import fs from 'node:fs'
import path from 'node:path'

import { isCpHands, isCpSummary, parseCpHands, parseCpSummary } from './coinPokerParser.mjs'
import { isGgHands, isGgSummary, pairTournaments, parseGgHands, parseGgSummary } from './ggParser.mjs'

/**
 * Which room these hands came from.
 *
 * A hand id is only unique *within* a room, so the room is part of it. GGPoker's
 * pair of these is in ggParser.mjs, CoinPoker's in coinPokerParser.mjs.
 */
export const SITE = 'winamax'
/** Short form, because it goes in front of every hand id. */
export const SITE_PREFIX = 'wx'

const RE = {
  tourneyHeader:
    /^Winamax Poker - (Tournament|Go Fast|HOLD-UP) "(.+?)" buyIn: (.+?) level: (\d+) - HandId: #(\S+) - Holdem no limit \(([\d.]+)\/([\d.]+)(?:\/([\d.]+))?\) - (.+) UTC\s*$/,
  // Cash tables are not all called "CashGame". Winamax names its variants and
  // puts the table in quotes — `ESCAPE "Colorado"`, and the same shape for the
  // others — so a header matching only the literal rejected every hand of a real
  // cash session and the app reported no cash play at all. The format token is
  // non-capturing so the group numbers below are unchanged.
  // The tournament header above requires `buyIn:`, so nothing can match both.
  cashHeader:
    /^Winamax Poker - (?:CashGame|[A-Za-z][\w -]*"[^"]+") - HandId: #(\S+) - Holdem no limit \(([\d.]+)€\/([\d.]+)€\) - (.+) UTC\s*$/,
  table: /^Table: '(.+?)' (\d+)-max \(real money\) Seat #(\d+) is the button\s*$/,
  // Escape tables drop a random bonus into some pots before the blinds go in —
  // 5 to 125 big blinds of dead money on about one hand in eight. It is nobody's
  // bet, and the winner's `collected` line includes it.
  escape: /^Escape to Pot: total ([\d.]+)€?\s*$/,
  seat: /^Seat (\d+): (.+?) \(([\d.]+)€?(?:, ([\d.]+)€ bounty)?\)\s*$/,
  street: /^\*\*\* (ANTE\/BLINDS|PRE-FLOP|FLOP|TURN|RIVER|SHOW DOWN|SUMMARY) \*\*\*\s*(.*)$/,
  dealt: /^Dealt to (.+?) \[(.+?)\]\s*$/,
  ante: /^(.+?) posts ante ([\d.]+)€?\s*$/,
  sb: /^(.+?) posts small blind ([\d.]+)€?\s*$/,
  bb: /^(.+?) posts big blind ([\d.]+)€?( out of position)?\s*$/,
  fold: /^(.+?) folds\s*$/,
  check: /^(.+?) checks\s*$/,
  call: /^(.+?) calls ([\d.]+)€?( and is all-in)?\s*$/,
  bet: /^(.+?) bets ([\d.]+)€?( and is all-in)?\s*$/,
  raise: /^(.+?) raises ([\d.]+)€? to ([\d.]+)€?( and is all-in)?\s*$/,
  shows: /^(.+?) shows \[(.+?)\](?: \((.+)\))?\s*$/,
  collected: /^(.+?) collected ([\d.]+)€? from pot\s*$/,
  totalPot: /^Total pot ([\d.]+)€? \| (?:No rake|Rake ([\d.]+)€?)\s*$/,
  board: /^Board: \[(.+?)\]\s*$/,
  summaryWon:
    /^Seat \d+: (.+?)(?: \((?:button|small blind|big blind|button, small blind)\))?(?: showed \[.+?\] and)? won ([\d.]+)€?/,
}

function parseDate(s) {
  // "2026/07/31 21:42:52"
  const m = s.match(/(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/)
  if (!m) return null
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toISOString()
}

function parseCards(s) {
  return s.trim().split(/\s+/)
}

function streetKey(name) {
  switch (name) {
    case 'ANTE/BLINDS': return 'blinds'
    case 'PRE-FLOP': return 'preflop'
    case 'FLOP': return 'flop'
    case 'TURN': return 'turn'
    case 'RIVER': return 'river'
    case 'SHOW DOWN': return 'showdown'
    case 'SUMMARY': return 'summary'
  }
}

function parseHandBlock(block, file, index) {
  const lines = block.split('\n').map(l => l.trim()).filter(Boolean)
  if (!lines.length) return null
  let m
  const hand = {
    // Provisional. The real id is the site's own hand number, which is only
    // available once the header below has been read — see the assignment after
    // it. This stays as the fallback for a hand whose header parsed but carried
    // no id, which should not happen and must not lose the hand if it does.
    id: `${file}#${index}`,
    site: SITE,
    file,
    index,
    gameType: null,
    tournamentName: null,
    buyIn: null,
    level: null,
    handId: null,
    ante: 0,
    sb: 0,
    bb: 0,
    currency: 'chips',
    timestamp: null,
    tableName: null,
    maxSeats: null,
    buttonSeat: null,
    seats: [],
    heroName: null,
    heroCards: null,
    board: [],
    actions: [],
    showdown: [],
    winners: [],
    summaryWinners: [],
    totalPot: null,
    rake: 0,
    escapePot: 0,
    cashVariant: null,
  }

  if ((m = lines[0].match(RE.tourneyHeader))) {
    hand.gameType = 'tournament'
    hand.tournamentName = m[2]
    hand.buyIn = m[3].trim()
    hand.level = +m[4]
    hand.handId = m[5]
    const a = +m[6], b = +m[7], c = m[8] != null ? +m[8] : null
    if (c != null) { hand.ante = a; hand.sb = b; hand.bb = c }
    else { hand.sb = a; hand.bb = b }
    hand.timestamp = parseDate(m[9])
  } else if ((m = lines[0].match(RE.cashHeader))) {
    hand.gameType = 'cashgame'
    hand.handId = m[1]
    hand.sb = +m[2]
    hand.bb = +m[3]
    hand.currency = '€'
    hand.timestamp = parseDate(m[4])
    // Which cash format it was — `ESCAPE`, `CashGame`, whatever the room names
    // next. Kept because the formats play differently and the coach has to know
    // which one it is looking at: all of his cash so far is Escape.
    const variant = lines[0].match(/^Winamax Poker - ([A-Za-z][\w -]*?) (?:"|- HandId)/)
    hand.cashVariant = variant ? variant[1].trim() : null
  } else {
    return null
  }

  // Identity is the site's own hand number, not where the hand sits on disk.
  //
  // It used to be `<file>#<index>`, which is unique and — because Winamax only
  // ever appends to a history file — stable enough that re-importing a finished
  // tournament over a mid-tournament copy keeps every id. Verified, not assumed.
  //
  // Both halves are still borrowed trouble. The file name is the user's, and one
  // of his really is `Qualif. Ticket 2€(…).txt`: put that through an upload, a URL
  // or a storage key and something will normalise it, at which point every hand in
  // it re-imports as a new hand and orphans its analysis and its coach thread. The
  // index is a bet that Winamax appends forever, and it fails by silently
  // duplicating rather than by erroring.
  //
  // `handId` is the site's, globally unique, and travels with the hand. Site-
  // prefixed because that guarantee is per-site: another room's numbering is
  // independent and free to collide with this one.
  if (hand.handId) hand.id = `${SITE_PREFIX}:${hand.handId}`

  let street = 'setup'
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if ((m = line.match(RE.street))) {
      street = streetKey(m[1])
      if ((street === 'flop' || street === 'turn' || street === 'river') && m[2]) {
        const groups = [...m[2].matchAll(/\[(.+?)\]/g)]
        const last = groups[groups.length - 1]
        if (street === 'flop') hand.board = parseCards(last[1])
        else hand.board = [...hand.board, ...parseCards(last[1])]
      }
      continue
    }
    if (street === 'setup') {
      if ((m = line.match(RE.table))) {
        hand.tableName = m[1]; hand.maxSeats = +m[2]; hand.buttonSeat = +m[3]
      } else if ((m = line.match(RE.seat))) {
        hand.seats.push({ seat: +m[1], name: m[2], stack: +m[3], bounty: m[4] ? +m[4] : null })
      } else if ((m = line.match(RE.escape))) {
        hand.escapePot = +m[1]
      }
      continue
    }
    if (street === 'summary') {
      if ((m = line.match(RE.totalPot))) {
        hand.totalPot = +m[1]; hand.rake = m[2] ? +m[2] : 0
      } else if ((m = line.match(RE.board))) {
        hand.board = parseCards(m[1])
      } else if ((m = line.match(RE.summaryWon))) {
        hand.summaryWinners.push({ player: m[1], amount: +m[2] })
      }
      continue
    }
    // action lines (blinds / preflop / flop / turn / river / showdown)
    if ((m = line.match(RE.dealt))) {
      hand.heroName = m[1]; hand.heroCards = parseCards(m[2]); continue
    }
    if ((m = line.match(RE.collected))) {
      hand.winners.push({ player: m[1], amount: +m[2] }); continue
    }
    if ((m = line.match(RE.shows))) {
      hand.showdown.push({ player: m[1], cards: parseCards(m[2]), desc: m[3] || null }); continue
    }
    if ((m = line.match(RE.ante))) { hand.actions.push({ street, type: 'ante', player: m[1], amount: +m[2] }); continue }
    if ((m = line.match(RE.sb))) { hand.actions.push({ street, type: 'sb', player: m[1], amount: +m[2] }); continue }
    if ((m = line.match(RE.bb))) { hand.actions.push({ street, type: 'bb', player: m[1], amount: +m[2], oop: !!m[3] }); continue }
    if ((m = line.match(RE.raise))) { hand.actions.push({ street, type: 'raise', player: m[1], amount: +m[2], to: +m[3], allIn: !!m[4] }); continue }
    if ((m = line.match(RE.call))) { hand.actions.push({ street, type: 'call', player: m[1], amount: +m[2], allIn: !!m[3] }); continue }
    if ((m = line.match(RE.bet))) { hand.actions.push({ street, type: 'bet', player: m[1], amount: +m[2], allIn: !!m[3] }); continue }
    if ((m = line.match(RE.check))) { hand.actions.push({ street, type: 'check', player: m[1] }); continue }
    if ((m = line.match(RE.fold))) { hand.actions.push({ street, type: 'fold', player: m[1] }); continue }
    // unknown line (sits out, disconnects, ...) — ignore
  }
  if (!hand.winners.length && hand.summaryWinners.length) {
    hand.winners = hand.summaryWinners
  }
  delete hand.summaryWinners
  return hand
}

/**
 * The file cut into hands: at a blank line followed by "Winamax Poker". The same
 * cuts as split(/\n\s*\n(?=Winamax Poker)/), without its cost — on a long run of
 * blank lines that pattern takes four times as long for every doubling.
 */
export function splitHands(text) {
  const mark = '\nWinamax Poker'
  const out = []
  let from = 0
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) {
    const before = text.slice(from, at)
    const end = before.trimEnd().length
    const nl = before.indexOf('\n', end)
    if (nl === -1) continue
    out.push(before.slice(0, nl))
    from = at + 1
  }
  out.push(text.slice(from))
  return out
}

export function parseHandFile(text, file) {
  if (isGgHands(text)) return parseGgHands(text, file)
  if (isCpHands(text)) return parseCpHands(text, file)
  const blocks = splitHands(text)
  const hands = []
  let heroName = null
  blocks.forEach((block, i) => {
    try {
      const h = parseHandBlock(block, file, i)
      if (h) {
        hands.push(h)
        if (h.heroName) heroName = h.heroName
      }
    } catch {
      // skip malformed block
    }
  })
  // Winamax hands that do not parse have always been skipped without a count.
  return { hands, heroName, unread: 0 }
}

/**
 * Winamax writes some tournament names with the escape still in them.
 *
 * The summary's first line reads "Qualif. Ticket 2€(...)" while the file
 * it sits in is named with a real €, so the name showed up on screen with the
 * escape spelled out. Decoded here rather than at the point of display: the
 * name is a name, and every screen that prints one would otherwise need to know
 * this.
 */
const unescapeUnicode = s =>
  s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))

/**
 * Every "Winamax Poker - Tournament summary" block in one summary file, in the
 * order they were written — which is the order he played them.
 */
function splitSummaries(text) {
  const blocks = []
  let cur = null
  for (const line of String(text).split(/\r?\n/)) {
    if (/^Winamax Poker - Tournament summary : /.test(line)) blocks.push((cur = []))
    if (cur) cur.push(line)
  }
  return blocks.map(lines => lines.join('\n'))
}

/** One buy-in, out of the block Winamax wrote when that run of it ended. */
function parseSummaryBlock(text, life) {
  const get = re => text.match(re) || null
  const e = {
    life,
    buyInTotal: 0,
    buyInText: null,
    registered: null,
    prizepool: null,
    finishPlace: null,
    winnings: 0,
    bounty: 0,
    net: 0,
  }
  let m
  if ((m = get(/^Buy-In : (.+)$/m))) {
    e.buyInText = m[1].trim()
    e.buyInTotal = [...m[1].matchAll(/([\d.]+)€/g)].reduce((s, x) => s + +x[1], 0)
  }
  if ((m = get(/^Registered players : (\d+)/m))) e.registered = +m[1]
  if ((m = get(/^Prizepool : ([\d.]+)€/m))) e.prizepool = +m[1]
  if ((m = get(/You finished in (\d+)/))) e.finishPlace = +m[1]
  if ((m = get(/You won ([\d.]+)€(?: \+ Bounty ([\d.]+)€)?/))) {
    e.winnings = +m[1]
    e.bounty = m[2] ? +m[2] : 0
  } else if ((m = get(/You won Bounty ([\d.]+)€/))) {
    e.bounty = +m[1]
  }
  e.net = e.winnings + e.bounty - e.buyInTotal
  return e
}

/**
 * A tournament summary file — which can describe more than one buy-in.
 *
 * Bust a re-entry event and play it again and Winamax APPENDS a second whole
 * summary to the same file: same header, its own buy-in line, its own finish,
 * its own bounty. Everything here used to read the file with `text.match`, which
 * returns the FIRST match, so a tournament he entered twice was read as one
 * entry — half of what it cost him, and any bounty won on the second run
 * dropped on the floor.
 *
 * So each block is parsed on its own and kept in `entries`, oldest first. The
 * file-level figures are for callers that do not care about re-entries: the
 * money is the SUM — what the tournament cost him and what it paid him — and
 * the finish is the LAST one, because that is how the tournament ended for him.
 * Anything that wants a single run reads `entries`, and everything downstream
 * that grades a run — the report, the night table, the coach — does.
 */
export function parseTournamentSummary(text, file) {
  if (isGgSummary(text)) return parseGgSummary(text, file)
  if (isCpSummary(text)) return parseCpSummary(text, file)
  const blocks = splitSummaries(text)
  if (!blocks.length) return null
  const head = blocks[0]
  const get = re => head.match(re) || null
  let m = get(/^Winamax Poker - Tournament summary : (.+?)(?:\((\d+)\))?\s*$/m)
  if (!m) return null
  const entries = blocks.map((b, i) => parseSummaryBlock(b, i + 1))
  const last = entries[entries.length - 1]
  const sum = pick => entries.reduce((s, e) => s + pick(e), 0)
  const t = {
    file,
    name: unescapeUnicode(m[1].trim()),
    tournamentId: m[2] || null,
    player: null,
    buyInTotal: sum(e => e.buyInTotal),
    // The blocks always spell the same buy-in; it is the same tournament.
    buyInText: entries[0].buyInText,
    // Both of these move while a tournament runs, so they come from the run that
    // ended last — the one the finish place belongs to. Pairing a best finish
    // with a final field would print "197th of 527" for a run that ended when
    // 205 had registered.
    registered: last.registered,
    prizepool: last.prizepool,
    mode: null,
    type: null,
    speed: null,
    started: null,
    finishPlace: last.finishPlace,
    winnings: sum(e => e.winnings),
    bounty: sum(e => e.bounty),
    entries,
  }
  if ((m = get(/^Player : (.+)$/m))) t.player = m[1].trim()
  if ((m = get(/^Mode : (.+)$/m))) t.mode = m[1].trim()
  if ((m = get(/^Type : (.+)$/m))) t.type = m[1].trim()
  if ((m = get(/^Speed : (.+)$/m))) t.speed = m[1].trim()
  if ((m = get(/Tournament started (.+) UTC/))) t.started = parseDate(m[1])
  t.net = t.winnings + t.bounty - t.buyInTotal
  return t
}

/**
 * Oldest tournament worth looking at, as the YYYYMMDD that every Winamax
 * filename starts with. Old tournaments are not interesting to review and every
 * one of them still costs a full re-analysis whenever the analysis code changes,
 * so this is a scope control, not an optimisation. Unset means everything.
 *
 * Read per call, never cached in a module-level const: the server loads .env in
 * its own body, which runs *after* this module is evaluated, so a const here
 * would capture an unset variable and silently widen the window to everything.
 */
const historySince = () => (process.env.HISTORY_SINCE || '').trim()

/**
 * True when a history filename is inside the configured window. Anything that
 * does not start with a date is kept — better to analyse an odd filename than to
 * silently drop hands.
 */
export function withinHistoryWindow(name) {
  const since = historySince()
  if (!since) return true
  const m = /^(?:GG|CP)?(\d{8})/.exec(name)
  return !m || m[1] >= since
}

/**
 * Every in-window history file across a set of account folders, as
 * `{ dir, file, key }`.
 *
 * `key` is what the rest of the app knows as `hand.file`, and it stays the bare
 * filename wherever that name is unique — which is every name today, so reading
 * a second account costs nothing in cached analysis. Only a name that genuinely
 * appears in two accounts (both of them entered the same tournament) gets
 * qualified with the account, because otherwise one file's hands would silently
 * overwrite the other's: hand ids are `<file>#<index>`.
 */
export function enumerateHistory(dirs) {
  const byName = new Map() // file name -> the dirs holding it
  for (const dir of dirs) {
    let names
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue // an account folder that does not exist is not an error
    }
    for (const f of names) {
      if (!f.endsWith('.txt') || !withinHistoryWindow(f)) continue
      const list = byName.get(f)
      if (list) list.push(dir)
      else byName.set(f, [dir])
    }
  }
  const out = []
  for (const [file, holders] of byName) {
    const collides = holders.length > 1
    for (const dir of holders) {
      out.push({ dir, file, key: collides ? `${accountOf(dir)}/${file}` : file })
    }
  }
  out.sort((a, b) => a.key.localeCompare(b.key))
  return out
}

/** `…/accounts/rioplays/history` -> `rioplays`. */
function accountOf(dir) {
  return path.basename(path.dirname(dir))
}

/**
 * Parse every account folder into one history.
 *
 * Several folders is the normal case, not an exotic one: renaming a Winamax
 * account leaves the old hands behind in a folder named after the old alias and
 * starts writing to a new one. Those are the same player, so `heroNames` holds
 * every alias and callers filtering "was this my hand" must test all of them.
 * `heroName` is the alias in use most recently — who the user is now.
 */
export function parseHistoryDirs(dirs) {
  /** Keyed by hand id, so the same hand in two folders stays one hand. */
  const byId = new Map()
  let duplicates = 0
  const tournaments = []
  const heroLastSeen = new Map()
  for (const { dir, file, key } of enumerateHistory(dirs)) {
    let text
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8')
    } catch {
      continue // vanished between readdir and here
    }
    if (file.endsWith('_summary.txt')) {
      const t = parseTournamentSummary(text, key)
      if (t) tournaments.push(t)
    } else {
      const r = parseHandFile(text, key)
      for (const h of r.hands) {
        // One hand, however many files it turns up in.
        //
        // A hand id is the room's own hand number, so the same hand exported into
        // two account folders arrives twice with one identity. It used to arrive
        // as two hands, because the id carried the folder, and was counted twice
        // in every stat that read the pooled history. Content-derived ids make
        // that visible; this is where it is resolved.
        //
        // The two folders here are one player who renamed his account, so an
        // overlap means the same file was copied across during the rename — the
        // same hand, from the same seat, seen the same way. Deduplicating is what
        // the data means, not a policy applied to it.
        //
        // The tiebreak prefers whichever copy shows hero's cards, since a hand
        // history is one player's view of a table and the view with the cards in
        // it is the one worth keeping. Two *different* heroes on one hand id
        // would mean two accounts at one table, which is not something this user
        // does; the first copy wins and nothing pretends to resolve it.
        const prevHand = byId.get(h.id)
        if (prevHand) {
          if (!prevHand.heroCards && h.heroCards) byId.set(h.id, h)
          duplicates++
          continue
        }
        byId.set(h.id, h)
        if (!h.heroName) continue
        const at = h.timestamp || ''
        const prev = heroLastSeen.get(h.heroName)
        if (prev == null || at > prev) heroLastSeen.set(h.heroName, at)
      }
    }
  }
  const hands = [...byId.values()]
  hands.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''))
  joinPastMidnight(hands, tournaments)
  pairTournaments(hands, tournaments)
  tournaments.sort((a, b) => (a.started || '').localeCompare(b.started || ''))
  const heroNames = [...heroLastSeen]
    .sort((a, b) => b[1].localeCompare(a[1]))
    .map(([name]) => name)
  // Reported rather than swallowed: a non-zero count means two folders describe
  // the same hands, which is worth knowing before it is worth acting on.
  return { hands, tournaments, heroNames, heroName: heroNames[0] ?? null, duplicates }
}

/**
 * One tournament, one file — even when Winamax wrote two.
 *
 * A history file is named after the day it was opened, and Winamax opens a new
 * one at midnight. A tournament that runs past 00:00 arrives as
 * `20261002_SPACE KO(1126926187)…` holding the evening and
 * `20261003_SPACE KO(1126926187)…` holding the rest, with the summary written
 * only beside the second. Everything downstream treats a file as a tournament,
 * so the night report showed two SPACE KOs: one with the result and the
 * buy-in, and one with 48 hands, no finish and a 0€ buy-in. Three of his
 * tournaments were split like this by September.
 *
 * The tournament id in the name is the same in both — the hands themselves do
 * not carry it — so the later files are folded into
 * the first one's name: their hands take that `file` and continue its hand
 * numbering, and the summary is renamed to match. The first day's name wins
 * because that is where the tournament began, and it is the name any scope or
 * coach thread made before this already used for the evening's hands.
 *
 * Mutates `hands` and `tournaments` in place. `hands` must be in time order.
 */
export function joinPastMidnight(hands, tournaments) {
  // The name without its date: `SPACE KO(1126926187)_real_holdem_no-limit.txt`,
  // account prefix kept. Only names with a tournament id in them qualify — a
  // cash table's name repeats every day it is played and means nothing here.
  const undated = file => /\(\d+\)/.test(file) ? file.replace(/(^|\/)\d{8}_/, '$1') : null
  /** undated name -> its files, in the order their first hands were played */
  const filesOf = new Map()
  for (const h of hands) {
    const key = undated(h.file)
    if (!key) continue
    const list = filesOf.get(key)
    if (!list) filesOf.set(key, [h.file])
    else if (!list.includes(h.file)) list.push(h.file)
  }
  const summaryName = file => file.replace(/\.txt$/, '_summary.txt')
  for (const files of filesOf.values()) {
    if (files.length < 2) continue
    const [first, ...later] = files
    const rename = new Set(later)
    // Renumber in play order so the replayer's #1…#n runs straight through.
    let next = 0
    for (const h of hands) {
      if (h.file !== first && !rename.has(h.file)) continue
      h.file = first
      h.index = next++
    }

    const names = new Set(files.map(summaryName))
    const parts = tournaments.filter(t => names.has(t.file))
    if (!parts.length) continue
    for (const t of parts) tournaments.splice(tournaments.indexOf(t), 1)
    parts.sort((a, b) => files.indexOf(a.file.replace(/_summary\.txt$/, '.txt')) -
      files.indexOf(b.file.replace(/_summary\.txt$/, '.txt')))
    // Normally there is one summary, beside the last file. Two would mean he
    // busted before midnight and bought back in after it: one run each, so the
    // runs are chained and renumbered, and the totals are sums — the same shape
    // a re-entry written into a single summary file already has.
    const last = parts[parts.length - 1]
    const entries = parts.flatMap(t => summaryEntriesOf(t)).map((e, i) => ({ ...e, life: i + 1 }))
    tournaments.push({
      ...last,
      file: summaryName(first),
      buyInTotal: parts.reduce((n, t) => n + t.buyInTotal, 0),
      winnings: parts.reduce((n, t) => n + t.winnings, 0),
      bounty: parts.reduce((n, t) => n + t.bounty, 0),
      net: parts.reduce((n, t) => n + t.net, 0),
      started: parts[0].started ?? last.started,
      entries,
    })
  }
}

/** A summary's runs, or its own figures as one run when it has none listed. */
function summaryEntriesOf(t) {
  if (t.entries?.length) return t.entries
  const { buyInTotal, buyInText, registered, prizepool, finishPlace, winnings, bounty, net } = t
  return [{ life: 1, buyInTotal, buyInText, registered, prizepool, finishPlace, winnings, bounty, net }]
}

export function parseHistoryDir(dir) {
  return parseHistoryDirs([dir])
}
