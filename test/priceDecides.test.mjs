// When the price is the answer, and when it is only a floor.
//
// Every surface used to decide this for itself — the pot-odds bar, the advice
// text, the coach context, the step overlay — and they disagreed. It is one
// function now, read off the decision, so this is the only place the rule is
// written down.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { priceDecides } = await engine()

test('money in means the cards decide it', () => {
  for (const street of ['preflop', 'flop', 'turn', 'river']) {
    assert.equal(priceDecides(street, true), true, `${street} all-in`)
  }
})

test('a river call is settled by the price — nothing follows it', () => {
  // This is the case the old `decisive = allIn` test got wrong: it hedged a
  // river call with "there are streets still to come", of which there are none.
  assert.equal(priceDecides('river', false), true)
})

test('earlier streets leave the equity still to be realised', () => {
  for (const street of ['preflop', 'flop', 'turn']) {
    assert.equal(priceDecides(street, false), false, `${street} is not settled by price alone`)
  }
})
