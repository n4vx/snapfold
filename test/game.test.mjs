// The three games the app rotates between, and the shove/fold record it shows
// for them.
//
// He plays cash, tournaments and expressos, and said plainly that expressos are
// technically tiny tournaments and play nothing like one. Everything below pins
// that separation: a game is what he sat down to play, a format is a chart pool,
// and they are INDEPENDENT — which is the correction these tests were rewritten
// for. The first version derived the game from the seat count, and so announced
// that "TRIDENT SPACE KO", a 795-player knockout MTT dealt on 3-max tables, was
// an expresso.
//
// The bug they guard against is the same one fixed twice before at the chart
// level: several different games averaged into one player, then graded. It reads
// as a working dashboard every time. Its cousin, added here, is the opposite —
// splitting on something that only looks like the distinction, which reads just
// as well and puts a tournament's results in the wrong bankroll.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()
const h = (gameType, maxSeats, tournamentName = 'SPACE KO') => ({ gameType, maxSeats, tournamentName })
/** A real Expresso: `Mode : sng`, `Registered players : 3`. */
const expresso = (name = 'Expresso') => h('tournament', 3, name)

test('a game is what he sat down to play, and the room says so in the name', () => {
  assert.equal(app.gameOf(h('tournament', 6)), 'mtt')
  assert.equal(app.gameOf(h('tournament', 8)), 'mtt')
  assert.equal(app.gameOf(expresso()), 'expresso')
  assert.equal(app.gameOf(h('cashgame', 6)), 'cash')
  // Winamax renames the series; every one of them still says Expresso.
  assert.equal(app.gameOf(expresso('Expresso Freeroll')), 'expresso')
  assert.equal(app.gameOf(expresso('Expresso W.SERIES')), 'expresso')
})

test('a three-handed table is not an expresso', () => {
  // The bug this replaced, and it was in his real history: "TRIDENT SPACE KO"
  // deals 3-max and is a 795-player knockout MTT with late registration — its
  // summary says `Mode : tt` where an Expresso says `Mode : sng` and
  // `Registered players : 3`. Deriving the game from the seat count filed it as
  // an expresso, which put an MTT's results in the expresso bankroll.
  const trident = h('tournament', 3, 'TRIDENT SPACE KO')
  assert.equal(app.gameOf(trident), 'mtt', 'a 3-max MTT is a tournament')
  // And the other half of the same point: it is still graded on short-handed
  // ranges, because three-handed is three-handed whoever scheduled it.
  assert.equal(app.formatOf(trident), 'short')
})

test('a four-handed MTT is a tournament too', () => {
  const fourMax = h('tournament', 4, '#100 - W ISLANDS - MOONLIGHT - 4 MAX - SPACE KO')
  assert.equal(app.gameOf(fourMax), 'mtt')
  assert.equal(app.formatOf(fourMax), 'short')
})

test('game and format are independent axes', () => {
  // Stated as a property, because collapsing one into the other is precisely
  // what went wrong. The same table size appears in two different games, and the
  // same game appears at several table sizes. Neither can be derived from the
  // other.
  const shortPool = [expresso(), h('tournament', 3, 'TRIDENT SPACE KO'), h('tournament', 4, 'MOONLIGHT 4 MAX')]
  assert.deepEqual(new Set(shortPool.map(app.formatOf)), new Set(['short']))
  assert.deepEqual(new Set(shortPool.map(app.gameOf)), new Set(['expresso', 'mtt']))

  const mttGame = [h('tournament', 6), h('tournament', 8), h('tournament', 3, 'TRIDENT SPACE KO')]
  assert.deepEqual(new Set(mttGame.map(app.gameOf)), new Set(['mtt']))
  assert.deepEqual(new Set(mttGame.map(app.formatOf)), new Set(['mtt6', 'mtt8', 'short']))
})

test('a game holds one game and only that game', () => {
  const hands = [h('tournament', 6), h('tournament', 8), expresso(), h('cashgame', 6)]
  assert.equal(app.handsInGame(hands, 'mtt').length, 2)
  assert.equal(app.handsInGame(hands, 'expresso').length, 1)
  assert.equal(app.handsInGame(hands, 'cash').length, 1)
})

