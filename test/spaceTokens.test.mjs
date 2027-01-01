// Space KO tokens: the history never says which multiplier was drawn, so it is
// read back from how much hero's own token grew. What these pin is that the
// reading is right where it can be, and that it says "unread" where it cannot:
// a made-up multiplier would look exactly like a real one on the page.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()
const HERO = 'Nova'
const FILE = '20270101_ORBIT(1)_real_holdem_no-limit.txt'

/**
 * Hands from a short script. Each step: everyone's token, who won what, who
 * folded. Stacks are equal unless given, so a winner always covers a loser.
 */
const play = (steps, over = {}) =>
  steps.map((s, i) => ({
    id: `wx:${i + 1}`, site: 'winamax', file: FILE, index: i, gameType: 'tournament', tournamentName: 'ORBIT', buyIn: '1.80€ + 0.20€',
    timestamp: new Date(Date.UTC(2027, 0, 1, 20, i)).toISOString(), currency: 'chips', sb: 100, bb: 200, ante: 0, maxSeats: 6, buttonSeat: 1,
    heroName: HERO, heroCards: null, board: [], showdown: [], totalPot: null, rake: 0,
    seats: Object.entries(s.tokens).map(([name, bounty], n) => ({ seat: n + 1, name, stack: s.stacks?.[name] ?? 20000, bounty })),
    actions: (s.folds ?? []).map(player => ({ street: 'preflop', type: 'fold', player })),
    winners: Object.entries(s.won ?? {}).map(([player, amount]) => ({ player, amount })),
    ...over,
  }))
const summary = (bounty, over = {}) => {
  const e = { life: 1, buyInTotal: 2, buyInText: '0.80€ + 1€ + 0.20€', registered: 900, prizepool: 720, finishPlace: 300, winnings: 0, bounty, net: bounty - 2, ...over }
  return { ...e, file: FILE.replace('.txt', '_summary.txt'), name: 'ORBIT', entries: [e] }
}
const read = (hands, sums = []) => app.spaceRuns(hands, sums, [HERO])
const draws = run => run.tokens.map(t => t.multiplier)

test('every published table adds up to one draw and pays ×1 on average', () => {
  for (const level of [1, 10, 11, 12, 13, 14]) {
    const odds = app.oddsFor(level)
    assert.equal(odds.reduce((n, [, c]) => n + c, 0), 100_000, `level ${level}`)
    assert.ok(Math.abs(odds.reduce((n, [m, c]) => n + m * c, 0) / 100_000 - 1) < 1e-9, `level ${level}`)
  }
})

test('the draw is read from how much his own token grew', () => {
  for (const [m, after] of [[0.4, 1.2], [1, 1.5], [2, 2], [3, 2.5], [10, 6], [100, 51]]) {
    const [run] = read(play([
      { tokens: { Nova: 1, Rio: 1, Koda: 1 }, won: { Nova: 40000 }, folds: ['Koda'] },
      { tokens: { Nova: after, Koda: 1 } },
    ]))
    assert.deepEqual(draws(run), [m])
    assert.equal(run.tokens[0].cash, m / 2)
    assert.equal(run.tokens[0].average, 0.5)
  }
})

test('the fraction of a cent the room drops does not lose the token', () => {
  // 0.79 × 0.4 ÷ 2 is 0.158, and the token grows by 0.15.
  const [run] = read(play([
    { tokens: { Nova: 1, Rio: 0.79 }, won: { Nova: 40000 } },
    { tokens: { Nova: 1.15, Koda: 0.5 } },
  ]))
  assert.deepEqual(draws(run), [0.4])
})

test('two knockouts in one hand are two draws', () => {
  const [run] = read(play([
    { tokens: { Nova: 1, Rio: 1, Koda: 1.6 }, won: { Nova: 60000 } },
    { tokens: { Nova: 1 + 0.5 + 1.6, Atlas: 1 } },
  ]))
  assert.deepEqual(draws(run), [1, 2])
})

