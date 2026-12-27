// Which hand the coach is actually looking at.
//
// A per-hand conversation is stored as `hand_<file-safe id>`, and the coach is
// told which conversation it is on — so the id it passes back to the `hand` tool
// has had its spaces, brackets and `#` flattened to underscores. The first
// version looked up only the real id, missed, and the model fell through to a
// loose numeric match: it answered, confidently and in detail, about a different
// hand than the one on screen.
//
// Nothing failed. No error, no empty reply, no warning — just the wrong hand
// described as if it were the right one. That is the single worst failure this
// app can have, so the resolution is pinned here.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.COACH_DIR = process.env.COACH_DIR || '/tmp/snapfold-resolve-test'
const { resolveHand } = await import('../server/coach/data.mjs')

const hands = [
  { id: '20260807_SPACE KO(1167356755)_real_holdem_no-limit.txt#1' },
  { id: '20260807_SPACE KO(1167356755)_real_holdem_no-limit.txt#11' },
  { id: '20260802_SPACE KO(1155029576)_real_holdem_no-limit.txt#4' },
  { id: '20260731_CYGNUS_1149454713__real_holdem_no-limit.txt#14' },
]

test('the real id resolves exactly', () => {
  assert.equal(resolveHand(hands, hands[0].id).id, hands[0].id)
  assert.equal(resolveHand(hands, hands[2].id).id, hands[2].id)
})

test('the file-safe form of an id resolves to that same hand', () => {
  // This is the form the coach is handed by its own scope, and the form that
  // used to silently miss.
  const safe = '20260807_SPACE_KO_1167356755__real_holdem_no-limit.txt_1'
  assert.equal(resolveHand(hands, safe).id, '20260807_SPACE KO(1167356755)_real_holdem_no-limit.txt#1')
})

test('a file-safe id does not collide with a longer hand number', () => {
  // `…txt_1` must not resolve to `…txt#11`. An off-by-one hand is exactly as
  // wrong as an off-by-a-tournament one, and reads as plausible.
  const safe = '20260807_SPACE_KO_1167356755__real_holdem_no-limit.txt_1'
  assert.equal(resolveHand(hands, safe).id.endsWith('.txt#1'), true)
})

test('an id that matches nothing returns null rather than the nearest thing', () => {
  assert.equal(resolveHand(hands, 'not-a-hand'), null)
  assert.equal(resolveHand(hands, ''), null)
  assert.equal(resolveHand(hands, undefined), null)
  assert.equal(resolveHand([], 'anything'), null)
})

test('a bare tournament number is still a substring match, and that is deliberate', () => {
  // He types "1155029576" sometimes. It resolves to a hand in that tournament,
  // which is a reasonable guess — but only because nothing better matched, and
  // never in preference to an exact or file-safe hit.
  assert.equal(resolveHand(hands, '1155029576').id.includes('1155029576'), true)
  assert.equal(
    resolveHand(hands, '20260807_SPACE_KO_1167356755__real_holdem_no-limit.txt_1').id.includes('1167356755'),
    true,
    'a full file-safe id must beat any looser interpretation of it'
  )
})

// ---- Which run of a tournament a scope names ------------------------------

const { resolveEntry } = await import('../server/coach/data.mjs')

const runs = [
  { id: 'wx:1', file: '20260905_MILKY WAY - ROAD TO WINAMAX SERIES 50 €(1159291586)_real_holdem_no-limit.txt' },
  { id: 'wx:2', file: '20260816_OUTERSPACE(1175695075)_real_holdem_no-limit.txt' },
]
const MILKY = runs[0].file
const FLAT = '20260905_MILKY_WAY_-_ROAD_TO_WINAMAX_SERIES_50___1159291586__real_holdem_no-limit.txt'

test('a second buy-in resolves in both spellings of its entry id', () => {
  // The scope `tournament_<entry id>` has been through fileSafe, so the `#2`
  // is `_2` by the time the coach hands it back. The real spelling matched and
  // the flattened one did not: his second MILKY WAY run came back as "no
  // tournament matching", and the coach reviewed the night — the bust from his
  // FIRST buy-in included — as though it were that run.
  assert.deepEqual(resolveEntry(runs, `${MILKY}#2`), { file: MILKY, life: 2 })
  assert.deepEqual(resolveEntry(runs, `${FLAT}_2`), { file: MILKY, life: 2 })
})

test('a first entry is the bare file, in either spelling', () => {
  assert.deepEqual(resolveEntry(runs, MILKY), { file: MILKY, life: 1 })
  assert.deepEqual(resolveEntry(runs, FLAT), { file: MILKY, life: 1 })
})

test('an entry reference to a file that is not there resolves to nothing', () => {
  assert.equal(resolveEntry(runs, 'nope.txt_2'), null)
  assert.equal(resolveEntry(runs, ''), null)
})
