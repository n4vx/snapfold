// You cannot raise a player who is out of chips.
//
// Heads-up against an all-in, call and fold are the only two things that exist.
// The postflop advice did not know that: with a big equity edge it returned
// "Clear continue — consider raising for value", which is not merely unhelpful —
// the tone is what the grader compares his action against, so a correct call was
// being measured against a move the table would not have allowed.
//
// From his own hand: 77 on 4-3-T, villain jams 18,300 on the flop, everyone else
// folded preflop. There is nothing to raise.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { postflopAdvice } = await engine()

/** Facing a bet worth calling, with a big edge — the band that used to say raise. */
const facing = over => ({
  street: 'flop',
  position: 'UTG',
  hole: [24, 25], // 77
  bbSize: 200,
  effectiveBB: 74,
  toCall: 11905,
  pot: 30000,
  facingRaise: true,
  unopened: false,
  isTournament: true,
  equityVsRandom: 0.75,
  numOpponents: 1,
  tableSeats: 6,
  facingAllIn: null,
  ...over,
})

test('facing an all-in heads-up, the advice is call — never raise', () => {
  const a = postflopAdvice(facing({ facingAllIn: { bb: 91.5, pos: 'SB' } }), 'one pair', false)
  assert.equal(a.tone, 'call', 'the tone is what his action is graded against')
  assert.doesNotMatch(a.headline, /rais/i, `headline still suggests raising: ${a.headline}`)
  // And it says why, because "why can't I raise" is the question the old wording
  // put in his head.
  assert.ok(
    a.detail.some(d => /nothing to raise/i.test(d)),
    'the detail should say there is nothing to raise'
  )
})

test('with someone else still in the hand, raising is back on', () => {
  // Raising to isolate a short stack is a real move, and the rule must not
  // reach further than "there is nobody with chips left".
  const a = postflopAdvice(facing({ facingAllIn: { bb: 91.5, pos: 'SB' }, numOpponents: 2 }), 'one pair', false)
  assert.equal(a.tone, 'raise')
  assert.match(a.headline, /rais/i)
})

test('a bet nobody is all-in for still reads as a raising spot', () => {
  const a = postflopAdvice(facing(), 'one pair', false)
  assert.equal(a.tone, 'raise', 'an ordinary bet can be raised')
})

test('the price still decides — this changes the wording, not the maths', () => {
  const allIn = { facingAllIn: { bb: 91.5, pos: 'SB' } }
  // 30% against a call needing ~28% is a thin call either way, and an all-in in
  // front of him must not turn a marginal spot into a confident one.
  assert.equal(postflopAdvice(facing({ ...allIn, equityVsRandom: 0.3 }), 'one pair', false).tone, 'call')
  assert.equal(postflopAdvice(facing({ ...allIn, equityVsRandom: 0.2 }), 'one pair', false).tone, 'fold')
  assert.equal(postflopAdvice(facing({ ...allIn, equityVsRandom: 0.27 }), 'one pair', false).tone, 'mixed')
})
