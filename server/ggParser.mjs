// GGPoker hand-history parser: the .txt files inside a PokerCraft download.
//
// Reached through server/parser.mjs, which hands over any text that starts like
// one of these. Produces the same Hand and TournamentSummary shapes as Winamax
// (src/lib/types.ts), so nothing past the parser knows there are two rooms.
//
// What is different about GG, and why this is its own file:
//   - the player is always "Hero" and everyone else is a code;
//   - a file is written NEWEST HAND FIRST;
//   - an uncalled bet is handed back on its own line and is not in the pot;
//   - players can straddle, more than once, and the amount is the new total;
//   - a board can be run twice, and an all-in can be cashed out;
//   - times carry no zone. They are read as UTC, like Winamax's.
//
// THE POT CHECK. Nobody documents this format. A line this parser has never seen
// would otherwise become a hand with money missing from it, graded with
// confidence. So the chips that went in must add up to the pot GG printed, and a
// hand where they do not is not read: it is counted in `unread`, which the upload
// says out loud.
//
// Only dollars. Totals add every result together, and GG also deals in other
// currencies; those hands are counted in `unread` too.

export const GG_SITE = 'ggpoker'
export const GG_PREFIX = 'gg'

const MONEY = String.raw`\$?([\d,]+(?:\.\d+)?)`
const DATE = String.raw`(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})`
const re = (s, flags) => new RegExp(s, flags)

const RE = {
  tourney: re(String.raw`^Poker Hand #([A-Z]{2}\d+): Tournament #(\d+), (.+) Hold'em No Limit - Level ?(\d+) ?\(${MONEY}\/${MONEY}(?:\(${MONEY}\))?\) - ${DATE}$`),
  cash: re(String.raw`^Poker Hand #([A-Z]{2}\d+): Hold'em No Limit \(\$([\d,.]+)\/\$([\d,.]+)\) - ${DATE}$`),
  table: /^Table '(.*?)' (\d+)-max Seat #(\d+) is the button$/,
  seat: re(String.raw`^Seat (\d+): (.+?) \(${MONEY} in chips\)$`),
  street: /^\*\*\* (?:(FIRST|SECOND|THIRD) )?(HOLE CARDS|FLOP|TURN|RIVER|SHOWDOWN|SUMMARY) \*\*\*\s*(.*)$/,
  dealt: /^Dealt to (.+?) \[(.+?)\]$/,
  ante: re(String.raw`^(.+?): posts (?:the )?ante ${MONEY}`),
  // GG's bonus money, put in the pot before the blinds: the same thing as a Winamax Escape bonus.
  cashDrop: re(String.raw`^Cash Drop to Pot : total ${MONEY}`),
  sb: re(String.raw`^(.+?): posts (?:the )?small blind ${MONEY}`),
  bb: re(String.raw`^(.+?): posts (?:the )?big blind ${MONEY}`),
  straddle: re(String.raw`^(.+?): straddles? ${MONEY}( and is all-in)?$`),
  fold: /^(.+?): folds\b/,
  check: /^(.+?): checks\b/,
  call: re(String.raw`^(.+?): calls ${MONEY}( and is all-in)?$`),
  bet: re(String.raw`^(.+?): bets ${MONEY}( and is all-in)?$`),
  raise: re(String.raw`^(.+?): raises ${MONEY} to ${MONEY}( and is all-in)?$`),
  shows: /^(.+?): shows \[(.+?)\](?: \((.+)\))?$/,
  returned: re(String.raw`^Uncalled bet \(${MONEY}\) returned to (.+)$`),
  cashoutIn: re(String.raw`^(.+?): Receives Cashout \(${MONEY}\)$`),
  cashoutFee: re(String.raw`^(.+?): Pays Cashout Risk \(${MONEY}\)$`),
  collected: re(String.raw`^(.+?) collected ${MONEY} from pot$`),
  totalPot: re(String.raw`^Total pot ${MONEY} \|(.*)$`),
  board: /^(?:(FIRST|SECOND|THIRD) )?Board \[(.+?)\]$/,
}

