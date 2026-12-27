// You cannot call more than you have.
//
// `toCall` was `maxBet - heroBet` with no cap, so facing a jam from a deeper
// stack the app quoted a price hero could not pay: hand #41 of
// BUSTER(1111052206) printed "to call 79.9bb" to a player holding 25.6bb. It
// errs the same way every time — the call looks unaffordable — so correct
// call-offs were graded mistakes.
//
// Capping the call alone would be worse than the bug. The chips above hero's
// stack are a side pot he cannot win, so pricing a small call against the whole
// table's money makes bad call-offs look free. Both halves, or neither.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { buildReplay, buildReport } = await engine()

const HERO = 'hero'

/** Hero (short) faces a jam from a deeper stack, with a third player folded out. */
function jamHand({ heroStack, jam, third = 0 }) {
  const actions = [
    { street: 'blinds', type: 'sb', player: 'deep', amount: 50 },
    { street: 'blinds', type: 'bb', player: HERO, amount: 100 },
    { street: 'preflop', type: 'raise', player: 'deep', amount: jam, to: jam, allIn: true },
  ]
  if (third) actions.push({ street: 'preflop', type: 'call', player: 'other', amount: third })
  actions.push({ street: 'preflop', type: 'call', player: HERO, amount: heroStack - 100, allIn: true })
  return {
    id: 'f.txt#0', file: 'f.txt', index: 0,
    gameType: 'tournament', timestamp: '2026-08-07T23:00:00.000Z',
    bb: 100, sb: 50, ante: 0, currency: 'chips',
    tableName: 't', tournamentName: 'T', level: 1, maxSeats: 6,
    buttonSeat: 3,
    seats: [
      { seat: 1, name: 'deep', stack: jam },
      { seat: 2, name: HERO, stack: heroStack },
      { seat: 3, name: 'other', stack: 100000 },
    ],
    heroName: HERO, heroCards: ['Ac', 'Kd'],
    board: [], actions, showdown: [], winners: [], totalPot: 0, rake: 0,
  }
}

const heroCall = hand => {
  const snaps = buildReplay(hand)
  return buildReport(hand, snaps).decisions.find(d => d.actionType === 'call')
}

test('the call is never priced above hero\'s stack', () => {
  const d = heroCall(jamHand({ heroStack: 2560, jam: 8000 }))
  assert.ok(d, 'hero has a call decision')
  assert.ok(
    d.toCall <= 2560,
    `priced at ${d.toCall} against a 2,560 stack — the bug this test exists for`
  )
})

test('the pot is capped at what hero can actually win', () => {
  // deep jams 8,000 and `other` matches it; hero has 2,560. The side pot above
  // hero's stack is not his to win, so pricing his call against the full
  // 18,000-odd on the table would make a bad call look cheap.
  const d = heroCall(jamHand({ heroStack: 2560, jam: 8000, third: 8000 }))
  const eligible = d.pot + d.toCall
  assert.ok(
    eligible <= 2560 * 3,
    `eligible pot ${eligible} exceeds three matched stacks of 2,560 — side pot counted as winnable`
  )
})

test('an ordinary call is left exactly as it was', () => {
  // Nothing is capped when hero covers the bet, so the arithmetic must be
  // untouched — this is what keeps the fix from rewriting the whole history.
  const d = heroCall(jamHand({ heroStack: 50000, jam: 8000 }))
  assert.equal(d.toCall, 7900, 'a call hero can afford is maxBet minus what he already put in')
})
