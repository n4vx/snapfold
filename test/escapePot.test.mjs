// The Escape bonus is money in the pot that nobody bet.
//
// Winamax Escape tables drop a random bonus into some pots before the blinds —
// 5 to 125 big blinds, on about one hand in eight of his cash play. The line
// matched nothing and was dropped, so a 125bb win read as a hand played well and
// the coach had no way to tell a bonus from a play. The variant is kept too:
// every cash hand he has is Escape, and the coach was telling him it had never
// heard of it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHandFile } from '../server/parser.mjs'

const HEADER = 'Winamax Poker - ESCAPE "Colorado" - HandId: #22756579-345506-1786136874 - Holdem no limit (0.01€/0.02€) - 2026/08/07 21:07:54 UTC'

const block = (escapeLine = '') => `${HEADER}
Table: 'Colorado' 6-max (real money) Seat #3 is the button
Seat 1: alice (2€)
Seat 2: bob (2€)
Seat 3: hero (2€)
${escapeLine}*** ANTE/BLINDS ***
alice posts small blind 0.01€
bob posts big blind 0.02€
Dealt to hero [Qs 5c]
*** PRE-FLOP ***
hero folds
alice folds
*** SUMMARY ***
Total pot 0.03€ | No rake
`

test('an Escape bonus is read, in euros', () => {
  const { hands } = parseHandFile(block('Escape to Pot: total 0.50€\n'), 'f.txt')
  assert.equal(hands.length, 1)
  assert.equal(hands[0].escapePot, 0.5)
  assert.equal(hands[0].cashVariant, 'ESCAPE')
})

test('a hand without one reads as zero, and the variant is still known', () => {
  const { hands } = parseHandFile(block(), 'f.txt')
  assert.equal(hands[0].escapePot, 0)
  assert.equal(hands[0].cashVariant, 'ESCAPE')
})

test('a plain CashGame header names its variant too', () => {
  const plain = block().replace('ESCAPE "Colorado"', 'CashGame')
  const { hands } = parseHandFile(plain, 'f.txt')
  assert.equal(hands.length, 1)
  assert.equal(hands[0].cashVariant, 'CashGame')
})