// num, cards, round, potAddsUp and byTime are also coinPokerParser.mjs's.
export const num = s => Number(String(s).replace(/,/g, ''))
export const cards = s => s.trim().split(/\s+/)
const iso = s => {
  const [y, mo, d, h, mi, sec] = s.match(/\d+/g).map(Number)
  return new Date(Date.UTC(y, mo - 1, d, h, mi, sec)).toISOString()
}
const clean = text => String(text).replace(/^\uFEFF/, '').trimStart()

export const isGgHands = text => /^Poker Hand #[A-Z]{2}\d/.test(clean(text))
export const isGgSummary = text => /^Tournament #\d+, /.test(clean(text))

function parseHand(block, file) {
  const lines = block.split('\n').map(l => l.trim()).filter(Boolean)
  const t = lines[0]?.match(RE.tourney)
  const c = t ? null : lines[0]?.match(RE.cash)
  if (!t && !c) return null
  const number = (t ?? c)[1]
  const hand = {
    id: `${GG_PREFIX}:${number}`,
    site: GG_SITE,
    file,
    index: 0,
    gameType: t ? 'tournament' : 'cashgame',
    tournamentName: t ? t[3].trim() : null,
    tournamentId: t ? t[2] : null,
    buyIn: null,
    level: t ? +t[4] : null,
    handId: number,
    ante: t?.[7] ? num(t[7]) : 0,
    sb: num(t ? t[5] : c[2]),
    bb: num(t ? t[6] : c[3]),
    currency: t ? 'chips' : '$',
    timestamp: iso(t ? t[8] : c[4]),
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
    totalPot: null,
    rake: 0,
    escapePot: 0,
    cashVariant: null,
  }

  let street = 'blinds'
  let inSummary = false
  const shown = []
  const returned = []
  const cashouts = []
  const posted = {} // blinds and straddles so far, per player
  const act = (type, m, more = {}) => hand.actions.push({ street, type, player: m[1], ...more })
  let m
  for (const line of lines.slice(1)) {
    if ((m = line.match(RE.street))) {
      const [, run, name, rest] = m
      inSummary = name === 'SUMMARY'
      if (name === 'HOLE CARDS') street = 'preflop'
      else if (name === 'SHOWDOWN') street = 'showdown'
      else if (!inSummary && (!run || run === 'FIRST')) {
        // The first run is the board the hand is read on; the others are kept apart.
        street = name.toLowerCase()
        hand.board = [...rest.matchAll(/\[(.+?)\]/g)].flatMap(g => cards(g[1]))
      }
      continue
    }
    if (inSummary) {
      if ((m = line.match(RE.totalPot))) {
        hand.totalPot = num(m[1])
        // Rake, Jackpot, Bingo, Fortune, Tax: everything the room kept.
        hand.rake = round([...m[2].matchAll(re(MONEY, 'g'))].reduce((s, x) => s + num(x[1]), 0))
      } else if ((m = line.match(RE.board)) && (m[1] === 'SECOND' || m[1] === 'THIRD')) {
        ;(hand.otherBoards ??= []).push(cards(m[2]))
      }
      continue
    }
    if ((m = line.match(RE.table))) {
      hand.tableName = m[1]; hand.maxSeats = +m[2]; hand.buttonSeat = +m[3]
    } else if ((m = line.match(RE.seat))) hand.seats.push({ seat: +m[1], name: m[2], stack: num(m[3]), bounty: null })
    else if ((m = line.match(RE.cashDrop))) hand.escapePot = num(m[1])
    else if ((m = line.match(RE.dealt))) { hand.heroName = m[1]; hand.heroCards = cards(m[2]) }
    else if ((m = line.match(RE.collected))) hand.winners.push({ player: m[1], amount: num(m[2]) })
    else if ((m = line.match(RE.returned))) returned.push({ player: m[2], amount: num(m[1]) })
    else if ((m = line.match(RE.shows))) shown.push({ player: m[1], cards: cards(m[2]), desc: m[3] || null })
    else if ((m = line.match(RE.ante))) act('ante', m, { amount: num(m[2]) })
    else if ((m = line.match(RE.sb))) { posted[m[1]] = num(m[2]); act('sb', m, { amount: num(m[2]) }) }
    else if ((m = line.match(RE.bb))) { posted[m[1]] = (posted[m[1]] ?? 0) + num(m[2]); act('bb', m, { amount: num(m[2]), oop: false }) }
    else if ((m = line.match(RE.straddle))) {
      // Written as what the player now has in front ("straddle $0.4" after $0.2 is
      // $0.2 more). Kept as a blind that is not THE big blind, which is what `oop`
      // means everywhere: it is money posted, not a decision, and moves no seat.
      const to = num(m[2])
      act('bb', m, { amount: round(to - (posted[m[1]] ?? 0)), oop: true })
      posted[m[1]] = to
      hand.straddle = Math.max(hand.straddle ?? 0, to)
    }
    else if ((m = line.match(RE.raise))) act('raise', m, { amount: num(m[2]), to: num(m[3]), allIn: !!m[4] })
    else if ((m = line.match(RE.call))) act('call', m, { amount: num(m[2]), allIn: !!m[3] })
    else if ((m = line.match(RE.bet))) act('bet', m, { amount: num(m[2]), allIn: !!m[3] })
    else if ((m = line.match(RE.check))) act('check', m)
    else if ((m = line.match(RE.fold))) act('fold', m)
    else if ((m = line.match(RE.cashoutIn))) cashouts.push({ player: m[1], amount: num(m[2]) })
    else if ((m = line.match(RE.cashoutFee))) cashouts.push({ player: m[1], amount: -num(m[2]) })
    // Anything else is ignored here and caught by the pot check if it moved money.
  }

  if (hand.gameType === 'cashgame') hand.cashVariant = /^RushAndCash/.test(hand.tableName ?? '') ? 'Rush & Cash' : 'CashGame'
  if (returned.length) hand.returned = returned
  if (cashouts.length) hand.cashouts = cashouts
  // Cards shown after everyone else folded are a courtesy, not a showdown. So are
  // the ones a folded player shows while the others play it out.
  const folded = new Set(hand.actions.filter(a => a.type === 'fold').map(a => a.player))
  if (hand.seats.filter(s => !folded.has(s.name)).length >= 2) hand.showdown = shown.filter(s => !folded.has(s.player))

  return potAddsUp(hand) ? hand : null
}

