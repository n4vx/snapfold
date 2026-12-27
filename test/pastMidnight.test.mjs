// A tournament that runs past midnight is two files.
//
// Winamax names a history file after the day it was opened and opens a new one
// at 00:00, so his 2 October SPACE KO arrived as an evening file and a
// 3 October file, with the summary only beside the second. The night report
// showed two SPACE KOs — one with the finish and the 1€ buy-in, one with 48
// hands, no finish and 0€ — and counted four tournaments where he played three.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseHistoryDirs } from '../server/parser.mjs'
import { engine } from './helpers/engine.mjs'

const { groupSessions, sessionStats } = await engine()

function hand(n, at) {
  return [
    `Winamax Poker - Tournament "SPACE KO" buyIn: 0.90€ + 0.10€ level: 1 - HandId: #77-${n}-1 - Holdem no limit (25/100/200) - ${at} UTC`,
    `Table: 'SPACE KO(1126926187)#030' 6-max (real money) Seat #1 is the button`,
    'Seat 1: alice (20000)',
    'Seat 2: rioplays (20000)',
    '*** ANTE/BLINDS ***',
    'alice posts ante 25',
    'rioplays posts ante 25',
    'alice posts small blind 100',
    'rioplays posts big blind 200',
    '*** PRE-FLOP ***',
    'Dealt to rioplays [7c 2d]',
    'alice raises 400 to 600',
    'rioplays folds',
    'alice collected 450 from pot',
    '',
  ].join('\n')
}

const SUMMARY = `Winamax Poker - Tournament summary : SPACE KO(1126926187)
Player : rioplays
Buy-In : 0.40€ + 0.50€ + 0.10€
Registered players : 546
Mode : tt
Type : knockout
Speed : normal
Prizepool : 491.40€
Tournament started 2026/10/02 22:45:00 UTC
You played 3h 6min
You finished in 35th place
You won 3.18€ + Bounty 1.50€
`

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-midnight-'))
  const dir = path.join(root, 'rioplays', 'history')
  fs.mkdirSync(dir, { recursive: true })
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text)
  write('20261002_SPACE KO(1126926187)_real_holdem_no-limit.txt',
    [hand(1, '2026/10/02 23:07:15'), hand(2, '2026/10/02 23:50:00')].join('\n'))
  write('20261003_SPACE KO(1126926187)_real_holdem_no-limit.txt',
    [hand(3, '2026/10/02 23:59:00'), hand(4, '2026/10/03 00:10:00')].join('\n'))
  write('20261003_SPACE KO(1126926187)_real_holdem_no-limit_summary.txt', SUMMARY)
  return { dir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('both days of one tournament are one file, numbered straight through', () => {
  const { dir, cleanup } = fixture()
  try {
    const data = parseHistoryDirs([dir])
    assert.equal(data.hands.length, 4)
    assert.deepEqual(new Set(data.hands.map(h => h.file)).size, 1)
    assert.equal(data.hands[0].file, '20261002_SPACE KO(1126926187)_real_holdem_no-limit.txt',
      'the first day keeps its name: that is where the tournament began')
    assert.deepEqual(data.hands.map(h => h.index), [0, 1, 2, 3])
  } finally {
    cleanup()
  }
})

test('the summary written beside the second day follows the hands', () => {
  const { dir, cleanup } = fixture()
  try {
    const data = parseHistoryDirs([dir])
    assert.equal(data.tournaments.length, 1)
    assert.equal(data.tournaments[0].file, '20261002_SPACE KO(1126926187)_real_holdem_no-limit_summary.txt')
    assert.equal(data.tournaments[0].finishPlace, 35)
  } finally {
    cleanup()
  }
})

test('the night shows one tournament, with its buy-in and finish', () => {
  const { dir, cleanup } = fixture()
  try {
    const data = parseHistoryDirs([dir])
    const [night] = groupSessions(data.hands)
    const s = sessionStats(night, data.hands, data.tournaments, {}, data.heroNames)
    assert.equal(s.tournaments.length, 1, 'one tournament, not an evening and a morning')
    assert.equal(s.tournaments[0].hands, 4)
    assert.equal(s.tournaments[0].buyIn, 1)
    assert.equal(s.tournaments[0].finishPlace, 35)
  } finally {
    cleanup()
  }
})

test('a cash table played on two days is not joined', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-midnight-'))
  const dir = path.join(root, 'rioplays', 'history')
  fs.mkdirSync(dir, { recursive: true })
  try {
    // No tournament id in the name, so nothing says these are one event.
    fs.writeFileSync(path.join(dir, '20261002_Floride_real_holdem_no-limit.txt'), hand(1, '2026/10/02 20:00:00'))
    fs.writeFileSync(path.join(dir, '20261003_Floride_real_holdem_no-limit.txt'), hand(2, '2026/10/03 20:00:00'))
    const data = parseHistoryDirs([dir])
    assert.equal(new Set(data.hands.map(h => h.file)).size, 2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
