// The EV identity and the properties around it.
//
// Note what is and is not pinned. The identities are algebra and are asserted to
// the digit. The fold curve is a tuned model, so what is asserted about it is
// monotonicity and ordering — never a specific frequency — because recalibrating
// is a legitimate thing to do and a suite that fails when someone does it gets
// deleted rather than fixed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const eng = await engine()
const B = s => s.split(' ').map(eng.cardToInt)

const POT = 100
const BET = 50

test('everyone folds: the bet wins the pot, whatever hero holds', () => {
  for (const equity of [0, 0.5, 0.9]) {
    assert.equal(
      eng.betEV({ pot: POT, bet: BET, callerDist: [1, 0], eqByCallers: [0, equity], eqVsAllIn: null }),
      POT,
      'a bluff with no equity still wins the pot when they fold'
    )
  }
})

test('nobody folds: the identity reduces to the pot-odds result', () => {
  const eq = 0.4
  assert.equal(
    eng.betEV({ pot: POT, bet: BET, callerDist: [0, 1], eqByCallers: [0, eq], eqVsAllIn: null }),
    eq * (POT + 2 * BET) - BET
  )
})

test('an all-in opponent has to be beaten even when everyone else folds', () => {
  // the fold branch pays eqVsAllIn · P, not P — folding the others out isolates
  // the pot, it does not win it
  assert.equal(
    eng.betEV({ pot: POT, bet: BET, callerDist: [1, 0], eqByCallers: [0, 0.5], eqVsAllIn: 0.3 }),
    0.3 * POT
  )
})

test('each caller matches, so the pot grows by one bet per caller', () => {
  const eq = 0.4
  assert.equal(
    eng.betEV({ pot: POT, bet: BET, callerDist: [0, 0, 1], eqByCallers: [0, eq, eq], eqVsAllIn: null }),
    eq * (POT + 3 * BET) - BET
  )
})

test('nobody left with chips means no fold equity, not certain folds', () => {
  // the empty product is 1, which would claim hero takes the pot uncontested
  // from players who are all-in and cannot fold
  assert.equal(eng.probAllFold([]), 0)
  assert.equal(eng.probAllFold([0.6, 0.6]), 0.36)
  assert.equal(eng.probAllFold([0.6, 0.6, 0.6]), 0.216)
})

test('the estimator declines a spot where no opponent can fold', async () => {
  const spot = {
    pot: 1000,
    bbSize: 100,
    board: B('Ah 7h 3h'),
    hero: B('As 7s'),
    heroStack: 5000,
    opponents: [{ name: 'x', stack: 0, callDial: 1, read: false }],
    eqVsRange: 0.5,
  }
  const result = await eng.estimateFoldEquity(spot, () => {
    throw new Error('no equity simulation should run when there is nothing to price')
  })
  assert.equal(result, null)
})

test('the caller count is an exact distribution, not a rounded guess', () => {
  const one = eng.callerDistribution([0.4])
  assert.equal(one.length, 2)
  assert.ok(Math.abs(one[0] - 0.6) < 1e-12)
  assert.ok(Math.abs(one[1] - 0.4) < 1e-12)

  for (const qs of [[0.4, 0.4, 0.4], [0.1, 0.5, 0.9], [0.25, 0.75]]) {
    const dist = eng.callerDistribution(qs)
    assert.equal(dist.length, qs.length + 1)
    const total = dist.reduce((a, b) => a + b, 0)
    assert.ok(Math.abs(total - 1) < 1e-12, `distribution over ${qs} must sum to 1, got ${total}`)
    assert.ok(dist.every(p => p >= 0), 'no negative probabilities')
  }
  // independent folds compound
  const three = eng.callerDistribution([0.4, 0.4, 0.4])
  assert.ok(Math.abs(three[0] - 0.6 ** 3) < 1e-12)
  assert.ok(Math.abs(three[3] - 0.4 ** 3) < 1e-12)
})

