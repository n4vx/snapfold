// The spot builder for the on-demand solver (src/lib/solveSpot.ts, flopRanges.ts):
// a hand + one of his postflop decisions → the solver's input, or a plain refusal.
//
// Hands are written as Winamax text and parsed by the real parser, so the pot,
// stack and line arithmetic is checked against the same replay the app shows.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'
import { parseHandFile } from '../server/parser.mjs'

const { buildSolveSpot, isRefusal, buildReplay, comboKey, handLabel, FORCED_WEIGHT, heroActionIndex, playersAtFlop, solveStartStreet } = await engine()

const parse = text => parseHandFile(text, 'f.txt').hands[0]

/** Snapshot index of hero's nth decision on a street (DecisionPoint.step). */
function heroStep(hand, street, nth = 0) {
  const snaps = buildReplay(hand)
  const steps = snaps.map((s, i) => (s.isHeroDecision && s.street === street ? i : -1)).filter(i => i >= 0)
  return steps[nth]
}

/** Weight of a label in a solver range string (0 when absent). */
function weightOf(range, label) {
  for (const tok of range.split(',')) {
    const [l, w] = tok.split(':')
    if (l === label) return w == null ? 1 : Number(w)
  }
  return 0
}

// 6-max MTT, 30bb, 10 ante: hero opens the BTN, the BB defends.
const MTT_HEAD = `Winamax Poker - Tournament "SPACE KO" buyIn: 0.40€ + 0.10€ level: 3 - HandId: #99-1-1 - Holdem no limit (10/50/100) - 2026/11/10 21:00:00 UTC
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
`
const END = `*** SUMMARY ***
Total pot 1000 | No rake
`

/** buildSolveSpot(SRP_FLOP, its flop step).key as the builder wrote it before turn starts existed. */
const PINNED_SRP_KEY = 'wx:99-1-1@9:a696c7368c06d'

const SRP_FLOP = parse(MTT_HEAD + `bbguy folds
hero collected 680 from pot
` + END)

test('BTN vs BB single-raised pot, flop c-bet: pot with antes, stacks, sides, ranges', () => {
  const step = heroStep(SRP_FLOP, 'flop')
  const spot = buildSolveSpot(SRP_FLOP, step)
  assert.ok(!isRefusal(spot), spot.message)
  const { input } = spot
  // 6 antes (60) + 200 + 200 + the dead small blind (50) = 510 → 5.1bb
  assert.equal(input.startingPot, 5.1)
  assert.equal(input.effectiveStack, 27.9)
  assert.deepEqual(input.flop, ['Kd', '7s', '2c'])
  assert.equal(spot.hero, 'ip')
  assert.deepEqual(input.line, [{ kind: 'action', player: 'oop', action: 'check' }])
  assert.deepEqual(spot.heroAction, { kind: 'bet', to: 1.7, label: 'Bet 1.7' })
  assert.equal(spot.heroCombo, 'AhQd')
  assert.equal(spot.chipEvOnly, true)
  assert.match(spot.provenance.ip, /^BTN open \(chart, 30bb\)$/)
  assert.match(spot.provenance.oop, /^BB defend vs BTN \(chart, 30bb\)$/)
  // Theory ranges, explicit labels, weights only where mixed.
  assert.equal(weightOf(input.ipRange, 'AQo'), 1)
  assert.ok(weightOf(input.oopRange, '76o') === 1, 'BB defends 76o vs a BTN open')
  assert.ok(weightOf(input.oopRange, 'AA') < 1, 'BB mostly 3-bets aces, so few reach the flop as a flat')
  assert.ok(!/[+-]/.test(input.ipRange), 'every label explicit, no shorthand')
})

test('stable key: same hand and decision → same key; a different decision → a different one', () => {
  const step = heroStep(SRP_FLOP, 'flop')
  const a = buildSolveSpot(SRP_FLOP, step)
  const b = buildSolveSpot(SRP_FLOP, step)
  assert.equal(a.key, b.key)
  assert.ok(a.key.startsWith(SRP_FLOP.id))
  const pre = heroStep(SRP_FLOP, 'preflop')
  assert.notEqual(buildSolveSpot(SRP_FLOP, pre).key, a.key)
})

