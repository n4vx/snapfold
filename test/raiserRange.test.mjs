// A range's name has to describe the range it is on.
//
// The reads engine widens or tightens an opponent's assumed range from their own
// play, and the result used to keep the chart's name. So the app displayed — and
// handed the coach — "UTG open range assumed = …A7s…" for an opponent modelled
// 28% wider than the chart. A7s is not in the UTG chart. The coach read the
// label, concluded the chart contradicted itself, and reported a bug in the app
// that did not exist; it was quoting the app accurately.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { adjustRaiserRange, OPEN_RANGES } = await engine()

const base = { name: 'UTG open range', range: OPEN_RANGES.UTG }

/** A read shaped like the ones opponentStats produces. `rangeDial` is the lever. */
const read = (rangeDial, name = 'Villain') => ({
  name,
  hands: 26,
  vpip: 38,
  pfr: 23,
  fieldVpip: 35,
  fieldPfr: 15,
  weight: 0.5,
  rangeDial,
  bettingTilt: 0.4,
  callDial: 1.05,
  style: rangeDial > 1 ? 'aggressive' : 'tight',
})

test('the UTG chart does not contain A7s — the premise of the whole defect', () => {
  assert.doesNotMatch(base.range, /(^|, )A7s(,|$)/)
})

test('a widened range says it was widened', () => {
  const out = adjustRaiserRange(base, read(1.28))
  assert.notEqual(out.name, base.name, 'the chart name must not survive onto a changed range')
  assert.match(out.name, /widened/)
  assert.equal(out.baseRange, base.range, 'the chart is kept so the two can be told apart')
})

test('a tightened range says it was tightened', () => {
  const out = adjustRaiserRange(base, read(0.7))
  assert.match(out.name, /tightened/)
})

test('no read means no relabelling', () => {
  const out = adjustRaiserRange(base, null)
  assert.equal(out.name, base.name)
  assert.equal(out.baseRange, undefined)
})
