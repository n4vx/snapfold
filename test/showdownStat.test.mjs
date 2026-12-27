// WTSD counts hands he played to showdown, not hands the dealer ran out for him.
//
// The bug, in one sentence: the numerator counted every showdown and the
// denominator counted only the hands he acted on after the flop, so a preflop
// all-in landed above the line with nothing matching it below — and the stat
// could exceed 100%.
//
// It survived a long time because it is invisible in the game the app was built
// for. A 6-max tournament has few enough preflop all-ins that the inflation
// looks like ordinary variance. Expressos are the opposite: three-handed at 25bb
// with the blinds climbing, jamming preflop IS the game, and 42 of his 83
// expresso showdowns had no postflop action in them at all. The stat read 65%
// against a true 32% — not a rounding error, a different player.
//
// Which is the general lesson worth keeping: adding a format does not just add a
// screen, it re-tests every stat against a distribution nobody had tried before.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()

/**
 * A hand hero is dealt into, with the actions given.
 *
 * Only the fields handStats reads. `showdown` naming hero is what the old
 * numerator keyed on, and it is set independently of the actions on purpose —
 * that independence is the bug.
 */
const hand = ({ actions, showdown = [], winners = [] }) => ({
  id: 'wx:1',
  file: 'f.txt',
  index: 0,
  timestamp: '2026-08-01T20:00:00Z',
  gameType: 'tournament',
  maxSeats: 3,
  bb: 100,
  heroName: 'novaplays',
  seats: [{ seat: 1, name: 'novaplays' }, { seat: 2, name: 'villain' }],
  actions,
  showdown,
  winners,
})

const BLINDS = [
  { street: 'blinds', type: 'sb', player: 'villain', amount: 50 },
  { street: 'blinds', type: 'bb', player: 'novaplays', amount: 100 },
]

test('a preflop all-in that runs out is not "went to showdown"', () => {
  // Hero jams preflop, villain calls, the board runs out and the cards are
  // shown. Hero never acts after the flop, so this says nothing about how he
  // plays postflop — which is the only thing WTSD is asked about.
  const [s] = app.handStats(
    [
      hand({
        actions: [
          ...BLINDS,
          { street: 'preflop', type: 'raise', player: 'novaplays', to: 2500, allIn: true },
          { street: 'preflop', type: 'call', player: 'villain', amount: 2400 },
        ],
        showdown: [{ player: 'novaplays' }, { player: 'villain' }],
        winners: [{ player: 'novaplays', amount: 5000 }],
      }),
    ],
    'novaplays'
  )
  assert.equal(s.sawFlop, false)
  assert.equal(s.wentToSD, false, 'no postflop action means it is not a postflop stat')
  // The money is still his. Excluding the hand from a showdown percentage must
  // never exclude it from what he won.
  assert.ok(s.netChips > 0)
})

test('a hand actually played to showdown still counts', () => {
  const [s] = app.handStats(
    [
      hand({
        actions: [
          ...BLINDS,
          { street: 'preflop', type: 'call', player: 'villain', amount: 50 },
          { street: 'preflop', type: 'check', player: 'novaplays' },
          { street: 'flop', type: 'check', player: 'villain' },
          { street: 'flop', type: 'bet', player: 'novaplays', amount: 100 },
          { street: 'flop', type: 'call', player: 'villain', amount: 100 },
          { street: 'turn', type: 'check', player: 'villain' },
          { street: 'turn', type: 'check', player: 'novaplays' },
          { street: 'river', type: 'check', player: 'villain' },
          { street: 'river', type: 'check', player: 'novaplays' },
        ],
        showdown: [{ player: 'novaplays' }, { player: 'villain' }],
        winners: [{ player: 'novaplays', amount: 400 }],
      }),
    ],
    'novaplays'
  )
  assert.equal(s.sawFlop, true)
  assert.equal(s.wentToSD, true)
})

test('WTSD can never exceed 100%, whatever the mix of hands', () => {
  // The property, stated as the property. Every showdown counted above the line
  // must be a hand counted below it, so no combination of preflop jams and
  // played pots can produce a figure over 100 — which is what the old numerator
  // did on any pool with enough all-ins in it.
  const jam = hand({
    actions: [
      ...BLINDS,
      { street: 'preflop', type: 'raise', player: 'novaplays', to: 2500, allIn: true },
      { street: 'preflop', type: 'call', player: 'villain', amount: 2400 },
    ],
    showdown: [{ player: 'novaplays' }, { player: 'villain' }],
    winners: [{ player: 'novaplays', amount: 5000 }],
  })
  const played = hand({
    actions: [
      ...BLINDS,
      { street: 'preflop', type: 'call', player: 'villain', amount: 50 },
      { street: 'preflop', type: 'check', player: 'novaplays' },
      { street: 'flop', type: 'bet', player: 'novaplays', amount: 100 },
      { street: 'flop', type: 'fold', player: 'villain' },
    ],
    winners: [{ player: 'novaplays', amount: 300 }],
  })

  // Nine preflop jams to one played pot — the shape of an expresso pool, and the
  // shape that used to produce nonsense.
  const stats = app.handStats([...Array(9).fill(jam), played], 'novaplays')
  const agg = app.aggregate(stats)
  assert.ok(agg.wtsd <= 100, `WTSD was ${agg.wtsd}`)
  assert.ok(agg.wsd <= 100, `WSD was ${agg.wsd}`)
})
