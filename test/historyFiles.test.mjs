// Which files stay when an account cannot hold them all.
//
// The whole upload used to be refused, so the players with the most hands got
// none of them in. What replaced it has to be a cut somebody can be told about:
// everything newer is in, everything older is out — not whatever happened to fit.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(ROOT, 'node_modules', '.cache', `history-files-test-${process.pid}.mjs`)
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'lib', 'historyFiles.ts')],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
})
const { accountsByHero, capReport, fitMostRecent, heroInText } = await import(out)
test.after(() => fs.rmSync(out, { force: true }))

const none = new Map()

// The invented files are from early October 2026, so they count as current play.
const NOW = Date.parse('2026-10-06T12:00:00Z')

test('newest first, and nothing older slips in behind a file that did not fit', () => {
  const offered = { 'p/20261001_A(1).txt': 10, 'p/20261003_C(3).txt': 50, 'p/20261002_B(2).txt': 60 }
  const fit = fitMostRecent(none, offered, 100, NOW)
  assert.deepEqual(fit.keep, ['p/20261003_C(3).txt'])
  assert.equal(fit.leftOut.length, 2, 'the 10-byte file from the 1st is older than the cut')
})

test('a tournament is kept with its summary or not at all', () => {
  const offered = { 'p/20261002_B(2).txt': 60, 'p/20261002_B(2)_summary.txt': 5, 'p/20261003_C(3).txt': 50, 'p/20261003_C(3)_summary.txt': 5 }
  const fit = fitMostRecent(none, offered, 118, NOW)
  assert.deepEqual(fit.keep.sort(), ['p/20261003_C(3).txt', 'p/20261003_C(3)_summary.txt'])
})

test('a file bigger than a whole account does not shut everything else out', () => {
  const fit = fitMostRecent(none, { 'p/20261003_C.txt': 500, 'p/20261002_B.txt': 60 }, 100, NOW)
  assert.deepEqual(fit.keep, ['p/20261002_B.txt'])
})

test('a file that grew costs only what it grew by, and what is held stays', () => {
  const held = new Map([['p/20261001_A.txt', 80]])
  assert.deepEqual(fitMostRecent(held, { 'p/20261001_A.txt': 95 }, 100, NOW), { keep: ['p/20261001_A.txt'], leftOut: [], usedBytes: 95 })
  const full = fitMostRecent(held, { 'p/20261001_A.txt': 120 }, 100, NOW)
  assert.deepEqual([full.keep, full.usedBytes], [[], 80])
})

test('offering the same files again gives nothing new to send', () => {
  const offered = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`p/2026100${n}_T.txt`, 20 + n]))
  const first = fitMostRecent(none, offered, 80, NOW)
  const held = new Map(first.keep.map(k => [k, offered[k]]))
  const rest = Object.fromEntries(first.leftOut.map(k => [k, offered[k]]))
  assert.deepEqual(fitMostRecent(held, rest, 80, NOW).keep, [])
})

test('the sentence does not call new hands old', () => {
  const held = new Map([['p/20261005_A.txt', 90]])
  const offered = { 'p/20261009_B.txt': 50, 'p/20261001_C.txt': 50 }
  const r = capReport(held, fitMostRecent(held, offered, 100, NOW), 100)
  assert.deepEqual([r.leftOut, r.leftOutRecent], [2, 1])
  assert.match(r.note, /full/)
  assert.equal(capReport(none, fitMostRecent(none, { 'p/20261001_C.txt': 5 }, 100, NOW), 100), null)
})

test('the player is read from either kind of file', () => {
  assert.equal(heroInText('Winamax Poker - x\r\nDealt to nova plays [As Ks]\r\n'), 'nova plays')
  assert.equal(heroInText('Winamax Poker - Tournament summary : T(1)\r\nPlayer : novaplays\r\n'), 'novaplays')
  assert.equal(heroInText('Winamax Poker - x'), null)
})

test("a player's folder is the one named after them, else the fullest", () => {
  const h = 'Dealt to novaplays [As Ks]'
  assert.deepEqual(accountsByHero({ 'copy/a.txt': h, 'copy/b.txt': h, 'novaplays/c.txt': h }), { novaplays: 'novaplays' })
  assert.deepEqual(accountsByHero({ 'copy/a.txt': h, 'copy/b.txt': h, 'other/c.txt': h }), { novaplays: 'copy' })
})

test('old hands fill half the space at most, so a new session always has room', () => {
  const old = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p/202601${10 + i}_O.txt`, 20]))
  const first = fitMostRecent(none, old, 200, NOW)
  assert.equal(first.usedBytes, 100)
  assert.equal(first.leftOut.length, 5)
  const held = new Map(first.keep.map(k => [k, 20]))
  const left = Object.fromEntries(first.leftOut.map(k => [k, 20]))
  const tonight = fitMostRecent(held, { ...left, 'p/20261006_T.txt': 60 }, 200, NOW)
  assert.deepEqual(tonight.keep, ['p/20261006_T.txt'])
  assert.match(capReport(held, tonight, 200).note, /room left for new ones/)
})

test('the number of files is capped too, empty ones included, and the note names the right limit', () => {
  const empties = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p/202501${String(i + 10)}_E.txt`, 0]))
  const fit = fitMostRecent(none, empties, 1000, NOW, 8)
  assert.equal(fit.keep.length, 4, 'old files fill half')
  assert.match(capReport(none, fit, 1000, 8).note, /holds 4 files of past hands/)
  // Tonight's session still goes in, and one already held can always grow.
  const held = new Map(fit.keep.map(k => [k, 0]))
  assert.deepEqual(fitMostRecent(held, { 'p/20261006_T.txt': 5, [fit.keep[0]]: 5 }, 1000, NOW, 8).leftOut, [])
  assert.equal(fitMostRecent(none, empties, 1000, NOW).leftOut.length, 0)
})
