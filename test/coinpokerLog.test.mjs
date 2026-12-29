// CoinPoker's log, turned into hands inside the Mac app (mac/coinpoker-log.js).
// The log below is invented, in the shape the real one has.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createHmac } from 'node:crypto'

import { parseHandFile, parseTournamentSummary } from '../server/parser.mjs'
import { engine } from './helpers/engine.mjs'

const code = fs.readFileSync(new URL('../mac/coinpoker-log.js', import.meta.url), 'utf8')
// Its own world, like the Mac app's: nothing of Node is there to lean on.
const box = vm.createContext({})
vm.runInContext(code, box)
const coded = key => text => createHmac('sha256', key).update(text).digest('hex').slice(0, 8)
const read = (...texts) => {
  const log = box.coinPokerLog(coded('s'))
  for (const t of texts) log.add(t)
  const files = JSON.parse(JSON.stringify(log.files()))
  read.skipped = log.skipped()
  return files
}

const STAMP = '2026-01-02 20:00:00:123 [info]  [UNITY] Stdout: '
const line = o => `${STAMP}[Method] -> SendMessageToPipe - ${JSON.stringify(o)}\n`
const C = s => ({ value: { A: 'ACE', K: 'KING', Q: 'QUEEN', 9: 'NINE', 8: 'EIGHT', 7: 'SEVEN', 5: 'FIVE', 4: 'FOUR', 2: 'TWO' }[s[0]], suit: { s: 'SPADES', h: 'HEARTS', d: 'DIAMONDS', c: 'CLUBS' }[s[1]] })
const lobby = (n, request, data) => line({ EventName: 'receive_from_tournament_lobby', Data: { room_name: `Comm_Tournament_${n}`, request_id: `tournamentlobby.${request}`, data: JSON.stringify(data) } })

/** A table whose messages are written as the app logs them. `stacks` moves with the play. */
function table(room, names, start) {
  const stacks = [...start]
  const say = (Cmd, bean, id) => line({ EventName: 'extension_event', Data: { cmd_bean: { Cmd, RoomName: room, BeanData: JSON.stringify({ ...bean, gameHandId: id }) } } })
  return {
    open: () => say('game.game_alldata', { userName: names[0] }, null),
    say,
    stacks,
    hand(id, { at = Date.UTC(2026, 0, 2, 20), ante = 0, blinds = [0.05, 0.1], button = 1, play, cards = 'As Kd', end = true }) {
      const S = (cmd, bean) => say(`game.${cmd}`, bean, id)
      let out = S('pre_hand_start_info', { sbAmount: blinds[0], bbAmount: blinds[1], anteAmount: ante, dealerSeatId: button, initTimeStamp: String(at) })
      out += S('seatInfo', { seatResponseDataList: names.map((userName, i) => ({ seatId: i + 1, userName, userChips: stacks[i], isPlaying: stacks[i] > 0 })) })
      for (const [what, a, b] of play) {
        if (what === 'start') out += S('game_start', {}) + S('hole_cards', { holeCards: cards.split(' ').map(C) })
        else if (what === 'board') {
          const c = a.split(' ').map(C)
          out += S('dealer_cards', { dealerCards: { FLOP: c.slice(0, 3), TURN: c[3] ? [c[3]] : null, RIVER: c[4] ? [c[4]] : null }, dealerCardsDoubleBoard: { FLOP: null, TURN: null, RIVER: null } })
        } else if (what === 'back') {
          stacks[a] = +(stacks[a] + b).toFixed(2)
          out += S('return_chips', { chipsToReturn: b, seatId: a + 1 })
        } else if (what === 'show') out += S('reveal_cards', { userCardListMap: [{ seatId: a + 1, cards: b.split(' ').map(C) }] })
        else if (what === 'win') {
          stacks[a] = +(stacks[a] + b).toFixed(2)
          if (end) out += S('winnerInfo', { winnerDataList: [{ potAmount: b, potAmountAfterRake: b, winnerDetails: { winnerList: [{ playerName: names[a], winAmountFromPot: b }] } }] })
        } else {
          stacks[a] = +(stacks[a] - (b ?? 0)).toFixed(2)
          out += S('seat', { caption: what, seatId: a + 1, userName: names[a], userChips: stacks[a], betAmout: b ?? 0 })
        }
      }
      return out
    },
  }
}
const steal = [['SB', 1, 0.05], ['BB', 2, 0.1], ['start'], ['Raise', 0, 0.3], ['Fold', 1], ['Fold', 2], ['back', 0, 0.2], ['win', 0, 0.25]]

