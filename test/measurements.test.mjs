// The notebook may hold conclusions. It may not hold loose numbers.
//
// This rule existed for months as a sentence in the system prompt, and every one
// of the eight diary entries broke it — along with the front page, which is read
// into every turn. The entries were not wrong when written; they are wrong now,
// and nothing can tell, because the window each figure was taken over was never
// recorded. A memory design has to answer "how does a wrong memory die", and the
// answer was "it doesn't".
//
// So the rule is a gate rather than a request. These tests pin the gate, and the
// two things that make refusing acceptable: a figure can still be recorded, in a
// form that carries its own basis, and it comes back paired with today's value.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { findMeasurements, isRecordedMeasurement, renderMeasurement, refusalFor } = await engine()

test('the figures that actually went stale are the ones it catches', () => {
  // Every one of these is lifted from his real notebook.
  const real = [
    'VPIP 43.7 over the weekend, PFR 45.9',
    'he went to showdown 30.1% of the time',
    'the fold cost 0.14bb',
    'aggression factor 2.9 against a reg 4.9',
    '3-bet 10.9% — well above where it should be',
    'EV lost across the night: 1.29',
  ]
  for (const line of real) {
    assert.ok(findMeasurements(line).length, `missed a measurement in: ${line}`)
  }
})

test('a conclusion with no number in it passes', () => {
  // The whole point is that this is what a note is supposed to look like, so a
  // gate that also refused these would just stop the coach writing anything.
  const fine = [
    'He keeps entering pots from the hijack that the chart wants folded.',
    'Told to tighten, he overcorrects — the correction lands harder than the leak did.',
    'He reads his own game well; when he says he is bluffing too much, check it, because he is usually right.',
    'Prefers being told the conclusion first and the evidence second.',
  ]
  for (const line of fine) {
    assert.deepEqual(findMeasurements(line), [], `refused a clean conclusion: ${line}`)
  }
})

test('a threshold in a rule is refused too, on purpose', () => {
  // "under 8bb, shove" is a threshold and would be fine to keep; "he folded at
  // 7.8bb" is a measurement and is not. They are the same characters, and a
  // detector that guessed between them would be wrong silently — which is the
  // failure mode this whole file exists to remove. So it is wrong loudly
  // instead: both are refused, and rephrasing costs one sentence.
  assert.ok(findMeasurements('under 8bb, take the shove chart over the rule').length)
})

test('the same figure twice is one complaint', () => {
  // The refusal is read by a model that is about to rewrite the note. Listing
  // "43.7" six times because the paragraph repeats it buries the instruction.
  const found = findMeasurements('VPIP 43.7 … still 43.7 the next night … 43.7 again')
  assert.equal(found.filter(f => f.text.includes('43.7')).length, 1)
})

test('the refusal says what would have been accepted', () => {
  // A refusal that only says no gets the same note back with the numbers spelled
  // differently. It has to teach, because the next thing that happens is a retry.
  const msg = refusalFor(findMeasurements('his VPIP is 43.7'))
  assert.match(msg, /43\.7/, 'names what it caught')
  assert.match(msg, /measurements/, 'names the field that would have worked')
  assert.match(msg, /metric/, 'and how to fill it in')
  assert.match(msg, /vpip/, 'and which metrics exist')
})

test('a recorded measurement must be recomputable, or it is just a number with a label', () => {
  const good = { metric: 'vpip', value: 43.7, hands: 300, at: '2026-08-06' }
  assert.equal(isRecordedMeasurement(good), true)

  // Each of these is a way of storing a figure that could never be checked
  // against anything, which is the thing being prevented.
  assert.equal(isRecordedMeasurement({ ...good, metric: 'vibes' }), false, 'no such metric to recompute')
  assert.equal(isRecordedMeasurement({ ...good, hands: undefined }), false, 'no window is half the meaning missing')
  assert.equal(isRecordedMeasurement({ ...good, at: undefined }), false, 'undated')
  assert.equal(isRecordedMeasurement({ ...good, value: 'lots' }), false)
  assert.equal(isRecordedMeasurement(null), false)
})

test('a stored figure is never shown alone', () => {
  const m = { metric: 'vpip', value: 43.7, hands: 300, at: '2026-08-06' }
  const out = renderMeasurement(m, 32.9)
  assert.match(out, /43\.7/, 'what it was')
  assert.match(out, /32\.9/, 'and what it is')
  assert.match(out, /300 hands/, 'over what')
  assert.match(out, /2026-08-06/, 'and when')

  // When today's value cannot be computed, say so rather than printing the old
  // one bare — a lone number is exactly what a reader takes as current.
  assert.match(renderMeasurement(m, null), /not re-derived/)
})