test('the sizes actually used are injected, on the street and for the player that used them', () => {
  const spot = buildSolveSpot(SRP_FLOP, heroStep(SRP_FLOP, 'flop'))
  // 170 into 510 = 33.3%; SPR 5.5 → the mid default tree
  assert.match(spot.input.sizes.ip.flop.bet, /(^|, )33\.3%(,|$)/)
  assert.doesNotMatch(spot.input.sizes.oop.flop.bet, /33\.3%/)
  assert.match(spot.input.sizes.ip.flop.bet, /75%/)
  // …and it replaces the 33% default it nearly equals, rather than doubling the tree
  assert.doesNotMatch(spot.input.sizes.ip.flop.bet, /(^|, )33%/)
})

test('default tree: raises all-in only; an actual raise is a raise option only where it was made', () => {
  const hand = parse(MTT_HEAD + `bbguy raises 340 to 510
hero calls 340
*** TURN *** [Kd 7s 2c][5h]
bbguy checks
hero checks
` + END)
  const spot = buildSolveSpot(hand, heroStep(hand, 'flop', 1))
  assert.ok(!isRefusal(spot), spot.message)
  const { sizes } = spot.input
  assert.equal(spot.input.targetExploitability, 0.1 / 5.1) // 5.1bb pot: the floor wins
  assert.equal(sizes.oop.flop.raise, 'a, 3x') // 510 over 170
  assert.equal(sizes.ip.flop.raise, 'a')
  assert.equal(sizes.oop.turn.raise, 'a')
  assert.equal(sizes.oop.turn.bet, '66%')
  assert.equal(sizes.ip.river.bet, '75%')
  assert.equal(sizes.donk, undefined)
})

test('turn decision facing a bet: the line carries the flop, the deal, and a donk size', () => {
  const hand = parse(MTT_HEAD + `bbguy calls 170
*** TURN *** [Kd 7s 2c][5h]
bbguy bets 400
hero calls 400
*** RIVER *** [Kd 7s 2c 5h][9c]
bbguy checks
hero checks
` + END)
  const spot = buildSolveSpot(hand, heroStep(hand, 'turn'))
  assert.ok(!isRefusal(spot), spot.message)
  assert.deepEqual(spot.input.line, [
    { kind: 'action', player: 'oop', action: 'check' },
    { kind: 'action', player: 'ip', action: 'bet', to: 1.7 },
    { kind: 'action', player: 'oop', action: 'call' },
    { kind: 'deal', card: '5h' },
    { kind: 'action', player: 'oop', action: 'bet', to: 4 },
  ])
  assert.deepEqual(spot.heroAction, { kind: 'call', label: 'Call' })
  // 400 into 850 = 47.1% — a lead into the flop's aggressor, so the donk tree has it too.
  assert.match(spot.input.sizes.oop.turn.bet, /47\.1%/)
  assert.match(spot.input.sizes.donk.turn, /47\.1%/)
  // River line: the deal follows the turn call.
  const river = buildSolveSpot(hand, heroStep(hand, 'river'))
  assert.deepEqual(river.input.line.slice(-3), [
    { kind: 'action', player: 'ip', action: 'call' },
    { kind: 'deal', card: '9c' },
    { kind: 'action', player: 'oop', action: 'check' },
  ])
})

test('expresso: SB completes, BB checks — limped ranges, and hero\'s folded hand forced in', () => {
  const hand = parse(`Winamax Poker - Tournament "Expresso" buyIn: 1.85€ + 0.15€ level: 1 - HandId: #77-2-1 - Holdem no limit (10/20) - 2026/11/10 21:00:00 UTC
Table: 'Expresso(1)#1' 3-max (real money) Seat #1 is the button
Seat 1: btn (500)
Seat 2: hero (500)
Seat 3: bbguy (500)
*** ANTE/BLINDS ***
hero posts small blind 10
bbguy posts big blind 20
Dealt to hero [7c 2d]
*** PRE-FLOP ***
btn folds
hero calls 10
bbguy checks
*** FLOP *** [Ts 8h 3d]
hero checks
bbguy checks
` + END)
  const spot = buildSolveSpot(hand, heroStep(hand, 'flop'))
  assert.ok(!isRefusal(spot), spot.message)
  assert.equal(spot.hero, 'oop')
  assert.equal(spot.input.startingPot, 2)
  assert.equal(spot.input.effectiveStack, 24)
  assert.deepEqual(spot.input.line, [])
  assert.equal(spot.chipEvOnly, true)
  assert.match(spot.provenance.oop, /^SB complete/)
  assert.match(spot.provenance.oop, /plus your hand, which this chart folds$/)
  assert.match(spot.provenance.ip, /^BB check vs SB limp/)
  // his exact combo, not the whole 72o class
  assert.equal(weightOf(spot.input.oopRange, '7c2d'), FORCED_WEIGHT)
  assert.equal(weightOf(spot.input.oopRange, '72o'), 0)
  assert.equal(spot.heroCombo, '7c2d')
  // BB checks every hand, raising hands mostly gone
  // …except the worst offsuit trash, left out to keep the solve light
  assert.equal(weightOf(spot.input.ipRange, 'J5o'), 1)
  assert.equal(weightOf(spot.input.ipRange, '72o'), 0)
  assert.equal(weightOf(spot.input.ipRange, '32o'), 0)
  assert.match(spot.provenance.ip, /trash left out/)
  // 2bb pot: the 0.1bb floor wins over 1% of pot
  assert.equal(spot.input.targetExploitability, 0.05)
  assert.equal(spot.input.maxIterations, 300)
  assert.ok(weightOf(spot.input.ipRange, 'AA') < 0.5)
})

