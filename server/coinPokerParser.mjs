// CoinPoker hand-history parser: the .txt file CoinPoker emails after a "Download
// Hands" in PokerIntel, cash or tournaments. No Limit Hold'em only.
//
// Reached through server/parser.mjs, like ggParser.mjs, and with the same rule:
// nobody documents this format, so a hand whose chips do not add up to the pot
// CoinPoker printed is not read. It is counted in `unread`, which the upload says.
//
// What is different here:
//   - the player is always "Hero" and everyone else is a code that changes EVERY hand;
//   - amounts are in USDT, shown as dollars;
//   - times are in the player's own time zone, named at the end of the header;
//   - "ALLIN x" is the chips added, and does not say whether it bets, calls or raises;
//   - "RETURN x" is an uncalled bet coming back;
//   - "posts auto big blind" / "AUTOBB" is a player paying to join. He is then
//     written as checking when his turn comes, before anyone has raised;
//   - "SPLASH dropped" is bonus money. See splash().
//
// Omaha and bomb pots (no preflop, often two boards) are not read.
//
// CoinPoker's download has no tournament results: no place, no prize. The Mac app finds
// them in the desktop app's log and writes them in a small format of ours, which
// parseCpSummary reads (mac/coinpoker-log.js is the other end). Without it a
// tournament has its hands and an unknown result.
import { cpIso } from '../src/lib/cpTime.mjs'
import { byTime, cards, num, potAddsUp, round } from './ggParser.mjs'

export const CP_SITE = 'coinpoker'
export const CP_PREFIX = 'cp'

const MONEY = String.raw`[₮$]?([\d,]+(?:\.\d+)?)`
const ALLIN = String.raw`( and is all-in)?$`
const re = (s, flags) => new RegExp(s, flags)

const RE = {
  header: re(String.raw`^CoinPoker Hand #(\d+): NLH \(${MONEY}\/${MONEY}(?:\/${MONEY})?\) (?:- )?(\d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2}:\d{2})(?: (\S+))?$`),
  table: /^Table '(.*?)' (\d+)-max Seat #(\d+) is the button$/,
  tourney: /^Tournament '(.*)' '(\d+)' (\d+)-max Seat #(\d+) is the button$/,
  seat: re(String.raw`^Seat (\d+): (.+?) \(${MONEY} in chips(?:, .+)?\)$`),
  street: /^\*\*\* (?:(FIRST|SECOND|THIRD) )?(HOLE CARDS|FLOP|TURN|RIVER|SHOW ?DOWN|SUMMARY) \*\*\*\s*(.*)$/,
  dealt: /^Dealt to (.+?) \[(.+?)\]$/,
  splash: re(String.raw`^(?:MEGA )?SPLASH dropped ${MONEY}$`),
  ante: re(String.raw`^(.+?): posts (?:the )?ante ${MONEY}`),
  sb: re(String.raw`^(.+?): posts (?:the )?small blind ${MONEY}`),
  bb: re(String.raw`^(.+?): posts (?:the )?big blind ${MONEY}`),
  autoBb: re(String.raw`^(.+?): (?:posts auto big blind|AUTOBB) ${MONEY}`),
  straddle: re(String.raw`^(.+?): (?:posts )?straddle ${MONEY}`, 'i'),
  fold: /^(.+?): folds\b/,
  check: /^(.+?): checks\b/,
  call: re(String.raw`^(.+?): calls ${MONEY}${ALLIN}`),
  bet: re(String.raw`^(.+?): bets ${MONEY}${ALLIN}`),
  raise: re(String.raw`^(.+?): raises ${MONEY} to ${MONEY}${ALLIN}`),
  allIn: re(String.raw`^(.+?): ALLIN ${MONEY}$`),
  returned: re(String.raw`^(.+?): RETURN ${MONEY}$`),
  shows: /^(.+?): shows \[(.+?)\](?: \((.+)\))?$/,
  collected: re(String.raw`^(.+?) collected ${MONEY} from `),
  totalPot: re(String.raw`^Total pot ${MONEY}(.*)$`),
  board: /^(?:(FIRST|SECOND|THIRD) )?Board \[(.+?)\]$/,
}

