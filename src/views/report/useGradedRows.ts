// Every graded hero decision in a set of hands, with every grade that applies.
//
// Moved here, unchanged, from TournamentReport when the report gained a second
// screen over the same rows — the Close calls review. Both read this one hook,
// so the review cannot list a decision the report counts as good, or miss one
// it counts as close. The order grades are applied in matters and is the same
// as it always was: the precomputed report, then a live re-advise or a solve
// that lands in the browser, then his and the coach's corrections last.
import { useEffect, useMemo, useState } from 'react'
import type { HistoryData, Hand } from '../../lib/types'
import type { Snapshot } from '../../lib/replay'
import { buildReplay } from '../../lib/replay'
import { buildReport, judgeDecision, type DecisionPoint, type HandReport } from '../../lib/report'
import { actionKindOf, adviceFromSolution, capVerdict, gradeAction, solutionFromAdvice } from '../../lib/solution'
import { nashGradeFor, type NashGrade } from '../../lib/nashSpot'
import { computeEquity } from '../../lib/equity'
import { readsByTournament } from '../../lib/opponentStats'
import { estimateFoldEquity, solutionFromFoldEquity } from '../../lib/foldEquity'
import { cardToInt } from '../../lib/cards'
import { analysisNote, useAllSolves, useAllVerdictOverrides, useAnalysisReports, useAnalysisStatus } from '../../lib/api'
import { overrideDecision } from '../../lib/verdictOverride'
import { solveDecision } from '../../lib/solveVerdict'
import { oldestGrading } from '../../lib/gradingVersion'

export interface Row {
  /** `<hand id>#<step>` — stable across regrades, the key a review mark uses too. */
  key: string
  hand: Hand
  snaps: Snapshot[]
  d: DecisionPoint
  pos: string | null
  equity: number | null
  /** its report came precomputed — nothing below may recompute it */
  cached: boolean
}

export interface Analysis {
  hand: Hand
  snaps: Snapshot[]
  report: HandReport
  cached: boolean
}

export type GradeKey = 'good' | 'debatable' | 'mistake'

const STREET_ORDER = ['preflop', 'flop', 'turn', 'river']

/** Play order: the hand, then the street inside it. */
export function byPlayOrder(a: Row, b: Row): number {
  return (
    a.hand.timestamp.localeCompare(b.hand.timestamp) ||
    a.hand.index - b.hand.index ||
    STREET_ORDER.indexOf(a.d.street) - STREET_ORDER.indexOf(b.d.street) ||
    a.d.step - b.d.step
  )
}