test('the game tally counts hands, not table sizes', () => {
  // Summed out of the format tally, which is how it first worked, the 3-max MTT
  // below lands in whichever game owns the short pool — and the tournament
  // bankroll loses a tournament.
  const hands = [
    h('tournament', 6), h('tournament', 6), h('tournament', 8),
    h('tournament', 3, 'TRIDENT SPACE KO'),
    expresso(), expresso(),
    h('cashgame', 6),
  ]
  const games = app.tallyGames(hands)
  assert.deepEqual(games, { mtt: 4, expresso: 2, cash: 1 })
  // Every hand lands in exactly one game: the totals must still match.
  assert.equal(Object.values(games).reduce((a, b) => a + b, 0), hands.length)
})

test('the pools on screen come from the hands, not from a list per game', () => {
  // His tournaments are mostly 6-max, some full ring, and one was 4-max. A
  // declared list would have to predict that; reading the hands cannot be wrong.
  assert.deepEqual(app.poolsIn([h('tournament', 6), h('tournament', 8)]), ['mtt6', 'mtt8'])
  assert.deepEqual(app.poolsIn([h('tournament', 6)]), ['mtt6'])
  assert.deepEqual(
    app.poolsIn([h('tournament', 6), h('tournament', 4, 'MOONLIGHT 4 MAX')]),
    ['mtt6', 'short']
  )
  assert.deepEqual(app.poolsIn([]), [])
})

test('the app opens on whichever game he actually plays most', () => {
  // A fixed default opens the app on an empty screen for anyone whose main game
  // is not the hard-coded one, and an empty screen reads as "no data" rather
  // than as "wrong tab".
  assert.equal(app.busiestGame([expresso(), expresso(), h('tournament', 6)]), 'expresso')
  const mostlyCash = [h('cashgame', 6), h('cashgame', 6), h('tournament', 6)]
  assert.equal(app.busiestGame(mostlyCash), 'cash')
  // No hands at all still has to answer with a real game, not undefined.
  assert.ok(app.GAME_ORDER.includes(app.busiestGame([])))
})

test('only a real game survives a round trip through the URL', () => {
  // parseHash drops anything else rather than trusting it, so an old link or a
  // typo lands on a working app instead of an empty one.
  for (const g of app.GAME_ORDER) assert.equal(app.isGame(g), true)
  assert.equal(app.isGame('mtt6'), false, 'a format is not a game')
  assert.equal(app.isGame('expressos'), false)
  assert.equal(app.isGame(null), false)
  assert.equal(app.isGame(undefined), false)
})

// ——— the shove/fold record ———

/** A decision as the analysis cache stores it. */
const decision = (step, actionType, source, actions, verdict, evLoss) => ({
  step,
  actionType,
  verdict,
  evLoss,
  solution: { source, actions },
})

/** Hero jams, and the solve says jamming is worth `ev`. */
const jam = (step, actionType, ev, verdict, evLoss) =>
  decision(step, actionType, 'nash', [
    { action: 'shove', frequency: ev > 0 ? 1 : 0, ev },
    { action: 'fold', frequency: ev > 0 ? 0 : 1, ev: 0 },
  ], verdict, evLoss)

test('only the exact equilibrium counts toward the record', () => {
  // The rule the whole panel rests on. A chart opinion and an assumed-fold-
  // frequency estimate both have their uses, and neither may be presented with
  // the authority of a solve — see the source tiers in solution.ts.
  const s = app.pushFoldStats(3, [
    { handId: 'wx:1', decisions: [jam(4, 'raise', 1.2, 'good', 0)] },
    { handId: 'wx:2', decisions: [decision(4, 'raise', 'heuristic', [{ action: 'shove', frequency: 1, ev: null }], 'good', null)] },
    { handId: 'wx:3', decisions: [decision(4, 'raise', 'ev-estimate', [{ action: 'bet', frequency: 1, ev: 0.4 }], 'good', 0)] },
  ])
  assert.equal(s.spots, 1, 'only the nash spot is counted')
})

