// Why a hand folds, said about the right hand.
//
// The fold reasons are prose the user reads instead of the range they cannot
// see, so a reason that is true of some other hand is worse than no reason: it
// teaches the wrong lesson confidently. Ranks are 2=0 … T=8, J=9, Q=10, K=11,
// A=12, and that indexing is what the defect below turned on.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const eng = await engine()
const hole = s => s.split(' ').map(eng.cardToInt)

/** Hero facing a single open, the spot every one of these hands folds in. */
const facingAnOpen = cards =>
  eng.preflopAdvice({
    street: 'preflop',
    position: 'SB',
    hole: hole(cards),
    bbSize: 200,
    effectiveBB: 130,
    toCall: 300,
    pot: 850,
    facingRaise: true,
    unopened: false,
    isTournament: true,
    equityVsRandom: 0.44,
    numOpponents: 2,
    aggressorPos: 'UTG',
    raisesBefore: 1,
  })

const NO_PAIR_STRENGTH = /no pair strength/
const DOMINATED = /dominated by the raiser/

// ATo is the reported case: a ten is rank 8, so the "weak kicker" test asking
// for lo < 8 rejected it and the hand was described as having no pair strength.
for (const cards of ['Ac Td', 'Ac Jd', 'Kc Td', 'Kc Jd', 'Qc Td']) {
  test(`${cards} folds for being outkicked, not for being junk`, () => {
    const text = facingAnOpen(cards).detail.join(' ')
    assert.doesNotMatch(
      text,
      NO_PAIR_STRENGTH,
      'this hand makes top pair — that is the whole problem with it'
    )
    assert.match(text, DOMINATED)
  })
}

test('a hand with no broadway card still reads as disconnected junk', () => {
  // 94o: nothing to be outkicked with, so "no pair strength" is honest here.
  const text = facingAnOpen('9c 4d').detail.join(' ')
  assert.match(text, NO_PAIR_STRENGTH)
})

test('a weak ace keeps the kicker reason it always had', () => {
  assert.match(facingAnOpen('Ac 7d').detail.join(' '), DOMINATED)
})