test('a chopped pot shares one draw', () => {
  const [run] = read(play([
    { tokens: { Nova: 1, Rio: 2, Koda: 1 }, won: { Nova: 30000, Koda: 30000 } },
    { tokens: { Nova: 1.5, Koda: 1.5 } },
  ]))
  assert.equal(run.tokens[0].shared, 2)
  assert.equal(run.tokens[0].multiplier, 1)
  assert.equal(run.tokens[0].cash, 0.5)
})

test('growth that fits no draw is counted, never guessed', () => {
  const [run] = read(play([
    { tokens: { Nova: 1, Rio: 1 }, won: { Nova: 40000 } },
    { tokens: { Nova: 1.77, Koda: 1 } },
  ]))
  assert.deepEqual(draws(run), [])
  assert.equal(run.unread, 1)
})

test('a knockout on the last hand is read from what the summary says he was paid', () => {
  const hands = play([
    { tokens: { Nova: 1, Rio: 1, Koda: 1 }, won: { Nova: 40000 }, folds: ['Koda'] },
    { tokens: { Nova: 1.2, Koda: 1 }, won: { Nova: 40000 } },
  ])
  assert.deepEqual(draws(read(hands, [summary(1.7)])[0]), [0.4, 3])
  // Winning pays him his own token as well: two draws in one sum, so no reading.
  const won = read(hands, [summary(1.7, { finishPlace: 1 })])[0]
  assert.deepEqual(draws(won), [0.4])
  assert.equal(won.unread, 1)
})

test('only a Space KO has tokens, whatever it is called', () => {
  const steps = [
    { tokens: { Nova: 0.9, Rio: 0.9 }, won: { Nova: 40000 } },
    { tokens: { Nova: 1.35, Koda: 0.9 } },
  ]
  assert.equal(read(play(steps)).length, 0, 'an ordinary knockout starts at half the prize money')
  assert.equal(read(play(steps), [summary(0.45, { buyInText: '0.90€ + 0.90€ + 0.20€' })]).length, 0)
  const none = play(steps).map(h => ({ ...h, seats: h.seats.map(s => ({ ...s, bounty: null })) }))
  assert.equal(read(none).length, 0, 'no bounties at all')
  assert.equal(read(play([{ tokens: { Nova: 1, Rio: 1 } }], { site: 'ggpoker' })).length, 0, 'Winamax only')
})

test('levels are measured from the token everyone starts with', () => {
  assert.equal(app.tokenLevel(1, 1), 1)
  assert.equal(app.tokenLevel(1.2, 1), 2)
  assert.equal(app.tokenLevel(2.5, 1), 4)
  assert.equal(app.tokenLevel(100, 1), 10)
  assert.equal(app.tokenLevel(10_000, 50), 11, 'legendary by its value, not by the buy-in')
  assert.equal(app.tokenLevel(0.8, 0.8), 1, 'part of the buy-in went to a ticket')
})

const token = (multiplier, level = 1) => ({ value: 2, level, multiplier, shared: 1, cash: multiplier, average: 1 })

test('luck is worked out from the odds, and withheld on a handful', () => {
  assert.equal(app.tokenLuck([token(0.4)]).luckierThan, null)
  const all = m => app.tokenLuck(Array.from({ length: 40 }, () => token(m))).luckierThan
  assert.equal(all(0.4), 0, 'nobody does worse than the smallest draw every time')
  // Not 100: about 4 in 100 of those players hit a ×100 in 40 knockouts.
  assert.equal(all(3), 96)
  const usual = [...Array(24).fill(0.4), ...Array(9).fill(1), ...Array(5).fill(2), ...Array(2).fill(3)].map(m => token(m))
  const mid = app.tokenLuck(usual).luckierThan
  assert.ok(mid > 35 && mid < 75, `an ordinary run sits near the middle, got ${mid}`)
})

test('the table says how likely it is to have missed the big one', () => {
  const rows = app.multiplierTable(Array.from({ length: 146 }, () => token(1)))
  assert.deepEqual(rows.map(r => r.multiplier), [100, 10, 3, 2, 1, 0.4])
  assert.equal(Math.round(rows[0].noneYet), 86)
  assert.equal(rows[4].got, 146)
})
