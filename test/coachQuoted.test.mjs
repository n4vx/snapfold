// Finding where he is quoting the coach.
//
// The bug this exists for: asked "you said i shoud either raise or fold so i
// raised", the coach answered "I don't think I told you that". It had told him
// exactly that, three days earlier, in a conversation it could have searched.
//
// The naive version of the fix was worse than the bug. Feeding his sentence to
// the ordinary bag-of-words search returned three unrelated conversations, which
// injected under "here is what you actually said" is fabricated evidence the
// model has no reason to doubt. A quote is a PHRASE, and it has to be searched
// as one — which is what these tests pin down.
//
// COACH_DIR is set before the imports so nothing here touches his real notebook:
// a test that reads .coach/ passes on exactly one machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-coach-'))
process.env.COACH_DIR = DIR
fs.mkdirSync(path.join(DIR, 'threads'), { recursive: true })

// The real sentence, from the real conversation on 2026-08-10. Hyphenated, which
// is the whole point: he remembers it as "raise or fold" and FTS5 splits both
// spellings into the same three tokens.
const ANSWER =
  'Same three as the set from 08-08. **3. Tighten up at showdown.** The instruction was one postflop ' +
  'call max: if he fires again and you only beat a bluff, fold; if you are strong enough to call twice, ' +
  'raise once instead. You are doing neither. Tonight: on the turn, decide raise-or-fold, no more ' +
  'flat-calling to the river.'

fs.writeFileSync(
  path.join(DIR, 'threads', 'chat_20260810T222807.jsonl'),
  [
    JSON.stringify({ at: '2026-08-10T22:28:24.498Z', role: 'user', content: 'what are 3 things i can focus on tonight' }),
    JSON.stringify({ at: '2026-08-10T22:28:42.100Z', role: 'assistant', content: ANSWER }),
  ].join('\n') + '\n'
)

const search = await import('../server/coach/search.mjs')
search.reindex()

test('his words find the sentence the coach actually wrote, across the hyphen', async () => {
  const hits = search.findQuoted('you said i shoud either raise or fold so i raised')
  assert.equal(hits.length, 1, 'exactly the one conversation that said it')
  assert.equal(hits[0].phrase, 'raise or fold')
  assert.equal(hits[0].kind, 'thread')
  assert.equal(hits[0].date, '2026-08-10')
})

test('a longer window is preferred, because a long phrase matches by accident less often', async () => {
  const hits = search.findQuoted('you said no more flat calling to the river')
  assert.equal(hits.length, 1)
  // Five words, not the two-word windows inside it — longest first.
  assert.equal(hits[0].phrase, 'no more flat calling to the river')
})

test('nothing found stays nothing found', async () => {
  // The failure mode that made the first version of this worse than the bug: a
  // snippet injected as "what you actually said" is evidence, and evidence that
  // is wrong cannot be argued with.
  assert.deepEqual(search.findQuoted('what is my biggest leak tonight'), [])
  assert.deepEqual(search.findQuoted('you said i should punt every pot to the moon'), [])
})

test('a window of filler words quotes nothing', async () => {
  // "you said i" matches half the notebook and means nothing. Two real words or
  // the window is not a quote.
  assert.deepEqual(search.findQuoted('you said i did'), [])
  assert.deepEqual(search.findQuoted('so you told me that it was'), [])
})

test('the snippet is the part the phrase is in', async () => {
  const [hit] = search.findQuoted('you said either raise or fold')
  const snip = search.around(hit.body, hit.phrase, 120)
  // The sentence he is quoting, not an earlier innocent "raise" — which is what
  // centring on the phrase's first word alone gave.
  assert.ok(snip.includes('raise-or-fold'), snip)
  assert.ok(snip.length < hit.body.length, 'a window, not the whole exchange')
})

test.after(() => fs.rmSync(DIR, { recursive: true, force: true }))