const CASH_3BET = `Winamax Poker - CashGame - HandId: #123-456-789 - Holdem no limit (0.01€/0.02€) - 2026/11/10 21:00:00 UTC
Table: 'Colorado' 6-max (real money) Seat #4 is the button
Seat 1: utg (2€)
Seat 2: hj (2€)
Seat 3: co (2€)
Seat 4: hero (2€)
Seat 5: sbguy (2€)
Seat 6: bbguy (2€)
*** ANTE/BLINDS ***
sbguy posts small blind 0.01€
bbguy posts big blind 0.02€
Dealt to hero [Ks Kh]
*** PRE-FLOP ***
utg folds
hj folds
co raises 0.03€ to 0.05€
hero raises 0.10€ to 0.15€
sbguy folds
bbguy folds
co calls 0.10€
*** FLOP *** [Qc 8d 4s]
co checks
hero bets 0.10€
co folds
`

test('3-bet pot, 100bb cash: BTN 3-bets the CO open, CO calls', () => {
  const hand = parse(CASH_3BET + END)
  const spot = buildSolveSpot(hand, heroStep(hand, 'flop'))
  assert.ok(!isRefusal(spot), spot.message)
  assert.equal(spot.input.startingPot, 16.5)
  assert.equal(spot.input.effectiveStack, 92.5)
  assert.equal(spot.hero, 'ip')
  assert.equal(spot.chipEvOnly, false)
  assert.equal(spot.heroCombo, 'KsKh')
  assert.match(spot.provenance.ip, /^BTN 3-bet vs CO/)
  assert.match(spot.provenance.oop, /^CO open, call vs 3-bet/)
  assert.equal(weightOf(spot.input.ipRange, 'KK'), 1)
  // 0.10 into 0.33 = 30.3%, beside the SPR-5.6 mid tree
  assert.match(spot.input.sizes.ip.flop.bet, /30\.3%/)
})

test('refusals: preflop, multiway, hero already all-in', () => {
  const pre = buildSolveSpot(SRP_FLOP, heroStep(SRP_FLOP, 'preflop'))
  assert.equal(pre.reason, 'preflop')

  const multi = parse(MTT_HEAD.replace('sbguy folds\n', 'sbguy calls 150\n').replace('bbguy checks\nhero bets 170\n', 'sbguy checks\nbbguy checks\nhero bets 170\n') + END)
  const m = buildSolveSpot(multi, heroStep(multi, 'flop'))
  assert.equal(m.reason, 'multiway')
  assert.match(m.message, /3 players/)
  // What decides whether the replayer offers Solve at all: the same count.
  assert.equal(playersAtFlop(multi).length, 3)
  assert.equal(playersAtFlop(SRP_FLOP).length, 2)

  // A real history never gives hero a decision after his own all-in, so the
  // guard is pinned on a replay with hero marked all-in before the step.
  const step = heroStep(SRP_FLOP, 'flop')
  const snaps = buildReplay(SRP_FLOP)
  snaps[step - 1] = { ...snaps[step - 1], allIn: ['hero'] }
  assert.equal(buildSolveSpot(SRP_FLOP, step, snaps).reason, 'all-in-before-decision')
})

