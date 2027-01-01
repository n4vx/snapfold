// The analysis code, compiled once so the tests can import it.
//
// src/lib is TypeScript and node:test is not, so something has to bridge them.
// esbuild is already here (it ships inside vite), which keeps `npm test` free of
// any new dependency — that matters for a tool the user runs on his own laptop.
//
// Same shape as buildEngine in server/analyze.mjs, including the React stub:
// report.ts reaches units.ts, which exports a hook nothing under test calls.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Everything the suite reaches for. Additions here are cheap; the bundle is cached. */
const ENTRY = `
export { capVerdict, gradeAction, debatableBandFor, solutionFromAdvice, EV_LOSS_DEBATABLE, EV_LOSS_MISTAKE } from './src/lib/solution'
export { judgeDecision } from './src/lib/report'
export {
  betEV, probAllFold, callerDistribution, checkEV, betCandidates,
  classifyBoard, continueAggregate, continueProfile, continuingRange,
  estimateFoldEquity, solutionFromFoldEquity, recommendsBet, edgeIsPrecise,
  explainFoldEquity, isMarginalBet, BET_EDGE_BB,
} from './src/lib/foldEquity'
export { classify, bettingRange, raisingRange, facingRanges, facingRangeLabel } from './src/lib/postflopRange'
export { applyVerdictOverrides, applyAllOverrides, OVERRIDABLE_SOURCES } from './src/lib/verdictOverride'
export { applyAllSolveVerdicts, applySolveVerdicts, solveDecision, verdictFromSolve, solvesByHand } from './src/lib/solveVerdict'
export { adjustRaiserRange } from './src/lib/opponentStats'
export { villainStats, villainRaises } from './src/lib/villains'
export { OPEN_RANGES, assumedRaiserRange } from './src/lib/gto'
export { postflopAdvice, preflopAdvice } from './src/lib/gto'
export { buildCoachContext } from './src/lib/coachContext'
export { buildReplay } from './src/lib/replay'
export { cardToInt } from './src/lib/cards'
export { computeEquityNode } from './src/lib/equityNode'
export { heroAliases, heroIn } from './src/lib/hero'
export { runoutOdds, improvementOuts, priceDecides } from './src/lib/odds'
export { positionsForHand, dealtIn } from './src/lib/replay'
export { buildReport } from './src/lib/report'
export { heroFacts } from './src/lessons/heroFacts'
export { pushFoldSpotFor } from './src/lib/nashSpot'
export { handStats, aggregate } from './src/lib/stats'
export { nightOf, sessionLabel, groupSessions, tournamentSession, SESSION_CUTOFF_HOUR } from './src/lib/session'
export { allEntries, entriesIn, findEntry, parseEntryId, entryIdOf, summaryEntries, summaryEntryFor } from './src/lib/tournamentEntry'
export { spaceRuns, tokenLuck, multiplierTable, tokenLevel, oddsFor, MIN_TOKENS } from './src/lib/spaceTokens'
export { mentionIndex, linkHands } from './src/lib/handMentions'
export { coachScopeForHand, coachScopeForHandIn } from './src/lib/scope'
export { sessionStats } from './src/lib/sessionStats'
export { isPopout } from './src/lib/nav'
export {
  formatOf, isModelled, handsInFormat, tallyFormats, excludedNote,
  FORMATS, FORMAT_ORDER, MODELLED_FORMATS, BENCH,
  gameOf, handsInGame, tallyGames, busiestGame, isGame, poolsIn, GAMES, GAME_ORDER,
} from './src/lib/gameFormat'
export { pushFoldStats, pushFoldLean, SPOT_FLOOR } from './src/lib/pushfoldStats'
export {
  statTrend, qualityTrend, byStreet, byStackDepth, handGrid, luckTrend,
  trendWindow, MIN_POINTS, monthlyProgress, monthlyMoney,
} from './src/lib/trends'
export { chartPosition, openRangeFor, pushRangeFor, describeOpener, describeRangePct } from './src/lib/gto'
export { tableSizeOf } from './src/lib/replay'
export { findLeaks } from './src/lib/stats'
export { shortHand, entryHeading, threadSubtitle, describeAction, handsTouched } from './src/lib/coachChat'
export { handCard, handCardText, handCardTitle, bbText } from './src/lib/handCard'
export { findMeasurements, isRecordedMeasurement, renderMeasurement, renderMeasurementInline, refusalFor, lessonRefusalFor } from './src/lib/measurements'
export { focusMetrics, FOCUS_METRICS } from './src/lib/sessionStats'
export { buildSpot, describeSpot, jammableSeats, seatLadder, parseRangeScope, rangeScope, TABLE_SIZES, MAX_JAM_BB } from './src/lib/rangeSpot'
export { LESSON_OUTLINES } from './src/lib/lessonOutlines'
export { buildSolveSpot, isRefusal, comboKey, defaultSizes, playersAtFlop, solveStartStreet } from './src/lib/solveSpot'
export { heroActionIndex } from './src/lib/solveRecord'
export { flopRanges, depthBucket, handLabel, FORCED_WEIGHT } from './src/lib/flopRanges'
export { readSolveFor, describeSolve, solveGrid, comboGridLabel, precisionPct, sizesText, MIXED_FREQ } from './src/lib/solveReading'
export { summarizeSolve } from './src/lib/solveRecord'
export { quizSpotAt, quizSpotFromCards, breakEvenPct, percentOf, asksForPrice, priceProblem, priceWorking, priceFacts, figureIn, hasPercent, PRICE_TOLERANCE } from './src/lib/quizSpot'
export { mistakesByStreet, mistakesByStack, goodByMonth, monthWindow, worstSlice, MIN_SLICE_DECISIONS, STACK_BUCKETS } from './src/lib/mistakeBreakdown'
`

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

/** Hash the sources so an edit rebuilds, and an unchanged tree does not. */
function sourceKey() {
  const h = crypto.createHash('sha1').update(ENTRY)
  const dir = path.join(ROOT, 'src', 'lib')
  for (const f of fs.readdirSync(dir).sort()) {
    if (f.endsWith('.ts')) h.update(f).update(fs.readFileSync(path.join(dir, f)))
  }
  return h.digest('hex').slice(0, 16)
}

let loaded = null

/**
 * Build to a private path, then rename into place.
 *
 * `node --test` runs each test file in its own process, in parallel. After any
 * edit to src/lib the cache key moves, so every one of them finds the bundle
 * missing and esbuilds to the SAME outfile at once — and some import it
 * half-written. That surfaced as two unrelated tests failing on a run where
 * only a hand-label regex had changed, and passing when run on their own:
 * the worst kind of red, because it points at innocent code.
 *
 * rename(2) is atomic within a filesystem, so a reader sees either the old
 * bundle or the complete new one, never a partial write.
 */
export async function engine() {
  if (loaded) return loaded
  const dir = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
  const outfile = path.join(dir, `test-engine-${sourceKey()}.mjs`)
  if (!fs.existsSync(outfile)) {
    const esbuild = await import('esbuild')
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${outfile}.${process.pid}.tmp`
    await esbuild.build({
      stdin: { contents: ENTRY, resolveDir: ROOT, loader: 'ts', sourcefile: 'test-engine.ts' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: tmp,
      plugins: [stubReact],
    })
    try {
      fs.renameSync(tmp, outfile)
    } catch {
      // Another process won the race and already put an identical bundle there.
      fs.rmSync(tmp, { force: true })
    }
  }
  loaded = await import(pathToFileURL(outfile).href)
  return loaded
}