test('a cash hand from the log is the hand CoinPoker would email', () => {
  const t = table('NL 0.05-0.10 (B) 900001', ['nova', 'rio "x" 9', 'zed'], [10, 10, 10])
  const files = read(t.open() + t.hand('700001', { play: steal }))
  assert.deepEqual(Object.keys(files), ['CP20260102 cash.txt'])
  const { hands, unread } = parseHandFile(files['CP20260102 cash.txt'], 'x')
  assert.equal(unread, 0)
  const [h] = hands
  assert.deepEqual([h.id, h.sb, h.bb, h.timestamp, h.heroCards, h.currency], ['cp:700001', 0.05, 0.1, '2026-01-02T20:00:00.000Z', ['As', 'Kd'], '$'])
  assert.deepEqual(h.winners, [{ player: 'Hero', amount: 0.25 }])
  assert.doesNotMatch(files['CP20260102 cash.txt'], /nova|rio|zed/, 'no name leaves the Mac')
})

test('a hand cut anywhere is read the same: two logs, or a message in pieces', () => {
  const t = table('NL 0.05-0.10 (B) 1', ['nova', 'rio', 'zed'], [10, 10, 10])
  const log = t.open() + t.hand('1', { play: steal }) + t.hand('2', { play: steal })
  const whole = read(log)
  assert.equal(parseHandFile(whole['CP20260102 cash.txt'], 'x').hands.length, 2)
  for (let i = 1; i < log.length; i += 97) assert.deepEqual(read(log.slice(0, i), log.slice(i)), whole)
  const middle = log.indexOf('"Raise') + 3
  assert.deepEqual(read(`${log.slice(0, middle)}\n${STAMP}${log.slice(middle)}`), whole)
})

test('only finished hands he was dealt into', () => {
  const t = table('NL 0.05-0.10 (B) 1', ['nova', 'rio', 'zed'], [10, 10, 10])
  const watched = steal.filter(p => p[0] !== 'start')
  assert.deepEqual(read(t.open() + t.hand('1', { play: watched }) + t.hand('2', { play: steal, end: false })), {})
  // Sat down halfway: the start is missing.
  const late = t.hand('3', { play: steal })
  assert.deepEqual(read(t.open() + late.slice(late.indexOf('\n') + 1)), {})
  assert.deepEqual(read('nothing here\n{"broken'), {})
})

const status = (n, isBurstOut, isRegistered) => lobby(n, 'user_tournament_status', { status: 'x', isBurstOut, isRegistered })
const lobbyOf = (n, { reg = true, bounty = false, pool = 200 } = {}) =>
  lobby(n, 'room_properties', { tournamentName: '₮5 Daily', tourneyRegistrationAmount: 4.6, registerEntryFee: 0.4, tourneyStartTimestamp: Date.UTC(2026, 0, 2, 19), tableSize: 3 }) +
  lobby(n, 'dynamic_lobby_data', { totalPrizePool: pool, isBounty: bounty }) +
  (reg ? status(n, false, false) + lobby(n, 'registration', { isSuccess: true }) : '') +
  lobby(n, 'join_table', { tableName: `₮5 Daily ${n}00`, roomProperties: { tournamentName: '₮5 Daily' } })
