// The postflop solver (solver/, built to public/solver/st/) against games whose
// answer is known on paper.
//
// A river with a polarized bettor and a bluffcatcher has a textbook solution:
// with a pot-sized bet the bettor bluffs bet/(pot+2·bet) = 1/3 of his betting
// range and the caller calls pot/(pot+bet) = 1/2. If the wrapper mislabels
// players, misreads amounts, scales chips wrong or replays the line to the
// wrong node, these numbers move. The same game pins the EV convention the
// app's contract promises (solverTypes.ts): measured from the decision, with
// the chips already in the pot counted as won — so the nuts checking back a
// 10bb pot is worth exactly +10.
//
// The tree always starts on the flop (the contract), so the toy is a flop with
// no bets allowed until the river: checks to the river, then the textbook game.
// It loads the committed single-threaded build; run scripts/build-solver.sh st
// after changing solver/.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIR = path.join(ROOT, 'public', 'solver', 'st')
const mod = await import(path.join(DIR, 'solver.js'))
mod.initSync({ module: fs.readFileSync(path.join(DIR, 'solver_bg.wasm')) })

function solve(input) {
  const s = new mod.WasmSolve(JSON.stringify(input))
  s.allocate(2 ** 31)
  while (!s.run(10)) { /* iterate */ }
  const r = JSON.parse(s.result())
  s.free()
  return r
}

const none = { bet: '', raise: '' }
// Ks8d3c 2h 4s: IP holds 88 (a set — the nuts here) or T9s (nothing); OOP
// holds KQ (top pair) — beats every bluff, loses to every value hand. No card
// of one range touches another, so the combo counts are exact: 3 value, 4 air,
// 12 bluffcatchers.
const toy = (line, riverBet = '100%') => ({
  oopRange: 'KQ',
  ipRange: '88,T9s',
  flop: ['Ks', '8d', '3c'],
  startingPot: 10,
  effectiveStack: 1000,
  sizes: {
    oop: { flop: none, turn: none, river: none },
    ip: { flop: none, turn: none, river: { bet: riverBet, raise: '' } },
  },
  line,
  targetExploitability: 0.0005,
  maxIterations: 3000,
})
const checksToRiver = [
  { kind: 'action', player: 'oop', action: 'check' },
  { kind: 'action', player: 'ip', action: 'check' },
  { kind: 'deal', card: '2h' },
  { kind: 'action', player: 'oop', action: 'check' },
  { kind: 'action', player: 'ip', action: 'check' },
  { kind: 'deal', card: '4s' },
  { kind: 'action', player: 'oop', action: 'check' },
]

test('a polarized river bet bluffs 1/3 of the time, and the nuts checking back is worth the pot', () => {
  const r = solve(toy(checksToRiver))
  const n = r.node
  assert.equal(n.player, 'ip')
  assert.deepEqual(n.actions.map(a => a.label), ['Check', 'Bet 10'])
  assert.deepEqual(r.approximations, [])

  // Every set bets; the air bets 1.5 combos' worth out of 4.
  for (const k of ['8s8h', '8s8c', '8h8c']) assert.ok(n.strategy[k][1] > 0.98, `${k} bets`)
  const air = ['Ts9s', 'Th9h', 'Td9d', 'Tc9c']
  const airBet = air.reduce((s, k) => s + n.strategy[k][1], 0) / 4
  assert.ok(Math.abs(airBet - 0.375) < 0.03, `air bets ${airBet}`)
  const bluffShare = (4 * airBet) / (4 * airBet + 3)
  assert.ok(Math.abs(bluffShare - 1 / 3) < 0.03, `bluff share ${bluffShare}`)
  // overall = (3 + 1.5) / 7
  assert.ok(Math.abs(n.overall[1] - 4.5 / 7) < 0.03, `overall bet ${n.overall[1]}`)

  // EV, bb, from the decision: checking back the nuts wins the 10bb pot;
  // betting wins 10 when called half the time for another 10 → 15.
  assert.ok(Math.abs(n.ev['8s8h'][0] - 10) < 0.05, `check EV ${n.ev['8s8h'][0]}`)
  assert.ok(Math.abs(n.ev['8s8h'][1] - 15) < 0.3, `bet EV ${n.ev['8s8h'][1]}`)
  // checking back air loses to top pair every time
  assert.ok(Math.abs(n.ev['Ts9s'][0]) < 0.05)
  assert.equal(n.weights['8s8h'], 1)
  assert.equal(n.weights['KsQs'], undefined, 'a combo through the board is not listed')
})

