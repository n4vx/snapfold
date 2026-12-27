// What the coach costs hangs on the order its prompt is sent in.
//
// Every provider charges far less for text that is identical, from the first
// byte, to something it read minutes ago. Nothing fails when that breaks — the
// answers are the same and the bill is several times larger — so it is held
// here: from one message to the next, everything before his newest question
// must be byte for byte what was sent last time, even on another hand.
import test from 'node:test'
import assert from 'node:assert/strict'
import { historyStart, promptFor } from '../server/coach/agent.mjs'

const thread = n => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message ${i}` }))
const sent = (history, now) => promptFor({ fixed: 'who', thread: 'him', now }, history)
const text = m => m.map(({ role, content }) => ({ role, content }))

test('the next message, on another hand, repeats everything sent before the last question', () => {
  const first = sent(thread(5), 'hand A')
  const next = sent(thread(7), 'hand B')
  assert.deepEqual(next.system, first.system)
  assert.deepEqual(text(next.messages).slice(0, 4), text(first.messages).slice(0, 4))
})

test('what is on screen goes with his question, marked as not his words', () => {
  const { system, messages } = sent(thread(3), 'hand A')
  assert.doesNotMatch(JSON.stringify(system), /hand A/)
  assert.match(messages.at(-1).content, /not typed by him[\s\S]*hand A[\s\S]*\[His message\]\n\nmessage 2$/)
  assert.equal(sent(thread(3), '').messages.at(-1).content, 'message 2', 'nothing on screen: only what he typed')
})

test('the stored thread is not touched', () => {
  const history = thread(3)
  sent(history, 'hand A')
  assert.deepEqual(history, thread(3))
})

test('three marks at most, so the call can set the fourth', () => {
  const { system, messages } = sent(thread(9), 'hand A')
  const marked = [...system, ...messages].filter(m => m.providerOptions?.anthropic?.cacheControl)
  assert.equal(marked.length, 3)
  assert.equal(messages.at(-2).providerOptions.anthropic.cacheControl.type, 'ephemeral')
})

test('a long thread drops its oldest messages in jumps, never under forty kept', () => {
  assert.equal(historyStart(12), 0)
  let moves = 0
  for (let n = 41; n <= 201; n++) {
    assert.ok(n - historyStart(n) >= 40 && n - historyStart(n) < 60, `${n}`)
    if (historyStart(n) !== historyStart(n - 1)) moves++
  }
  assert.equal(moves, 8)
})

test('one hand gets medium thinking, a tournament or a night gets high', async () => {
  const { effortFor } = await import('../server/coach/agent.mjs')
  assert.equal(effortFor('hand_wx_1', 'wx:1'), 'medium')
  assert.equal(effortFor('tournament_x', null), 'high')
  assert.equal(effortFor('session_2026-12-27', null), 'high')
  assert.equal(effortFor('tournament_x', 'wx:1'), 'medium')
  assert.equal(effortFor('global', null), 'medium')
})