const bust = [['Ante', 0, 10], ['Ante', 1, 10], ['AllIn', 2, 4], ['SB', 1, 50], ['BB', 0, 100], ['start'], ['AllIn', 1, 940], ['AllIn', 0, 890], ['board', '9s 8s 7d 5c 4c'], ['show', 0, 'As Kd'], ['show', 1, '9h 9d'], ['win', 1, 2004]]
const out = (t, id, rank, more) => t.say('tournamentgame.message', { rank, prize: 0, totalUserBounty: 0, totalTournamentParticipants: 50, prizeCoinTypeId: 1, ...more }, id)
const place = (n, myRank, isUserBurstout = true) => lobby(n, 'user_dynamic_lobby_data', { myRank, totalPlayerCount: 61, isUserBurstout })
const T = 'CP20260102 T55.txt'
const R = 'CP20260102 T55_summary.txt'
const result = files => (files[R] ? parseTournamentSummary(files[R], 'x_summary.txt') : null)
/** One tournament; `deal` busts him, buying back in first when he is out. */
function tourney(n = '55', opts) {
  const t = table(`₮5 Daily ${n}00`, ['nova', 'rio', 'zed'], [1000, 1000, 4])
  let id = 0
  const deal = (more = {}) => {
    t.stacks.splice(0, 3, 1000, 1000, 4)
    return t.hand(`${n}${++id}`, { at: Date.UTC(2026, 0, 2, 23, 55 + 5 * id), ante: 10, blinds: [50, 100], play: bust, ...more })
  }
  return { t, deal, start: lobbyOf(n, opts) + t.open(), out: (rank, more) => out(t, `${n}${id}`, rank, more) }
}

test('a tournament: chips, a short ante, two entries, and the last place told', async () => {
  const g = tourney()
  const log = g.start + g.deal({ at: Date.UTC(2026, 0, 2, 23, 55) })
  assert.deepEqual(Object.keys(read(log)), [T], 'no result while he can still be in')
  const files = read(log + g.deal() + g.out(40) + place('55', 44) + lobby('55', 'dynamic_lobby_data', { totalPrizePool: 280.6, isBounty: false }))
  assert.deepEqual(Object.keys(files), [T, R])
  const { hands, unread } = parseHandFile(files[T], 'x')
  assert.deepEqual([hands.length, unread], [2, 0])
  assert.deepEqual(hands[0].actions.filter(a => a.type === 'ante').map(a => a.amount), [10, 10, 4])
  assert.deepEqual([hands[0].tournamentId, hands[0].tournamentName, hands[0].maxSeats, hands[0].board.length], ['55', '₮5 Daily', 3, 5])
  const { buildReplay } = await engine()
  assert.equal(buildReplay(hands[0]).at(-1).stacks.Hero, 0)
  const s = result(files)
  assert.deepEqual([s.buyInTotal, s.finishPlace, s.registered, s.prizepool, s.net], [10, 44, 61, 280.6, -10])
  assert.deepEqual(s.entries.map(e => e.finishPlace), [null, 44])
})

test('a prize is counted, a ticket is not called money, and the same name on another day is another tournament', () => {
  const a = tourney('55')
  const b = tourney('56')
  const files = read(a.start + a.deal() + a.out(2, { prize: 12.5 }) + b.start + b.deal() + b.out(2, { prize: 1, prizeCoinTypeId: 8 }))
  assert.equal(Object.keys(files).filter(k => !k.includes('summary')).length, 2)
  assert.deepEqual(Object.values(files).flatMap(t => parseTournamentSummary(t, 'x')?.net ?? []), [7.5])
})