const clean = text => String(text).replace(/^\uFEFF/, '').trimStart()
export const isCpHands = text => /^CoinPoker Hand #\d/.test(clean(text))
export const isCpSummary = text => /^CoinPoker Tournament #\d/.test(clean(text))

/**
 * `blindOutsideRaise`: whether a joining player's raise "to" leaves out the blind he
 * had already paid. The room has written it both ways; the pot says which this is.
 */
function parseHand(block, file, blindOutsideRaise) {
  const lines = block.split('\n').map(l => l.trim()).filter(Boolean)
  const head = lines[0]?.match(RE.header)
  if (!head) return null
  const hand = {
    id: `${CP_PREFIX}:${head[1]}`,
    site: CP_SITE,
    file,
    index: 0,
    gameType: 'cashgame',
    tournamentName: null,
    buyIn: null,
    level: null,
    handId: head[1],
    ante: head[4] ? num(head[4]) : 0,
    sb: num(head[2]),
    bb: num(head[3]),
    currency: '$',
    timestamp: cpIso(head[5], head[6]),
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
    cashVariant: 'CashGame',
  }

  let street = 'blinds'
  let inSummary = false
  let dropped = 0
  let bets = {} // what each player has in front on this street
  const joined = {} // blinds paid to join, per player
  const shown = []
  const returned = []
  /** Blinds and straddles go before the first decision, wherever the file has them. */
  const post = (type, m, amount, more = {}) => {
    const action = { street: 'blinds', type, player: m[1], amount, ...more }
    const at = hand.actions.findIndex(a => a.street !== 'blinds')
    if (at < 0) hand.actions.push(action)
    else hand.actions.splice(at, 0, action)
    if (type !== 'ante') bets[m[1]] = round((bets[m[1]] ?? 0) + amount)
  }
  const act = (type, player, more = {}) => hand.actions.push({ street, type, player, ...more })
  const top = () => Math.max(0, ...Object.values(bets))
  /** `total` is what the player has in front afterwards. */
  const put = (player, total, allIn) => {
    const had = bets[player] ?? 0
    const most = top()
    if (!most) act('bet', player, { amount: total, allIn })
    else if (total > most) act('raise', player, { amount: round(total - most), to: total, allIn })
    else act('call', player, { amount: round(total - had), allIn })
    bets[player] = total
  }
  let m
  for (const line of lines.slice(1)) {
    if ((m = line.match(RE.street))) {
      const [, run, name, rest] = m
      inSummary = name === 'SUMMARY'
      if (name === 'HOLE CARDS') street = 'preflop'
      else if (name.startsWith('SHOW')) street = 'showdown'
      else if (!inSummary) {
        bets = {}
        if (!run || run === 'FIRST') {
          // The first run is the board the hand is read on; the others are kept apart.
          street = name.toLowerCase()
          hand.board = [...rest.matchAll(/\[(.+?)\]/g)].flatMap(g => cards(g[1]))
        }
      }
      continue
    }
    if (inSummary) {
      if ((m = line.match(RE.totalPot))) {
        hand.totalPot = num(m[1])
        // The rake, and the Splash fee where there is one.
        hand.rake = round([...m[2].matchAll(re(String.raw`(-?)[₮$](-?)([\d,]+(?:\.\d+)?)`, 'g'))].reduce((s, x) => s + num(x[3]) * (x[1] || x[2] ? -1 : 1), 0))
      } else if ((m = line.match(RE.board)) && (m[1] === 'SECOND' || m[1] === 'THIRD')) {
        ;(hand.otherBoards ??= []).push(cards(m[2]))
      }
      continue
    }
    if ((m = line.match(RE.table))) {
      hand.tableName = m[1]; hand.maxSeats = +m[2]; hand.buttonSeat = +m[3]
    } else if ((m = line.match(RE.tourney))) {
      Object.assign(hand, { gameType: 'tournament', tournamentName: m[1].trim(), tournamentId: m[2], currency: 'chips', cashVariant: null, maxSeats: +m[3], buttonSeat: +m[4] })
    } else if ((m = line.match(RE.seat))) hand.seats.push({ seat: +m[1], name: m[2], stack: num(m[3]), bounty: null })
    else if ((m = line.match(RE.splash))) dropped = num(m[1])
    else if ((m = line.match(RE.dealt))) { hand.heroName = m[1]; hand.heroCards = cards(m[2]) }
    else if ((m = line.match(RE.returned))) returned.push({ player: m[1], amount: num(m[2]) })
    else if ((m = line.match(RE.shows))) {
      // Shown once per board when a hand is run twice.
      if (!shown.some(s => s.player === m[1])) shown.push({ player: m[1], cards: cards(m[2]), desc: m[3] || null })
    }
    else if ((m = line.match(RE.ante))) post('ante', m, num(m[2]))
    else if ((m = line.match(RE.sb))) post('sb', m, num(m[2]))
    // `oop` means everywhere a blind that is not THE big blind: money posted, moving no seat.
    else if ((m = line.match(RE.bb))) post('bb', m, num(m[2]), { oop: hand.actions.some(a => a.type === 'bb' && !a.oop) })
    else if ((m = line.match(RE.autoBb))) { joined[m[1]] = num(m[2]); post('bb', m, num(m[2]), { oop: true }) }
    else if ((m = line.match(RE.straddle))) {
      const to = num(m[2])
      post('bb', m, round(to - (bets[m[1]] ?? 0)), { oop: true })
      hand.straddle = Math.max(hand.straddle ?? 0, to)
    }
    else if ((m = line.match(RE.raise))) {
      const left = blindOutsideRaise && street === 'preflop' ? joined[m[1]] ?? 0 : 0
      put(m[1], round(num(m[3]) + left), !!m[4])
    }
    else if ((m = line.match(RE.allIn))) put(m[1], round((bets[m[1]] ?? 0) + num(m[2])), true)
    else if ((m = line.match(RE.call))) {
      act('call', m[1], { amount: num(m[2]), allIn: !!m[3] })
      bets[m[1]] = round((bets[m[1]] ?? 0) + num(m[2]))
    }
    else if ((m = line.match(RE.bet))) { act('bet', m[1], { amount: num(m[2]), allIn: !!m[3] }); bets[m[1]] = num(m[2]) }
    else if ((m = line.match(RE.check))) act('check', m[1])
    else if ((m = line.match(RE.fold))) act('fold', m[1])
    else if ((m = line.match(RE.collected))) hand.winners.push({ player: m[1], amount: num(m[2]) })
    // A line nobody has seen that names an amount: at these stakes the pot check can miss a
    // cent, and an all-in's missing winner would pass for insurance.
    else if (/₮\s?\d/.test(line)) return null
  }

  if (returned.length) hand.returned = returned
  // Cards shown after everyone else folded are a courtesy, not a showdown.
  const folded = new Set(hand.actions.filter(a => a.type === 'fold').map(a => a.player))
  if (hand.seats.filter(s => !folded.has(s.name)).length >= 2) hand.showdown = shown.filter(s => !folded.has(s.player))

  if (hand.totalPot == null) return null
  if (hand.heroCards && hand.heroCards.length !== 2) return null // Omaha, whatever the header says
  splash(hand, dropped)
  cashOut(hand)
  return potAddsUp(hand) ? hand : null
}

