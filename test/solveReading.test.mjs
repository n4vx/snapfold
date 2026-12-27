// Reading a finished solve, and the coach's two solver tools.
//
// The card in the replayer, the card in a coach reply and the coach's own
// read_solve all go through src/lib/solveReading.ts, so they cannot quote
// different numbers. What would go wrong silently without these:
//   - a mixed action (the solver plays it 30% of the time) shown as a leak;
//   - a range square painted by an unweighted average, so a combo the range
//     barely holds colours the square as much as one it always holds;
//   - the coach offering a solve for a spot the solver cannot take, or
//     inventing solver figures when none were saved.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine } from './helpers/engine.mjs'
import { parseHandFile } from '../server/parser.mjs'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-solve-'))
process.env.COACH_DIR = TMP
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

const eng = await engine()
const { readSolveFor, describeSolve, solveGrid, comboGridLabel, precisionPct, summarizeSolve, buildSolveSpot, buildReplay, MIXED_FREQ } = eng

const data = await import('../server/coach/data.mjs')
data.setEngine(eng)
const { TOOLS, WRITE_TOOLS, SOLVE_POLL, toolEvents } = await import('../server/coach/tools.mjs')
SOLVE_POLL.everyMs = 1
const run = (name, input) => TOOLS[name].execute(input, { toolCallId: 't', messages: [] })

const HERO = 'AhKd'
const ACTS = [
  { kind: 'check', label: 'Check' },
  { kind: 'bet', to: 2.4, label: 'Bet 2.4' },
  { kind: 'bet', to: 5.5, label: 'Bet 5.5' },
]
function spot({ heroAction = { kind: 'check', label: 'Check' }, chipEvOnly = true } = {}) {
  return {
    input: {
      oopRange: 'AKo,KK', ipRange: 'QQ', flop: ['Kh', 'Td', '4c'], startingPot: 5,
      effectiveStack: 40,
      sizes: {
        oop: { flop: { bet: '33%, 75%', raise: '3x' }, turn: { bet: '50%', raise: '' }, river: { bet: '50%', raise: '' } },
        ip: { flop: { bet: '33%', raise: '' }, turn: { bet: '50%', raise: '' }, river: { bet: '50%', raise: '' } },
      },
      line: [],
    },
    hero: 'oop',
    heroCombo: HERO,
    heroAction,
    provenance: { oop: 'BB defend vs BTN (chart, 30bb)', ip: 'BTN open (chart, 30bb)' },
    chipEvOnly,
    key: 'k',
  }
}
function result(heroFreq, heroEv) {
  return {
    node: {
      player: 'oop',
      actions: ACTS,
      strategy: { [HERO]: heroFreq, AsKd: [1, 0, 0], KsKh: [0, 0, 1], KcKd: [0, 0, 1] },
      ev: { [HERO]: heroEv, AsKd: [1, 0, 0], KsKh: [3, 3, 4], KcKd: [3, 3, 4] },
      weights: { [HERO]: 1, AsKd: 0.25, KsKh: 1, KcKd: 0 },
      overall: [0.4, 0.2, 0.4],
    },
    approximations: ['Villain bet 40% → 33% in the tree'],
    exploitability: 0.025,
    iterations: 300,
    ms: 4000,
    memoryMB: 120,
  }
}

test('a clear mistake: what he gave up is summarizeSolve\'s figure, against the best action', () => {
  const sp = spot()
  const res = result([0.02, 0.9, 0.08], [1, 2.5, 2])
  const r = readSolveFor(sp, res)
  assert.equal(r.heroIndex, 0)
  assert.equal(r.bestAction, 'Bet 2.4')
  assert.equal(r.mixed, false)
  assert.equal(r.givenUpBb, 1.5)
  assert.equal(r.givenUpBb, summarizeSolve({ handId: 'x', step: 0, spot: sp, result: res }, '').evLossBb, 'the card and the library row are one number')
  assert.equal(r.precisionPct, 0.5) // 0.025bb of a 5bb pot
})