export const round = n => Math.round(n * 100) / 100

/** Everything put in, less what was handed back, is the pot; and the pot went somewhere. */
export function potAddsUp(hand) {
  if (hand.totalPot == null || !hand.seats.length || hand.buttonSeat == null) return false
  let put = 0
  let bets = {}
  let street = null
  for (const a of hand.actions) {
    const s = a.street === 'blinds' ? 'preflop' : a.street
    if (s !== street) { bets = {}; street = s }
    const add = a.type === 'raise' ? a.to - (bets[a.player] ?? 0) : a.amount ?? 0
    put += add
    if (a.type !== 'ante') bets[a.player] = (bets[a.player] ?? 0) + add
  }
  const sum = list => (list ?? []).reduce((n, x) => n + x.amount, 0)
  const slack = hand.currency === 'chips' ? 1.5 : 0.015
  return (
    Math.abs(put + hand.escapePot - sum(hand.returned) - hand.totalPot) < slack &&
    // Split pots lose a cent or a chip a share.
    Math.abs(sum(hand.winners) + hand.rake - hand.totalPot) < slack * Math.max(2, hand.winners.length)
  )
}

/** Oldest first, so hand #1 is the first one played and stays so when a later download has more. */
export const byTime = (a, b) =>
  a.timestamp.localeCompare(b.timestamp) || a.handId.length - b.handId.length || a.handId.localeCompare(b.handId)

