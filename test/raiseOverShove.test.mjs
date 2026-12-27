// A raise is not a bet, and a shove in front of it is not two random cards.
//
// From his own hand, OUTERSPACE #12: K8o in the big blind on 8c 5c Js. SAM
// EXAMPLE shoves 3,192, Nightowl042 raises to 7,998 over the top, and he folds
// middle pair. The app graded the fold a mistake, because it read the raise on
// the same wide range it uses for any bet ("about 28% of the hands he could
// hold") and simulated the shover as two random cards. Nightowl042 had QJ.
//
// Two things were wrong, and both are pinned here: who gets a range (everyone
// who put chips in on the street), and which one (a raiser gets a raising range).
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHandFile } from '../server/parser.mjs'
import { engine } from './helpers/engine.mjs'

const { buildReplay, buildReport, cardToInt, bettingRange, raisingRange, facingRanges, facingRangeLabel, computeEquityNode } =
  await engine()

const HAND = `Winamax Poker - Tournament "OUTERSPACE" buyIn: 1.80€ + 0.20€ level: 7 - HandId: #5010584414963219279-31-1790196112 - Holdem no limit (70/300/600) - 2026/09/23 20:41:52 UTC
Table: 'OUTERSPACE(1180742581)#0151' 6-max (real money) Seat #3 is the button
Seat 1: Comet2020 (20000, 1€ bounty)
Seat 2: Pancake10 (42427, 1.20€ bounty)
Seat 3: Nightowl042 (43605, 2€ bounty)
Seat 4: Marble7- (39530, 1€ bounty)
Seat 5: rioplays (21050, 1€ bounty)
Seat 6: SAM EXAMPLE (4762, 1€ bounty)
*** ANTE/BLINDS ***
Marble7- posts ante 70
rioplays posts ante 70
Comet2020 posts ante 70
Pancake10 posts ante 70
Nightowl042 posts ante 70
SAM EXAMPLE posts ante 70
Marble7- posts small blind 300
rioplays posts big blind 600
Dealt to rioplays [Kc 8h]
*** PRE-FLOP *** 
SAM EXAMPLE calls 600
Comet2020 folds
Pancake10 folds
Nightowl042 raises 900 to 1500
Marble7- calls 1200
rioplays calls 900
SAM EXAMPLE calls 900
*** FLOP *** [8c 5c Js]
Marble7- checks
rioplays checks
SAM EXAMPLE bets 3192 and is all-in
Nightowl042 raises 4806 to 7998
Marble7- folds
rioplays folds
*** TURN *** [8c 5c Js][Qh]
*** RIVER *** [8c 5c Js Qh][2s]
*** SHOW DOWN ***
SAM EXAMPLE shows [7h 8s] (One pair : 8)
Nightowl042 shows [Jd Qs] (Two pairs : Queens and Jacks)
Nightowl042 collected 17610 from pot
*** SUMMARY ***
Total pot 17610 | No rake
Board: [8c 5c Js Qh 2s]
Seat 3: Nightowl042 (button) showed [Jd Qs] and won 17610 with Two pairs : Queens and Jacks
Seat 6: SAM EXAMPLE showed [7h 8s] and lost with One pair : 8
`

const c = s => s.match(/../g).map(cardToInt)
const hand = parseHandFile(HAND, 'OUTERSPACE.txt').hands[0]
const snaps = buildReplay(hand)
const report = buildReport(hand, snaps)
const fold = report.decisions.find(d => d.street === 'flop' && d.actionType === 'fold')

test('everyone who put chips in on the street is in the lineup, the raiser first', () => {
  assert.ok(fold, 'the flop fold is a graded decision')
  assert.deepEqual(
    fold.lineup.map(o => [o.player, o.role]),
    [
      ['Nightowl042', 'raise'],
      ['SAM EXAMPLE', 'bet'],
    ]
  )
})

test('a raising range is narrower than a betting range on the same board', () => {
  const board = c('8c5cJs')
  const hero = c('Kc8h')
  const bet = bettingRange(board, hero)
  const raise = raisingRange(board, hero)
  assert.ok(raise.fraction < bet.fraction, `raise ${raise.fraction} should be under bet ${bet.fraction}`)
  // and its label says which it is, rather than calling a raise a bet
  assert.equal(facingRangeLabel({ role: 'raise', fraction: raise.fraction }, ['bet']).name, 'raising range')
})

test('K8 on 8-5-J does not have the price against a raise over a shove', async () => {
  const board = c('8c5cJs')
  const hero = c('Kc8h')
  const { ranges } = facingRanges(board, hero, fold.lineup)
  const eq = (await computeEquityNode(hero, board, ranges.map(combos => ({ combos })), 20000, 7)).equity
  const price = fold.toCall / (fold.pot + fold.toCall)
  // Before: 45% against "a bettor and a random hand", so folding read as a mistake.
  assert.ok(eq < price, `equity ${eq.toFixed(3)} should be under the price ${price.toFixed(3)}`)
})

test('the same raise, read as a bet, still clears the price — which is the bug', async () => {
  // Pins why the raising range matters: the betting range alone keeps the call.
  const board = c('8c5cJs')
  const hero = c('Kc8h')
  const asBets = fold.lineup.map(o => ({ ...o, role: 'bet' }))
  const { ranges } = facingRanges(board, hero, asBets)
  const eq = (await computeEquityNode(hero, board, ranges.map(combos => ({ combos })), 20000, 7)).equity
  const price = fold.toCall / (fold.pot + fold.toCall)
  assert.ok(eq > price, `as bets: equity ${eq.toFixed(3)} vs price ${price.toFixed(3)}`)
})
