// The second range model (src/lib/rangeLine.ts): a postflop bettor read from
// his whole line rather than from the board alone.
//
// Pinned on the hand that started it — his ROCKET hand of 6 October 2026, where
// v1 read a passive small blind's flop lead, turn bet and river shove as a range
// that WIDENED street by street (24% → 36% → 50% of hands) and called the river
// fold a mistake at 42% against a 33% price — and on the properties that make
// the model what it is: the range narrows as he keeps betting, a bigger bet is
// a stronger range, a flat call is not any two cards, and a raise — check-raise
// included — is mostly the strong tier, which the showdowns said it was. Then
// the wiring: v2 must never move a v1 grade or the v1 grading key, either model
// can be published (v2 live, v1 the way back), and the coach reads v2 in words.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

import { gradingFiles, keyFor } from '../server/analyze.mjs'
import { gradeHands } from '../server/gradeHand.mjs'
import { parseHandFile } from '../server/parser.mjs'
import { functionDefines } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

const stubReact = {
  name: 'stub-react',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub-react' }))
    build.onLoad({ filter: /.*/, namespace: 'stub-react' }, () => ({
      contents: 'export const useEffect = () => {}; export const useState = () => []',
      loader: 'js',
    }))
  },
}

/** Bundle `contents` (a TS entry resolved from the repo root) and import it. */
async function bundle(contents, { define = {}, plugins = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-rangeline-'))
  const outfile = path.join(dir, 'entry.mjs')
  await esbuild.build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts', sourcefile: 'entry.ts' },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    define,
    plugins: [stubReact, ...plugins],
    logLevel: 'silent',
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The server's grading engine with v2 beside it — the two things grader.ts hands gradeHands. */
let built = null
const engine = async () => {
  if (!built) {
    built = await bundle(
      `export * from './online/lib/gradingEngine'\nexport * as rangeLine from './src/lib/rangeLine'\n` +
        `export { buildCoachContext } from './src/lib/coachContext'\nexport { fromCached } from './src/lib/analysisCache'\n`
    )
    await built.loadPreflopEquity(path.join(ROOT, 'public', 'preflop-equity.bin'))
  }
  return built
}

// ——————————————————————————————————————————————— the ROCKET hand

const ROCKET_NAME = '20261006_ROCKET(1132705817)_real_holdem_no-limit.txt'
const ROCKET = `Winamax Poker - Tournament "ROCKET" buyIn: 4.50€ + 0.50€ level: 12 - HandId: #5029196886812215028-61-1791320843 - Holdem no limit (160/700/1400) - 2026/10/06 21:07:23 UTC
Table: 'ROCKET(1132705817)#218' 6-max (real money) Seat #1 is the button
Seat 1: rioplays (80695, 5.50€ bounty)
Seat 2: asteroid4242 (45202, 2.50€ bounty)
Seat 3: cobalt88 (47273, 3€ bounty)
Seat 4: gravel31 (17960, 2.50€ bounty)
Seat 5: LeDragon0 (68836, 5€ bounty)
Seat 6: JadeGuppy (57160, 4€ bounty)
*** ANTE/BLINDS ***
asteroid4242 posts ante 160
cobalt88 posts ante 160
rioplays posts ante 160
gravel31 posts ante 160
LeDragon0 posts ante 160
JadeGuppy posts ante 160
asteroid4242 posts small blind 700
cobalt88 posts big blind 1400
Dealt to rioplays [As Jh]
*** PRE-FLOP ***
gravel31 folds
LeDragon0 folds
JadeGuppy folds
rioplays raises 1400 to 2800
asteroid4242 calls 2100
cobalt88 folds
*** FLOP *** [9d Js 4c]
asteroid4242 bets 2786
rioplays calls 2786
*** TURN *** [9d Js 4c][Qd]
asteroid4242 bets 8796
rioplays calls 8796
*** RIVER *** [9d Js 4c Qd][4d]
asteroid4242 bets 30660 and is all-in
rioplays folds
asteroid4242 collected 61784 from pot
*** SUMMARY ***
Total pot 61784 | No rake
Board: [9d Js 4c Qd 4d]
Seat 2: asteroid4242 (small blind) won 61784
`

/**
 * His read on the small blind, exactly as opponentReads() computed it from the
 * whole ROCKET file (128 hands): 31 hands, 35% VPIP, 6% PFR — passive. The
 * fixture is the one hand, so the read the rest of the file supplied is
 * supplied here.
 */
const ROCKET_READS = {
  asteroid4242: {
    name: 'asteroid4242',
    hands: 31,
    vpip: 35.483870967741936,
    pfr: 6.451612903225806,
    fieldVpip: 30.962343096234306,
    fieldPfr: 17.294281729428175,
    weight: 0.5535714285714286,
    rangeDial: 0.6529377880184332,
    bettingTilt: -0.5205933179723503,
    callDial: 1.0808397683397684,
    style: 'passive',
  },
}

const rocketHand = () => {
  const { hands } = parseHandFile(ROCKET, ROCKET_NAME)
  assert.equal(hands.length, 1)
  return hands[0]
}

test("v2 reads the ROCKET river shove as strong: well under the price, and narrowing every street", async () => {
  const eng = await engine()
  const hand = rocketHand()
  const reports = await gradeHands(eng, [hand], { reads: ROCKET_READS, v2: eng.rangeLine })
  const report = reports[hand.id]
  const facing = report.decisions.filter(d => d.boardLen >= 3 && d.toCall > 0)
  assert.deepEqual(facing.map(d => d.street), ['flop', 'turn', 'river'])

  const river = facing[2]
  const price = river.toCall / (river.pot + river.toCall)
  assert.ok(price > 0.32 && price < 0.34, `the river price is a third of the pot (${price})`)
  assert.ok(river.equityVsRange < 0.25, `v2 equity vs the shove is well under the price: ${river.equityVsRange}`)
  assert.equal(river.verdict, 'good', 'folding to it is right')
  assert.equal(river.solution.source, 'heuristic', 'still a heuristic grade — only the range moved')

  const b = river.rangeV2
  assert.equal(b.model, 'v2')
  assert.equal(b.playerType, 'passive')
  assert.match(b.preflop, /SB flat-call/)
  assert.equal(b.bluffShareUsed, 0.1, 'an all-in is held to the measured ~10% bluffs')
  assert.ok(Math.abs(b.bluff - 0.1) < 1e-3)
  assert.ok(b.strong > 0.7, `a passive player's third barrel is mostly strong hands: ${b.strong}`)

  const w = Object.fromEntries(b.widthByStreet.map(x => [x.street, x.width]))
  assert.ok(w.preflop > w.flop && w.flop > w.turn && w.turn > w.river, `narrows every street: ${JSON.stringify(w)}`)
  // and the label says so in words, not notation
  assert.equal(river.villainRange.name, 'line range')
})

test('a bigger bet is a stronger range on the same board and line', async () => {
  const eng = await engine()
  const make = riverBet => {
    const text = ROCKET.replace('asteroid4242 bets 30660 and is all-in', `asteroid4242 bets ${riverBet}`)
    const { hands } = parseHandFile(text, ROCKET_NAME)
    return hands[0]
  }
  const pot = 31124 // what was in the middle when he bet the river
  const breakdown = bet => {
    const hand = make(bet)
    const snaps = eng.buildReplay(hand)
    const step = snaps.findIndex(s => s.isHeroDecision && s.street === 'river')
    const hero = hand.heroCards.map(eng.cardToInt)
    return eng.rangeLine.lineRange(hand, snaps, step, 'asteroid4242', hero, {}).breakdown
  }
  // 30% of the pot against nearly all of it, just short of his 30,660 stack so
  // that neither is an all-in and only the size differs
  const small = breakdown(Math.round(pot * 0.3))
  const big = breakdown(30000)
  assert.ok(big.betFraction > small.betFraction * 2)
  assert.ok(big.strong > small.strong, `bigger bet, more strong hands: ${big.strong} vs ${small.strong}`)
  assert.ok(big.medium < small.medium, `bigger bet, fewer medium hands: ${big.medium} vs ${small.medium}`)
  const total = x => x.widthByStreet.at(-1).width
  assert.ok(total(big) < total(small), 'and fewer hands overall')
})

test('a small-blind flat call is not any two cards', async () => {
  const eng = await engine()
  const hand = rocketHand()
  const snaps = eng.buildReplay(hand)
  const step = snaps.findIndex(s => s.isHeroDecision && s.street === 'flop')
  const start = eng.rangeLine.preflopStart(hand, snaps, step, 'asteroid4242', ROCKET_READS)
  assert.match(start.label, /^SB flat-call vs an open/)
  assert.ok(!start.weights.get('72o'), '72o is not in his flatting range')
  assert.ok(!start.weights.get('83o'), 'nor 83o')
  // a passive player flats aces some of the time rather than always 3-betting them
  assert.ok(start.weights.get('AA') > 0 && start.weights.get('AA') < 1)
  assert.equal(start.weights.get('KJs'), 1)

  const hero = hand.heroCards.map(eng.cardToInt)
  const { combos } = eng.rangeLine.lineRange(hand, snaps, step, 'asteroid4242', hero, ROCKET_READS)
  const is72o = ([a, b]) => {
    const r = [a >> 2, b >> 2].sort()
    return r[0] === 0 && r[1] === 5 && (a & 3) !== (b & 3)
  }
  assert.ok(combos.length > 0)
  assert.ok(!combos.some(is72o), 'and nothing downstream puts it back')
})

/**
 * The ROCKET table with the turn played as a check-raise all in: he checks
 * the flop and calls, checks the turn and shoves over hero's bet.
 *
 * Raises were v2's one clear weakness against showdowns (116 postflop raises:
 * hero's true equity 34%, v2 said 45%; the 54 not all in, 26% against 42%) —
 * a raise was read as merely a big bet, draws and middle pairs and all.
 */
const CHECK_RAISE = ROCKET.replace(
  /\*\*\* FLOP \*\*\*[\s\S]*?\*\*\* SUMMARY \*\*\*/,
  `*** FLOP *** [9d Js 4c]
asteroid4242 checks
rioplays bets 2786
asteroid4242 calls 2786
*** TURN *** [9d Js 4c][Qd]
asteroid4242 checks
rioplays bets 8796
asteroid4242 raises 30660 to 39456 and is all-in
rioplays folds
asteroid4242 collected 36980 from pot
*** SUMMARY ***`
)

test('a turn check-raise all in is mostly strong hands', async () => {
  const eng = await engine()
  const { hands } = parseHandFile(CHECK_RAISE, ROCKET_NAME)
  const hand = hands[0]
  const snaps = eng.buildReplay(hand)
  const step = snaps.findIndex(s => s.isHeroDecision && s.street === 'turn' && s.action?.type === 'fold')
  assert.ok(step > 0, 'the fixture reaches hero facing the check-raise')
  const hero = hand.heroCards.map(eng.cardToInt)
  for (const reads of [ROCKET_READS, {}]) {
    const b = eng.rangeLine.lineRange(hand, snaps, step, 'asteroid4242', hero, reads).breakdown
    assert.match(b.line, /checks · raises|checks · all-in/)
    assert.ok(b.strong >= 0.7, `a check-raise is the strong tier: ${JSON.stringify(b)}`)
    assert.ok(b.draws < 0.15 && b.medium < 0.1, `few draws and middle pairs: ${b.draws} / ${b.medium}`)
    assert.equal(b.bluffShareUsed, 0.09, 'raises bluff 6 times in 68')
  }
  // and graded through the real routine, top pair is a fold to it
  const graded = await gradeHands(eng, [hand], { reads: ROCKET_READS, v2: eng.rangeLine })
  const d = graded[hand.id].decisions.find(x => x.step === step)
  assert.ok(d.equityVsRange < d.toCall / (d.pot + d.toCall), `top pair folds to it: ${d.equityVsRange}`)
})

test('the coach reads a v2 decision in words, with nothing missing', async () => {
  const eng = await engine()
  const hand = rocketHand()
  const graded = await gradeHands(eng, [hand], { reads: ROCKET_READS, v2: eng.rangeLine })
  // through JSON and fromCached, the way the site hands a stored report over
  const report = eng.fromCached(JSON.parse(JSON.stringify(graded[hand.id])))
  const text = eng.buildCoachContext({ hand, snaps: eng.buildReplay(hand), report, profile: null })
  assert.match(text, /vs line range: 15\.5%/)
  assert.match(text, /line range assumed = read from his whole hand — SB flat-call/)
  assert.doesNotMatch(text, /undefined|NaN|\[object Object\]/)
})

test('v1 grades are untouched when v2 is not asked for', async () => {
  const eng = await engine()
  const hand = rocketHand()
  const v1 = await gradeHands(eng, [hand], { reads: ROCKET_READS })
  const again = await gradeHands(eng, [hand], { reads: ROCKET_READS, v2: null })
  assert.equal(JSON.stringify(v1), JSON.stringify(again))
  const decisions = v1[hand.id].decisions
  assert.ok(decisions.every(d => !('rangeV2' in d)), 'no v2 field leaks into a v1 report')
  assert.ok(decisions.filter(d => d.boardLen >= 3 && d.toCall > 0).every(d => d.villainRange.name === 'betting range'))
})

// ——————————————————————————————————————————————— wiring

const rel = files => files.map(f => path.relative(ROOT, f))

test('the v1 grading key does not cover the v2 model, and v2 covers everything v1 does', () => {
  const v1 = rel(gradingFiles('v1').files)
  const v2 = rel(gradingFiles('v2').files)
  assert.ok(!v1.includes('src/lib/rangeLine.ts'), 'a v2 edit must not make v1 grades stale')
  assert.ok(v2.includes('src/lib/rangeLine.ts'))
  assert.deepEqual(v1.filter(f => !v2.includes(f)), [], 'v2 is v1 plus its own files')
  // the per-hand grading steps count for both — they used to count for neither
  assert.ok(v1.includes('server/gradeHand.mjs'))
  assert.ok(v2.includes('server/gradeHand.mjs'))
  assert.notEqual(keyFor('v1'), keyFor('v2'))
  assert.throws(() => keyFor('v3'))

  // and v2 stays out of the v1 engine list on both machines
  const mac = fs.readFileSync(path.join(ROOT, 'server', 'analyze.mjs'), 'utf8')
  const entry = /const ENGINE_ENTRY = `([\s\S]*?)`/.exec(mac)[1]
  assert.ok(!entry.includes('rangeLine'))
  assert.ok(!fs.readFileSync(path.join(ROOT, 'online', 'lib', 'gradingEngine.ts'), 'utf8').includes('rangeLine'))
})

test('the build stamps both keys into the server', async () => {
  const grader = await bundle(`export * from './online/lib/grader'\n`, { define: functionDefines() })
  assert.equal(grader.GRADING_KEYS.v1, keyFor('v1'))
  assert.equal(grader.GRADING_KEYS.v2, keyFor('v2'))
})

test('the server publishes either model — v2 live, v1 for rollback', async () => {
  // Storage stubbed to throw: reaching it is how we know publish was not refused.
  const noStore = {
    name: 'no-store',
    setup(build) {
      // `/store`: the grading lives in online/lib/gradeRun.ts, which imports './store'.
      build.onResolve({ filter: /\/store$/ }, () => ({ path: 'store', namespace: 'no-store' }))
      build.onLoad({ filter: /.*/, namespace: 'no-store' }, () => ({
        contents: [
          'listGraded', 'readAllGraded', 'readGraded', 'readPayload', 'saveGraded', 'saveGradedPart', 'savePayload',
          'startJob', 'finishJob', 'listOpenJobs', 'jobsFor',
          'listHistoryFiles', 'historyFileKey', 'readHistoryFile',
          'findUserById', 'touchUser', 'acquireLease', 'releaseLease', 'addUsedToday', 'usedToday',
        ].map(n => `export const ${n} = async () => { throw new Error('storage touched') }`).join('\n') +
          `\nexport const OWNER_DATA_ID = 'me'\nexport const asDataId = v => v`,
        loader: 'js',
      }))
    },
  }
  const route = await bundle(`export { default } from './online/functions/grade'\n`, {
    define: functionDefines(),
    plugins: [noStore],
  })
  const answer = async body => {
    let status = 0
    let json = null
    const res = {
      status(s) { status = s; return this },
      json(j) { json = j; return this },
    }
    // His account, as the build's guard would have pinned it.
    const req = { method: 'POST', body }
    Object.defineProperty(req, Symbol.for('snapfold.account'), { value: { userId: null, dataId: 'me', owner: true } })
    await route.default(req, res)
    return { status, json }
  }
  for (const model of ['v2', 'v1']) {
    const r = await answer({ action: 'publish', model })
    assert.equal(r.status, 500, `${model} publish goes on to storage`)
    assert.match(r.json.error, /storage touched/)
  }
  const unknown = await answer({ action: 'publish', model: 'v3' })
  assert.equal(unknown.status, 400)
})
