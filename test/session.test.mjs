// A session is a night, not a date.
//
// He starts around 21:00 and plays past midnight, so grouping by calendar date
// reports one sitting as two and halves both. These are his own boundary cases:
// 23:00 on the 7th through 03:00 on the 8th is one session, and so is a night
// that does not begin until 01:00 on the 8th.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { nightOf, sessionLabel, groupSessions, tournamentSession } = await engine()

/** Local wall-clock time, which is what a session boundary is about. */
const at = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString()

const hand = (ts, over = {}) => ({
  id: `h${ts}`, file: 'f.txt', index: 0,
  gameType: 'tournament', timestamp: ts,
  bb: 100, sb: 50, ante: 0, currency: 'chips',
  tableName: 't', tournamentName: 'T', maxSeats: 6, buttonSeat: 1,
  seats: [], heroName: 'hero', heroCards: null, board: [],
  actions: [], showdown: [], winners: [], totalPot: 0, rake: 0,
  ...over,
})

test('a night that crosses midnight is one session', () => {
  assert.equal(nightOf(at(2026, 8, 7, 23, 0)), '2026-08-07')
  assert.equal(nightOf(at(2026, 8, 8, 3, 0)), '2026-08-07', '03:00 still belongs to the night before')
})

test('starting at 01:00 belongs to the previous night', () => {
  // His words: "even if i start playing 1am 8aug" — that is the 7–8 session.
  assert.equal(nightOf(at(2026, 8, 8, 1, 0)), '2026-08-07')
})

test('the cutoff is a real boundary, not a rounding', () => {
  assert.equal(nightOf(at(2026, 8, 8, 6, 59)), '2026-08-07', 'just before the cutoff is last night')
  assert.equal(nightOf(at(2026, 8, 8, 7, 0)), '2026-08-08', 'at the cutoff a new night starts')
})

test('an evening that never crosses midnight is still its own night', () => {
  assert.equal(nightOf(at(2026, 8, 7, 21, 30)), '2026-08-07')
})

test('the label says whether it crossed midnight', () => {
  assert.equal(sessionLabel('2026-08-07', at(2026, 8, 8, 3, 0)), '7–8 Aug 2026')
  assert.equal(sessionLabel('2026-08-07', at(2026, 8, 7, 23, 0)), '7 Aug 2026')
  assert.equal(sessionLabel('2026-07-31', at(2026, 8, 1, 2, 0)), '31 Jul–1 Aug 2026')
})

test('a sitting that only starts after midnight is still named for its night', () => {
  // 00:15 to 01:38 with nothing before midnight: the night is the 1st, and
  // calling it "2 Aug" would collide with a genuine 2 Aug evening in the picker.
  const sessions = groupSessions([hand(at(2026, 8, 2, 0, 15)), hand(at(2026, 8, 2, 1, 38))])
  assert.equal(sessions[0].night, '2026-08-01')
  assert.equal(sessions[0].label, '1–2 Aug 2026')
})

test('cash and tournaments on the same night are separate sessions', () => {
  const sessions = groupSessions([
    hand(at(2026, 8, 7, 22, 0)),
    hand(at(2026, 8, 8, 1, 0)),
    hand(at(2026, 8, 7, 23, 0), { gameType: 'cashgame', id: 'c1' }),
  ])
  assert.equal(sessions.length, 2, 'one night, two games, two sessions')
  const t = sessions.find(s => s.kind === 'tournament')
  const c = sessions.find(s => s.kind === 'cash')
  assert.equal(t.hands.length, 2)
  assert.equal(c.hands.length, 1)
  assert.equal(t.night, c.night, 'same night, and they say so')
})

test('a hand with no usable timestamp is dropped, not bucketed', () => {
  // Better a session missing a hand than one containing hands from nowhere.
  const sessions = groupSessions([hand(at(2026, 8, 7, 22, 0)), hand('not-a-date', { id: 'x' })])
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].hands.length, 1)
})

test('one tournament reads as a session of its own', () => {
  // The coach used to be handed a tournament's hands and left to work out how it
  // went, which is a second implementation of what the night review already does
  // — and two implementations is how the screen and the coach come to disagree
  // about the same tournament. It gets a Session instead, so the aggregate, the
  // baseline, the verdict tally and what it cost are all the code that already
  // runs on the review page.
  const early = at(2026, 8, 16, 19, 0)
  const mid = at(2026, 8, 16, 19, 10)
  const late = at(2026, 8, 16, 19, 20)
  const hands = [
    hand(at(2026, 8, 16, 20, 30), { file: 'B.txt', tournamentName: 'PLASMA' }),
    hand(mid, { file: 'A.txt', tournamentName: 'OUTERSPACE' }),
    hand(early, { file: 'A.txt', tournamentName: 'OUTERSPACE' }),
    hand(late, { file: 'A.txt', tournamentName: 'OUTERSPACE' }),
  ]

  const t = tournamentSession(hands, 'A.txt')
  assert.equal(t.hands.length, 3, 'only that tournament, never the rest of the night')
  assert.equal(t.label, 'OUTERSPACE')
  assert.equal(t.kind, 'tournament')
  assert.deepEqual(t.files, ['A.txt'])
  // `start` is what makes the baseline mean "the 300 hands he came in on", so it
  // has to be this tournament's first hand and never the night's.
  assert.equal(t.start, early, 'earliest hand of this file, whatever order they arrived in')
  assert.equal(t.end, late)
  assert.deepEqual(t.hands.map(h => h.timestamp), [early, mid, late], 'in time order')
})

test('a tournament nobody played is null, not an empty session', () => {
  // An empty session still grades: it would report a flawless zero-hand
  // tournament rather than saying the file does not exist.
  assert.equal(tournamentSession([], 'A.txt'), null)
  assert.equal(tournamentSession([hand(at(2026, 8, 16, 19, 0), { file: 'A.txt' })], 'B.txt'), null)
})