test('fold equity rises with bet size on every board shape', () => {
  const boards = {
    'dry flop': B('Ks 9d 4c'),
    'wet flop': B('Jh Ts 8h'),
    'paired flop': B('Ac Ad 7s'),
    turn: B('2c 7d Jh 4s'),
    river: B('2c 7d Jh 4s 9c'),
    'double-paired river': B('6c Th 6d 7d 7s'),
  }
  for (const [name, board] of Object.entries(boards)) {
    const bc = eng.classifyBoard(board, B('As 7s'))
    let previous = -Infinity
    for (let frac = 0.05; frac <= 3; frac += 0.05) {
      const pFold = 1 - eng.continueAggregate(bc, frac, 1)
      assert.ok(pFold >= previous - 1e-12, `${name}: pFold fell as the bet grew, at ${frac.toFixed(2)}x pot`)
      assert.ok(pFold >= 0 && pFold <= 1, `${name}: pFold left [0,1] at ${frac.toFixed(2)}x pot`)
      previous = pFold
    }
  }
})

test('a bigger bet is called by a stronger range, not merely a smaller one', () => {
  // the level and the composition are driven by separate exponents; conflating
  // them let the argmax run to the largest size with nothing pushing back
  const bc = eng.classifyBoard(B('Ah 7h 3h'), B('As 7s'))
  const strong = new Set(['monster', 'twoPair', 'boardTwoPair', 'pair'])
  const shareAt = frac => {
    const { probs } = eng.continueProfile(bc, frac, 1)
    let all = 0
    let good = 0
    for (let i = 0; i < probs.length; i++) {
      all += probs[i]
      if (strong.has(bc.classes[i])) good += probs[i]
    }
    return good / all
  }
  assert.ok(shareAt(1.0) > shareAt(0.33), 'the calling range must tighten as the bet grows')
})

test('a station calls more than the field and a nit calls less', () => {
  const bc = eng.classifyBoard(B('Ah 7h 3h'), B('As 7s'))
  const nit = eng.continueAggregate(bc, 0.75, 0.74)
  const neutral = eng.continueAggregate(bc, 0.75, 1)
  const station = eng.continueAggregate(bc, 0.75, 1.22)
  assert.ok(nit < neutral && neutral < station, `expected ${nit} < ${neutral} < ${station}`)
})

test('checking keeps less of the bet as streets run out, and nothing on the river', () => {
  const showdown = 0.5 * POT
  const bestBet = 140
  const flop = eng.checkEV(POT, 0.5, 3, bestBet)
  const turn = eng.checkEV(POT, 0.5, 4, bestBet)
  const river = eng.checkEV(POT, 0.5, 5, bestBet)

  assert.equal(river, showdown, 'on the river there is no later street to bet')
  assert.ok(turn > river && flop > turn, `expected flop ${flop} > turn ${turn} > river ${river}`)
  assert.ok(flop < bestBet, 'checking never matches betting outright')
  assert.equal(eng.checkEV(POT, 0.5, 3, showdown - 1), showdown, 'no gain to retain')
})

test('checking is credited only for value it could still collect later', () => {
  // A hand with no equity still keeps something by checking the flop, because it
  // can bluff the turn instead — that is the whole point of the retained term.
  // What it must never do is exceed the bet it is standing in for, or survive to
  // the river where there is no later street.
  const bestBet = 140
  const dead = eng.checkEV(POT, 0, 3, bestBet)
  assert.ok(dead > 0, 'a later-street bluff is worth something on the flop')
  assert.ok(dead < bestBet, 'but never as much as making the bet now')
  assert.equal(eng.checkEV(POT, 0, 5, bestBet), 0, 'and nothing at all on the river')
})

test('all-in is only offered at a size the fold curve was fitted for', () => {
  // deliberately far either side of the cap, so recalibrating it keeps this true
  const huge = eng.betCandidates(100, 1000, 1000)
  assert.ok(!huge.some(c => c.allIn), 'a shove many times the pot is outside the model')
  const modest = eng.betCandidates(100, 50, 50)
  assert.ok(modest.some(c => c.allIn), 'a shove smaller than the pot is priceable')
  for (const c of huge) assert.ok(c.bet > 0, 'no zero-sized rungs')
})