test('coverage is reported before accuracy, and never inferred', () => {
  // A hand with no stored analysis is absent, not clean. Counting it as zero
  // mistakes is the "report a failure as a fact" failure, and it would be at its
  // most convincing here — a high accuracy over a fifth of his hands.
  const s = app.pushFoldStats(400, [{ handId: 'wx:1', decisions: [jam(4, 'raise', 1.2, 'good', 0)] }])
  assert.equal(s.handsTotal, 400)
  assert.equal(s.handsAnalysed, 1)
  assert.notEqual(s.handsAnalysed, s.handsTotal)
})

test('nothing analysed is not the same as nothing wrong', () => {
  const s = app.pushFoldStats(396, [])
  assert.equal(s.handsAnalysed, 0)
  assert.equal(s.spots, 0)
  assert.equal(s.accuracy, null, 'no spots must not produce a 0% or a 100%')
})

test('the two mistakes are counted apart, because they have opposite fixes', () => {
  const s = app.pushFoldStats(4, [
    // Folded a jam that was worth 1.5bb: cost 1.5, on the folding side.
    { handId: 'wx:1', decisions: [jam(4, 'fold', 1.5, 'mistake', 1.5)] },
    // Jammed one that was worth −0.9bb: cost 0.9, on the getting-in side.
    { handId: 'wx:2', decisions: [jam(4, 'raise', -0.9, 'mistake', 0.9)] },
    { handId: 'wx:3', decisions: [jam(4, 'raise', 2.0, 'good', 0)] },
  ])
  assert.equal(s.evLostFolding, 1.5)
  assert.equal(s.evLostGettingIn, 0.9)
  assert.equal(s.evLost, 2.4)
  assert.equal(s.correct, 1)
})

test('which way he leans is only stated when he leans', () => {
  const spots = n =>
    Array.from({ length: n }, (_, i) => ({ handId: `wx:${i}`, decisions: [jam(4, 'raise', 1, 'good', 0)] }))

  // Balanced: both errors the same size, so there is no lean worth naming and
  // inventing one out of a rounding difference would bury the real findings.
  const level = app.pushFoldStats(40, [
    ...spots(38),
    { handId: 'a', decisions: [jam(4, 'fold', 1, 'mistake', 1)] },
    { handId: 'b', decisions: [jam(4, 'raise', -1, 'mistake', 1)] },
  ])
  assert.equal(app.pushFoldLean(level), null)

  // Lopsided toward folding: the sentence must say too tight, not too loose.
  const tight = app.pushFoldStats(40, [
    ...spots(35),
    ...Array.from({ length: 5 }, (_, i) => ({
      handId: `f${i}`,
      decisions: [jam(4, 'fold', 2, 'mistake', 2)],
    })),
  ])
  assert.match(app.pushFoldLean(tight), /too tight/)
})

test('an accuracy is withheld until there are enough spots to mean one', () => {
  const one = app.pushFoldStats(10, [{ handId: 'wx:1', decisions: [jam(4, 'raise', 1, 'good', 0)] }])
  assert.equal(one.accuracy, null, 'one spot is not a percentage')
  assert.equal(one.spots, 1, 'but the spot itself is still counted and shown')

  const many = app.pushFoldStats(200, Array.from({ length: app.SPOT_FLOOR }, (_, i) => ({
    handId: `wx:${i}`,
    decisions: [jam(4, 'raise', 1, 'good', 0)],
  })))
  assert.equal(many.accuracy, 100)
})

test('beating the equilibrium is not a thing, so a cost is never negative', () => {
  const s = app.pushFoldStats(1, [{ handId: 'wx:1', decisions: [jam(4, 'raise', 1, 'good', -0.0001)] }])
  assert.equal(s.evLost, 0)
})

test('the worst spots carry what the replayer needs to open them', () => {
  const s = app.pushFoldStats(2, [
    { handId: 'wx:77', decisions: [jam(9, 'fold', 3.1, 'mistake', 3.1)] },
    { handId: 'wx:78', decisions: [jam(4, 'raise', 2, 'good', 0)] },
  ])
  const [worst] = s.worst
  assert.equal(worst.handId, 'wx:77')
  assert.equal(worst.step, 9, 'the step is what opens the replayer on the decision itself')
  assert.equal(worst.took, 'fold')
  assert.equal(worst.best, 'in')
  assert.equal(worst.kind, 'jam')
})
