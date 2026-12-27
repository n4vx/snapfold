// What the coach is allowed to be told.
//
// The context block is the only thing standing between a language model and an
// invented number, so what matters here is not that it is well-formatted but
// that nothing reaches it in a form it will repeat wrongly. Amounts travel
// through the advice engine as `{amt:2167}` tokens and are resolved at the point
// of display, in whatever unit that surface uses. A surface that forgets prints
// the token — which the model then quotes back as if it were a price.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { buildCoachContext, buildReplay } = await engine()

const HERO = 'rioplays'

/** A minimal hand that reaches a flop, so a postflop decision has somewhere to sit. */
const hand = () => ({
  id: 'f.txt#0',
  file: 'f.txt',
  index: 0,
  gameType: 'tournament',
  timestamp: '2026-08-06T20:00:00.000Z',
  bb: 400,
  sb: 200,
  ante: 50,
  currency: 'chips',
  tableName: 't',
  tournamentName: 'T',
  level: 10,
  maxSeats: 6,
  buttonSeat: 1,
  seats: [
    { seat: 1, name: HERO, stack: 27730 },
    { seat: 2, name: 'Villain', stack: 32060 },
  ],
  heroName: HERO,
  heroCards: ['7d', '8h'],
  board: ['6s', 'Kc', '9s'],
  actions: [
    { street: 'blinds', type: 'sb', player: HERO, amount: 200 },
    { street: 'blinds', type: 'bb', player: 'Villain', amount: 400 },
    { street: 'preflop', type: 'call', player: HERO, amount: 400 },
    { street: 'preflop', type: 'check', player: 'Villain' },
    { street: 'flop', type: 'check', player: 'Villain' },
    { street: 'flop', type: 'bet', player: HERO, amount: 700 },
  ],
  showdown: [],
  winners: [],
  totalPot: 2100,
  rake: 0,
})

/** A decision whose headline names a bet size — the case that carries a token. */
const decisionWithAmountToken = step => ({
  step,
  street: 'flop',
  actionType: 'bet',
  allIn: false,
  advice: {
    headline: 'Bet a third of the pot ({amt:2167}) — 2.98bb better than checking',
    detail: ['Betting {amt:2167} into {amt:6500} takes it down often enough.'],
    tone: 'raise',
  },
  solution: {
    source: 'ev-estimate',
    note: 'EV arithmetic over assumed fold frequencies.',
    actions: [
      { action: 'bet', frequency: 1, ev: 2.98 },
      { action: 'check', frequency: 0, ev: 0 },
    ],
  },
  evLoss: 0,
  verdict: 'good',
  toCall: 0,
  pot: 6500,
  boardLen: 3,
  equity: 0.17,
  equityVsRange: null,
  villainRange: null,
  read: null,
  foldEquitySpot: null,
  foldEquity: null,
  facing: 'checked to you',
  opponents: 1,
  committedOpponents: 1,
})

const contextFor = () => {
  const h = hand()
  const snaps = buildReplay(h)
  // The last snapshot carrying an action is hero's bet — the decision's home.
  const step = snaps.reduce((best, s, i) => (s.action?.player === HERO && s.street === 'flop' ? i : best), 0)
  return buildCoachContext({
    hand: h,
    snaps,
    report: {
      decisions: [decisionWithAmountToken(step)],
      heroPosition: 'SB',
      potType: 'limped',
      streetEquities: [],
    },
    profile: null,
    villainStats: null,
  })
}

test('no amount token survives into the model-facing context', () => {
  const text = contextFor()
  assert.doesNotMatch(
    text,
    /\{amt:/,
    'a raw {amt:N} token reached the coach — some line was pushed without resolveAmounts'
  )
})

test('the headline keeps its amount, converted to big blinds', () => {
  const text = contextFor()
  // 2167 chips at bb 400 — the context block speaks in bb throughout.
  assert.match(text, /app advice.*Bet a third of the pot \(5\.4bb\)/)
})