/**
 * Bonus money. CoinPoker's own explanation: half of what is dropped is shared by
 * everyone at the table and paid into their wallets, half goes to the winners' stacks
 * (40% at 250/500 and above), equally if there are several. The file counts all of it in
 * "Total pot" and none of it in what a player collected.
 *
 * So only the winners' part is dead money in this hand, and it is added to what they
 * won. The wallet part never touches the table and is left out of the results.
 */
function splash(hand, dropped) {
  if (!dropped) return
  const won = [...new Set(hand.winners.map(w => w.player))]
  const inPot = round(dropped * (hand.bb >= 500 ? 0.4 : 0.5))
  hand.totalPot = round(hand.totalPot - dropped + inPot)
  if (!won.length) return
  hand.escapePot = inPot
  const share = round(inPot / won.length)
  won.forEach((player, i) => {
    const w = hand.winners.find(x => x.player === player)
    w.amount = round(w.amount + (i ? share : inPot - share * (won.length - 1)))
  })
}

/**
 * All-in insurance, which the file never names: what was collected is then not the pot.
 * Someone all-in who lost still collected something, or the winner took less than he won.
 * Only the cases with one reading are read; anything else fails the pot check.
 */
function cashOut(hand) {
  if (!hand.actions.some(a => a.allIn)) return
  const got = round(hand.winners.reduce((n, w) => n + w.amount, 0))
  const over = round(got + hand.rake - hand.totalPot)
  if (over > 0.015) {
    // Per player: with side pots he is paid once for each.
    const total = {}
    for (const w of hand.winners) total[w.player] = round((total[w.player] ?? 0) + w.amount)
    const paid = Object.keys(total).filter(p => Math.abs(total[p] - over) < 0.006)
    if (paid.length !== 1 || Object.keys(total).length < 2) return
    hand.winners = hand.winners.filter(w => w.player !== paid[0])
    hand.cashouts = [{ player: paid[0], amount: total[paid[0]] }]
  } else if (over < -0.03 && hand.winners.length === 1) {
    const [w] = hand.winners
    w.amount = round(w.amount - over)
    hand.cashouts = [{ player: w.player, amount: over }]
  }
}

