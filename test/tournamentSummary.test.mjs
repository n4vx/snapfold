// One summary file, two buy-ins.
//
// Winamax does not write a second file when he re-enters a tournament — it
// APPENDS a whole second summary to the first one, header and all. Every read
// in here was `text.match`, which returns the first match, so the second buy-in
// was invisible: his 2 September ATOM cost 10€ and the app said 5€, and the
// bounty he won on the second run of three other events was never counted.
//
// Six of his thirty tournament files are like this. The text below is his, cut
// down to the lines that are read.
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTournamentSummary } from '../server/parser.mjs'
import { engine } from './helpers/engine.mjs'

const { sessionStats, groupSessions, summaryEntries, summaryEntryFor } = await engine()

const block = ({ registered, prizepool, finish, won = '' }) => `Winamax Poker - Tournament summary : ATOM(1185320357) - Late Registration
Player : rioplays
Buy-In : 2€ + 2.50€ + 0.50€
Registered players : ${registered}
Mode : tt
Type : knockout
Speed : normal
Prizepool : ${prizepool}€
Tournament started 2026/09/02 17:45:01 UTC
You played 52min 52s 
You finished in ${finish}th place
${won}`

const ATOM = [
  block({ registered: 3730, prizepool: 9026, finish: 2891 }),
  block({ registered: 4142, prizepool: 10348, finish: 2688, won: 'You won Bounty 2€\n' }),
].join('\n')

test('a tournament he entered twice cost him twice', () => {
  const t = parseTournamentSummary(ATOM, 'ATOM.txt')
  assert.equal(t.entries.length, 2)
  // The whole point: 5€ was one entry, and he played two.
  assert.equal(t.buyInTotal, 10)
  assert.equal(t.entries[0].buyInTotal, 5)
  assert.equal(t.entries[1].buyInTotal, 5)
})

test('a bounty won on the second entry is not dropped', () => {
  const t = parseTournamentSummary(ATOM, 'ATOM.txt')
  assert.equal(t.bounty, 2)
  assert.equal(t.entries[0].bounty, 0)
  assert.equal(t.entries[1].bounty, 2)
  assert.equal(t.net, 2 - 10)
})

test('each entry keeps the field it ended in, and the file keeps the last one', () => {
  const t = parseTournamentSummary(ATOM, 'ATOM.txt')
  assert.deepEqual(t.entries.map(e => e.finishPlace), [2891, 2688])
  assert.deepEqual(t.entries.map(e => e.registered), [3730, 4142])
  // 2891st of 3730 happened when 3730 had registered. Pairing one run's finish
  // with another run's field is the version of wrong that looks right.
  assert.equal(t.finishPlace, 2688)
  assert.equal(t.registered, 4142)
})

test('a tournament he entered once is read exactly as before', () => {
  const t = parseTournamentSummary(block({ registered: 1132, prizepool: 1768, finish: 1043 }), 'ONE.txt')
  assert.equal(t.entries.length, 1)
  assert.equal(t.buyInTotal, 5)
  assert.equal(t.finishPlace, 1043)
  assert.equal(t.net, -5)
})

test('a payload written before entries existed still reads as one run', () => {
  // Storage holds parsed summaries, and the ones uploaded before this file are
  // missing `entries`. A blank buy-in on a screen he has been reading for weeks
  // is worse than the file's own figures standing in for the single run.
  const old = { buyInTotal: 5, buyInText: '2€ + 2.50€ + 0.50€', registered: 1132, prizepool: 1768, finishPlace: 1043, winnings: 0, bounty: 0, net: -5 }
  assert.equal(summaryEntries(old).length, 1)
  assert.equal(summaryEntries(old)[0].buyInTotal, 5)
  assert.equal(summaryEntryFor(old, 1).finishPlace, 1043)
  // And nothing invents a second run it knows nothing about.
  assert.equal(summaryEntryFor(old, 2), null)
})

// ——— and the night that reads them ———

const HERO = ['rioplays']
let clock = 0

/** One hand, described by hero's starting stack and what leaves it. */
const hand = (stack, lose = 0) => {
  const at = new Date(Date.UTC(2026, 8, 2, 18, clock++)).toISOString()
  return {
    id: `wx:h${clock}`,
    site: 'winamax',
    file: 'ATOM.txt',
    index: clock,
    gameType: 'tournament',
    tournamentName: 'ATOM',
    buyIn: null,
    level: 1,
    handId: `h${clock}`,
    ante: 0,
    sb: 100,
    bb: 200,
    currency: 'chips',
    timestamp: at,
    tableName: 't',
    maxSeats: 6,
    buttonSeat: 1,
    seats: [
      { seat: 1, name: 'villain', stack: 20000, bounty: null },
      { seat: 2, name: 'rioplays', stack, bounty: null },
    ],
    heroName: 'rioplays',
    heroCards: ['As', 'Ks'],
    board: [],
    actions: lose
      ? [
          { street: 'blinds', type: 'bb', player: 'rioplays', amount: 200 },
          { street: 'preflop', type: 'bet', player: 'rioplays', amount: lose - 200 },
          { street: 'preflop', type: 'fold', player: 'rioplays' },
        ]
      : [{ street: 'preflop', type: 'fold', player: 'rioplays' }],
    showdown: [],
    winners: [],
    totalPot: lose,
    rake: 0,
  }
}

test('the night charges him for both buy-ins, and each run keeps its own result', () => {
  // Down to nothing, then a full stack again: one file, two runs.
  const hands = [hand(20000), hand(4284, 4284), hand(20000), hand(19000)]
  const summary = { ...parseTournamentSummary(ATOM, 'ATOM_summary.txt'), file: 'ATOM_summary.txt' }
  const night = groupSessions(hands)[0]
  const s = sessionStats(night, hands, [summary], {}, HERO)

  assert.equal(s.tournaments.length, 2, 'two rows, because he bought in twice')
  assert.equal(s.money.buyIns, 10)
  assert.equal(s.money.net, -8) // 10 out, a 2€ bounty back
  assert.deepEqual(s.tournaments.map(t => t.label), ['ATOM (1st entry)', 'ATOM (2nd entry)'])
  assert.deepEqual(s.tournaments.map(t => t.finishPlace), [2891, 2688])
  assert.deepEqual(s.tournaments.map(t => t.buyIn), [5, 5])
  // The row links to the run, not to the file — otherwise the second entry
  // opens the first one's hands.
  assert.deepEqual(s.tournaments.map(t => t.scope), ['ATOM.txt', 'ATOM.txt#2'])
})