test('an action the solver mixes is "both fine": nothing given up, whatever the EV residue says', () => {
  const r = readSolveFor(spot(), result([MIXED_FREQ, 0.6, 0.3], [1.9, 2, 1.8]))
  assert.equal(r.mixed, true)
  assert.equal(r.givenUpBb, 0)
  assert.equal(summarizeSolve({ handId: 'x', step: 0, spot: spot(), result: result([MIXED_FREQ, 0.6, 0.3], [1.9, 2, 1.8]) }, '').evLossBb, 0)
  // Just under the line, the gap counts.
  assert.equal(readSolveFor(spot(), result([0.09, 0.6, 0.31], [1.9, 2, 1.8])).givenUpBb, 0.1)
  assert.match(describeSolve(spot(), result([0.3, 0.6, 0.1], [1.9, 2, 1.8])), /mixed, both fine/)
})

test('his combo missing from the result is said, not read as a zero', () => {
  const res = result([1, 0, 0], [0, 0, 0])
  delete res.node.strategy[HERO]
  delete res.node.ev[HERO]
  const r = readSolveFor(spot(), res)
  assert.equal(r.hero, null)
  assert.equal(r.givenUpBb, null)
  assert.match(describeSolve(spot(), res), /never reaches this point in the solve/)
  assert.match(describeSolve(spot(), res), /solve his earliest decision/)
})

test('the grid weights each square by how much of it the range holds', () => {
  const g = solveGrid(result([0, 1, 0], [0, 0, 0]))
  const cell = g.flat().find(c => c.label === 'AKo')
  // AhKd (weight 1, bets) and AsKd (weight 0.25, checks): 80% bet, not 50%.
  assert.equal(cell.weight, 1.25)
  assert.deepEqual(cell.mix.map(x => Math.round(x * 100)), [20, 80, 0])
  // The hover card's EV: weighted the same way (AsKd's 1bb check counts a fifth).
  assert.deepEqual(cell.evMix.map(x => Math.round(x * 100) / 100), [0.2, 0, 0])
  assert.equal(cell.inRange, 2)
  assert.equal(g.flat().find(c => c.label === '72o').evMix, null, 'nothing held, nothing quoted')
  const kk = g.flat().find(c => c.label === 'KK')
  assert.equal(kk.weight, 1, 'a zero-weight combo adds nothing')
  assert.equal(g.length, 13)
  assert.equal(g[0][0].label, 'AA')
  assert.equal(comboGridLabel('Td9d'), 'T9s')
  assert.ok(Number.isNaN(precisionPct(0.1, 0)))
})

test('the coach\'s reading carries the assumptions and the chip-EV warning', () => {
  const text = describeSolve(spot(), result([0.02, 0.9, 0.08], [1, 2.5, 2]))
  assert.match(text, /He gave up 1\.50bb/)
  assert.match(text, /BB defend vs BTN/)
  assert.match(text, /Pot at the flop 5bb, effective stack 40bb/)
  assert.match(text, /Villain bet 40%/)
  assert.match(text, /CHIP EV ONLY/)
  assert.doesNotMatch(describeSolve(spot({ chipEvOnly: false }), result([1, 0, 0], [1, 0, 0])), /CHIP EV/)
})

// ── the coach's tools ─────────────────────────────────────────────────────────

