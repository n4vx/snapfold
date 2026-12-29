// Trends: the only place this app looks along the time axis.
//
// A chart is believed faster than a number and argued with less, so the things
// worth pinning here are all refusals — the cases where the honest output is no
// line at all. A trend drawn through sixty hands, or a percentage drawn through
// eleven 3-bet opportunities, looks exactly as authoritative as one drawn
// through two thousand.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()

/** n hands, `hit` of which set the flags, in time order. */
const hands = (n, hit = () => false) =>
  Array.from({ length: n }, (_, i) => ({
    id: `wx:${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 50), i % 24)).toISOString(),
    vpip: hit(i),
    pfr: hit(i),
    threeBet: false,
    threeBetOpp: true,
    sawFlop: true,
    wentToSD: hit(i),
    netBB: 0,
  }))

test('no trend is drawn through too few hands', () => {
  // The refusal that matters most. Sixty hands of anything produces a line with
  // slopes in it, and a slope is read as a direction he chose.
  const t = app.statTrend(hands(60))
  assert.equal(t.points.length, 0)
  assert.equal(t.hands, 60, 'it still reports how many there were, so a view can say why')
})

test('the window scales to the pool rather than being one number', () => {
  // 400 would give his 329 expressos a single point; 80 would make 1,911
  // tournament hands jitter. A sixth of the pool, clamped at both ends.
  assert.equal(app.trendWindow(2400), 400, 'clamped at the top')
  assert.equal(app.trendWindow(300), 80, 'clamped at the bottom')
  assert.equal(app.trendWindow(1200), 200, 'a sixth in between')
})

test('a rolling window forgets, which is the whole point', () => {
  // Tight for the first half, loose for the second. A cumulative average would
  // end near the midpoint and show a gentle curve; a rolling one has to reach
  // both extremes, or it cannot show that he changed.
  const t = app.statTrend(hands(1200, i => i >= 600))
  const first = t.points[0]
  const last = t.points[t.points.length - 1]
  assert.ok(first.vpip < 5, `early window should be near 0, got ${first.vpip}`)
  assert.ok(last.vpip > 95, `late window should be near 100, got ${last.vpip}`)
})

test('a thin denominator yields null, and the line breaks instead of guessing', () => {
  // 3-bet is measured on opportunities, not hands dealt, so its denominator
  // inside a window is a fraction of the others. Drawn anyway, one extra 3-bet
  // swings it several points and the chart invents a trend out of arithmetic.
  const rows = hands(1200).map(h => ({ ...h, threeBetOpp: false }))
  const t = app.statTrend(rows)
  assert.ok(t.points.length > 0, 'the other stats still draw')
  assert.ok(t.points.every(p => p.threeBet === null), '3-bet must be absent, not zero')
  assert.ok(t.points.every(p => typeof p.vpip === 'number'))
})

test('decision quality is measured on decisions, and improves visibly', () => {
  const decisions = Array.from({ length: 1200 }, (_, i) => ({
    t: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 40))).toISOString(),
    street: 'preflop',
    startBB: 40,
    // Mistakes early, clean later.
    verdict: i < 600 ? 'mistake' : 'good',
    evLoss: i < 600 ? 1 : 0,
  }))
  const q = app.qualityTrend(decisions)
  assert.ok(q.points[0].mistake > 95)
  assert.ok(q.points[q.points.length - 1].mistake < 5)
})

test('a slice too thin to be a percentage is dropped, not drawn', () => {
  const mk = (street, n, verdict) =>
    Array.from({ length: n }, () => ({ t: '2026-01-01T00:00:00Z', street, startBB: 40, verdict, evLoss: 0 }))
  // 400 preflop decisions and 4 river ones. "25% mistakes" off four decisions
  // next to a bar built from four hundred is the chart lying by omission.
  const rows = [...mk('preflop', 400, 'good'), ...mk('river', 4, 'mistake')]
  const out = app.byStreet(rows)
  assert.deepEqual(out.map(r => r.key), ['preflop'])
})

test('stack buckets split where the game changes shape, not evenly', () => {
  const at = (bb, n) =>
    Array.from({ length: n }, () => ({ t: '2026-01-01T00:00:00Z', street: 'preflop', startBB: bb, verdict: 'good', evLoss: 0 }))
  const out = app.byStackDepth([...at(5, 50), ...at(15, 50), ...at(100, 50)])
  assert.deepEqual(out.map(r => r.key), ['sub10', '10-20', '80+'])
  // Under 10bb is shove-or-fold and solved exactly; the boundary has to fall
  // there rather than at a round number.
  assert.equal(out[0].decisions, 50)
})

test('the hand grid counts folded hands too', () => {
  // Folding the blind costs money. A grid of only the hands he played shows 72o
  // as costless, which is the one thing it certainly is not.
  const g = app.handGrid([
    { combo: '72o', vpip: false, netBB: -1 },
    { combo: '72o', vpip: false, netBB: -1 },
    { combo: 'AA', vpip: true, netBB: 12 },
  ])
  assert.equal(g.get('72o').dealt, 2)
  assert.equal(g.get('72o').played, 0)
  assert.equal(g.get('72o').playedPct, 0)
  assert.equal(g.get('72o').net, -2, 'the blinds he posted are still his money')
  assert.equal(g.get('AA').playedPct, 100)
})

test('the luck curve is ordered by when, not by the order it was handed', () => {
  // computeLuck returns items in whatever order it finished them, and a
  // cumulative line drawn in that order is a cumulative line of nothing.
  const when = { a: '2026-03-01T00:00:00Z', b: '2026-01-01T00:00:00Z', c: '2026-02-01T00:00:00Z' }
  const pts = app.luckTrend(
    [
      { handId: 'a', expectedBB: 3, actualBB: 0 },
      { handId: 'b', expectedBB: 1, actualBB: 1 },
      { handId: 'c', expectedBB: 2, actualBB: 2 },
    ],
    id => when[id]
  )
  assert.deepEqual(pts.map(p => p.expected), [1, 3, 6], 'cumulative in date order')
  assert.deepEqual(pts.map(p => p.actual), [1, 3, 3])
})

test('an all-in whose hand is not in view is left out rather than undated', () => {
  // The pool is filtered by game, so the luck items can name hands that are not
  // on screen. Undated, they would all pile onto whatever sorted first.
  const pts = app.luckTrend(
    [
      { handId: 'here', expectedBB: 1, actualBB: 1 },
      { handId: 'elsewhere', expectedBB: 9, actualBB: 9 },
    ],
    id => (id === 'here' ? '2026-01-01T00:00:00Z' : null)
  )
  assert.equal(pts.length, 1)
  assert.equal(pts[0].expected, 1)
})

// ——— month by month ———

/** n hands inside one month, `hit` of which were played. */
const monthHands = (month, n, hit = () => false) =>
  Array.from({ length: n }, (_, i) => ({
    id: `wx:${month}:${i}`,
    timestamp: `${month}-${String(1 + (i % 28)).padStart(2, '0')}T12:00:00.000Z`,
    vpip: hit(i),
    pfr: false,
    threeBet: false,
    threeBetOpp: false,
    sawFlop: false,
    wentToSD: false,
    netBB: 1,
  }))

const decisionsIn = (month, n, mistakes) =>
  Array.from({ length: n }, (_, i) => ({
    t: `${month}-10T12:00:00.000Z`,
    street: 'preflop',
    startBB: 30,
    verdict: i < mistakes ? 'mistake' : 'good',
    evLoss: i < mistakes ? 2 : null,
    source: 'nash',
  }))

test('each month is read over itself alone, and the current one says so', () => {
  const stats = [...monthHands('2026-08', 200, i => i < 80), ...monthHands('2026-10', 200, i => i < 50)]
  const rows = app.monthlyProgress({
    stats,
    decisions: [...decisionsIn('2026-08', 200, 30), ...decisionsIn('2026-10', 200, 10)],
    analysed: stats.map(s => s.timestamp),
    luck: [],
    luckFrom: null,
    now: '2026-10-05T09:00:00.000Z',
  })
  assert.deepEqual(rows.map(r => r.month), ['2026-08', '2026-10'])
  assert.equal(rows[0].vpip, 40)
  assert.equal(rows[1].vpip, 25)
  assert.equal(rows[0].mistake, 15)
  assert.equal(rows[1].mistake, 5)
  // 30 mistakes × 2bb over 200 analysed hands.
  assert.equal(rows[0].evLostPer100, 30)
  assert.equal(rows[0].soFar, false)
  assert.equal(rows[1].soFar, true)
})

test('a thin month still gets its figures; only an empty denominator is blank', () => {
  // He asked for this: one hand and 100% VPIP is a figure he wants to see, not
  // "too few hands". What stays blank is a figure with nothing to divide by.
  const rows = app.monthlyProgress({
    stats: monthHands('2026-07', 1, () => true),
    decisions: decisionsIn('2026-07', 1, 1),
    analysed: ['2026-07-01T12:00:00.000Z'],
    luck: [],
    luckFrom: null,
    now: '2026-10-05T00:00:00.000Z',
  })
  assert.equal(rows[0].hands, 1)
  assert.equal(rows[0].vpip, 100)
  assert.equal(rows[0].mistake, 100)
  assert.equal(rows[0].evLostPer100, 200)
  assert.equal(rows[0].wonPer100, 100)
  // Never faced a single raise: no 3-bet spot, so no 3-bet figure.
  assert.equal(rows[0].threeBetOpps, 0)
  assert.equal(rows[0].threeBet, null)
})

test('a month the luck window does not reach is unmeasured, not lucky-neutral', () => {
  // The trap: luck is worked out over recent showdowns only. A month before that
  // has zero items in it, and summing zero items gives 0bb — which reads as "ran
  // exactly at expectation" for a month nobody looked at.
  const stats = [...monthHands('2026-08', 200), ...monthHands('2026-09', 200), ...monthHands('2026-10', 200)]
  const rows = app.monthlyProgress({
    stats,
    decisions: [],
    analysed: [],
    luck: [{ t: '2026-10-02T10:00:00.000Z', expectedBB: 10, actualBB: 4 }],
    luckFrom: '2026-09-20T00:00:00.000Z',
    now: '2026-10-05T00:00:00.000Z',
  })
  assert.equal(rows[0].luckBB, null) // August: before the window
  assert.equal(rows[1].luckBB, null) // September: only partly inside it
  assert.equal(rows[2].luckBB, -6)
  assert.equal(rows[2].allIns, 1)

  const pending = app.monthlyProgress({
    stats, decisions: [], analysed: [], luck: null, luckFrom: null, now: '2026-10-05T00:00:00.000Z',
  })
  assert.ok(pending.every(r => r.luckBB === null))
})

test('bb lost counts solved spots only, as the night report does', () => {
  // An ev-estimate loss is arithmetic over guessed fold frequencies. Summed into
  // the same figure as a nash loss, it borrows the solve's authority.
  const stats = monthHands('2026-08', 200)
  const decisions = [
    ...decisionsIn('2026-08', 10, 10),
    ...decisionsIn('2026-08', 10, 10).map(d => ({ ...d, source: 'ev-estimate' })),
  ]
  const [aug] = app.monthlyProgress({
    stats, decisions, analysed: stats.map(s => s.timestamp), luck: [], luckFrom: null,
    now: '2026-10-05T00:00:00.000Z',
  })
  assert.equal(aug.evKnown, 10)
  assert.equal(aug.evLostPer100, 10) // 10 × 2bb over 200 hands
})

// ——— money by month ———

test('money is per buy-in, filed under the month the tournament started', () => {
  const { months, undated } = app.monthlyMoney({
    runs: [
      // A re-entry: two buy-ins in one tournament, both paid for.
      { t: '2026-08-31T22:30:00.000Z', buyIn: 5, winnings: 0, bounty: 1.5 },
      { t: '2026-08-31T22:30:00.000Z', buyIn: 5, winnings: 20, bounty: 0 },
      { t: '2026-09-02T19:00:00.000Z', buyIn: 2, winnings: 0, bounty: 0 },
      { t: null, buyIn: 10, winnings: 0, bounty: 0 },
    ],
    cash: [],
  })
  const aug = months.get('2026-08')
  assert.equal(aug.spent, 10)
  assert.equal(aug.won, 21.5)
  assert.equal(aug.bounties, 1.5)
  assert.equal(aug.net, 11.5)
  assert.ok(Math.abs(aug.roi - 115) < 1e-9)
  assert.equal(aug.entries, 2)
  assert.equal(months.get('2026-09').roi, -100)
  // Not guessed into a month — counted so the page can say it is missing.
  assert.equal(undated, 1)
})

test('cash adds to net and has no ROI, since nothing was bought', () => {
  const { months } = app.monthlyMoney({
    runs: [],
    cash: [
      { t: '2026-10-01T20:00:00.000Z', net: 3.2 },
      { t: '2026-10-01T20:05:00.000Z', net: -1.2 },
    ],
  })
  const oct = months.get('2026-10')
  assert.ok(Math.abs(oct.net - 2) < 1e-9)
  assert.equal(oct.spent, 0)
  assert.equal(oct.roi, null)
})

test('the money line runs in the order played, one step per result, and leaves out what has no date', async () => {
  const { build } = await import('esbuild')
  const { outputFiles } = await build({ entryPoints: ['src/lib/trends.ts'], bundle: true, write: false, format: 'esm' })
  const { profitLine } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
  const { points, cashSessions } = profitLine({
    tournaments: [
      { started: '2026-09-02T19:00:00.000Z', net: 12.35, name: 'B' },
      { started: '2026-08-31T22:30:00.000Z', net: -5, name: 'A' },
      { started: null, net: 100, name: 'undated' },
    ],
    hands: [
      { id: 'c1', file: 'cash.txt', gameType: 'cashgame', tableName: 'Nice', timestamp: '2026-09-01T20:00:00.000Z' },
      { id: 'c2', file: 'cash.txt', gameType: 'cashgame', tableName: 'Nice', timestamp: '2026-09-01T20:05:00.000Z' },
      { id: 't1', file: 'a.txt', gameType: 'tournament', timestamp: '2026-08-31T22:31:00.000Z' },
    ],
    // A tournament hand's chips are not money and must never reach the line.
    stats: [{ id: 'c1', netChips: 3 }, { id: 'c2', netChips: -1 }, { id: 't1', netChips: 9000 }],
  })
  assert.deepEqual(points.map(p => p.cum), [-5, -3, 9.35])
  assert.equal(cashSessions.length, 1)
  assert.equal(cashSessions[0].hands, 2)
})
