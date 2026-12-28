// First to act before the flop, the pot was 0 and there was nothing to call.
//
// The replay took its first picture before the antes and blinds went in, and the
// first decision reads the picture before it. So the opener's pot and price were
// 0, the coach was told so, and the push/fold solver counted every post twice.
// Fixed in grading 1.2.
//
// The fix would have switched on "completing the small blind is a judgement call"
// for a heads-up small blind. That rule is about playing out of position; heads-up
// the small blind has the button. So heads-up stays on the charts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { buildReplay, buildReport, pushFoldSpotFor } = await engine()

const HERO = 'rioplays'
const near = (got, want, what) => assert.ok(Math.abs(got - want) < 1e-9, `${what}: ${got}, expected ${want}`)

/** `names` in seat order from the button; heads-up the button is the small blind. */
const hand = ({ names, cards = ['Ah', 'Kd'], stack = 2000, ante = 0, actions, gameType = 'tournament', extra = {} }) => {
  const [sb, bb] = names.length === 2 ? names : [names[1], names[2]]
  return {
    id: 'wx:7100', tableName: 'Invented', timestamp: '2026-12-01T20:00:00Z', gameType,
    sb: 50, bb: 100, ante, currency: 'chips', maxSeats: names.length, buttonSeat: 1,
    seats: names.map((name, i) => ({ seat: i + 1, name, stack })),
    heroName: HERO, heroCards: cards,
    actions: [
      ...(ante ? names.map(player => ({ street: 'blinds', type: 'ante', player, amount: ante })) : []),
      { street: 'blinds', type: 'sb', player: sb, amount: 50 },
      { street: 'blinds', type: 'bb', player: bb, amount: 100 },
      ...actions,
    ],
    board: [], showdown: [], winners: [], ...extra,
  }
}
const act = (player, type, more = {}) => ({ street: 'preflop', type, player, ...more })
const SIX = ['Btn', 'Sb', 'Bb', HERO, 'Hj', 'Co']
const first = h => buildReport(h, buildReplay(h)).decisions[0]

test('first to act at a full table: the blinds are in the pot and a call costs one', () => {
  const d = first(hand({ names: SIX, actions: [act(HERO, 'fold')] }))
  assert.equal(d.step, 1, 'posting the blinds must not add a step')
  near(d.pot, 150, 'pot')
  near(d.toCall, 100, 'to call')
})

test('antes are in the pot too, and out of the stacks', () => {
  const h = hand({ names: SIX, ante: 10, actions: [act(HERO, 'fold')] })
  const d = first(h)
  near(d.pot, 210, 'pot')
  near(d.toCall, 100, 'to call')
  const deal = buildReplay(h)[0]
  near(deal.stacks[HERO], 1990, 'opener stack')
  near(deal.stacks.Bb, 1890, 'big blind stack')
})

test('heads-up small blind: half a blind to call', () => {
  const d = first(hand({ names: [HERO, 'Bb'], actions: [act(HERO, 'fold')] }))
  near(d.pot, 150, 'pot')
  near(d.toCall, 50, 'to call')
})

test('heads-up small blind is graded on the charts, and a limp is a close call', () => {
  const verdict = (cards, a) => first(hand({ names: [HERO, 'Bb'], stack: 2500, cards, actions: [a] })).verdict
  assert.equal(verdict(['Ah', 'Kd'], act(HERO, 'raise', { amount: 100, to: 200 })), 'good')
  assert.equal(verdict(['7h', '2d'], act(HERO, 'fold')), 'good')
  assert.equal(verdict(['Ah', 'Kd'], act(HERO, 'fold')), 'mistake')
  assert.equal(verdict(['7h', '2d'], act(HERO, 'call', { amount: 50 })), 'debatable')
  assert.equal(verdict(['Ah', 'Kd'], act(HERO, 'call', { amount: 50 })), 'debatable')
})

test('with more players, completing the small blind is still a judgement call', () => {
  const h = hand({ names: ['Btn', HERO, 'Bb'], cards: ['5h', '3h'], actions: [act('Btn', 'fold'), act(HERO, 'call', { amount: 50 })] })
  const d = first(h)
  near(d.toCall, 50, 'to call')
  assert.equal(d.advice.tone, 'mixed')
})

test('push/fold: the solver gets the stacks he sat down with, posts counted once', () => {
  const h = hand({ names: [HERO, 'Bb'], stack: 800, ante: 20, actions: [act(HERO, 'raise', { amount: 680, to: 780, allIn: true })] })
  const snaps = buildReplay(h)
  const spot = pushFoldSpotFor(h, snaps, buildReport(h, snaps).decisions[0])
  near(spot.hero.stack, 800, 'shover')
  near(spot.behind[0].stack, 800, 'big blind')
})

test('the first player jams: hero is priced against the blinds and the jam', () => {
  const h = hand({ names: ['Btn', HERO, 'Bb'], stack: 800,
    actions: [act('Btn', 'raise', { amount: 700, to: 800, allIn: true }), act(HERO, 'fold')] })
  const d = first(h)
  near(d.pot, 950, 'pot')
  near(d.toCall, 750, 'to call')
  near(buildReplay(h)[0].stacks.Btn, 800, 'the jammer had posted nothing')
})

test('a straddle is in the pot as well', () => {
  const h = hand({ names: SIX, gameType: 'cashgame', extra: { straddle: 200 }, actions: [act('Hj', 'fold'), act('Co', 'fold')] })
  h.actions.splice(2, 0, { street: 'blinds', type: 'bb', player: HERO, amount: 200, oop: true })
  const deal = buildReplay(h)[0]
  near(deal.bets[HERO], 200, 'straddle')
  near(deal.stacks[HERO], 1800, 'stack behind it')
})

test('a hand nobody played still opens on the deal, blinds posted', () => {
  const snaps = buildReplay(hand({ names: [HERO, 'Bb'], actions: [], extra: { winners: [{ player: HERO, amount: 150 }] } }))
  assert.match(snaps[0].label, /^Hand dealt/)
  near(snaps[0].stacks.Bb, 1900, 'big blind')
})