const HAND = parseHandFile(
  `Winamax Poker - Tournament "SPACE KO" buyIn: 0.40€ + 0.10€ level: 3 - HandId: #99-1-1 - Holdem no limit (10/50/100) - 2026/11/10 21:00:00 UTC
Table: 'SPACE KO(1)#1' 6-max (real money) Seat #4 is the button
Seat 1: utg (3000)
Seat 2: hj (3000)
Seat 3: co (3000)
Seat 4: hero (3000)
Seat 5: sbguy (3000)
Seat 6: bbguy (3000)
*** ANTE/BLINDS ***
utg posts ante 10
hj posts ante 10
co posts ante 10
hero posts ante 10
sbguy posts ante 10
bbguy posts ante 10
sbguy posts small blind 50
bbguy posts big blind 100
Dealt to hero [Ah Qd]
*** PRE-FLOP ***
utg folds
hj folds
co folds
hero raises 100 to 200
sbguy folds
bbguy calls 100
*** FLOP *** [Kd 7s 2c]
bbguy checks
hero bets 170
bbguy folds
hero collected 680 from pot
*** SUMMARY ***
Total pot 1000 | No rake
`,
  'f.txt'
).hands[0]
const snaps = buildReplay(HAND)
const FLOP = snaps.findIndex(s => s.isHeroDecision && s.street === 'flop')
const PRE = snaps.findIndex(s => s.isHeroDecision && s.street === 'preflop')

const saved = new Map()
/** The solver service as the hosted coach sees it (online/lib/solveRun.ts behind start/poll). */
const svc = { starts: [], polls: 0, script: [], startAnswer: null }
const source = (withStore = true, withRunner = true) => ({
  getData: () => ({ hands: [HAND], tournaments: [], heroNames: ['hero'] }),
  getReports: () => ({}),
  ...(withStore
    ? {
        solves: {
          read: async key => saved.get(key) ?? null,
          list: async handId => [...saved.values()].filter(s => s.summary.handId === handId).map(s => s.summary),
          ...(withRunner
            ? {
                start: async body => {
                  svc.starts.push(body)
                  return svc.startAnswer ?? { ok: true, callId: 'call-1' }
                },
                poll: async () => {
                  svc.polls++
                  const next = svc.script.length > 1 ? svc.script.shift() : svc.script[0]
                  // pollSolve saves when it finds the call done; so does this fake.
                  if (next.state === 'done') {
                    const summary = summarizeSolve({ handId: HAND.id, step: FLOP, spot: svc.starts.at(-1).spot, result: next.result }, '2026-12-20T00:00:00Z')
                    saved.set(summary.key, { summary, spot: svc.starts.at(-1).spot, result: next.result })
                    return { ...next, summary }
                  }
                  return next
                },
              }
            : {}),
        },
      }
    : {}),
})
const reset = () => {
  saved.clear()
  svc.starts = []
  svc.polls = 0
  svc.script = []
  svc.startAnswer = null
  SOLVE_POLL.capMs = 90_000
  SOLVE_POLL.turnMs = 180_000
}
/** A result for the real spot, hero's combo included. */
function resultFor(sp) {
  const res = result([0.02, 0.9, 0.08], [1, 2.5, 2])
  res.node.strategy[sp.heroCombo] = [0.02, 0.9, 0.08]
  res.node.ev[sp.heroCombo] = [1, 2.5, 2]
  res.node.weights[sp.heroCombo] = 1
  return res
}

test('solve_spot runs on his yes: starts once, polls to the end, saves once, returns the real reading', async () => {
  data.setDataSource(source())
  reset()
  const sp = buildSolveSpot(HAND, FLOP)
  const res = resultFor(sp)
  svc.script = [
    { state: 'running', progress: null },
    { state: 'running', progress: { exploitability: 0.1, target: 0.05 } },
    { state: 'done', result: res },
  ]
  const events = []
  const out = await toolEvents.run(e => events.push(e), () => run('solve_spot', { hand: HAND.id, step: FLOP }))
  assert.equal(svc.starts.length, 1)
  assert.deepEqual(svc.starts[0], { handId: HAND.id, step: FLOP, game: 'mtt', spot: sp }, 'the same spot the replayer builds, filed under its game')
  assert.equal(svc.polls, 3, 'stops polling once it is done')
  assert.equal(saved.size, 1)
  assert.match(out.message, /solved just now/)
  assert.match(out.message, /Best action for this hand: Bet 2\.4/)
  assert.match(out.message, /CHIP EV ONLY/)
  assert.equal(out.solved.handId, HAND.id)
  assert.equal(out.solved.callId, undefined)
  assert.deepEqual(events.map(e => [e.type, e.street, e.pct]), [
    ['solve-progress', 'flop', 0],
    ['solve-progress', 'flop', 0],
    ['solve-progress', 'flop', 50],
    ['solve-progress', 'flop', 100],
  ])
  // What the model reads is the reading, not the spot it travelled with.
  const forModel = await TOOLS.solve_spot.toModelOutput({ toolCallId: 't', input: {}, output: out })
  assert.equal(forModel.value, out.message)
  assert.ok(WRITE_TOOLS.has('solve_spot'), 'a solve is paid compute and a library write: not in read-only evals')
})

