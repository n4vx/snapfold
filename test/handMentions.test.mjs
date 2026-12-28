// "#96" in the coach's answer opens hand 96 of the tournament it is talking about,
// and never a hand 96 from somewhere else. A wrong link looks exactly like a right one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const eng = await engine()

const A = '20260807_SPACE KO(111)_real_holdem_no-limit.txt'
const B = '20260808_PLASMA - SPACE KO(222)_real_holdem_no-limit.txt'
const hand = (file, name, n, cards, day) => ({
  id: `wx:${file === A ? 1 : 2}00-${n}-17`, file, index: n - 1, tournamentName: name, gameType: 'tournament',
  timestamp: `2026-08-${day}T21:00:00`, heroCards: cards, seats: [], actions: [], board: [], bb: 100, sb: 50, ante: 0, winners: [], collected: [],
})
const hands = [
  hand(A, 'SPACE KO', 96, ['Ah', '9c'], '07'), hand(A, 'SPACE KO', 43, ['7h', '6c'], '07'),
  hand(A, 'SPACE KO', 285, ['Kh', 'Kc'], '07'), hand(A, 'SPACE KO', 1, ['2h', '3c'], '07'),
  hand(B, 'PLASMA - SPACE KO', 96, ['Qh', 'Qc'], '08'), hand(B, 'PLASMA - SPACE KO', 285, ['4h', '4c'], '08'),
]
const ix = eng.mentionIndex(hands, ['Hero'])
const safe = s => s.replace(/[^\w.-]/g, '_')
const ids = (scope, content, extra = {}, q = {}) =>
  (eng.linkHands(ix, scope, [{ role: 'user', content: 'q', ...q }, { role: 'assistant', content, ...extra }])[1]?.hands ?? []).map(h => h.id)
const a = n => `wx:100-${n}-17`
const b = n => `wx:200-${n}-17`

test('a tournament conversation links its own hands, bold or not', () => {
  const text = '1. **#96**, A9o from the CO.\n2. **#43**, 76o. Same as #96. **Your exit, #285, is fine.**'
  assert.deepEqual(ids(`tournament_${safe(A)}`, text), [a(96), a(43), a(285)])
  assert.deepEqual(ids(`tournament_${safe(A)}_2`, '#96'), [a(96)], 're-entry thread')
  const out = eng.linkHands(ix, `tournament_${safe(A)}`, [{ role: 'assistant', content: text }])[0].text
  assert.match(out, /\*\*\[#96\]\(hand:wx%3A100-96-17\)\*\*, A9o/)
})

test('a general chat uses the tournament it looked up, or the hand on screen', () => {
  assert.deepEqual(ids('chat_1', '#285', { actions: [{ name: 'tournament', input: { file: A } }] }), [a(285)])
  assert.deepEqual(ids('chat_1', '#285', {}, { viewing: b(96) }), [b(285)])
  assert.deepEqual(ids('session_2026-08-08_tournament', '#96'), [b(96)])
  assert.deepEqual(ids('chat_1', '#96'), [], 'nothing says which')
})

test('an earlier answer’s tournament carries on', () => {
  const r = eng.linkHands(ix, 'chat_1', [
    { role: 'assistant', content: 'ok', actions: [{ name: 'tournament', input: { file: A } }] },
    { role: 'user', content: 'and?' },
    { role: 'assistant', content: '#43' },
  ])
  assert.equal(r[2].hands[0].id, a(43))
})

test('two tournaments in play: cards or the rest of the answer decide, else no link', () => {
  const both = { actions: [{ name: 'tournament', input: { file: A } }, { name: 'tournament', input: { file: B } }] }
  assert.deepEqual(ids('chat_1', '#96', both), [])
  assert.deepEqual(ids('chat_1', '#96, QQ', both), [b(96)])
  assert.deepEqual(ids('chat_1', '#96 (A9o) and #285', both), [a(96), a(285)])
  assert.deepEqual(ids('chat_1', 'SPACE KO #96 and PLASMA - SPACE KO #96'), [a(96), b(96)])
})

test('cards that do not match, rankings, code and file names are not links', () => {
  const s = `tournament_${safe(A)}`
  assert.deepEqual(ids(s, '#96, QQ'), [])
  assert.deepEqual(ids(s, 'Your #1 leak is `#96` in x.txt#43, and #999'), [])
  assert.deepEqual(ids(s, '#96, 76% equity'), [a(96)])
})
