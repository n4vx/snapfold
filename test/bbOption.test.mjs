// The big blind's free option after limps.
//
// His 5c3s in the big blind, X-MAS FEVER 5€, 20 Dec 2026: the button limped
// (the small-blind seat was empty), he checked. Graded debatable — the spot
// fell through the chart to a "standard spot" whose tone grades every action
// a close call. Checking for free with junk is the easiest decision there is.
// Fixed in grading 1.1 (src/lib/gradingVersion.ts), without regrading his
// history.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'
import { parseHandFile } from '../server/parser.mjs'

const { buildReplay, buildReport } = await engine()

const hand = cards => `Winamax Poker - Tournament "X-MAS FEVER 5 € - DAY 1" buyIn: 4.50€ + 0.50€ level: 1 - HandId: #5355965833577879500-2-1797775252 - Holdem no limit (25/100/200) - 2026/12/20 14:00:52 UTC
Table: 'X-MAS FEVER 5 € - DAY 1(1238984398)#0081' 6-max (real money) Seat #4 is the button
Seat 1: Petit-panda (19975, 2.50€ bounty)
Seat 2: Kelp45 (20000, 2.50€ bounty)
Seat 3: Velvet-Ant (20000, 2.50€ bounty)
Seat 4: granite6 (40025, 3.75€ bounty)
Seat 6: rioplays (20000, 2.50€ bounty)
*** ANTE/BLINDS ***
rioplays posts ante 25
Petit-panda posts ante 25
Kelp45 posts ante 25
Velvet-Ant posts ante 25
granite6 posts ante 25
rioplays posts big blind 200
Dealt to rioplays [${cards}]
*** PRE-FLOP *** 
Petit-panda folds
Kelp45 folds
Velvet-Ant folds
granite6 calls 200
rioplays checks
*** FLOP *** [As 9c Ts]
rioplays checks
granite6 bets 300
rioplays folds
granite6 collected 825 from pot
*** SUMMARY ***
Total pot 825 | No rake
Board: [As 9c Ts]
Seat 4: granite6 (button) won 825

`

const preflop = cards => {
  const parsed = parseHandFile(hand(cards), '20261220_X-MAS FEVER 5 € - DAY 1(1238984398)_real_holdem_no-limit.txt')
  const h = (parsed.hands ?? parsed)[0]
  return buildReport(h, buildReplay(h)).decisions.find(d => d.street === 'preflop')
}

test('checking the big blind for free behind a limp is good, not a close call', () => {
  const d = preflop('5c 3s')
  assert.equal(d.actionType, 'check')
  assert.equal(d.advice.tone, 'check')
  assert.equal(d.verdict, 'good')
})

test('with a hand that dominates limpers, the advice is to raise them', () => {
  const d = preflop('Ah Kd')
  assert.equal(d.advice.tone, 'raise')
  assert.equal(d.verdict, 'debatable', 'checking AK behind a limp gives up value — a close call, not a mistake')
})