test('solve_spot on a spot already solved reads the library and does not run again', async () => {
  data.setDataSource(source())
  reset()
  const sp = buildSolveSpot(HAND, FLOP)
  const res = resultFor(sp)
  saved.set(sp.key, { summary: summarizeSolve({ handId: HAND.id, step: FLOP, spot: sp, result: res }, '2026-12-01T00:00:00Z'), spot: sp, result: res })
  const out = await run('solve_spot', { hand: HAND.id, step: FLOP })
  assert.equal(svc.starts.length, 0)
  assert.match(out.message, /already solved \(2026-12-01\)/)
})

test('solve_spot refuses a spot the solver cannot take, and says why', async () => {
  data.setDataSource(source())
  reset()
  assert.match(await run('solve_spot', { hand: HAND.id, step: PRE }), /cannot be solved: The solver works from the flop on/)
  assert.match(await run('solve_spot', { hand: 'no-such-hand', step: 3 }), /No hand matching/)
  assert.equal(svc.starts.length, 0)
})

test('solve_spot out of time hands back the call, for the card under the reply to finish', async () => {
  data.setDataSource(source())
  reset()
  SOLVE_POLL.capMs = 20
  svc.script = [{ state: 'running', progress: null }]
  const out = await run('solve_spot', { hand: HAND.id, step: FLOP })
  assert.equal(out.solved.callId, 'call-1')
  assert.match(out.message, /still running/)
  assert.equal(saved.size, 0)
})

test('solve_spot when he stops the reply: stops waiting, keeps the solve, hands back the call', async () => {
  data.setDataSource(source())
  reset()
  svc.script = [{ state: 'running', progress: null }]
  const ac = new AbortController()
  ac.abort()
  const out = await TOOLS.solve_spot.execute({ hand: HAND.id, step: FLOP }, { toolCallId: 't', messages: [], abortSignal: ac.signal })
  assert.equal(out.solved.callId, 'call-1')
  assert.match(out.message, /keeps running/)
  assert.ok(svc.polls <= 1)
})

test('solve_spot shares one wait across the turn: a late second solve hands back its call at once', async () => {
  data.setDataSource(source())
  reset()
  svc.script = [{ state: 'running', progress: null }]
  const turn = Object.assign(() => {}, { startedAt: Date.now() - SOLVE_POLL.turnMs })
  const out = await toolEvents.run(turn, () => run('solve_spot', { hand: HAND.id, step: FLOP }))
  assert.equal(out.solved.callId, 'call-1')
  assert.match(out.message, /still running/)
  assert.equal(svc.polls, 0)
})

test('solve_spot finished but not saved keeps the call, so the card saves it rather than pay again', async () => {
  data.setDataSource(source())
  reset()
  const sp = buildSolveSpot(HAND, FLOP)
  const res = resultFor(sp)
  svc.script = [{ state: 'done', result: res, saveError: 'database is asleep' }]
  const s0 = source()
  // poll answers done without saving, as pollSolve does when the save fails
  s0.solves.poll = async () => { svc.polls++; return { state: 'done', result: res, saveError: 'database is asleep' } }
  data.setDataSource(s0)
  const out = await run('solve_spot', { hand: HAND.id, step: FLOP })
  assert.equal(out.solved.callId, 'call-1')
  assert.match(out.message, /could not be saved/)
})

