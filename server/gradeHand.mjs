// Grading one hand, and one history file's worth of hands — the single
// definition both graders run.
//
// There are two graders now. server/analyze.mjs runs on his Mac, in worker
// threads, against an engine it esbuilds on demand; online/functions/grade.ts
// runs on Vercel, in-process, against an engine compiled at build time
// (online/lib/gradingEngine.ts). Both hand their engine in as a parameter and
// both call into this file, because the alternative — the routine copied into
// the function — is two graders that agree on the day they are written and on
// no day after. The comparison script (scripts/compare-grades.mjs) only means
// something while there is one routine to compare.
//
// Nothing here may touch the filesystem, a worker or the network: it runs inside
// a worker thread on the Mac and inside a serverless function online.

/**
 * Deliberately the browser's number (see fillReportEquities), so a precomputed
 * report is the same estimate the app would have reached on its own rather than
 * a differently-noisy one. Raising it is nearly free per hand — the cost is paid
 * once, not on every page load — but it does change every stored equity, so it
 * belongs behind a flag rather than in the default.
 */
export const DEFAULT_ITERS = 8000

/**
 * Stable RNG seed for one simulation.
 *
 * The equity sims are sampled, so a stored number is only worth storing if
 * re-running the same hand reproduces it exactly. equityWorker's default seed is
 * a per-session request counter, which makes results depend on call order —
 * useless here. Derive it from the hand id and the snapshot step instead.
 *
 * Kept to 21 bits because makeRng computes `seed * 2654435761 + 1`, which stays
 * exact in a double only below ~2^22.
 */
