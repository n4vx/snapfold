// A jam is not a 3-bet.
//
// preflopAdvice counted raises: a short stack moving all-in over an open was the
// second raise, so it got the re-raise model — "3-bets come from very tight
// ranges, think JJ+, AQs+, AKo" — and hero folded KQo getting better than 6:1
// against a player holding 3.8 big blinds. nashSpot.ts solves the clean version
// of this spot exactly and declines when someone limped or called first; this is
// the fallback for when it declines, so it must not be the re-raise chart.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const eng = await engine()
const hole = s => s.split(' ').map(eng.cardToInt)

/** Hero facing a jam: `toCall` and `pot` set the price, `facingAllIn` the depth. */
const facingJam = (cards, { bb = 200, toCall = 3325, pot = 21150, jamBB = 3.66, pos = 'BB' } = {}) =>
  eng.preflopAdvice({
    street: 'preflop',
    position: 'CO',
    hole: hole(cards),
    bbSize: bb,
    effectiveBB: 22.7,
    toCall,
    pot,
    facingRaise: true,
    unopened: false,
    isTournament: true,
    equityVsRandom: null,
    numOpponents: 2,
    aggressorPos: 'BB',
    raisesBefore: 2,
    facingAllIn: { bb: jamBB, pos },
  })

const THREE_BET_MODEL = /3-bets come from very tight ranges/

test('a jam is never judged by the re-raise model', () => {
  for (const cards of ['Kc Qd', '7c 2d', 'Ac Kd']) {
    const text = [facingJam(cards).headline, ...facingJam(cards).detail].join(' ')
    assert.doesNotMatch(text, THREE_BET_MODEL, `${cards} was judged as facing a 3-bet`)
    assert.match(text, /jam, not a re-raise|jam/)
  }
})

test('the reported spot: KQo at better than 6:1 is a call, not a mistake', () => {
  // 3,325 into 21,150 — 13.6% needed against a player with 3.66bb behind.
  const a = facingJam('Kc Qd')
  assert.equal(a.tone, 'call')
  assert.match(a.headline, /call/)
})

test('a steep price still folds without a premium', () => {
  // 60% of the final pot: the price, not the depth, is what refuses this one.
  const a = facingJam('9c 4d', { toCall: 9000, pot: 6000, jamBB: 18, pos: 'SB' })
  assert.equal(a.tone, 'fold')
})

test('a premium calls at a steep price', () => {
  const a = facingJam('Ac Ad', { toCall: 9000, pot: 6000, jamBB: 18, pos: 'SB' })
  assert.equal(a.tone, 'call')
})

test('in between, it declines to call it either way', () => {
  const a = facingJam('9c 4d', { toCall: 5000, pot: 10000, jamBB: 18, pos: 'SB' })
  assert.equal(a.tone, 'mixed')
})
