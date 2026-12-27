// Cash tables have names, and the header has to survive them.
//
// Winamax writes `CashGame` for some formats and a named table for others —
// `ESCAPE "Colorado"`. The header matched only the literal, so every block of a
// real cash session was rejected and the app reported no cash hands at all,
// which reads as "you have not played cash" rather than "this file did not
// parse". Silent rejection is the failure mode worth a test.
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHandFile } from '../server/parser.mjs'

/** The smallest block the parser will accept, with the header under test. */
const block = header => `${header}
Table: 'Colorado' 6-max (real money) Seat #3 is the button
Seat 1: alice (2€)
Seat 2: bob (2€)
Seat 3: hero (2€)
*** ANTE/BLINDS ***
alice posts small blind 0.01€
bob posts big blind 0.02€
Dealt to hero [Qs 5c]
*** PRE-FLOP ***
hero folds
alice folds
*** SUMMARY ***
Total pot 0.03€ | No rake
`

const parse = header => parseHandFile(block(header), 'f.txt')

const DATE = '2026/08/07 21:07:54'

test('a named cash table parses', () => {
  const { hands } = parse(`Winamax Poker - ESCAPE "Colorado" - HandId: #22756579-345506-1786136874 - Holdem no limit (0.01€/0.02€) - ${DATE} UTC`)
  assert.equal(hands.length, 1)
  assert.equal(hands[0].gameType, 'cashgame')
  assert.equal(hands[0].bb, 0.02)
  assert.equal(hands[0].currency, '€')
})

test('the plain CashGame header still parses', () => {
  const { hands } = parse(`Winamax Poker - CashGame - HandId: #123-456-789 - Holdem no limit (0.01€/0.02€) - ${DATE} UTC`)
  assert.equal(hands.length, 1)
  assert.equal(hands[0].gameType, 'cashgame')
})

test('a tournament header is not swallowed by the cash pattern', () => {
  // Both have a quoted name; only the tournament carries buyIn and level, and
  // its chips have no € sign. Matching a tournament as cash would price a
  // 200-chip blind as 200 euros.
  const { hands } = parse(`Winamax Poker - Tournament "SPACE KO" buyIn: 0.40€ + 0.10€ level: 3 - HandId: #99-1-1 - Holdem no limit (25/100/200) - ${DATE} UTC`)
  assert.equal(hands.length, 1)
  assert.equal(hands[0].gameType, 'tournament')
  assert.equal(hands[0].tournamentName, 'SPACE KO')
  assert.equal(hands[0].currency, 'chips')
})
