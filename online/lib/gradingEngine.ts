// The grader's engine, compiled at build time instead of at request time.
//
// server/analyze.mjs builds this exact set of exports by running esbuild over
// ENGINE_ENTRY and importing the result into worker threads. A serverless
// function can do neither — read-only disk, and a cold start too often to pay
// for a compile — so the same list is imported normally here and bundled into
// api/grade.js by scripts/build-functions.mjs.
//
// Two spellings of one list, like online/lib/engine.ts and the coach's. A name
// missing here fails the first hand that reaches for it, and since a hand that
// throws is reported and skipped rather than failing the file, that would look
// like a handful of ungraded hands rather than a broken grader — so
// test/gradeOnline.test.mjs holds the two lists to each other.
export { buildReport, judgeDecision, SIM_VILLAIN_CAP } from '../../src/lib/report'
export { buildReplay } from '../../src/lib/replay'
export { cardToInt } from '../../src/lib/cards'
export { computeEquityNode } from '../../src/lib/equityNode'
export { facingRanges, facingRangeLabel } from '../../src/lib/postflopRange'
export { opponentReads } from '../../src/lib/opponentStats'
export { estimateFoldEquity, solutionFromFoldEquity } from '../../src/lib/foldEquity'
export { equityVsRange, loadPreflopEquity } from '../../src/lib/preflopEquity'
export { rangeToCombos } from '../../src/lib/ranges'
export { cachedRange } from '../../src/lib/gto'
export { nashGradeFor } from '../../src/lib/nashSpot'
export { solutionFromAdvice, gradeAction, actionKindOf, adviceFromSolution, capVerdict } from '../../src/lib/solution'
export { toCached, isFresh, ANALYSIS_VERSION } from '../../src/lib/analysisCache'