test('a result the log does not prove is no result', () => {
  const after = (opts, end) => { const g = tourney('55', opts); return read(g.start + g.deal({ at: Date.UTC(2026, 0, 2, 23) }) + end(g)) }
  assert.equal(result(after({}, g => g.out(40))).net, -5)
  assert.equal(result(after({ reg: false }, g => g.out(40))), null, 'an earlier buy-in may be in a log that is gone')
  assert.equal(result(after({ bounty: true }, g => g.out(40))), null, 'a knockout')
  assert.equal(result(after({}, g => g.out(3, { prize: undefined }))), null, 'a prize not said is not zero')
  assert.equal(result(after({}, g => g.out(40) + g.deal())), null, 'bought back in and still playing')
  assert.equal(result(after({}, g => g.out(40) + g.deal() + place('55', 41))), null)
  assert.deepEqual(result(after({}, g => g.out(40) + g.deal() + g.out(30))).entries.map(e => e.finishPlace), [40, 30])
  assert.equal(result(after({}, g => g.out(1, { prize: 100 }) + place('55', 0, false))).net, 95, 'the winner keeps it')
  assert.equal(result(after({}, g => g.out(40) + place('55', undefined))).finishPlace, 40)
  assert.equal(result(after({}, g => g.out(40, { totalUserBounty: 7 }))), null)
  // He bust in a hand whose beginning is not in the log, and bought back in.
  const cut = tourney()
  const second = cut.start + cut.deal({ at: Date.UTC(2026, 0, 2, 23) }).split('\n').slice(1).join('\n') + cut.out(40) + cut.deal() + cut.out(30)
  assert.equal(result(read(second)), null)
  // Registering again, with the first time in a log that is gone.
  const late = tourney('55', { reg: false })
  for (const seen of ['', status('55', true, true), status('55', false, true)])
    assert.equal(result(read(late.start + seen + lobby('55', 'registration', { isSuccess: true }) + late.deal({ at: Date.UTC(2026, 0, 2, 23) }) + late.out(30))), null)
  // A log in the middle that cannot be read.
  const g0 = tourney()
  const log = box.coinPokerLog(coded('s'))
  log.add(g0.start)
  log.gap()
  log.add(g0.deal({ at: Date.UTC(2026, 0, 2, 23) }) + g0.out(40))
  assert.deepEqual(Object.keys(log.files()), [T])
  // Out once already when the log starts: registering again is not the beginning.
  const g = tourney('55', { reg: false })
  assert.equal(result(read(place('55', 60) + g.start + lobby('55', 'registration', { isSuccess: true }) + g.deal({ at: Date.UTC(2026, 0, 2, 23) }) + g.out(40))), null)
})

test('one odd hand costs only itself, and is counted', () => {
  const t = table('NL 0.05-0.10 (B) 1', ['nova', 'rio', 'zed'], [10, 10, 10])
  const good = t.open() + t.hand('1', { play: steal })
  const ids = files => Object.values(files).flatMap(x => parseHandFile(x, 'x').hands.map(h => h.id))
  const plus = more => [ids(read(good + more)), read.skipped]
  assert.deepEqual(plus(t.hand('2', { play: steal, cards: 'As Kd Qh 9c' })), [['cp:1'], 1], 'Omaha')
  assert.deepEqual(plus(t.hand('3', { play: steal }).replace('\\"seatResponseDataList\\":[', '\\"seatResponseDataList\\":[null,')), [['cp:1'], 1])
  assert.deepEqual(plus(t.hand('4', { play: [...steal.slice(0, 4), ['Teleport', 1, 1], ...steal.slice(4)] })), [['cp:1'], 1])
  // A tournament table whose tournament is not known must never pass for a cash game.
  const lost = table('₮5 Daily 5500', ['nova', 'rio', 'zed'], [1000, 1000, 4])
  assert.deepEqual(plus(lost.hand('5', { ante: 10, blinds: [50, 100], play: bust })), [['cp:1'], 1])
})

test('a table opened in a log that is gone is still his, and codes need the secret', () => {
  const a = table('NL 0.05-0.10 (B) 1', ['nova', 'rio', 'zed'], [10, 10, 10])
  const b = table('NL 0.05-0.10 (B) 2', ['nova', 'rio', 'zed'], [10, 10, 10])
  const text = Object.values(read(a.hand('1', { play: steal }) + b.open()))[0]
  assert.equal(parseHandFile(text, 'x').hands.length, 1)
  const log = box.coinPokerLog(coded('another'))
  log.add(a.hand('1', { play: steal }) + b.open())
  assert.notEqual(Object.values(log.files())[0], text)
})
