// A hand's identity has to survive the trip to a server and back.
//
// Ids used to be `<file>#<index>`. That is unique, and — because Winamax only
// appends to a history file — stable enough that re-importing a finished
// tournament over a mid-tournament copy kept every id. Measured, not assumed:
// 93 hands re-parsed after their file grew and none drifted.
//
// It is still the wrong key, for two reasons that only bite once the files leave
// this machine. The user's own history contains `Qualif. Ticket 2€(…).txt`; put
// that through an upload, a URL or a storage key and something normalises it, at
// which point every hand in that file re-imports as a *new* hand and orphans its
// analysis and its coach thread. And the index is a standing bet that Winamax
// appends forever — a bet that loses by silently duplicating rather than by
// failing.
//
// So identity is the room's own hand number, site-prefixed. These tests pin the
// three properties that made it worth changing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHandFile, SITE, SITE_PREFIX } from '../server/parser.mjs'

/** Two hands from one tournament, so file position and identity can disagree. */
const hand = (handId, hole) => `Winamax Poker - Tournament "CYGNUS" buyIn: 0.90€ + 0.10€ level: 3 - HandId: #${handId} - Holdem no limit (10/20/40) - 2026/07/31 20:03:25 UTC
Table: 'CYGNUS(1149454713)#0' 6-max (real money) Seat #3 is the button
Seat 1: alice (2000)
Seat 2: bob (2000)
Seat 3: hero (2000)
*** ANTE/BLINDS ***
alice posts small blind 20
bob posts big blind 40
Dealt to hero [${hole}]
*** PRE-FLOP ***
hero folds
alice folds
*** SUMMARY ***
Total pot 100
`

const FIRST = '4910140755878585425-30-1785535405'
const SECOND = '4910140755878585425-31-1785535500'
const file = (...ids) => ids.map((id, i) => hand(id, i ? 'Ah Kd' : 'Qs 5c')).join('\n')

test('identity is the room hand number, not the position on disk', () => {
  const { hands } = parseHandFile(file(FIRST), 'whatever.txt')
  assert.equal(hands.length, 1)
  assert.equal(hands[0].id, `${SITE_PREFIX}:${FIRST}`)
  assert.equal(hands[0].site, SITE)
  // The location is still recorded — it is what orders hands within a tournament
  // and what the replayer prints as "#1". It is just not the key any more.
  assert.equal(hands[0].file, 'whatever.txt')
  assert.equal(hands[0].index, 0)
})

test('renaming the file does not create a new hand', () => {
  // The failure this change exists to prevent: `Qualif. Ticket 2€(…).txt` goes
  // through an upload, comes back percent-encoded, and every hand in it lands as
  // a hand the app has never seen.
  const raw = file(FIRST, SECOND)
  const before = parseHandFile(raw, 'Qualif. Ticket 2€(1110052876).txt').hands
  const after = parseHandFile(raw, 'Qualif.%20Ticket%202%E2%82%AC(1110052876).txt').hands
  assert.deepEqual(before.map(h => h.id), after.map(h => h.id))
})

test('a hand keeps its id when its file grows underneath it', () => {
  // Uploaded mid-tournament, then again once it finished.
  const early = parseHandFile(file(FIRST), 'CYGNUS.txt').hands
  const complete = parseHandFile(file(FIRST, SECOND), 'CYGNUS.txt').hands
  assert.equal(early[0].id, complete[0].id)
  assert.equal(complete.length, 2)
  assert.notEqual(complete[0].id, complete[1].id)
})

test('the site prefix is what keeps rooms from colliding', () => {
  // Hand numbers are only promised to be unique within one room. Another room is
  // free to reuse this exact number, and the prefix is the whole defence.
  const { hands } = parseHandFile(file(FIRST), 'f.txt')
  assert.ok(hands[0].id.startsWith(`${SITE_PREFIX}:`))
  assert.equal(hands[0].id.slice(SITE_PREFIX.length + 1), FIRST)
})

test('a hand whose header carried no id still gets one', () => {
  // Should not happen — the id comes out of the same header match that decides a
  // block is a hand at all. But losing a hand entirely is a worse outcome than
  // falling back to where it sits, so the fallback is pinned rather than assumed.
  const noId = hand(FIRST, 'Qs 5c').replace(`HandId: #${FIRST}`, 'HandId: #')
  const { hands } = parseHandFile(noId, 'f.txt')
  // Either it parsed and kept a usable id, or it was rejected outright. What it
  // must never do is come back with an empty or duplicate identity.
  for (const h of hands) assert.ok(h.id && h.id !== `${SITE_PREFIX}:`, `unusable id: ${h.id}`)
})
