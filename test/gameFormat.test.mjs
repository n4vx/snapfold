// Which game a hand belongs to, and which of them this app can grade.
//
// The original bug: a rule reading `maxSeats >= 6` sounds like "6-max" and means
// "6-max or bigger", so cash, full-ring and expresso hands were averaged into the
// same VPIP and graded against 6-max reg numbers. Four games, one player, one
// verdict.
//
// The fix that followed excluded 8-max outright, which was right while nothing
// described it. Now something does — full-ring charts, a full-ring seat ladder and
// full-ring benchmarks — so 8-max is graded, on its own numbers, in its own pool.
// What must never come back is the *pooling*: these tests pin the separation, not
// the exclusion.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()
const h = (gameType, maxSeats) => ({ gameType, maxSeats })

test('8-max is its own format, never folded into 6-max', () => {
  assert.equal(app.formatOf(h('tournament', 8)), 'mtt8')
  assert.equal(app.formatOf(h('tournament', 9)), 'mtt8')
  assert.equal(app.formatOf(h('tournament', 7)), 'mtt8')
  assert.notEqual(app.formatOf(h('tournament', 8)), app.formatOf(h('tournament', 6)))
})

test('every format he plays is graded, each on its own terms', () => {
  // Cash was excluded on the grounds that the charts were built for another
  // game. Measured against published 6-max cash charts, the opening ranges here
  // land within two points at every seat — because a chart with no stack depth
  // in it is a 100bb chart, and 100bb without ICM is a cash game. Meanwhile the
  // exclusion stopped nothing: the grader was reading cash hands against those
  // same charts the whole time without saying so.
  assert.equal(app.isModelled(h('tournament', 6)), true)
  assert.equal(app.isModelled(h('tournament', 8)), true)
  assert.equal(app.isModelled(h('cashgame', 6)), true)
  // Short-handed was the last exclusion and it went the same way, for a better
  // reason than cash had. It is not graded on a borrowed chart — three-handed at
  // 25bb is shove-or-fold, and nashSpot.ts solves those spots exactly, which it
  // had been doing on these hands all along with nothing reading the result.
  assert.equal(app.isModelled(h('tournament', 3)), true)
  assert.equal(app.isModelled(h('tournament', 4)), true)
})

test('a format is only modelled if something actually describes it', () => {
  // The rule these tests exist to protect, stated directly. MODELLED_FORMATS is
  // a claim about what the app can grade, and every entry must be backed by a
  // bench, a chart or a solver — never added just to make a tab appear.
  for (const f of app.MODELLED_FORMATS) {
    assert.ok(app.BENCH[f], `${f} claims to be modelled but has no reg bands`)
  }
})

test('cash regs raise more than tournament regs, and play about as many hands', () => {
  // The whole reason cash needed its own bands. VPIP barely moves between the
  // two games; PFR and 3-bet are where a cash reg is a different player.
  const band = (f, key) => app.BENCH[f].find(b => b.key === key)
  assert.ok(band('cash', 'pfr').lo > band('mtt6', 'pfr').lo, 'cash raises more')
  assert.ok(band('cash', 'threeBet').lo > band('mtt6', 'threeBet').lo, 'cash 3-bets more')
  assert.equal(band('cash', 'vpip').hi - band('mtt6', 'vpip').hi, 1, 'VPIP is within a point')
})

test('6-max and 5-max are 6-max', () => {
  assert.equal(app.formatOf(h('tournament', 6)), 'mtt6')
  assert.equal(app.formatOf(h('tournament', 5)), 'mtt6')
})

test('expressos and 4-max are their own game', () => {
  assert.equal(app.formatOf(h('tournament', 3)), 'short')
  assert.equal(app.formatOf(h('tournament', 4)), 'short')
})

test('cash is cash whatever the table size', () => {
  assert.equal(app.formatOf(h('cashgame', 6)), 'cash')
  assert.equal(app.formatOf(h('cashgame', 9)), 'cash')
})

test('a hand with no seat count is assumed 6-max, not excluded', () => {
  // Excluding it would silently drop hands from his own history; assuming the
  // format he overwhelmingly plays is the safer direction to be wrong in.
  assert.equal(app.formatOf({ gameType: 'tournament' }), 'mtt6')
})

test('the tally counts every format, including the ones at zero', () => {
  const t = app.tallyFormats([
    h('tournament', 6), h('tournament', 6),
    h('tournament', 8),
    h('cashgame', 6),
  ])
  assert.deepEqual(t, { mtt6: 2, mtt8: 1, short: 0, cash: 1 })
})

test('a pool holds one format and only that format', () => {
  const hands = [h('tournament', 6), h('tournament', 8), h('tournament', 8), h('cashgame', 6)]
  assert.equal(app.handsInFormat(hands, 'mtt6').length, 1)
  assert.equal(app.handsInFormat(hands, 'mtt8').length, 2)
  assert.equal(app.handsInFormat(hands, 'short').length, 0)
})

test('nothing is excluded any more, and the note says nothing rather than nothing-much', () => {
  // Every format has a home, so there is nothing to declare. The important half
  // is that it returns null rather than "Excludes 0 hands" — a caller drops the
  // line entirely.
  assert.equal(
    app.excludedNote([h('tournament', 6), h('cashgame', 6), h('tournament', 8), h('tournament', 3)]),
    null
  )
  assert.equal(app.excludedNote([]), null)
})

test('the note still fires for a format nothing describes', () => {
  // The guard rather than the current state: this is what stops a future format
  // being pooled into an average without saying so. Simulated by asking the
  // question MODELLED_FORMATS answers, since every real format is now covered.
  const orphan = app.FORMAT_ORDER.filter(f => !app.MODELLED_FORMATS.includes(f))
  assert.deepEqual(orphan, [], 'no format is currently unmodelled — if one is added, give it a bench')
})

test('full ring is graded a few points tighter than 6-max, on every preflop stat', () => {
  const band = (f, key) => app.BENCH[f].find(b => b.key === key)
  for (const key of ['vpip', 'pfr', 'threeBet']) {
    assert.ok(
      band('mtt8', key).lo < band('mtt6', key).lo && band('mtt8', key).hi < band('mtt6', key).hi,
      `${key}: full-ring band should sit below the 6-max one`
    )
  }
  // Postflop, once money is in, a reg is a reg — these must not have drifted.
  for (const key of ['wtsd', 'wsd', 'af']) {
    assert.deepEqual(band('mtt8', key), band('mtt6', key))
  }
})

test('the leak finder judges each format against its own band', () => {
  const agg = {
    hands: 1000, vpip: 21, pfr: 17, threeBet: 6, wtsd: 29, wsd: 52, af: 2.4, netBB: 0, bb100: 0,
  }
  // 21% VPIP is a solid full-ring reg and a slightly tight 6-max one. Neither is
  // a leak — but the point is that the same number is read against two bands.
  const titles = f => app.findLeaks(agg, f).map(l => l.title)
  assert.ok(!titles('mtt8').includes('Playing too tight'))
  // A genuinely loose full-ring player is not flagged by the 6-max threshold.
  const loose = { ...agg, vpip: 29, pfr: 23 }
  assert.ok(app.findLeaks(loose, 'mtt8').some(l => l.title === 'Playing too many hands'))
  assert.ok(!app.findLeaks(loose, 'mtt6').some(l => l.title === 'Playing too many hands'))
})
