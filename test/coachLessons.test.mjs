// The two things the coach writes onto his screen rather than into its notebook.
//
// A lesson is the page he goes back to months later, which makes it the worst
// possible place for a frozen number: "you limp 22%" is true the day it is
// written and wrong by October, with nothing to detect it. The notebook already
// solved that — a figure carries its window and its date and is rendered beside
// today's value (src/lib/measurements.ts) — so a lesson is held to the same rule,
// with the figure placed inside the sentence instead of listed under it.
//
// "What to work on" is the other half of a split that already existed: focus
// points hold the advice a metric can score, and this holds the advice no metric
// can. Before it, that advice lived in a conversation and was gone by the next
// session.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine } from './helpers/engine.mjs'

// Must be set before the module is imported: COACH is resolved at load.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-lessons-'))
process.env.COACH_DIR = TMP

const mem = await import('../server/coach/memory.mjs')
const { findMeasurements, lessonRefusalFor, renderMeasurementInline, isRecordedMeasurement } = await engine()

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

test('a lesson is revisable, and keeps the date it was first written', () => {
  // The diary is append-only because it is a record. A lesson is a page, and a
  // page that could not be improved would be replaced by a second page about
  // the same thing — which is how the list becomes unreadable.
  mem.writeLesson({ title: 'Raising the flop', body: 'first pass', date: '2026-08-20' })
  const again = mem.writeLesson({
    id: 'raising-the-flop',
    title: 'Raising the flop',
    body: 'sharper second pass',
    date: '2026-09-02',
  })
  assert.equal(again.replaced, true)
  assert.equal(mem.listLessons().length, 1, 'a revision must not leave the old page behind')
  assert.equal(again.body, 'sharper second pass')
  assert.equal(again.added, '2026-08-20', 'the date it was written does not move when it is fixed')
  assert.equal(again.updated, '2026-09-02')
})

test('a lesson keeps the hands it was taught from, ids and all', () => {
  // The worked examples are his own hands, and a hand id carries a colon
  // ("wx:123…") — which has to survive the frontmatter round trip, because a
  // link with half an id opens nothing.
  const l = mem.writeLesson({
    title: 'Initiative',
    body: 'The player who raised last owns the hand.',
    hands: ['wx:4910140755878585425-30-1785535405', 'wx:4996473410973752606-10-1786144908'],
    date: '2026-09-02',
  })
  assert.deepEqual(mem.readLesson(l.id).hands, [
    'wx:4910140755878585425-30-1785535405',
    'wx:4996473410973752606-10-1786144908',
  ])
})

test('lessons are permanent: the coach has no tool that removes one', async () => {
  // The page is a course and it only grows — "he knows this now" is a reason to
  // write the next concept, not to delete the old page. Removal exists only as
  // a memory-level function for a human with the repo open.
  const { TOOLS } = await import('../server/coach/tools.mjs')
  assert.ok(TOOLS.write_lesson, 'writing stays')
  assert.ok(!TOOLS.retire_lesson, 'removing went, on purpose — see the lessons section of memory.mjs')
  mem.writeLesson({ title: 'Temporary', body: 'wrong about everything', date: '2026-09-02' })
  assert.equal(mem.removeLesson('temporary'), true)
  assert.equal(mem.removeLesson('temporary'), false, 'a failed removal must not report success')
})

test('a figure typed into a lesson is caught by the same gate as the notebook', () => {
  // The gate is shared on purpose: a rule enforced in one place and merely
  // requested in the other is the version that gets broken.
  const found = findMeasurements('You limp 22% of the pots you enter, and it costs 3bb a session.')
  assert.ok(found.length >= 2, 'both the percentage and the bb figure are measurements')
  const refusal = lessonRefusalFor(found)
  assert.match(refusal, /\{\{m1\}\}/, 'the refusal has to teach the placeholder, or it gets the same write back')
  assert.match(refusal, /measurements/)
})

test('a placed figure reads as then AND now, never as a bare number', () => {
  const m = { metric: 'limpShare', value: 22.4, hands: 300, at: '2026-09-02' }
  assert.ok(isRecordedMeasurement(m))
  // Today's value leads, because that is what the sentence is asserting; the
  // written-down one is dated and in brackets, where it reads as history.
  assert.equal(renderMeasurementInline(m, 18.1), '18.1% (was 22.4% on 2 Sep 2026)')
  // Not re-derivable is not the same as unchanged: it says the date and stops.
  assert.equal(renderMeasurementInline(m, null), '22.4% on 2 Sep 2026')
})

test('the work-on list replaces a repeat rather than stacking near-duplicates', () => {
  mem.addWorkOn({ text: 'Stop calling river bets with ace-high out of position', why: 'it never wins' })
  const items = mem.addWorkOn({
    text: 'Stop calling river bets with ace-high out of position',
    why: 'you are bluff-catching with the bottom of your range',
  })
  assert.equal(items.length, 1)
  assert.match(items[0].why, /bottom of your range/, 'the sharper wording wins')
})

test('taking something off the work-on list reports whether anything moved', () => {
  mem.addWorkOn({ text: 'Three-bet the button wider' })
  const id = mem.readWorkOn().find(i => /Three-bet/.test(i.text)).id
  assert.equal(mem.removeWorkOn(id), true)
  assert.equal(mem.removeWorkOn(id), false)
  assert.ok(!mem.readWorkOn().some(i => i.id === id))
})