// The same game started later: the tree's root is the turn (2h already dealt),
// or the river (2h 4s). The answer must not move — it is one game.
test('the same spot started at the turn or the river solves to the same textbook answer', () => {
  const flop = solve(toy(checksToRiver)).node
  const fromTurn = solve({
    ...toy([
      { kind: 'action', player: 'oop', action: 'check' },
      { kind: 'action', player: 'ip', action: 'check' },
      { kind: 'deal', card: '4s' },
      { kind: 'action', player: 'oop', action: 'check' },
    ]),
    turn: '2h',
  }).node
  const fromRiver = solve({ ...toy([{ kind: 'action', player: 'oop', action: 'check' }]), turn: '2h', river: '4s' }).node
  for (const n of [fromTurn, fromRiver]) {
    assert.equal(n.player, 'ip')
    assert.deepEqual(n.actions.map(a => a.label), ['Check', 'Bet 10'])
    const air = ['Ts9s', 'Th9h', 'Td9d', 'Tc9c']
    const airBet = air.reduce((s, k) => s + n.strategy[k][1], 0) / 4
    assert.ok(Math.abs(airBet - 0.375) < 0.03, `air bets ${airBet}`)
    assert.ok(Math.abs(n.ev['8s8h'][0] - flop.ev['8s8h'][0]) < 0.05, 'checking back the nuts: same EV as from the flop')
    assert.ok(Math.abs(n.ev['8s8h'][1] - 15) < 0.3)
    assert.equal(n.weights['8s8h'], 1)
  }
  assert.throws(() => new mod.WasmSolve(JSON.stringify({ ...toy([]), turn: 'Ks' })), /already on the flop/)
  assert.throws(() => new mod.WasmSolve(JSON.stringify({ ...toy([]), river: '4s' })), /needs the turn card/)
})

test('a bet the tree does not have is mapped to the nearest size, said out loud, and lands on the caller', () => {
  const r = solve(toy([...checksToRiver, { kind: 'action', player: 'ip', action: 'bet', to: 9.3 }]))
  const n = r.node
  assert.equal(n.player, 'oop')
  assert.deepEqual(n.actions.map(a => a.kind), ['fold', 'call'])
  assert.equal(r.approximations.length, 1)
  assert.match(r.approximations[0], /^River: IP bet 9\.3bb; the solver tree has Bet 10, so this was solved as Bet 10\.$/)
  // pot/(pot+bet) = 1/2; each KQ combo is indifferent, the range calls half.
  assert.ok(Math.abs(n.overall[1] - 0.5) < 0.03, `calls ${n.overall[1]}`)
  assert.equal(Object.keys(n.strategy).length, 12)
  // Folding is 0 by definition; calling is break-even at equilibrium.
  for (const evs of Object.values(n.ev)) {
    assert.equal(evs[0], 0)
    assert.ok(Math.abs(evs[1]) < 0.3)
  }
})

test('an exact size replays without a note, and the weights at the node carry the line', () => {
  // Two sizes; IP's actual 5bb bet is in the tree. The KQ that reaches the
  // node is the whole range (OOP only ever checks), and IP's betting range
  // is narrowed by his strategy, which shows in the weights one node later.
  const r = solve(toy([...checksToRiver, { kind: 'action', player: 'ip', action: 'bet', to: 5 }], '50%, 100%'))
  assert.deepEqual(r.approximations, [])
  assert.equal(r.node.player, 'oop')
  assert.deepEqual(r.node.actions.map(a => a.label), ['Fold', 'Call'])
  assert.equal(r.node.weights['KhQh'], 1)
  assert.ok(r.iterations > 0 && r.exploitability >= 0)
})

test('a line the tree cannot follow is a sentence, said before any solving', () => {
  const s = new mod.WasmSolve(JSON.stringify(toy([{ kind: 'action', player: 'ip', action: 'check' }])))
  assert.throws(() => s.allocate(2 ** 31), /OOP's turn/)
  assert.equal(s.iterations(), 0)
  s.free()
  // a line that stops at a card, not a decision, is refused the same way
  const t = new mod.WasmSolve(JSON.stringify(toy(checksToRiver.slice(0, 2))))
  assert.throws(() => t.allocate(2 ** 31), /before the next card/)
  t.free()
})

test('a size close to another is kept, so his actual size replays exactly (no merging)', () => {
  // The engine's default merging would drop 66% next to 75% (within 10% of the pot).
  const r = solve({ ...toy([...checksToRiver, { kind: 'action', player: 'ip', action: 'bet', to: 6.6 }], '66%, 75%'), maxIterations: 20 })
  assert.deepEqual(r.approximations, [])
  assert.equal(r.node.player, 'oop')
})

test('a spot too big for the budget is refused before anything is allocated', () => {
  const s = new mod.WasmSolve(JSON.stringify(toy(checksToRiver)))
  assert.ok(s.memory_bytes(true) < s.memory_bytes(false))
  assert.throws(() => s.allocate(1000), /too big to solve on this device/)
  s.free()
})
