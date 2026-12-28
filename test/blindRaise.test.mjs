// A preflop raise from the blinds was charged the blind twice.
//
// "raises 0.05€ to 0.06€" from the small blind means 0.06 in all, the posted 0.01
// included. The result calculation forgot the post when the street went from
// blinds to preflop, so every hand raised from the blinds came out one blind too
// low: 945 of about 14,000. The replayer beside it had the stacks right.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { buildReplay, handStats } = await engine()

const HERO = 'rioplays'
const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got}, expected ${want}`)

/** Three-handed 0.01/0.02: granite6 on the button, then `sb`, then `bb`. */
const hand = (sb, bb, actions, winners) => ({
  id: 'wx:7001', tableName: 'Invented', timestamp: '2026-12-01T20:00:00Z', gameType: 'cashgame',
  sb: 0.01, bb: 0.02, currency: '€', maxSeats: 3, buttonSeat: 1,
  seats: [
    { seat: 1, name: 'granite6', stack: 2 },
    { seat: 2, name: sb, stack: 2 },
    { seat: 3, name: bb, stack: 2 },
  ],
  heroName: HERO, heroCards: ['Ah', 'Kd'],
  actions: [
    { street: 'blinds', type: 'sb', player: sb, amount: 0.01 },
    { street: 'blinds', type: 'bb', player: bb, amount: 0.02 },
    ...actions,
  ],
  board: [], showdown: [], winners,
})
const raise = (player, amount, to, street = 'preflop') => ({ street, type: 'raise', player, amount, to })
const call = (player, amount) => ({ street: 'preflop', type: 'call', player, amount })
const fold = (player, street = 'preflop') => ({ street, type: 'fold', player })

const hands = {
  sbSteal: hand(HERO, 'Kelp45',
    [fold('granite6'), raise(HERO, 0.04, 0.06), fold('Kelp45')],
    [{ player: HERO, amount: 0.08 }]),
  bbThreeBet: hand('Kelp45', HERO,
    [raise('granite6', 0.04, 0.06), fold('Kelp45'), raise(HERO, 0.14, 0.2), fold('granite6')],
    [{ player: HERO, amount: 0.27 }]),
  sbRaisedAndCalled: hand(HERO, 'Kelp45',
    [fold('granite6'), raise(HERO, 0.04, 0.06), raise('Kelp45', 0.14, 0.2), call(HERO, 0.14),
      { street: 'flop', type: 'check', player: HERO },
      { street: 'flop', type: 'bet', player: 'Kelp45', amount: 0.1 },
      raise(HERO, 0.2, 0.3, 'flop'), raise('Kelp45', 0.5, 0.8, 'flop'), fold(HERO, 'flop')],
    [{ player: 'Kelp45', amount: 1.5 }]),
}
const net = h => handStats([h], HERO)[0].netChips

test('small blind raises and everyone folds: he wins the big blind, no more taken off', () => {
  near(net(hands.sbSteal), 0.02)
})

test('big blind 3-bets and everyone folds: he wins the open and the small blind', () => {
  near(net(hands.bbThreeBet), 0.07)
})

test('small blind raises, calls a 3-bet, then raises the flop: each street counts from its own start', () => {
  near(net(hands.sbRaisedAndCalled), -0.5)
})

test('the result shown is what the replayer does to his stack', () => {
  for (const [name, h] of Object.entries(hands)) {
    const end = buildReplay(h).at(-1).stacks[HERO]
    assert.ok(Math.abs(net(h) - (end - 2)) < 1e-9, `${name}: ${net(h)} beside a stack that moved ${end - 2}`)
  }
})
