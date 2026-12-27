// Turning "6-handed, BTN, 12bb, 12.5% ante" into a spot the solver can take.
//
// The solve itself is not tested here — it is seconds of arithmetic and the
// suite runs in ten. What is tested is everything around it, which is where a
// wrong answer would come from something other than the maths: who is behind
// you, what is already in the pot, and whether the conversation about a spot can
// find its way back to that spot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()

test('who is behind you is the whole spot', async () => {
  // The button at six-handed has two players left to act; UTG has five. That
  // count is the only thing that really fixes a jamming range, so it is the
  // thing to get right before anything else.
  const btn = app.buildSpot({ seats: 6, seat: 'BTN', bb: 12, anteStyle: 'none', ante: 0 })
  assert.equal(btn.behind.length, 2, 'SB and BB')

  const utg = app.buildSpot({ seats: 6, seat: 'UTG', bb: 12, anteStyle: 'none', ante: 0 })
  assert.equal(utg.behind.length, 5)

  // Ten-handed UTG and six-handed UTG are different seats wearing one name.
  const utg10 = app.buildSpot({ seats: 10, seat: 'UTG', bb: 12, anteStyle: 'none', ante: 0 })
  assert.equal(utg10.behind.length, 9)
})

test('the blinds are behind you, and they have posted', async () => {
  const s = app.buildSpot({ seats: 6, seat: 'CO', bb: 12, anteStyle: 'none', ante: 0 })
  // BTN, SB, BB — in the order they act.
  assert.deepEqual(s.behind.map(p => p.posted), [0, 0.5, 1])
  assert.equal(s.hero.posted, 0, 'the cutoff has posted nothing')
})

test('everyone who folded left their ante in the pot', async () => {
  // Dead money is what makes a jam profitable, so it is not a rounding detail.
  // At 6-handed UTG with nobody in front, nothing is dead yet.
  const utg = app.buildSpot({ seats: 6, seat: 'UTG', bb: 12, anteStyle: 'each', ante: 0.125 })
  assert.equal(utg.deadFolded, 0)

  // From the button, three players have folded and each left an ante behind.
  const btn = app.buildSpot({ seats: 6, seat: 'BTN', bb: 12, anteStyle: 'each', ante: 0.125 })
  assert.equal(Number(btn.deadFolded.toFixed(4)), 0.375, 'UTG, HJ and CO each left 0.125bb')
})

test('a big-blind ante sits in front of one player, not spread over the table', async () => {
  // Not the same as "everyone antes, divided". It is one player's money, and it
  // is that player's calling range that gets the price.
  const each = app.buildSpot({ seats: 6, seat: 'BTN', bb: 10, anteStyle: 'each', ante: 1 })
  const bb = app.buildSpot({ seats: 6, seat: 'BTN', bb: 10, anteStyle: 'bb', ante: 1 })

  // Two players behind the button: the blinds. With everyone anteing they have
  // posted their blind plus the ante; with a big-blind ante only the BB has.
  assert.deepEqual(each.behind.map(p => p.posted), [1.5, 2])
  assert.deepEqual(bb.behind.map(p => p.posted), [0.5, 2])
  assert.equal(each.deadFolded, 3, 'UTG, HJ and CO each paid an ante before folding')
  assert.equal(bb.deadFolded, 0, 'nobody in front of the button paid anything')
})

test('the big blind is never first in', async () => {
  // If it folds to the big blind the hand is over — there is no spot to solve.
  for (const seats of app.TABLE_SIZES) {
    assert.ok(!app.jammableSeats(seats).includes('BB'), `${seats}-handed`)
    assert.equal(app.seatLadder(seats).at(-1), 'BB')
    assert.equal(app.seatLadder(seats).length, seats)
  }
  assert.equal(app.buildSpot({ seats: 6, seat: 'BB', bb: 10, anteStyle: 'none', ante: 0 }), null)
})

test('the conversation about a spot can find its way back to the spot', async () => {
  // This scope is the one in the app that IS its parameters rather than an
  // identity, because the coach re-solves from it instead of being handed
  // numbers to repeat. So it has to survive the round trip exactly.
  for (const p of [
    { seats: 6, seat: 'BTN', bb: 12, anteStyle: 'each', ante: 0.125 },
    { seats: 10, seat: 'UTG+1', bb: 8, anteStyle: 'bb', ante: 1 },
    { seats: 3, seat: 'SB', bb: 25, anteStyle: 'none', ante: 0 },
  ]) {
    const scope = app.rangeScope(p)
    // A '+' would not survive being used as a filename, so it is carried as 'p'.
    assert.ok(/^range_[\w.]+$/.test(scope), scope)
    assert.deepEqual(app.parseRangeScope(scope), p, scope)
  }
})

test('a scope naming a spot that cannot exist resolves to nothing', async () => {
  // Rather than to a spot next door, which would be a conversation about a
  // different table than the one the link came from.
  assert.equal(app.parseRangeScope('range_6_UTGp2_12_each_0.125'), null, 'no UTG+2 at six-handed')
  assert.equal(app.parseRangeScope('range_7_BTN_12_each_0.125'), null, 'seven-handed is not solved')
  assert.equal(app.parseRangeScope('range_6_BB_12_each_0.125'), null, 'the BB is never first in')
  assert.equal(app.parseRangeScope('tournament_something'), null)
})