test('a thread\'s opening turn cannot run a solve: there is no yes to answer', async () => {
  const { toolsForTurn } = await import('../server/coach/agent.mjs')
  assert.equal(toolsForTurn({ openingOnly: true }).solve_spot, undefined)
  assert.ok(toolsForTurn({}).solve_spot)
})

test('solve_spot past his limit says so, and nothing runs', async () => {
  data.setDataSource(source())
  reset()
  svc.startAnswer = { ok: false, status: 429, error: '2 solves are already running. Wait for one to finish.' }
  const out = await run('solve_spot', { hand: HAND.id, step: FLOP })
  assert.match(out, /not started: 2 solves are already running/)
  assert.equal(svc.polls, 0)
})

test('solve_spot with no solver on this host says so plainly', async () => {
  reset()
  data.setDataSource(source(false))
  assert.match(await run('solve_spot', { hand: HAND.id, step: FLOP }), /no solver on this host/)
  data.setDataSource(source(true, false))
  assert.match(await run('solve_spot', { hand: HAND.id, step: FLOP }), /no solver on this host/)
})

test('read_solve: none saved is said plainly; a saved one is read, never invented', async () => {
  data.setDataSource(source())
  saved.clear()
  assert.match(await run('read_solve', { hand: HAND.id, step: FLOP }), /No solve saved/)

  const sp = buildSolveSpot(HAND, FLOP)
  const res = result([0.02, 0.9, 0.08], [1, 2.5, 2])
  res.node.strategy[sp.heroCombo] = [0.02, 0.9, 0.08]
  res.node.ev[sp.heroCombo] = [1, 2.5, 2]
  res.node.weights[sp.heroCombo] = 1
  const summary = summarizeSolve({ handId: HAND.id, step: FLOP, spot: sp, result: res }, '2026-12-01T00:00:00Z')
  saved.set(sp.key, { summary, spot: sp, result: res })
  const text = await run('read_solve', { hand: HAND.id, step: FLOP })
  assert.match(text, /solved 2026-12-01/)
  assert.match(text, /Best action for this hand: Bet 2\.4/)
  assert.match(text, /CHIP EV ONLY/)

  // Same decision, older inputs: still his solve, read and flagged.
  saved.clear()
  saved.set('older-key', { summary: { ...summary, key: 'older-key' }, spot: { ...sp, key: 'older-key' }, result: res })
  assert.match(await run('read_solve', { hand: HAND.id, step: FLOP }), /before the app's inputs for this spot changed/)
})

test('read_solve on a host with no solve store says so, rather than "none saved"', async () => {
  data.setDataSource(source(false))
  assert.match(await run('read_solve', { hand: HAND.id, step: FLOP }), /no access/)
})

test('a solve that starts at the turn: the reading and the library row say so, and name the street right', () => {
  const sp = spot()
  sp.input = { ...sp.input, turn: '5h', line: [] }
  sp.startStreet = 'turn'
  sp.startNote = "Started at the turn: ranges estimated from a 4-way flop (the app's range model from each player's line, not solved)"
  const text = describeSolve(sp, result([1, 0, 0], [2, 1.9, 1.8]))
  assert.match(text, /STARTS AT THE TURN: Started at the turn: ranges estimated from a 4-way flop/)
  assert.match(text, /estimate from each player's line, not solved/)
  assert.match(text, /Pot at the turn 5bb/)
  const row = summarizeSolve({ handId: 'x', step: 0, spot: sp, result: result([1, 0, 0], [2, 1.9, 1.8]) }, '')
  assert.equal(row.street, 'turn', 'no deal in the line, but the tree started on the turn')
  assert.equal(row.startStreet, 'turn')
  // A flop solve's reading is as before.
  assert.match(describeSolve(spot(), result([1, 0, 0], [2, 1.9, 1.8])), /Pot at the flop 5bb/)
  assert.equal(summarizeSolve({ handId: 'x', step: 0, spot: spot(), result: result([1, 0, 0], [2, 1.9, 1.8]) }, '').startStreet, undefined)
})
