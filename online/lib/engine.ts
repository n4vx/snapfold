// The coach's engine, compiled at build time instead of at request time.
//
// server/coach/data.mjs builds this exact set of exports by running esbuild over
// src/lib and caching the bundle under node_modules. That is the right trick on a
// laptop and an impossible one in a serverless sandbox, where the filesystem is
// read-only and every cold start would pay the cost again.
//
// So the same list is imported normally here and bundled once by
// scripts/build-functions.mjs, then handed to setEngine(). If ENGINE_ENTRY in
// data.mjs gains an export, this must gain it too — they are two spellings of one
// list, and the coach will fail at the exact tool that needed the missing one.
export { heroFacts, REG } from '../../src/lessons/heroFacts'
export { handStats, aggregate, findLeaks } from '../../src/lib/stats'
export { handCard } from '../../src/lib/handCard'
export { findMeasurements, isRecordedMeasurement, renderMeasurement, renderMeasurementInline, refusalFor, lessonRefusalFor } from '../../src/lib/measurements'
export { buildCoachContext, buildHeroProfile } from '../../src/lib/coachContext'
export { buildReplay, positionsForHand } from '../../src/lib/replay'
export { buildReport } from '../../src/lib/report'
export { fromCached } from '../../src/lib/analysisCache'
export { applyVerdictOverrides, applyAllOverrides, OVERRIDABLE_SOURCES } from '../../src/lib/verdictOverride'
export { applyAllSolveVerdicts } from '../../src/lib/solveVerdict'
export { villainStats, villainRaises } from '../../src/lib/villains'
export { groupSessions, sessionIdOf, sessionLabel, nightOf, tournamentSession } from '../../src/lib/session'
export { allEntries, entriesIn, findEntry, parseEntryId, entryIdOf, summaryEntries, summaryEntryFor } from '../../src/lib/tournamentEntry'
export { sessionStats, scoreFocus, focusMetrics, FOCUS_METRICS } from '../../src/lib/sessionStats'
export { resolveAmounts } from '../../src/lib/adviceText'
export { BENCH, gameOf } from '../../src/lib/gameFormat'
export { STAT } from '../../src/lib/statNames'
export {
  solveRange,
  describeSpot,
  jammableSeats,
  seatLadder,
  parseRangeScope,
  rangeScope,
  TABLE_SIZES,
  MAX_JAM_BB,
} from '../../src/lib/rangeSpot'
// The solver needs the 585KB equity table, which is a file on disk here rather
// than a fetch — see vercel.json's includeFiles, without which this resolves to
// nothing and the range tool is the only thing that fails.
export { loadPreflopEquity } from '../../src/lib/preflopEquity'
// What each coded lesson teaches, for the coach's quiz mode.
export { LESSON_OUTLINES } from '../../src/lib/lessonOutlines'
// The on-demand postflop solver: what a decision would be solved as (or why it
// cannot be), and a stored solve read back — for solve_spot and read_solve.
export { buildSolveSpot, isRefusal } from '../../src/lib/solveSpot'
export { readSolveFor, describeSolve } from '../../src/lib/solveReading'
// A multiple-choice quiz question's spot and price check (quiz_question).
export { quizSpotAt, quizSpotFromCards, breakEvenPct, percentOf, asksForPrice, priceProblem, priceWorking, priceFacts, figureIn, hasPercent, PRICE_TOLERANCE } from '../../src/lib/quizSpot'
