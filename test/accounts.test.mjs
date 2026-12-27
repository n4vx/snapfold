// Renaming a Winamax account splits one player across two history folders and
// two names. Nothing crashes when that is handled badly — the app just quietly
// reports on half a career, which is the kind of wrong that survives for months.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { enumerateHistory, parseHistoryDirs } from '../server/parser.mjs'
import { cachePathFor } from '../server/analyze.mjs'
import { engine } from './helpers/engine.mjs'

/** A one-hand tournament file, as Winamax writes it. */
function handFile({ hero, tourney, at }) {
  return [
    `Winamax Poker - Tournament "${tourney}" buyIn: 0.80€ + 0.20€ level: 1 - HandId: #${tourney}-1-1 - Holdem no limit (25/100/200) - ${at} UTC`,
    `Table: '${tourney}(1)#0' 6-max (real money) Seat #1 is the button`,
    'Seat 1: alice (5000)',
    `Seat 2: ${hero} (5000)`,
    '*** ANTE/BLINDS ***',
    'alice posts ante 25',
    `${hero} posts ante 25`,
    'alice posts small blind 100',
    `${hero} posts big blind 200`,
    '*** PRE-FLOP ***',
    `Dealt to ${hero} [As Ks]`,
    'alice raises 400 to 600',
    `${hero} raises 1400 to 2000`,
    'alice folds',
    `${hero} collected 1400 from pot`,
    '',
  ].join('\n')
}

