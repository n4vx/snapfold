// A sync with nothing new writes nothing.
//
// The sync used to rewrite the parsed history (1.2MB gzipped) and every raw
// export (1.3MB) on every run, changed or not — on a database whose free
// allowance has already run out once and taken the site down with it. These
// hold scripts/syncPayloads.mjs to writing only what moved, against a stand-in
// for the database that counts what it was asked.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'

import { contentHash, otherSiteFile, uploadHistoryFiles, writePayloadIfChanged } from '../scripts/syncPayloads.mjs'
import { sourceKeyOf } from '../server/analyze.mjs'

/** A database that answers selects from `rows` and records every statement. */
function fakeSql(rows = {}) {
  const calls = []
  return {
    calls,
    writes: () => calls.filter(c => /^\s*(insert|update|delete)/i.test(c.text)),
    async query(text, params) {
      calls.push({ text, params })
      if (/select meta->>'hash'/.test(text)) return rows.hash ? [{ hash: rows.hash }] : []
      if (/select file, source_key from history_files/.test(text)) return rows.keys ?? []
      return []
    },
  }
}

const HAND = `Winamax Poker - Tournament "T" buyIn: 1€ level: 1 - HandId: #1-1-1 - Holdem no limit (10/20) - 2026/10/07 20:00:00 UTC
Table: 'T(1)#1' 6-max (real money) Seat #1 is the button
Seat 1: a (1000)
Seat 2: hero (1000)
*** ANTE/BLINDS ***
a posts small blind 10
hero posts big blind 20
Dealt to hero [Ah Kd]
*** PRE-FLOP ***
a folds
*** SUMMARY ***
Total pot 30
`

test('an unchanged payload costs one tiny read and no write', async () => {
  const json = JSON.stringify({ hands: [1, 2, 3] })
  const hash = contentHash(json)
  const sql = fakeSql({ hash })
  const wrote = await writePayloadIfChanged(sql, { user: 'me', name: 'data.json.gz', gz: zlib.gzipSync(json), meta: { at: 'x' }, hash })
  assert.equal(wrote, false)
  assert.equal(sql.calls.length, 1, 'only the hash was asked for')
  assert.equal(sql.writes().length, 0)
})

test('a changed payload is written, carrying the hash the next sync compares', async () => {
  const json = JSON.stringify({ hands: [1, 2, 3, 4] })
  const hash = contentHash(json)
  for (const stored of ['an older hash', null]) {
    const sql = fakeSql({ hash: stored })
    assert.equal(await writePayloadIfChanged(sql, { user: 'me', name: 'data.json.gz', gz: zlib.gzipSync(json), meta: { at: 'x', hands: 4 }, hash }), true)
    const [write] = sql.writes()
    assert.ok(write, stored ? 'a different hash is a change' : 'no hash yet (an upload from before this) is a change')
    assert.deepEqual(JSON.parse(write.params[3]), { at: 'x', hands: 4, hash })
  }
})

test('the hash is of the content, so the same history hashes the same twice', () => {
  const a = JSON.stringify({ hands: [{ id: 'wx:1' }] })
  assert.equal(contentHash(a), contentHash(JSON.stringify({ hands: [{ id: 'wx:1' }] })))
  assert.notEqual(contentHash(a), contentHash(JSON.stringify({ hands: [{ id: 'wx:2' }] })))
})

test('history files: only the ones whose text moved are sent, and only the keys are read', async () => {
  const raw = { 'rioplays/a.txt': HAND, 'rioplays/b.txt': HAND + '\n', 'rioplays/a_summary.txt': 'Winamax Poker - Tournament summary : T\n' }
  const key = text => sourceKeyOf(Buffer.from(text, 'utf8'))
  // Everything already up, b.txt as it was before it grew.
  const sql = fakeSql({
    keys: [
      { file: 'rioplays/a.txt', source_key: key(HAND) },
      { file: 'rioplays/b.txt', source_key: key(HAND) },
      { file: 'rioplays/a_summary.txt', source_key: key(raw['rioplays/a_summary.txt']) },
    ],
  })
  const changed = await uploadHistoryFiles(sql, 'me', raw)
  assert.deepEqual(changed.map(f => f.file), ['rioplays/b.txt'])
  const writes = sql.writes()
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].params[1], ['rioplays/b.txt'], 'one row sent, not the history')
  assert.equal(writes[0].params[3][0], 1, 'with the hand count the plan splits by')
  assert.doesNotMatch(sql.calls[0].text, /content/, 'the comparison never reads the text')
})

test('history files: a sync with nothing new writes nothing', async () => {
  const raw = { 'rioplays/a.txt': HAND }
  const sql = fakeSql({ keys: [{ file: 'rioplays/a.txt', source_key: sourceKeyOf(Buffer.from(HAND, 'utf8')) }] })
  assert.deepEqual(await uploadHistoryFiles(sql, 'me', raw), [])
  assert.equal(sql.writes().length, 0)
})

test('the old sync knows when an account has hands from another site, which it would delete', async () => {
  const asked = []
  const sql = rows => ({ query: async (q, args) => (asked.push([q, args]), rows) })
  assert.equal(await otherSiteFile(sql([]), 'me'), null)
  assert.equal(await otherSiteFile(sql([{ file: 'coinpoker/CP20260102 cash.txt' }]), 'me'), 'coinpoker/CP20260102 cash.txt')
  assert.match(asked[0][0], /ggpoker\/%.*coinpoker\/%/)
  assert.deepEqual(asked[0][1], ['me'])
})