test('facing a shove is solvable: call or fold, the shove in the line as all-in', () => {
  const jam = parse(MTT_HEAD.replace('bbguy checks\nhero bets 170\n', 'bbguy bets 2790 and is all-in\nhero folds\n') + END)
  const spot = buildSolveSpot(jam, heroStep(jam, 'flop'))
  assert.ok(!isRefusal(spot), spot.message)
  assert.deepEqual(spot.input.line, [{ kind: 'action', player: 'oop', action: 'allin', to: 27.9 }])
  assert.deepEqual(spot.heroAction, { kind: 'fold', label: 'Fold' })
  assert.match(spot.input.sizes.oop.flop.bet, /(^|, )a(,|$)/)
})

test('a bet covering the shorter stack is an all-in even when the room does not say so', () => {
  // Hero covers: 4000 into a 2790 stack, written as a plain bet (hero is not out of chips).
  const big = MTT_HEAD.replace('Seat 4: hero (3000)', 'Seat 4: hero (6000)')
  const heroCovers = parse(big.replace('hero bets 170\n', 'hero bets 4000\n') + 'bbguy folds\n' + END)
  const h = buildSolveSpot(heroCovers, heroStep(heroCovers, 'flop'))
  assert.ok(!isRefusal(h), h.message)
  assert.deepEqual(h.heroAction, { kind: 'allin', to: 27.9, label: 'All-in 27.9' })
  assert.doesNotMatch(h.input.sizes.ip.flop.bet, /%.*784|78\d\.\d%/, 'no 784% size injected')

  // Villain covers hero: his 5000 bet is the all-in in the line, capped at what hero can call.
  const vill = MTT_HEAD.replace('Seat 6: bbguy (3000)', 'Seat 6: bbguy (6000)')
    .replace('bbguy checks\nhero bets 170\n', 'bbguy bets 5000\nhero folds\n')
  const v = parse(vill + END)
  const vs = buildSolveSpot(v, heroStep(v, 'flop'))
  assert.ok(!isRefusal(vs), vs.message)
  assert.deepEqual(vs.input.line, [{ kind: 'action', player: 'oop', action: 'allin', to: 27.9 }])
})

test('hero action index: an all-in matches the tree\'s all-in, and falls back to the nearest aggressive size', () => {
  const node = [
    { kind: 'check', label: 'Check' },
    { kind: 'bet', to: 1.7, label: 'Bet 1.7' },
    { kind: 'allin', to: 27.9, label: 'All-in 27.9' },
  ]
  assert.equal(heroActionIndex(node, { kind: 'allin', to: 27.9, label: 'All-in 27.9' }), 2)
  assert.equal(heroActionIndex(node, { kind: 'check', label: 'Check' }), 0)
  const noAllIn = node.slice(0, 2).concat({ kind: 'bet', to: 27.9, label: 'Bet 27.9' })
  assert.equal(heroActionIndex(noAllIn, { kind: 'allin', to: 27.9, label: 'All-in 27.9' }), 2)
  assert.equal(heroActionIndex(noAllIn, { kind: 'call', label: 'Call' }), -1)
})

test('an Escape bonus is in the solver\'s pot, and bet sizes are measured against that pot', () => {
  const src = CASH_3BET.replace('Winamax Poker - CashGame -', 'Winamax Poker - ESCAPE "Colorado" -')
    .replace('*** ANTE/BLINDS ***', 'Escape to Pot: total 0.20€\n*** ANTE/BLINDS ***')
  const hand = parse(src + END)
  assert.equal(hand.escapePot, 0.2)
  const spot = buildSolveSpot(hand, heroStep(hand, 'flop'))
  assert.equal(spot.input.startingPot, 26.5) // 16.5 + 10bb of bonus
  // 0.10 into 0.53 = 18.9% — not 30.3%, which is the bet against the pot without the bonus
  assert.match(spot.input.sizes.ip.flop.bet, /18\.9%/)
  assert.doesNotMatch(spot.input.sizes.ip.flop.bet, /30\.3%/)
})

test('combo key and hand label', () => {
  assert.equal(comboKey(['Kd', 'Ah']), 'AhKd')
  assert.equal(comboKey(['Kh', 'Ks']), 'KsKh')
  assert.equal(handLabel(['7c', '2d']), '72o')
  assert.equal(handLabel(['2h', 'Jh']), 'J2s')
})