export function useGradedRows(data: HistoryData) {
  const analysisStatus = useAnalysisStatus()
  const handIds = useMemo(() => data.hands.map(h => h.id), [data])
  // A precomputed report is final — verdicts, equities and solves all landed on
  // the server. Where one exists it replaces the synchronous skeleton outright,
  // and every async pass below skips that hand.
  const precomputed = useAnalysisReports(handIds)
  const reads = useMemo(() => readsByTournament(data.hands), [data])
  const analyses: Analysis[] = useMemo(
    () =>
      data.hands.map((h, i) => {
        const snaps = buildReplay(h)
        const cached = precomputed[i] ?? null
        return {
          hand: h,
          snaps,
          report: cached ?? buildReport(h, snaps, reads.get(h.file)),
          cached: cached != null,
        }
      }),
    [data, precomputed, reads]
  )

  const baseRows: Row[] = useMemo(() => {
    const rows: Row[] = []
    for (const a of analyses) {
      for (const d of a.report.decisions) {
        rows.push({
          key: `${a.hand.id}#${d.step}`,
          hand: a.hand,
          snaps: a.snaps,
          d,
          pos: a.report.heroPosition,
          equity: null,
          cached: a.cached,
        })
      }
    }
    return rows
  }, [analyses])

  type Regrade = { advice: DecisionPoint['advice']; solution: DecisionPoint['solution']; verdict: DecisionPoint['verdict']; evLoss: number | null }
  const [equities, setEquities] = useState<Map<string, number>>(new Map())
  const [regrades, setRegrades] = useState<Map<string, Regrade>>(new Map())

  // stream equities in: mistakes first, then close calls, then the rest
  useEffect(() => {
    let cancelled = false
    setEquities(new Map())
    setRegrades(new Map())
    const order = { mistake: 0, debatable: 1, good: 2 }
    // Filtered before the budget, not after: a session that is fully precomputed
    // runs no simulations at all, and a half-analysed one spends its 150 on the
    // hands that actually need them.
    const queue = baseRows
      .filter(r => !r.cached)
      .sort((a, b) => order[a.d.verdict] - order[b.d.verdict])
      .slice(0, 150)
    ;(async () => {
      for (const row of queue) {
        if (cancelled) return
        const heroInts = row.hand.heroCards?.map(cardToInt)
        if (!heroInts || row.d.opponents === 0) continue
        const board = row.hand.board.slice(0, row.d.boardLen).map(cardToInt)
        const villains = Array.from({ length: Math.min(row.d.opponents, 4) }, () => ({ random: true as const }))
        const r = await computeEquity(heroInts, board, villains, 8000)
        if (cancelled) return
        setEquities(prev => new Map(prev).set(row.key, r.equity))

        // Postflop advice is built before any equity exists, so it falls back to
        // "compare your equity to the price" and grades as debatable even for an
        // obvious fold. Now that there's a number, ask again — same regrade the
        // Replayer does, so the two screens can't disagree.
        //
        // This is the THIRD call site of the re-advise, alongside src/lib/report.ts
        // and server/analyze.mjs. It is gated on `!cached`, and an ANALYSIS_VERSION
        // bump makes every hand uncached at once — so the path that looks rare is
        // the path everything takes right after a change.
        const d = row.d
        if (d.reAdvise && d.solution.source === 'heuristic') {
          let fe = null
          if (d.foldEquitySpot) {
            fe = await estimateFoldEquity(
              { ...d.foldEquitySpot, eqVsRange: r.equity },
              async villains => (await computeEquity(heroInts, board, villains, 8000)).equity
            )
            if (cancelled) return
          }
          const advice = d.reAdvise(r.equity, fe)
          const solution = fe ? solutionFromFoldEquity(fe) : solutionFromAdvice(advice)
          const g = gradeAction(solution, actionKindOf(d.actionType, d.allIn))
          // capVerdict on the fallback too — see report.ts and analyze.mjs.
          const verdict = g.graded
            ? g.verdict
            : capVerdict(judgeDecision(advice.tone, d.actionType, d.allIn), solution.source)
          setRegrades(prev => new Map(prev).set(row.key, { advice, solution, verdict, evLoss: g.evLoss }))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [baseRows])

  // Solved spots re-grade on EV loss. They stream in, so patch the rows in one
  // place and let counts, sections, row colours and the hand chips all follow.
  const [nash, setNash] = useState<Map<string, NashGrade>>(new Map())
  useEffect(() => {
    let cancelled = false
    setNash(new Map())
    ;(async () => {
      // Let first paint and the equity stream get clear air first — solving is
      // seconds of arithmetic and it was making the whole page feel stuck.
      await new Promise(r => setTimeout(r, 400))
      const order = { mistake: 0, debatable: 1, good: 2 }
      const queue = analyses
        .filter(a => !a.cached) // already solved on the server
        .flatMap(a => a.report.decisions.map(d => ({ a, d })))
        .sort((x, y) => order[x.d.verdict] - order[y.d.verdict])
      for (const { a, d } of queue) {
        if (cancelled) return
        let g: NashGrade | null = null
        try {
          g = await nashGradeFor(a.hand, a.snaps, d)
        } catch {
          g = null
        }
        if (cancelled) return
        if (g) setNash(prev => new Map(prev).set(`${a.hand.id}#${d.step}`, g!))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [analyses])

  const overrides = useAllVerdictOverrides()
  const solves = useAllSolves()
  const rows: Row[] = useMemo(
    () =>
      baseRows.map(r => {
        const g = nash.get(r.key)
        // advice moves with the verdict, or a solved call reads as "fold".
        if (g)
          return {
            ...r,
            d: {
              ...r.d,
              verdict: g.verdict,
              evLoss: g.evLoss,
              solution: g.solution,
              advice: adviceFromSolution(g.solution, r.d.advice),
            },
          }
        const re = regrades.get(r.key)
        const row = re ? { ...r, d: { ...r.d, ...re } } : r
        // Last, so a live regrade landing cannot undo a verdict he agreed to
        // change. Cached rows already carry it; applying it twice is a no-op.
        // Then a solve he ran, which outranks both (solveVerdict.ts). Idempotent too.
        const o = overrides.get(r.hand.id)?.find(x => x.step === r.d.step)
        const d = solveDecision(o ? overrideDecision(row.d, o) : row.d, solves.get(r.hand.id))
        return d === row.d ? row : { ...row, d }
      }),
    [baseRows, nash, regrades, overrides, solves]
  )

  const counts = useMemo(() => {
    const c = { good: 0, debatable: 0, mistake: 0 }
    for (const r of rows) c[r.d.verdict]++
    return c
  }, [rows])

  /** The worst verdict in each hand, so a hand row agrees with its decisions. */
  const handVerdict = useMemo(() => {
    const rank = { mistake: 0, debatable: 1, good: 2 } as const
    const m = new Map<string, GradeKey>()
    for (const r of rows) {
      const cur = m.get(r.hand.id)
      if (!cur || rank[r.d.verdict] < rank[cur]) m.set(r.hand.id, r.d.verdict)
    }
    return m
  }, [rows])

  // Silent once these hands are covered, even if the server is still working
  // through others: nothing on this screen is going to move.
  const note = analyses.every(a => a.cached) ? null : analysisNote(analysisStatus)
  // The rules its stored grades were made with — the oldest, if a regrade was
  // ever partial — and the files a Regrade would redo.
  const grading = useMemo(() => oldestGrading(precomputed), [precomputed])
  const gradeFiles = useMemo(() => [...new Set(data.hands.map(h => h.file))], [data])

  return { analyses, rows, counts, handVerdict, equities, note, grading, gradeFiles }
}