/** Two account folders, the way a rename leaves them. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-accounts-'))
  const dirs = {}
  for (const [account, files] of Object.entries({
    novaplays: [['20260731_CYGNUS(111)_real_holdem_no-limit.txt', { hero: 'novaplays', tourney: 'CYGNUS', at: '2026/07/31 21:00:00' }]],
    rioplays: [['20260803_PLASMA(222)_real_holdem_no-limit.txt', { hero: 'rioplays', tourney: 'PLASMA', at: '2026/08/03 19:00:00' }]],
  })) {
    const dir = path.join(root, account, 'history')
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, spec] of files) fs.writeFileSync(path.join(dir, name), handFile(spec))
    dirs[account] = dir
  }
  return { root, dirs, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('both account folders are read as one history', () => {
  const { dirs, cleanup } = fixture()
  try {
    const data = parseHistoryDirs([dirs.novaplays, dirs.rioplays])
    assert.equal(data.hands.length, 2, 'a rename must not hide the hands on either side of it')
    assert.deepEqual(
      data.hands.map(h => h.heroName),
      ['novaplays', 'rioplays'],
      'hands stay in time order, each carrying the name hero used that day'
    )
  } finally {
    cleanup()
  }
})

test('heroNames lists every alias, most recently used first', () => {
  const { dirs, cleanup } = fixture()
  try {
    // Reversed on purpose: the current name is decided by when hero last played
    // under it, never by which folder happened to be read first.
    const data = parseHistoryDirs([dirs.rioplays, dirs.novaplays])
    assert.deepEqual(data.heroNames, ['rioplays', 'novaplays'])
    assert.equal(data.heroName, 'rioplays', 'the name hero plays under now')
  } finally {
    cleanup()
  }
})

test('a filename in only one account keeps its bare name', () => {
  const { dirs, cleanup } = fixture()
  try {
    // Cached analysis is keyed off this. Qualifying names that do not need it
    // would throw away every cached report the day a second account appears.
    const keys = enumerateHistory([dirs.novaplays, dirs.rioplays]).map(e => e.key)
    assert.deepEqual(keys.sort(), [
      '20260731_CYGNUS(111)_real_holdem_no-limit.txt',
      '20260803_PLASMA(222)_real_holdem_no-limit.txt',
    ])
  } finally {
    cleanup()
  }
})

test('the same filename in two accounts still gets its own cache key', () => {
  const { dirs, cleanup } = fixture()
  try {
    // Both folders hold a file of the same name: Winamax names it after the
    // tournament, and two account folders can each contain one. The analysis
    // cache is keyed off this, so the two must not share a path.
    const name = '20260804_SPACE KO(333)_real_holdem_no-limit.txt'
    fs.writeFileSync(path.join(dirs.novaplays, name), handFile({ hero: 'novaplays', tourney: 'SPACE', at: '2026/08/04 19:00:00' }))
    fs.writeFileSync(path.join(dirs.rioplays, name), handFile({ hero: 'rioplays', tourney: 'SPACE', at: '2026/08/04 19:00:00' }))

    const keys = enumerateHistory([dirs.novaplays, dirs.rioplays])
      .filter(e => e.file === name)
      .map(e => e.key)
      .sort()
    assert.deepEqual(keys, [`novaplays/${name}`, `rioplays/${name}`])
  } finally {
    cleanup()
  }
})

test('one hand in two folders is one hand, not two', () => {
  const { dirs, cleanup } = fixture()
  try {
    // This used to come back as two hands, because the id carried the file name
    // and the two files sat under different account folders. They are the same
    // hand — same room, same hand number — so counting both inflated every stat
    // that read the pooled history, and did it silently.
    //
    // Two folders means one player who renamed his account, so an overlap is a
    // file copied across during the rename: the same hand, from the same seat.
    // Ids derived from the hand rather than from its location make the duplicate
    // visible, and parseHistoryDirs collapses it.
    const name = '20260804_SPACE KO(333)_real_holdem_no-limit.txt'
    fs.writeFileSync(path.join(dirs.novaplays, name), handFile({ hero: 'novaplays', tourney: 'SPACE', at: '2026/08/04 19:00:00' }))
    fs.writeFileSync(path.join(dirs.rioplays, name), handFile({ hero: 'rioplays', tourney: 'SPACE', at: '2026/08/04 19:00:00' }))

    const data = parseHistoryDirs([dirs.novaplays, dirs.rioplays])
    assert.equal(new Set(data.hands.map(h => h.id)).size, data.hands.length, 'hand ids stay unique')
    assert.equal(data.hands.length, 3, 'the two copies of SPACE collapse into one')
    assert.equal(data.duplicates, 1, 'and the collapse is counted, not swallowed')
    // Both aliases are still the same player, which the rename case depends on.
    assert.deepEqual([...data.heroNames].sort(), ['novaplays', 'rioplays'])
  } finally {
    cleanup()
  }
})

test('a qualified file gets its own analysis cache', () => {
  // The qualifier exists to separate two identical basenames, so taking the
  // basename to build the cache path would put them straight back together.
  const a = cachePathFor('/tmp/.analysis', 'novaplays/20260804_SPACE KO(333)_real_holdem_no-limit.txt')
  const b = cachePathFor('/tmp/.analysis', 'rioplays/20260804_SPACE KO(333)_real_holdem_no-limit.txt')
  assert.notEqual(a, b)
  assert.equal(path.dirname(a), '/tmp/.analysis', 'and never escapes the analysis directory')
  assert.equal(path.dirname(b), '/tmp/.analysis')
})

test('hero stats count hands played under either name', async () => {
  const { dirs, cleanup } = fixture()
  try {
    const { handStats } = await engine()
    const { hands, heroNames } = parseHistoryDirs([dirs.novaplays, dirs.rioplays])

    assert.equal(handStats(hands, heroNames).length, 2, 'both names are hero')
    assert.equal(handStats(hands, 'rioplays').length, 1, 'and scoping to one still works')
    // The regression this whole change is about: the new name alone would drop
    // every hand played before the rename, and the dashboard would not say so.
    assert.equal(handStats(hands, ['rioplays']).length, 1)
  } finally {
    cleanup()
  }
})

test('no hero known matches nothing rather than everybody', async () => {
  const { dirs, cleanup } = fixture()
  try {
    const { handStats, heroAliases } = await engine()
    const { hands } = parseHistoryDirs([dirs.novaplays, dirs.rioplays])
    assert.equal(heroAliases(null).size, 0)
    // An empty dashboard is visibly broken; one built from every player at the
    // table looks fine and is nonsense.
    assert.equal(handStats(hands, null).length, 0)
    assert.equal(handStats(hands, []).length, 0)
  } finally {
    cleanup()
  }
})