export function parseGgHands(text, file) {
  const hands = []
  let unread = 0
  for (const block of clean(text).replace(/\r/g, '').split(/^(?=Poker Hand #)/m)) {
    if (!block.trim()) continue
    let hand = null
    try {
      hand = parseHand(block, file)
    } catch {
      // counted below
    }
    if (hand) hands.push(hand)
    else unread++
  }
  hands.sort(byTime).forEach((h, i) => (h.index = i))
  return { hands, heroName: hands.findLast(h => h.heroName)?.heroName ?? null, unread }
}

/**
 * A "Game summary" file: one tournament, all of its buy-ins together.
 *
 * GG says how many re-entries there were and one total for what came back, not
 * which entry won it. The app shows one row per entry, so each is charged its
 * buy-in and the last one, the one that finished, gets the finish and the money.
 *
 * Null for a currency other than dollars, or a file missing what it is read for.
 */
export function parseGgSummary(text, file) {
  const body = clean(text).replace(/\r/g, '')
  const get = r => body.match(r)
  const head = get(/^Tournament #(\d+), (.+), [^,\n]+$/m)
  const buyIn = get(/^Buy-in: (.+)$/m)
  if (!head || !buyIn) return null
  if (/[€£¥₮₩₹]|CN|C\$|R\$/.test(body.replace(head[2], ''))) return null
  const dollars = s => round([...s.matchAll(/\$([\d,]+(?:\.\d+)?)/g)].reduce((n, x) => n + num(x[1]), 0))
  const cost = dollars(buyIn[1])
  const place = get(/^(\d+)(?:st|nd|rd|th) : Hero, (.*)$/m)
  const total = get(/received a total of (.+)$/m)
  const back = total ? dollars(total[1]) : place ? dollars(place[2]) : 0
  const registered = get(/^([\d,]+) Players/m)
  const pool = get(/^Total Prize Pool: (.+)$/m)
  const runs = 1 + Number(get(/You made (\d+) (?:re-)?entries/)?.[1] ?? 0)
  const shared = {
    buyInTotal: cost,
    buyInText: buyIn[1].trim(),
    registered: registered ? num(registered[1]) : null,
    prizepool: pool ? dollars(pool[1]) : null,
    bounty: 0,
  }
  const entries = Array.from({ length: runs }, (_, i) => {
    const last = i === runs - 1
    const winnings = last ? back : 0
    return { life: i + 1, ...shared, finishPlace: last && place ? +place[1] : null, winnings, net: round(winnings - cost) }
  })
  const started = get(re(`Tournament started ${DATE}`))
  return {
    file,
    site: GG_SITE,
    name: head[2].trim(),
    tournamentId: head[1],
    player: null,
    ...shared,
    buyInTotal: round(cost * runs),
    mode: null,
    type: null,
    speed: null,
    started: started ? iso(started[1]) : null,
    finishPlace: place ? +place[1] : null,
    winnings: back,
    net: round(back - cost * runs),
    entries,
  }
}

/**
 * One tournament, one file, off Winamax. Mutates both lists; `hands` must be in time order.
 *
 * Winamax pairs `x.txt` with `x_summary.txt`, and everything downstream does too.
 * GG names its two downloads differently, and a CoinPoker download can start
 * halfway through a tournament, so they are paired here by the tournament number
 * inside them, under the name of the first hands file.
 */
export function pairTournaments(hands, tournaments) {
  const elsewhere = x => x.site && x.site !== 'winamax' && x.tournamentId
  const idOf = x => `${x.site}/${x.tournamentId}`
  const fileOf = new Map()
  const count = new Map()
  for (const h of hands) {
    if (!elsewhere(h)) continue
    if (!fileOf.has(idOf(h))) fileOf.set(idOf(h), h.file)
    h.file = fileOf.get(idOf(h))
    const n = count.get(idOf(h)) ?? 0
    h.index = n
    count.set(idOf(h), n + 1)
  }
  // The same result downloaded twice is one result: the fuller one, which is the later.
  const fullness = t => t.entries.length * 2 + (t.finishPlace ? 1 : 0)
  const best = new Map()
  for (const t of tournaments) {
    if (!elsewhere(t)) continue
    const other = best.get(idOf(t))
    if (!other || fullness(t) > fullness(other)) best.set(idOf(t), t)
  }
  for (let i = tournaments.length - 1; i >= 0; i--) {
    const t = tournaments[i]
    if (!elsewhere(t)) continue
    if (best.get(idOf(t)) !== t) { tournaments.splice(i, 1); continue }
    const file = fileOf.get(idOf(t))
    if (file) t.file = file.replace(/\.txt$/, '_summary.txt')
  }
}
