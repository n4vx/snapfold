// The two breakdowns beside the Trends chart, and the monthly good-decision rate.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { mistakesByStreet, mistakesByStack, goodByMonth, monthWindow, worstSlice, MIN_SLICE_DECISIONS } = await engine()

const d = (t, street, startBB, verdict) => ({ t, street, startBB, verdict, evLoss: null })

/** n decisions on one street and depth, `bad` of them mistakes, the rest good. */
function many(n, bad, { t = '2026-12-05T20:00:00', street = 'preflop', startBB = 30 } = {}) {
  return Array.from({ length: n }, (_, i) => d(t, street, startBB, i < bad ? 'mistake' : 'good'))
}

test('mistake rate is mistakes over graded decisions, debatable counted only below the line', () => {
  const rows = [...many(30, 3), d('2026-12-05T20:00:00', 'preflop', 30, 'debatable')]
  const pre = mistakesByStreet(rows).find(s => s.key === 'preflop')
  assert.equal(pre.decisions, 31)
  assert.equal(pre.mistakes, 3)
  assert.ok(Math.abs(pre.rate - (3 / 31) * 100) < 1e-9)
})

test('a slice under the floor has a null rate, never a percentage, and keeps its count', () => {
  const rows = many(MIN_SLICE_DECISIONS - 1, 5, { street: 'river' })
  const river = mistakesByStreet(rows).find(s => s.key === 'river')
  assert.equal(river.rate, null)
  assert.equal(river.decisions, MIN_SLICE_DECISIONS - 1)
  // always four streets, in order
  assert.deepEqual(mistakesByStreet(rows).map(s => s.key), ['preflop', 'flop', 'turn', 'river'])
})

test('a month filter only counts that month', () => {
  const rows = [...many(30, 6, { t: '2026-11-10T21:00:00' }), ...many(30, 0, { t: '2026-12-10T21:00:00' })]
  assert.equal(mistakesByStreet(rows, '2026-11')[0].rate, 20)
  assert.equal(mistakesByStreet(rows, '2026-12')[0].rate, 0)
  assert.equal(mistakesByStreet(rows)[0].rate, 10)
})

test('stack buckets split on startBB at 10, 25 and 50', () => {
  const rows = [
    ...many(30, 3, { startBB: 9.9 }),
    ...many(30, 0, { startBB: 10 }),
    ...many(30, 30, { startBB: 50 }),
  ]
  const s = mistakesByStack(rows)
  assert.deepEqual(s.map(x => x.key), ['sub10', '10-25', '25-50', '50+'])
  assert.equal(s[0].rate, 10)
  assert.equal(s[1].rate, 0)
  assert.equal(s[2].rate, null) // nothing there
  assert.equal(s[2].decisions, 0)
  assert.equal(s[3].rate, 100)
  assert.equal(worstSlice(s).key, '50+')
})

test('good-decision rate per month; null only with nothing graded', () => {
  const rows = [d('2026-10-01T10:00:00', 'flop', 20, 'good'), d('2026-10-02T10:00:00', 'flop', 20, 'debatable')]
  const m = goodByMonth(rows)
  assert.equal(m.get('2026-10').rate, 50)
  assert.equal(m.get('2026-09'), undefined)
})

test('the month window runs back across a year boundary, oldest first', () => {
  assert.deepEqual(monthWindow('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02'])
  assert.equal(monthWindow('2026-12', 12).length, 12)
})
