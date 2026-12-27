// The odds panel makes a claim the outs column cannot: how often you *finish*
// with a hand, backdoors included. That is a distribution, and a distribution
// that does not sum to one is a bug you can stare straight through.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { runoutOdds, improvementOuts, cardToInt } = await engine()
const cards = s => s.split(/\s+/).filter(Boolean).map(cardToInt)
const odds = (hero, board) => runoutOdds(cards(hero), cards(board))
const row = (rows, name) => rows.find(r => r.category === name)

test('every runout is counted exactly once', () => {
  for (const [hero, board] of [
    ['Ac 3d', '4s 3c Th'],
    ['Ah Kh', '2h 7h 9c'],
    ['Ah Kh', '2h 7h 9c 4s'],
    ['7c 8d', '5s 6c Th'],
    ['Ks Kd', 'Kc 2h 7s'], // already a monster: most runouts change nothing
  ]) {
    const sum = odds(hero, board).reduce((s, r) => s + r.pct, 0)
    assert.ok(Math.abs(sum - 100) < 1e-9, `${hero} on ${board} sums to ${sum}`)
  }
})

test('the turn is a straight count of the remaining cards', () => {
  // Nine hearts among 46 unseen — no estimation involved, so this pins the
  // arithmetic rather than a calibration.
  const flush = row(odds('Ah Kh', '2h 7h 9c 4s'), 'Flush')
  assert.equal(flush.outs, 9)
  assert.ok(Math.abs(flush.pct - (9 / 46) * 100) < 1e-9)
  assert.ok(Math.abs(flush.pctNext - flush.pct) < 1e-9, 'on the turn, next card is the river')
})

test('the published draw numbers come out', () => {
  // A flush draw is "about 35%" and an open-ender "about 31.5%" by the river in
  // every poker text ever written. If this drifts, the engine is wrong, not the
  // books.
  assert.ok(Math.abs(row(odds('Ah Kh', '2h 7h 9c'), 'Flush').pct - 35) < 0.5)
  assert.ok(Math.abs(row(odds('7c 8d', '5s 6c Th'), 'Straight').pct - 31.5) < 0.5)
})

test('a draw needing both cards is marked as one, and stays small', () => {
  // A3 on 4-3-T: the wheel needs the 2 *and* the 5, which is why the outs
  // column has nothing to say about it. This is the case that prompted the panel.
  const straight = row(odds('Ac 3d', '4s 3c Th'), 'Straight')
  assert.equal(straight.runnerOnly, true)
  assert.equal(straight.outs, null, 'no single card gets there')
  assert.ok(straight.pct > 1 && straight.pct < 2, `runner-runner is ${straight.pct}%`)
})

test('the hand you already hold is marked, not treated as an improvement', () => {
  const rows = odds('Ac 3d', '4s 3c Th')
  const pair = row(rows, 'Pair')
  assert.equal(pair.current, true)
  assert.equal(pair.runnerOnly, false)
  assert.equal(rows.filter(r => r.current).length, 1)
})

test('the outs column still agrees with the outs engine', () => {
  // Two ways of counting live side by side in the panel; if they part company
  // the panel contradicts itself in public.
  for (const [hero, board] of [['Ac 3d', '4s 3c Th'], ['Ah Kh', '2h 7h 9c'], ['7c 8d', '5s 6c Th']]) {
    const rows = odds(hero, board)
    for (const o of improvementOuts(cards(hero), cards(board))) {
      const r = row(rows, o.toCategory)
      assert.ok(r, `${o.toCategory} reachable in one card but missing from the runouts`)
      assert.equal(r.outs, o.outs)
      assert.equal(r.runnerOnly, false)
    }
  }
})

test('preflop and the river have nothing to enumerate', () => {
  assert.deepEqual(odds('Ac 3d', ''), [])
  assert.deepEqual(odds('Ac 3d', '4s 3c Th 2h 9d'), [])
})
