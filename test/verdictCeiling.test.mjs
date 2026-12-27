// The one guarantee the user has been given in writing: an EV estimate may
// suggest he missed value, and may never tell him he was wrong.
//
// These are pinned hard, on purpose. Everything else in the fold model is a
// tuned number that someone will legitimately recalibrate; this is an invariant,
// and the failure mode if it breaks is not a wrong number on screen — it is
// dozens of confident `mistake` flags with no error raised anywhere.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const eng = await engine()

test('capVerdict holds ev-estimate to debatable', () => {
  assert.equal(eng.capVerdict('mistake', 'ev-estimate'), 'debatable')
  assert.equal(eng.capVerdict('debatable', 'ev-estimate'), 'debatable')
  assert.equal(eng.capVerdict('good', 'ev-estimate'), 'good')
})

test('capVerdict leaves every other source alone', () => {
  for (const source of ['nash', 'solved', 'heuristic', 'unsolved']) {
    for (const verdict of ['good', 'debatable', 'mistake']) {
      assert.equal(
        eng.capVerdict(verdict, source),
        verdict,
        `${source}/${verdict} must pass through untouched`
      )
    }
  }
})

// The escape a reviewer traced: gradeAction can return graded:false, and every
// call site then discards grade.verdict — ceiling included — and grades on the
// chart's tone instead. It did not leak only because the fold-equity branch
// happens never to emit tone `fold`. This pins the fix rather than the accident.
test('the judgeDecision fallback cannot smuggle a mistake past the ceiling', () => {
  const raw = eng.judgeDecision('fold', 'raise', false)
  assert.equal(raw, 'mistake', 'precondition: this is the tone/action pair that escapes')
  assert.equal(eng.capVerdict(raw, 'ev-estimate'), 'debatable')
  assert.equal(eng.capVerdict(raw, 'heuristic'), 'mistake', 'charts must still be able to say mistake')
})

// Hero shoved a size past the calibrated domain, so no rung matches his action.
// Declining to price a line and then marking him down for it via a different
// model's tone is the worst of both, so this must grade `good` AND report
// graded:true, which is what stops the caller reaching for judgeDecision at all.
test('a line the estimate never priced makes no claim', () => {
  const solution = {
    source: 'ev-estimate',
    actions: [
      { action: 'bet', frequency: 0, ev: 0.2 },
      { action: 'check', frequency: 1, ev: 0 },
    ],
  }
  const g = eng.gradeAction(solution, 'shove')
  assert.equal(g.verdict, 'good')
  assert.equal(g.graded, true, 'graded:true is what prevents the tone fallback')
  assert.equal(g.evLoss, null)
})

test('an unpriced line still grades for sources that do claim strategies', () => {
  const chart = eng.solutionFromAdvice({ headline: '', detail: [], tone: 'fold' })
  const g = eng.gradeAction(chart, 'shove')
  assert.equal(g.graded, false, 'heuristic keeps its frequency fallback')
})

// Display threshold and grading band are read from one function so they cannot
// drift; a spot under the display threshold must not be docked by the grader.
test('the ev-estimate band is wider than a solve, and shared', () => {
  const estimate = eng.debatableBandFor('ev-estimate')
  const solved = eng.debatableBandFor('nash')
  assert.ok(estimate > solved, 'an estimate needs more evidence before it complains')
  assert.equal(eng.debatableBandFor('heuristic'), solved, 'only ev-estimate is widened')

  const under = {
    source: 'ev-estimate',
    actions: [
      { action: 'bet', frequency: 0, ev: estimate * 0.9 },
      { action: 'check', frequency: 1, ev: 0 },
    ],
  }
  assert.equal(eng.gradeAction(under, 'check').verdict, 'good', 'inside the band is not a downgrade')

  const over = {
    source: 'ev-estimate',
    actions: [
      { action: 'bet', frequency: 1, ev: estimate * 1.1 },
      { action: 'check', frequency: 0, ev: 0 },
    ],
  }
  assert.equal(eng.gradeAction(over, 'check').verdict, 'debatable')
})
