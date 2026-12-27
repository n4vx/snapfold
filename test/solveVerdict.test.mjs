// A solved decision is graded by its solve (src/lib/solveVerdict.ts).
//
// What would go wrong silently without these:
//   - "is it +EV" read literally: every action in a solve is worth the hand's
//     whole value (+47bb a bet, +47bb a check), so everything would be good;
//   - a solve landing on another action after a replay change;
//   - the coach's change or the app's estimate still deciding a solved spot,
//     or the app's own grade vanishing instead of showing beside the solve;
//   - the counts on the tournament page not following.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { verdictFromSolve, solveDecision, applySolveVerdicts, applyAllSolveVerdicts, applyVerdictOverrides, EV_LOSS_DEBATABLE, EV_LOSS_MISTAKE, MIXED_FREQ } =
  await engine()

const decision = (over = {}) => ({
  step: 14,
  boardLen: 4,
  actionLabel: 'rioplays checks',
  verdict: 'debatable',
  solution: { source: 'ev-estimate' },
  coachVerdict: null,
  ...over,
})
const solve = (over = {}) => ({
  handId: 'wx:1',
  step: 14,
  street: 'turn',
  evLossBb: 0,
  heroFreq: 1,
  bestAction: 'Check',
  heroAction: 'Check',
  createdAt: '2026-12-21T00:40:00Z',
  ...over,
})

test('the scale is the one every solve uses: mixed or within a tenth is good, past 0.75bb a mistake', () => {
  assert.equal(EV_LOSS_DEBATABLE, 0.1)
  assert.equal(EV_LOSS_MISTAKE, 0.75)
  assert.equal(verdictFromSolve({ heroFreq: 1, evLossBb: 0 }), 'good')
  assert.equal(verdictFromSolve({ heroFreq: MIXED_FREQ, evLossBb: 3 }), 'good', 'an action the solver plays 10% is never a leak')
  assert.equal(verdictFromSolve({ heroFreq: 0, evLossBb: 0.05 }), 'good')
  assert.equal(verdictFromSolve({ heroFreq: 0, evLossBb: 0.3 }), 'debatable')
  assert.equal(verdictFromSolve({ heroFreq: 0, evLossBb: 2.46 }), 'mistake')
  assert.equal(verdictFromSolve({ heroFreq: null, evLossBb: null }), null, 'unmeasured: the solve grades nothing')
})

test('his turn check: the estimate said debatable, the solve checks 100% — good, the app grade kept beside it', () => {
  const d = solveDecision(decision(), [solve()])
  assert.equal(d.verdict, 'good')
  assert.deepEqual(d.solverVerdict, { appVerdict: 'debatable', evLossBb: 0, heroFreq: 1, bestAction: 'Check', at: '2026-12-21' })
  assert.equal(d.evLoss, 0, 'the cost lists follow the solve, not the estimate\'s 2.46bb')
  assert.equal(solveDecision(d, [solve({ heroFreq: 0, evLossBb: 5 })]), d, 'idempotent: applying twice changes nothing')
})

test('a solve lands only on its own step AND street; nash and solved spots keep their maths', () => {
  const d = decision()
  assert.equal(solveDecision(d, [solve({ step: 15 })]), d)
  assert.equal(solveDecision(d, [solve({ street: 'flop' })]), d, 'the replay moved: grade nothing rather than another action')
  const check = decision({ actionType: 'check' })
  assert.equal(solveDecision(check, [solve({ heroAction: 'Call' })]), check, 'same street, his other action: nothing')
  assert.equal(solveDecision(check, [solve()]).verdict, 'good')
  const raise = decision({ actionType: 'raise', allIn: true })
  assert.equal(solveDecision(raise, [solve({ heroAction: 'All-in 57' })]).verdict, 'good')
  const nash = decision({ solution: { source: 'nash' } })
  assert.equal(solveDecision(nash, [solve()]), nash)
})

test('two solves of one spot (the range model moved between them): the newest grades it', () => {
  const d = solveDecision(decision(), [
    solve({ heroFreq: 0, evLossBb: 2, createdAt: '2026-12-01T00:00:00Z' }),
    solve({ heroFreq: 1, evLossBb: 0, createdAt: '2026-12-21T00:00:00Z' }),
  ])
  assert.equal(d.verdict, 'good')
})

test('a solve outranks a coach\'s change, and remembers what the APP said — and no change lands on a solved one', () => {
  const changed = decision({ verdict: 'mistake', coachVerdict: { appVerdict: 'debatable', why: 'x', at: '2026-12-20' } })
  const d = solveDecision(changed, [solve()])
  assert.equal(d.verdict, 'good')
  assert.equal(d.coachVerdict, null)
  assert.equal(d.solverVerdict.appVerdict, 'debatable')
  const report = { decisions: [d], mistakes: 0, debatable: 0 }
  const o = { hand: 'wx:1', step: 14, action: 'rioplays checks', verdict: 'mistake', was: 'debatable', why: 'y', at: '2026-12-21' }
  assert.equal(applyVerdictOverrides(report, [o]), report, 'the coach cannot re-grade a solved decision')
})

test('a solve that cannot measure his hand grades nothing, but the decision says he solved it', () => {
  const d = decision()
  const out = solveDecision(d, [solve({ heroFreq: null, evLossBb: null, bestAction: null })])
  assert.equal(out.verdict, 'debatable', 'the app\'s grade stands')
  assert.equal(out.solverVerdict, undefined)
  assert.deepEqual(out.solveNote, { at: '2026-12-21' })
})

test('the counts follow the solves; untouched reports keep their identity', () => {
  const r1 = { decisions: [decision({ verdict: 'mistake' }), decision({ step: 20, boardLen: 5, verdict: 'debatable' })], mistakes: 1, debatable: 1 }
  const r2 = { decisions: [decision({ step: 3, boardLen: 3 })], mistakes: 0, debatable: 1 }
  const out = applyAllSolveVerdicts({ 'wx:1': r1, 'wx:2': r2 }, [solve()])
  assert.equal(out['wx:1'].mistakes, 0)
  assert.equal(out['wx:1'].debatable, 1)
  assert.equal(out['wx:2'], r2)
  assert.equal(applySolveVerdicts(r2, []), r2)
})