export function parseCpHands(text, file) {
  const hands = []
  let unread = 0
  for (const block of clean(text).replace(/\r/g, '').split(/^(?=CoinPoker Hand #)/m)) {
    if (!block.trim()) continue
    let hand = null
    try {
      hand = parseHand(block, file, false) ?? parseHand(block, file, true)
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
 * A tournament's result, as mac/coinpoker-log.js writes it: `Key : value` lines, amounts
 * in dollars, one `Entry : place / won` line per buy-in. `?` is "the log did not say".
 */
export function parseCpSummary(text, file) {
  const body = clean(text).replace(/\r/g, '')
  const get = key => new RegExp(`^${key} : (.+)$`, 'm').exec(body)?.[1].trim() ?? null
  const amount = key => (/^\d+(\.\d+)?$/.test(get(key) ?? '') ? Number(get(key)) : null)
  const id = /^CoinPoker Tournament #(\d+)/.exec(body)?.[1]
  const cost = amount('Buy-in')
  const runs = [...body.matchAll(/^Entry : (\d+|\?) \/ (\d+(?:\.\d+)?)$/gm)]
  if (!id || cost == null || !runs.length) return null
  const shared = { buyInTotal: cost, buyInText: `$${cost.toFixed(2)}`, registered: amount('Players'), prizepool: amount('Prizepool'), bounty: 0 }
  const entries = runs.map(([, place, won], i) => ({
    life: i + 1, ...shared, finishPlace: place === '?' ? null : +place, winnings: +won, net: round(won - cost),
  }))
  const last = entries.at(-1)
  const winnings = round(entries.reduce((n, e) => n + e.winnings, 0))
  return {
    file, site: CP_SITE, name: get('Name') ?? '', tournamentId: id, player: null,
    ...shared, buyInTotal: round(cost * runs.length),
    mode: null, type: null, speed: null, started: get('Started'),
    finishPlace: last.finishPlace, winnings, net: round(winnings - cost * runs.length), entries,
  }
}