test('a large edge is described rather than quoted to two decimals', () => {
  // the figure is mostly a statement about an assumed fold frequency, so past a
  // point the model reports a direction instead of a number it cannot support
  const small = { edgeBB: 0.4, bbSize: 100 }
  const large = { edgeBB: 30, bbSize: 100 }
  assert.equal(eng.edgeIsPrecise(small), true)
  assert.equal(eng.edgeIsPrecise(large), false)
})

// The band between "the bet is ahead" and "the model can back it".
//
// This is where the advice used to contradict the EV printed beside it: the
// no-recommendation branch assumed the edge was negative and ran Math.abs over
// it, so a spot priced at +0.59bb for betting was described as checking being
// worth 0.59bb more. The numbers were right and the sentence denied them.
const bandEstimate = edgeBB => {
  const bbSize = 400
  const evCheck = 1136.57
  const best = {
    bet: 700,
    label: 'a third of the pot',
    fraction: 1 / 3,
    pAllFold: 0.61,
    eqVsCallers: 0.26,
    callers: 1,
    ev: evCheck + edgeBB * bbSize,
    allIn: false,
  }
  return {
    candidates: [best],
    best,
    evCheck,
    edgeBB,
    folders: [{ name: 'Villain', stack: 32060, callDial: 0.76, read: false }],
    allInCount: 0,
    eqVsAllIn: null,
    pot: 2100,
    bbSize,
  }
}

const adviceFor = fe =>
  eng.postflopAdvice(
    {
      street: 'flop',
      position: 'BTN',
      hole: [30, 37],
      bbSize: fe.bbSize,
      effectiveBB: 69,
      toCall: 0,
      pot: fe.pot,
      facingRaise: false,
      unopened: false,
      isTournament: true,
      equityVsRandom: 0.32,
      numOpponents: 1,
      foldEquity: fe,
    },
    'High card',
    false
  )

test('an edge inside the band is called debatable, never "checking is worth more"', () => {
  const fe = bandEstimate(eng.BET_EDGE_BB / 2)
  assert.equal(eng.isMarginalBet(fe), true)
  const advice = adviceFor(fe)
  const text = [advice.headline, ...advice.detail].join(' ')
  assert.match(advice.headline, /[Dd]ebatable/, 'the band is a debatable spot, not a check')
  assert.doesNotMatch(
    text,
    /Checking is worth (more|clearly more)/,
    'the text must not claim the losing line is worth more'
  )
  assert.ok(text.includes(fe.edgeBB.toFixed(2)), 'the edge is quoted, with its own sign')
})

test('a genuinely negative edge still recommends the check', () => {
  const fe = bandEstimate(-0.5)
  assert.equal(eng.isMarginalBet(fe), false)
  const advice = adviceFor(fe)
  assert.equal(advice.tone, 'check')
  assert.match(advice.detail.join(' '), /Checking is worth more/)
})

test('an edge past the band recommends the bet', () => {
  const fe = bandEstimate(eng.BET_EDGE_BB + 0.5)
  assert.equal(eng.recommendsBet(fe), true)
  assert.equal(eng.isMarginalBet(fe), false)
  assert.match(adviceFor(fe).headline, /^Bet /)
})

test('no line is preferred while the edge sits inside the band', () => {
  // The coach reads `frequency` as "the line this model would take". In the band
  // it has none, and saying "check — preferred" beside a positive bet EV is the
  // same contradiction one layer down.
  const inBand = eng.solutionFromFoldEquity(bandEstimate(eng.BET_EDGE_BB / 2))
  assert.deepEqual(
    inBand.actions.map(a => a.frequency),
    inBand.actions.map(() => 0),
    'nothing is preferred inside the band'
  )
  assert.ok(inBand.actions.find(a => a.action === 'bet').ev > 0, 'the EV still favours the bet')

  const past = eng.solutionFromFoldEquity(bandEstimate(eng.BET_EDGE_BB + 0.5))
  assert.equal(past.actions.find(a => a.action === 'bet').frequency, 1, 'past the band the bet is the line')
  assert.equal(past.actions.find(a => a.action === 'check').frequency, 0)
})