// Three saw the flop (hero BTN, SB and BB), the SB folded to hero's c-bet, so
// the turn is dealt heads-up: the tree starts at the turn from estimated ranges.
const THREE_WAY = MTT_HEAD.replace('sbguy folds\n', 'sbguy calls 150\n')
const HU_BY_TURN = parse(THREE_WAY.replace('bbguy checks\nhero bets 170\n', `sbguy checks
bbguy checks
hero bets 170
sbguy folds
bbguy calls 170
*** TURN *** [Kd 7s 2c][5h]
bbguy checks
hero bets 400
bbguy folds
`) + END)

test('multiway flop, heads-up turn: the tree starts at the turn, from the app\'s estimated ranges', () => {
  const step = heroStep(HU_BY_TURN, 'turn')
  assert.equal(solveStartStreet(HU_BY_TURN, step), 'turn')
  const spot = buildSolveSpot(HU_BY_TURN, step)
  assert.ok(!isRefusal(spot), spot.message)
  const { input } = spot
  assert.deepEqual(input.flop, ['Kd', '7s', '2c'])
  assert.equal(input.turn, '5h')
  assert.equal(input.river, undefined)
  // 6 antes + 3 × 200 + 2 × 170 = 1000 → 10bb; 3000 − 10 − 200 − 170 behind
  assert.equal(input.startingPot, 10)
  assert.equal(input.effectiveStack, 26.2)
  assert.equal(spot.hero, 'ip')
  // The line starts at the turn: no flop action, no deal of the card already there.
  assert.deepEqual(input.line, [{ kind: 'action', player: 'oop', action: 'check' }])
  assert.deepEqual(spot.heroAction, { kind: 'bet', to: 4, label: 'Bet 4' })
  // 400 into 1000 = 40%, on the turn, for hero
  assert.match(input.sizes.ip.turn.bet, /(^|, )40%(,|$)/)
  // Both ranges present; hero's own combo (or its whole class) in his.
  assert.ok(input.oopRange.length > 0 && input.ipRange.length > 0)
  assert.ok(weightOf(input.ipRange, 'AhQd') > 0 || weightOf(input.ipRange, 'AQo') > 0, 'hero\'s hand is in his range')
  // No combo holding a board card.
  for (const r of [input.oopRange, input.ipRange])
    for (const tok of r.split(',')) {
      const l = tok.split(':')[0]
      if (l.length === 4) for (const c of ['Kd', '7s', '2c', '5h']) assert.ok(!l.includes(c), `${l} holds ${c}`)
    }
  // Labelled as an estimate, everywhere it is read.
  assert.equal(spot.startStreet, 'turn')
  assert.match(spot.startNote, /^Started at the turn: ranges estimated from a 3-way flop/)
  assert.match(spot.startNote, /not solved/)
  assert.match(spot.provenance.ip, /^Estimated from your line, not solved: /)
  assert.match(spot.provenance.oop, /^Estimated from his line, not solved: /)
})

test('the same hand\'s flop decision is still refused: three saw that flop', () => {
  const step = heroStep(HU_BY_TURN, 'flop')
  assert.equal(solveStartStreet(HU_BY_TURN, step), null)
  const m = buildSolveSpot(HU_BY_TURN, step)
  assert.equal(m.reason, 'multiway')
  assert.equal(m.message, '3 players saw this flop. The solver handles heads-up pots only.')
})

test('a turn decision still three-way at the turn is refused, in the same words', () => {
  const hand = parse(THREE_WAY.replace('bbguy checks\nhero bets 170\n', `sbguy checks
bbguy checks
hero checks
*** TURN *** [Kd 7s 2c][5h]
sbguy checks
bbguy checks
hero bets 400
`) + END)
  const step = heroStep(hand, 'turn')
  assert.equal(solveStartStreet(hand, step), null)
  const m = buildSolveSpot(hand, step)
  assert.equal(m.reason, 'multiway')
  assert.equal(m.message, '3 players saw this turn. The solver handles heads-up pots only.')
})

test('a heads-up flop still starts at the flop: no turn card, no start note, key unchanged', () => {
  const step = heroStep(SRP_FLOP, 'flop')
  assert.equal(solveStartStreet(SRP_FLOP, step), 'flop')
  const spot = buildSolveSpot(SRP_FLOP, step)
  assert.equal(spot.input.turn, undefined)
  assert.equal(spot.startStreet, undefined)
  assert.equal(spot.startNote, undefined)
  assert.ok(!('turn' in spot.input) && !('startStreet' in spot))
  // Pinned from the builder before turn starts existed: saved solves keep their key.
  assert.equal(spot.key, PINNED_SRP_KEY)
})
