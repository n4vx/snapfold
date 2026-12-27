// When he and the coach agree the app graded a decision wrong.
//
// Before this the coach could only write its disagreement into its diary, and
// his tournament review went on counting the mistake they had just agreed was
// not one. A changed verdict replaces the app's everywhere a verdict is counted
// — and is never silent about it: the app's grade rides along.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine } from './helpers/engine.mjs'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-verdicts-'))
process.env.COACH_DIR = TMP
const mem = await import('../server/coach/memory.mjs')
const { applyVerdictOverrides, applyAllOverrides } = await engine()

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

const decision = (step, verdict, source = 'heuristic', actionLabel = 'rioplays folds') => ({
  step,
  actionLabel,
  verdict,
  solution: { source, actions: [] },
})
const report = decisions => ({
  decisions,
  mistakes: decisions.filter(d => d.verdict === 'mistake').length,
  debatable: decisions.filter(d => d.verdict === 'debatable').length,
})
const override = o => ({ hand: 'wx:1', step: 14, action: 'rioplays folds', verdict: 'good', was: 'mistake', why: 'raise over a shove', at: '2026-09-24', ...o })

test('the coach\'s verdict replaces the app\'s, and the counts follow', () => {
  const r = report([decision(3, 'good'), decision(14, 'mistake')])
  const out = applyVerdictOverrides(r, [override()])
  assert.equal(out.decisions[1].verdict, 'good')
  assert.equal(out.mistakes, 0, 'a tournament review counts the changed verdict')
  // the app's own grade is carried, not discarded
  assert.equal(out.decisions[1].coachVerdict.appVerdict, 'mistake')
  assert.equal(out.decisions[1].coachVerdict.why, 'raise over a shove')
})

test('a report nothing applies to comes back as the same object', () => {
  // Views key their work off report identity; a copy per read restarts it all.
  const r = report([decision(14, 'mistake')])
  assert.equal(applyVerdictOverrides(r, []), r)
  assert.equal(applyVerdictOverrides(r, [override({ step: 99 })]), r)
})

test('a solve is maths, and the coach cannot overrule it', () => {
  const r = report([decision(14, 'mistake', 'nash')])
  assert.equal(applyVerdictOverrides(r, [override()]), r)
})

test('an override lands nowhere when the step now points at a different action', () => {
  // A change to how replays are built moves every step; a stale override must
  // not re-grade whatever action now sits at its old index.
  const r = report([decision(14, 'mistake', 'heuristic', 'rioplays calls 900')])
  assert.equal(applyVerdictOverrides(r, [override()]), r)
})

test('when the app comes round to the coach\'s view, nothing is marked as changed', () => {
  const r = report([decision(14, 'good')])
  const out = applyVerdictOverrides(r, [override()])
  assert.equal(out, r)
  assert.equal(out.decisions[0].coachVerdict, undefined)
})

test('applying twice is the same as applying once', () => {
  // Cached reports arrive with it applied and the tournament review applies it
  // again to live rows — that must be harmless.
  const once = applyVerdictOverrides(report([decision(14, 'mistake')]), [override()])
  assert.equal(applyVerdictOverrides(once, [override()]), once)
})

test('applyAllOverrides touches only the hands that have one', () => {
  const a = report([decision(14, 'mistake')])
  const b = report([decision(14, 'mistake')])
  const out = applyAllOverrides({ 'wx:1': a, 'wx:2': b }, [override()])
  assert.notEqual(out['wx:1'], a)
  assert.equal(out['wx:2'], b)
})

test('the notebook keeps one change per decision, and can hand it back', () => {
  mem.setVerdict({ hand: 'wx:1', step: 14, action: 'rioplays folds', verdict: 'debatable', was: 'mistake', why: 'first' })
  mem.setVerdict({ hand: 'wx:1', step: 14, action: 'rioplays folds', verdict: 'good', was: 'mistake', why: 'second' })
  const items = mem.readVerdicts()
  assert.equal(items.length, 1)
  assert.equal(items[0].verdict, 'good')
  assert.equal(mem.clearVerdict({ hand: 'wx:1', step: 14 }), true)
  assert.equal(mem.readVerdicts().length, 0)
  assert.equal(mem.clearVerdict({ hand: 'wx:1', step: 14 }), false)
})

// The replayer's own "grade is wrong" button: his correction, no coach. Same
// list as change_verdict, so the two cannot disagree.
test('his own correction lands in the same list, refuses a solve, and undoes', () => {
  for (const i of mem.readVerdicts()) mem.clearVerdict(i)
  const base = { action: 'verdict', hand: 'wx:9', step: 5, label: 'rioplays checks', was: 'debatable', source: 'heuristic' }

  const set = mem.editVerdict({ ...base, verdict: 'good' })
  assert.equal(set.error, undefined)
  assert.equal(set.items.length, 1)
  assert.deepEqual(
    { hand: set.items[0].hand, step: set.items[0].step, action: set.items[0].action, verdict: set.items[0].verdict, was: set.items[0].was },
    { hand: 'wx:9', step: 5, action: 'rioplays checks', verdict: 'good', was: 'debatable' }
  )
  // applied exactly like a coach change
  const r = applyVerdictOverrides(report([decision(5, 'debatable', 'heuristic', 'rioplays checks')]), set.items)
  assert.equal(r.debatable, 0)

  assert.match(mem.editVerdict({ ...base, source: 'nash', verdict: 'good' }).error, /solve/)
  assert.match(mem.editVerdict({ ...base, verdict: 'great' }).error, /verdict/)
  assert.equal(mem.readVerdicts().length, 1, 'a refused request writes nothing')

  // choosing the app's own grade, or null, hands it back
  assert.equal(mem.editVerdict({ ...base, verdict: 'debatable' }).cleared, true)
  assert.equal(mem.readVerdicts().length, 0)
  mem.editVerdict({ ...base, verdict: 'mistake' })
  assert.equal(mem.editVerdict({ ...base, verdict: null }).cleared, true)
  assert.equal(mem.readVerdicts().length, 0)
})
