import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { villainRaises } = await engine()

let n = 0
function hand({ actions, showdown = [] }) {
  n++
  return {
    id: `wx:${n}`, site: 'wx', file: 'f.txt', index: n - 1, gameType: 'tournament', tournamentName: 'T',
    buyIn: null, level: 1, handId: String(n), ante: 0, sb: 50, bb: 100, currency: 'chips',
    timestamp: `2026-12-20T20:${String(n).padStart(2, '0')}:00`, tableName: 't', maxSeats: 6, buttonSeat: 1,
    seats: [
      { seat: 1, name: 'Btn', stack: 10000, bounty: null },
      { seat: 2, name: 'Sb', stack: 10000, bounty: null },
      { seat: 3, name: 'Bb', stack: 10000, bounty: null },
      { seat: 4, name: 'Fish', stack: 18500, bounty: null },
    ],
    heroName: 'Bb', heroCards: null, board: [],
    actions: [
      { street: 'preflop', type: 'sb', player: 'Sb', amount: 50 },
      { street: 'preflop', type: 'bb', player: 'Bb', amount: 100 },
      ...actions,
    ],
    showdown, winners: [],
  }
}
const r = (player, to, extra = {}) => ({ street: 'preflop', type: 'raise', player, amount: to - 100, to, ...extra })
const c = (player, amount) => ({ street: 'preflop', type: 'call', player, amount })

test('groups his opens by size with what he showed, beside the others\' usual size', () => {
  const hands = [
    hand({ actions: [r('Fish', 420)], showdown: [{ player: 'Fish', cards: ['Qs', 'Qd'], desc: null }] }),
    hand({ actions: [r('Fish', 420)], showdown: [{ player: 'Fish', cards: ['Ah', 'Kh'], desc: null }] }),
    hand({ actions: [r('Fish', 200)] }),
    hand({ actions: [r('Btn', 200)] }),
    hand({ actions: [r('Btn', 200), r('Fish', 650)] }),
    hand({ actions: [c('Fish', 100), r('Btn', 500)] }),
  ]
  const out = villainRaises(hands, 'Fish')
  assert.equal(out.hands, 6)
  assert.deepEqual(out.openSizes.map(g => [g.toBB, g.count, g.shown.map(x => x.join(''))]), [
    [2, 1, []],
    [4.2, 2, ['QsQd', 'AhKh']],
  ])
  assert.deepEqual(out.raises.map(x => x.kind), ['open', 'open', 'open', '3bet'])
  assert.equal(out.raises[0].stackBB, 185)
  // The others' opens: Btn's two first-in 2bb raises. Btn's raise over a limp is an iso, not an open.
  assert.equal(out.othersOpenBB, 2)
  assert.equal(out.othersOpens, 2)
})

test('a raise over limpers is an iso, not an open', () => {
  const out = villainRaises([hand({ actions: [c('Btn', 100), r('Fish', 500)] })], 'Fish')
  assert.equal(out.raises[0].kind, 'iso')
  assert.equal(out.raises[0].limpers, 1)
  assert.equal(out.openSizes.length, 0)
})