export function seedFor(handId, kind, step) {
  const s = `${handId}|${kind}|${step}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 11
}

const randoms = n => Array.from({ length: n }, () => ({ random: true }))

/**
 * One hand, start to finish: the report the browser only reaches after all its
 * async work has landed.
 *
 * `v2` is the second range model's module (src/lib/rangeLine.ts), or null for
 * v1. Handed in rather than imported for the same reason the engine is: this
 * file runs against two differently-compiled copies of src/lib. Null takes the
 * v1 path untouched — the Mac never passes it — so a v1 grade is byte-for-byte
 * what it was before v2 existed.
 *
 * The order and the conditions mirror fillReportEquities in src/lib/report.ts
 * exactly — solved spots first, then equity with the postflop re-advise, then
 * street equity, then the tallies. Two grading paths that can drift apart is the
 * one thing this must not become; if that function changes, change this with it
 * and bump ANALYSIS_VERSION.
 */
export async function analyseHand(eng, hand, iters, reads, v2 = null) {
  const snaps = eng.buildReplay(hand)
  const report = eng.buildReport(hand, snaps, reads)
  const heroInts = hand.heroCards ? hand.heroCards.map(eng.cardToInt) : null
  // no hole cards, nothing to simulate — fillReportEquities bails here too
  if (!heroInts) return eng.toCached(report)

  const decisions = report.decisions

  // Solved spots first. A nash solution replaces the chart guidance outright, and
  // the equity pass below only rebuilds advice that is *still* heuristic — so
  // running these the other way round would let a re-advise overwrite a solve.
  for (const d of decisions) {
    let g = null
    try {
      g = await eng.nashGradeFor(hand, snaps, d)
    } catch {
      g = null // unsolvable spot or no table — keep the chart guidance
    }
    if (g) {
      d.solution = g.solution
      d.verdict = g.verdict
      d.evLoss = g.evLoss
      // Same replacement as src/lib/report.ts, at the same point: a solved
      // verdict must not be shown beside the chart sentence it contradicts.
      d.advice = eng.adviceFromSolution(g.solution, d.advice)
    }
  }

  for (const d of decisions) {
    const prev = snaps[d.step - 1]
    const board = prev.board.map(eng.cardToInt)
    const nRandom = Math.min(d.opponents, eng.SIM_VILLAIN_CAP)
    if (nRandom <= 0) continue // hero is the only one left; also skips the range sim

    const r = await eng.computeEquityNode(
      heroInts, board, randoms(nRandom), iters, seedFor(hand.id, 'd', d.step)
    )
    d.equity = r.equity

    // buildReport ran before any equity existed, so postflop advice fell back to
    // "compare your equity to the price" — which grades as debatable even for an
    // obvious fold. Now there is a number, so ask again.
    // Same rule as src/lib/report.ts: facing a bet, grade on the betting-range
    // number, not "vs random". Kept byte-identical in intent to the browser —
    // a cached verdict that differs from a live one defeats the whole cache.
    let facingBet = null
    if (d.boardLen >= 3 && d.toCall > 0) {
      // Same list off the same stored field as src/lib/report.ts — everyone who
      // put chips in this street, each on the range their action earns — so the
      // two paths read the one lineup rather than each deriving one.
      const lineup = d.lineup?.length
        ? d.lineup
        : [{ player: d.read?.name ?? '', role: 'bet', tilt: d.read?.bettingTilt ?? 0 }]
      // The second range model, when this run is grading with it: the aggressor
      // read from his whole line (src/lib/rangeLine.ts) instead of from this
      // board alone. Same shape back, same seed below, so the only thing that
      // can differ from a v1 grade of the same hand is the range itself.
      const line = v2
        ? v2.facingRangesV2(hand, snaps, d.step, board, heroInts, lineup.slice(0, eng.SIM_VILLAIN_CAP), reads)
        : null
      const { ranges, lead } = line ?? eng.facingRanges(board, heroInts, lineup.slice(0, eng.SIM_VILLAIN_CAP))
      const rb = await eng.computeEquityNode(
        heroInts,
        board,
        [
          ...ranges.map(combos => ({ combos })),
          ...randoms(Math.min(Math.max(d.opponents - ranges.length, 0), eng.SIM_VILLAIN_CAP - ranges.length)),
        ],
        iters,
        seedFor(hand.id, 'b', d.step)
      )
      facingBet = rb.equity
      d.equityVsRange = rb.equity
      // Prose, not notation, and the same words src/lib/report.ts writes — see
      // the comment there. An empty string here is what handed the coach
      // "betting range assumed = " and let it conclude the equity beside it was
      // computed against nothing. The equity was always real; the label was not.
      d.villainRange = line?.label
        ? line.label
        : lead ? eng.facingRangeLabel(lead, lineup.slice(1, ranges.length).map(o => o.role)) : null
      if (v2) d.rangeV2 = line?.breakdown ?? null
    }

    // What betting is worth, where nobody has bet yet. Same estimator and the
    // same stored spot as src/lib/report.ts — only the equity closure differs,
    // and this one is seeded so a re-run reproduces the number exactly.
    let fe = null
    if (d.foldEquitySpot && d.solution.source === 'heuristic') {
      fe = await eng.estimateFoldEquity(
        { ...d.foldEquitySpot, eqVsRange: r.equity },
        async (villains, tag) =>
          (
            await eng.computeEquityNode(
              heroInts, board, villains, iters, seedFor(hand.id, `fe:${tag}`, d.step)
            )
          ).equity
      )
      d.foldEquity = fe
    }

    if (d.reAdvise && d.solution.source === 'heuristic') {
      const advice = d.reAdvise(facingBet ?? r.equity, fe)
      const solution = fe ? eng.solutionFromFoldEquity(fe) : eng.solutionFromAdvice(advice)
      const grade = eng.gradeAction(solution, eng.actionKindOf(d.actionType, d.allIn))
      d.advice = advice
      d.solution = solution
      d.evLoss = grade.evLoss
      // capVerdict on the fallback too — judgeDecision knows nothing about
      // sources and would hand an ev-estimate a `mistake`. Mirrors report.ts.
      d.verdict = grade.graded
        ? grade.verdict
        : eng.capVerdict(eng.judgeDecision(advice.tone, d.actionType, d.allIn), solution.source)
    }

    // A betting range is not notation and must never reach the parser:
    // `rangeToCombos` returns undefined for it and the hand dies with "undefined
    // is not iterable". `facingBet != null` is exactly that case, and it is the
    // same guard src/lib/report.ts uses — mirror it rather than inventing a
    // second test.
    //
    // This used to key off the range string being EMPTY, which worked only
    // because the label was missing. Filling the label in — so the coach stopped
    // being handed "betting range assumed = " — silently re-opened the crash and
    // took 199 hands out of the analysis with it. Emptiness was load-bearing;
    // now nothing is.
    if (!d.villainRange || facingBet != null) continue
    const combos = eng.rangeToCombos(eng.cachedRange(d.villainRange.range))

    // Heads-up preflop against a range is a table lookup, not a simulation: exact,
    // instant, and free of the sampling noise the pot-odds line is compared
    // against. The table is already loaded (runWorker in server/analyze.mjs, and
    // online/lib/grader.ts), so unlike the browser there is nothing to await here.
    if (d.boardLen === 0 && d.committedOpponents === 1) {
      let exact = null
      try {
        exact = eng.equityVsRange([heroInts[0], heroInts[1]], combos)?.equity ?? null
      } catch {
        exact = null // fall through to the simulation
      }
      if (exact != null) {
        d.equityVsRange = exact / 100
        continue
      }
    }

    const rangeVillains = [
      { combos },
      ...randoms(Math.min(Math.max(d.committedOpponents - 1, 0), eng.SIM_VILLAIN_CAP - 1)),
    ]
    const r2 = await eng.computeEquityNode(
      heroInts, board, rangeVillains, iters, seedFor(hand.id, 'r', d.step)
    )
    d.equityVsRange = r2.equity
  }

  for (const se of report.streetEquity) {
    const board = snaps[se.step].board.map(eng.cardToInt)
    const n = Math.min(se.opponents, eng.SIM_VILLAIN_CAP)
    if (n <= 0) continue
    const r = await eng.computeEquityNode(
      heroInts, board, randoms(n), iters, seedFor(hand.id, 's', se.step)
    )
    se.equity = r.equity
  }

  // verdicts moved under both the solves and the re-advise, so the counts must follow
  report.mistakes = decisions.filter(d => d.verdict === 'mistake').length
  report.debatable = decisions.filter(d => d.verdict === 'debatable').length
  return eng.toCached(report)
}

/**
 * `{ handId: CachedReport }` in the order the hands appear in the file, failures
 * left out.
 *
 * Input order rather than completion order: object key order survives
 * JSON.stringify, so without this the same file writes different bytes
 * depending on how the threads happened to be scheduled, and "did the analysis
 * actually change?" stops being a diff away. A missing key is already a
 * well-defined "not graded" — the client computes that one hand itself.
 */
export function reportsInOrder(hands, results) {
  const out = {}
  results.forEach((report, i) => { if (report) out[hands[i].id] = report })
  return out
}

/**
 * The per-hand reads for one file: once for the file, not once per hand.
 *
 * The reads are a property of the tournament, and every hand must model an
 * opponent the same way whichever worker — or whichever request — grades it.
 */
export const readsFor = (eng, hands) => eng.opponentReads(hands)

/**
 * One file's hands, graded one after another on this thread.
 *
 * The server's path. Same contract as analyseHistoryFile in server/analyze.mjs —
 * same reads, same order, a hand that throws reported and left out rather than
 * failing the file — minus the worker pool, which a serverless function has no
 * use for: it has one request to answer and nothing else to stay responsive to.
 *
 * `opts.v2` grades with the second range model; see analyseHand.
 *
 * `opts.from` / `opts.to` grade only the hands at those indexes (`to`
 * exclusive), so one long tournament can be graded by several requests, each
 * inside a function's time limit. The reads still come from EVERY hand in the
 * file: they are a property of the tournament, and a part that read its
 * opponents off its own forty hands would model them differently from the whole
 * file and grade differently with it. Seeds are per hand id already, so the
 * parts merged in order are byte for byte the file graded whole.
 *
 * The engine's preflop table must already be loaded. The exact heads-up lookup
 * reads it synchronously and quietly falls back to a simulation without it,
 * which would be a different number rather than an error.
 */
export async function gradeHands(eng, hands, opts = {}) {
  if (!hands.length) return {}
  const iters = opts.iters ?? DEFAULT_ITERS
  const reads = opts.reads ?? readsFor(eng, hands)
  const from = Math.max(0, opts.from ?? 0)
  const to = Math.min(hands.length, opts.to ?? hands.length)
  const results = new Array(hands.length)
  for (let i = from; i < to; i++) {
    const started = Date.now()
    let ok = true
    try {
      results[i] = await analyseHand(eng, hands[i], iters, reads, opts.v2 ?? null)
    } catch (err) {
      ok = false
      opts.onError?.({ id: hands[i].id ?? null, message: String(err && err.stack ? err.stack : err) })
    }
    opts.onProgress?.({ done: i + 1 - from, total: to - from, index: i, id: hands[i].id, ms: Date.now() - started, ok })
  }
  return reportsInOrder(hands.slice(from, to), results.slice(from, to))
}
