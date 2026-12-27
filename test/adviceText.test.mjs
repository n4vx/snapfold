// Numbers reach the user through prose, and prose has no type checker. A raw
// float in a sentence — "(1.0000000000000002 of them, at this size)" — reads as
// a broken tool, whatever the arithmetic behind it is doing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { explainFoldEquity } = await engine()

/** Anything with three or more decimals escaped its formatting. */
const RAW_FLOAT = /\d+\.\d{3,}/

const candidate = (over = {}) => ({
  bet: 100,
  label: 'a third of the pot',
  fraction: 0.3333333333333333,
  pAllFold: 0.6031,
  eqVsCallers: 0.3612,
  // The exact value the Poisson-binomial mixture produces for a lone opponent:
  // mathematically 1, and not representable as such.
  callers: 1.0000000000000002,
  ev: 12.3456789,
  allIn: false,
  ...over,
})

const estimate = (over = {}) => ({
  candidates: [candidate()],
  best: candidate(),
  evCheck: 4.987654321,
  edgeBB: -0.2234567,
  folders: [{ name: 'SLOW_RED_FOX', stack: 5000, callDial: 0.8, read: true }],
  allInCount: 0,
  eqVsAllIn: null,
  pot: 300,
  bbSize: 200,
  ...over,
})

test('no raw float reaches the page', () => {
  for (const line of explainFoldEquity(estimate())) {
    assert.ok(!RAW_FLOAT.test(line), `raw float in: ${line}`)
  }
})

test('one caller is not announced as a crowd', () => {
  // 1.0000000000000002 is one opponent. Saying "(1.0 of them)" is noise, and
  // saying "(1.0000000000000002 of them)" is worse.
  const [first] = explainFoldEquity(estimate())
  assert.ok(!/of them/.test(first), `single caller should go unmentioned: ${first}`)
})

test('a genuinely multiway call is still reported, and rounded', () => {
  const best = candidate({ callers: 1.6183 })
  const [first] = explainFoldEquity(
    estimate({
      best,
      candidates: [best],
      folders: [
        { name: 'alice', stack: 5000, callDial: 1, read: false },
        { name: 'bob', stack: 5000, callDial: 1, read: false },
      ],
    })
  )
  assert.match(first, /1\.6 of them/)
  assert.ok(!RAW_FLOAT.test(first))
})

/** How many times `name` appears in `line`. */
const times = (line, name) => line.split(name).length - 1

test('a read names the player once, not twice', () => {
  // "Adjusted for SLOW_RED_FOX — SLOW_RED_FOX folds more than the field" came from
  // naming them in the prefix and again in the clause.
  const lines = explainFoldEquity(
    estimate({ folders: [{ name: 'SLOW_RED_FOX', stack: 5000, callDial: 0.8, read: true }] })
  )
  const line = lines.find(l => /read/.test(l))
  assert.ok(line, 'the read should be explained')
  assert.equal(times(line, 'SLOW_RED_FOX'), 1, line)
  assert.match(line, /folds more than the field/)
})

test('no line ever says a name twice', () => {
  const folders = [
    { name: 'alice', stack: 5000, callDial: 1.4, read: true },
    { name: 'bob', stack: 3000, callDial: 0.6, read: true },
  ]
  for (const line of explainFoldEquity(estimate({ folders }))) {
    for (const f of folders) {
      assert.ok(times(line, f.name) <= 1, `"${f.name}" repeated in: ${line}`)
    }
  }
})

test('several reads are listed, each with its own direction', () => {
  const line = explainFoldEquity(
    estimate({
      folders: [
        { name: 'alice', stack: 5000, callDial: 1.4, read: true },
        { name: 'bob', stack: 3000, callDial: 0.6, read: true },
      ],
    })
  ).find(l => /reads:/.test(l))
  assert.match(line, /alice calls more than the field/)
  assert.match(line, /bob folds more than the field/)
})

test('a player measured as ordinary is not called a folder', () => {
  // The dial lands on 1 for someone who was measured and came out average.
  // Saying "folds more than the field" would be a claim the data does not make.
  const line = explainFoldEquity(
    estimate({ folders: [{ name: 'average_joe', stack: 5000, callDial: 1, read: true }] })
  ).find(l => /read/.test(l))
  assert.match(line, /plays about like the field/)
  assert.ok(!/folds more|calls more/.test(line), line)
})

test('every branch of the explanation stays clean', () => {
  // all-in opponents, multiple folders and a per-player read each add a line
  const lines = explainFoldEquity(
    estimate({
      allInCount: 1,
      eqVsAllIn: 0.42857142857,
      folders: [
        { name: 'alice', stack: 5000, callDial: 1.4, read: true },
        { name: 'bob', stack: 3000, callDial: 0.7, read: true },
      ],
    })
  )
  assert.ok(lines.length >= 3, 'the extra branches should have produced lines')
  for (const line of lines) assert.ok(!RAW_FLOAT.test(line), `raw float in: ${line}`)
})
