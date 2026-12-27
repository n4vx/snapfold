// One file, two goes at the tournament.
//
// Bust a re-entry event, buy in again, and Winamax keeps writing to the same
// file under the same tournament id. The app read that as one run: a stack chart
// that fell to nothing and jumped back to twenty thousand halfway through, stats
// pooled across two different games, and a "what it cost" list mixing hands from
// a run that had ended with hands from one that had not started.
//
// The numbers here are his. The trap is real: the obvious signal — "hero has more
// chips than he ended the last hand with" — fires in 20 of his 30 tournament
// files, because these are knockout events and part of a bounty lands in your
// stack. What does not happen twice in one run is a full starting stack appearing
// after the stack was gone.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { entriesIn, findEntry, parseEntryId, entryIdOf, coachScopeForHand, coachScopeForHandIn } = await engine()

const HERO = ['rioplays']
let clock = 0

/**
 * One hand, described by what hero starts it with and what he does with it.
 *
 * `lose` is how many chips leave his stack, which is all the split cares about —
 * it needs hero's stack at the end of a hand, and that is start minus what he put
 * in plus what he took.
 */
const hand = (stack, lose = 0, over = {}) => {
  const at = new Date(Date.UTC(2026, 7, 17, 20, clock++)).toISOString()
  return {
    id: `wx:h${clock}`,
    site: 'winamax',
    file: 'OUTERSPACE.txt',
    index: clock,
    gameType: 'tournament',
    tournamentName: 'OUTERSPACE',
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
    ...over,
  }
}

test('busting and buying in again is two tournaments', () => {
  // His 17 August OUTERSPACE, in shape: down to nothing, then a full stack again.
  const hands = [hand(20000), hand(9000), hand(4284, 4284), hand(20000), hand(18000)]
  const entries = entriesIn(hands, HERO)

  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map(e => e.hands.length), [3, 2])
  // Both are labelled. "OUTERSPACE" beside "OUTERSPACE (2nd entry)" reads as the
  // whole tournament beside part of it, which is exactly backwards.
  assert.equal(entries[0].label, 'OUTERSPACE (1st entry)')
  assert.equal(entries[1].label, 'OUTERSPACE (2nd entry)')
  // The first entry keeps the bare file as its id, so every scope string, link
  // and coach thread written before any of this still resolves.
  assert.equal(entries[0].id, 'OUTERSPACE.txt')
  assert.equal(entries[1].id, 'OUTERSPACE.txt#2')
  assert.deepEqual(entries.map(e => e.of), [2, 2])
})

test('a knockout bounty is not a new tournament', () => {
  // The trap, with his real numbers. Chips DO appear between hands here: a
  // bounty lands in the stack, and "hero has more than he ended with" fires in
  // 20 of his 30 files. None of them is a re-entry.
  for (const [prev, next] of [
    [15162, 15212], // Mega Sat SPACE KO #69
    [31280, 31405], // OUTERSPACE 16 Aug #24
    [12266, 12366],
    [38022, 38222],
  ]) {
    const hands = [hand(20000), hand(prev), hand(next)]
    assert.equal(entriesIn(hands, HERO).length, 1, `${prev} -> ${next} is a bounty, not a buy-in`)
  }
})

test('a short stack that doubles up is still the same run', () => {
  // Both halves of the test are load-bearing. Winning a big pot while short
  // takes the stack back up, and the jump can be large — what it does not do is
  // land on exactly a fresh starting stack from a stack of nothing.
  const hands = [hand(20000), hand(3000, 3000), hand(8410)]
  assert.equal(entriesIn(hands, HERO).length, 1, 'a double-up is not a buy-in')
})

test('a tournament played once is untouched by any of this', () => {
  const hands = [hand(20000), hand(21000), hand(19500)]
  const entries = entriesIn(hands, HERO)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].label, 'OUTERSPACE', 'no "(1st entry)" on something he entered once')
  assert.equal(entries[0].id, 'OUTERSPACE.txt')
})

test('an entry id survives the round trip, and an old scope reads as the first', () => {
  assert.deepEqual(parseEntryId('OUTERSPACE.txt'), { file: 'OUTERSPACE.txt', life: 1 })
  assert.deepEqual(parseEntryId('OUTERSPACE.txt#3'), { file: 'OUTERSPACE.txt', life: 3 })
  assert.equal(entryIdOf('OUTERSPACE.txt', 1), 'OUTERSPACE.txt')
  assert.equal(entryIdOf('OUTERSPACE.txt#3'.split('#')[0], 3), 'OUTERSPACE.txt#3')
  // A Winamax file never ends in #<digits>, so the suffix cannot be mistaken for
  // part of a name — including the one with brackets and a euro sign in it.
  const real = '20260817_Hit&Run Ticket 5€(1144400535)_real_holdem_no-limit.txt'
  assert.deepEqual(parseEntryId(real), { file: real, life: 1 })
})

test('findEntry picks the run, not the file', () => {
  const hands = [hand(20000), hand(4284, 4284), hand(20000), hand(17000)]
  assert.equal(findEntry(hands, HERO, 'OUTERSPACE.txt').hands.length, 2)
  assert.equal(findEntry(hands, HERO, 'OUTERSPACE.txt#2').hands.length, 2)
  assert.equal(findEntry(hands, HERO, 'OUTERSPACE.txt#9'), null, 'an entry he never played is null')
  assert.equal(findEntry(hands, HERO, 'NOTHING.txt'), null)
})

test('"Open in coach" on a hand follows up in the tournament thread already open on it', () => {
  // Reviewing the tournament with the coach, then pressing the button on one of
  // its hands, is a follow-up — not a new conversation. But only for the run the
  // hand was played in: the 2nd entry's thread is not the 1st entry's.
  const hands = [hand(20000), hand(9000), hand(4284, 4284), hand(20000), hand(18000)]
  const [first, second] = [hands[0].id, hands[3].id]
  const on = scope => id => coachScopeForHandIn(scope, id, hands, HERO, [])

  assert.equal(on('tournament_OUTERSPACE.txt')(first), 'tournament_OUTERSPACE.txt')
  assert.equal(on('tournament_OUTERSPACE.txt_2')(second), 'tournament_OUTERSPACE.txt_2')
  assert.equal(on('tournament_OUTERSPACE.txt')(second), coachScopeForHand(second))
  // Nothing open, or something unrelated open: the hand's own thread.
  assert.equal(on(null)(first), coachScopeForHand(first))
  assert.equal(on('global')(first), coachScopeForHand(first))
  assert.equal(on('tournament_ELSEWHERE.txt')(first), coachScopeForHand(first))
})
