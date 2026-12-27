// The on-disk shape of a precomputed analysis, and the rules that decide whether
// one may still be trusted.
//
// Imported by BOTH the Node precompute runner and the browser client, so it stays
// pure: types, one constant, and total functions. No node:fs, no fetch, no DOM.
// The report types come in as `import type` on purpose — those erase completely,
// so nothing here drags report.ts (and through it equity.ts, which constructs a
// Worker) into a Node process that has no such thing.
import type { DecisionPoint, HandReport } from './report'
import { GRADING_VERSION } from './gradingVersion'

/**
 * Bump whenever anything that can change a stored verdict, number or label changes.
 *
 * Hand histories are immutable, so a cached report has exactly one way to go
 * wrong: our analysis code moved on and the file on disk still holds the old
 * answer. Nothing detects that at runtime. A stale entry deserialises cleanly,
 * type-checks, renders — and quietly tells the user their fold was correct
 * according to a chart we deleted last week. This integer is the only defence,
 * and it is manual. Forgetting to bump it is the worst failure mode of the whole
 * precompute feature, worse than the cache not existing at all, because a wrong
 * number that looks authoritative is worse than a slow one.
 *
 * Bump when you touch any of:
 *   report.ts        decision extraction, the verdict fallback, street equity, tallies
 *   gto.ts           charts, ranges, advice text and tone
 *   solution.ts      the Solution shape, EV-loss thresholds, grading, and
 *                    adviceFromSolution — it writes the stored headline for
 *                    every decision a solve graded
 *   replay.ts        dealtIn, which decides who counts as an opponent and so
 *                    how many hands every equity is simulated against
 *   nashSpot.ts      which spots count as solvable, spot construction, stack bucketing
 *   pushfold.ts      the equilibrium itself
 *   preflopEquity.ts lookup semantics — and public/preflop-equity.bin, the data too
 *   replay.ts        buildReplay. `step` is an index into its Snapshot[]; change how
 *                    snapshots are generated and every cached step points at a
 *                    different action. Nothing throws, the UI just lies.
 *   ranges.ts        parseRange / rangeToCombos feed villainRange and equityVsRange,
 *                    and HAND_STRENGTH_ORDER decides what an adjusted range holds
 *   opponentStats.ts the per-opponent read: the stats, the shrinkage constants and
 *                    the dial they turn into. Move any of them and every adjusted
 *                    range and every tilted betting range moves with them.
 *   postflopRange.ts the betting- and raising-range weights, the hand classifier,
 *                    how a read tilts them, and which range each player gets
 *   foldEquity.ts    the fold model: the DEFEND table, the size response, the
 *                    check baseline and the bet sizes considered. Every stored
 *                    "you should have bet" comes out of these constants.
 *   evaluator.ts     made-hand category, which postflop advice reads
 *   odds.ts          improvementOuts → the draw flag → postflop advice
 *   equity.ts, equityWorker.ts   the equity numbers, including how they are seeded
 *   cards.ts         cardToInt. Remap it and every stored equity belongs to other cards.
 *   server/parser.mjs  only if hand ids change, or the fields buildReport reads do
 *
 * When unsure, bump. A needless recompute costs one tournament's worth of CPU
 * once; a missed one costs the user's trust in every number on the screen.
 */
// 5: seats past six get real position labels (UTG+1, LJ) and the charts are read
// through the table size, so every stored verdict on an 8-max hand was graded
// against a 6-max range and has to be recomputed.
// 6: hand ids are the room's own hand number rather than `<file>#<index>`. The
// reports themselves are still correct — they are keyed by an id that no hand
// answers to any more, which reads on screen as every hand losing its analysis.
// 7: facing an all-in heads-up no longer advises raising a player who has no
// chips left, and an all-in BET is recognised as one at all — it was only ever
// looked for as a raise, so every flop jam into an unraised pot was graded as
// though the shover could still be raised.
// 8: a raise after the flop is read on a raising range, not a betting range, and
// every player who put chips in on the street gets a range — a flop shove in
// front of a raise was being simulated as two random cards.
// Since 20 Dec 2026 this number is for BREAKAGE only — stored grades that can
// no longer be read correctly. A change to how spots are graded is a new
// GRADING_VERSION in gradingVersion.ts, which regrades nothing; bumping this
// one regrades his whole history on the next sync. Ask him first.
export const ANALYSIS_VERSION = 8

/**
 * A DecisionPoint as it survives a round trip through JSON.
 *
 * Derived from DecisionPoint rather than retyped so that a field added there is
 * automatically cached — a hand-copied list drifts, and drift here shows up as a
 * field that is simply absent after a reload, not as an error.
 *
 * `reAdvise` is the one thing dropped, and it is dropped because it cannot be
 * serialised at all. It is also not wanted: it exists solely because buildReport
 * runs before any equity is known in the browser, and the precompute path has
 * equity in hand before it builds the advice. A cached decision is therefore
 * final, not provisional.
 */
export interface CachedDecision extends Omit<DecisionPoint, 'reAdvise'> {}

/**
 * A finished HandReport: equities filled, Nash solves applied, verdicts and the
 * mistakes/debatable tallies already reflecting both. Consumers read it, they do
 * not continue it — running fillReportEquities over a cached report would redo
 * the expensive work this file exists to avoid and, since the sims are sampled,
 * would land on slightly different numbers than the ones already stored.
 */
export interface CachedReport extends Omit<HandReport, 'decisions'> {
  decisions: CachedDecision[]
  /**
   * The rules that graded it (gradingVersion.ts). Absent on everything graded
   * before versions existed, which gradingOf reads as 1.0.
   */
  grading?: string
}

export interface AnalysisFile {
  /** ANALYSIS_VERSION at write time. On mismatch, discard — never migrate in place. */
  version: number
  /**
   * Fingerprint of the analysis code itself, over file *contents*: every file
   * the grader imports (followed from its entry, not the whole of src/lib —
   * a trends-page edit must not re-grade every hand), server/parser.mjs
   * (verdicts are a function of the parsed hand, not the raw bytes) and
   * public/preflop-equity.bin (it feeds the exact heads-up equities and every
   * nash solve).
   *
   * Contents, not mtime — a checkout or a copy changes mtime and would force
   * pointless full recomputes. See keyFor in server/analyze.mjs.
   */
  codeKey: string
  /**
   * Identifies the source history file's content, so edits invalidate it.
   *
   * Must come from the bytes, not from metadata. A tournament file is appended
   * to while play is ongoing and keeps both its name and, within the resolution
   * of a filesystem timestamp, often its mtime; hands added after a cache write
   * would otherwise never be analysed. Runner and client must derive this the
   * same way from the same file. If they disagree the cache simply never reads
   * as fresh — slow, but safe, which is the direction a mismatch must always
   * fail in.
   */
  sourceKey: string
  /** Informational only. Never an input to freshness: immutable hands do not expire. */
  generatedAt: string
  /**
   * Keyed by hand.id. Ids only need to be unique within the source file, because
   * one AnalysisFile covers exactly one history file — but within it they must
   * be, or one hand is served another hand's verdicts.
   */
  hands: Record<string, CachedReport>
}

/**
 * Whether a loaded analysis may be served as-is.
 *
 * Two independent reasons to reject, and both matter: the code changed
 * (version), or the history changed (sourceKey). Neither implies the other —
 * a rewritten history under unchanged code is just as stale as unchanged
 * history under rewritten code.
 */
export function isFresh(
  file: AnalysisFile | null,
  sourceKey: string,
  codeKey: string
): boolean {
  if (!file) return false
  if (file.version !== ANALYSIS_VERSION) return false
  if (file.sourceKey !== sourceKey) return false
  // The one that doesn't rely on anybody remembering anything. version is a
  // hand-maintained integer, so on its own it fails exactly when a person edits
  // the analysis and forgets — which is the common case, not the rare one.
  if (file.codeKey !== codeKey) return false
  // Everything above is a promise made by JSON.parse, not a fact. A write that
  // was interrupted after the header but before the hands would otherwise pass.
  return typeof file.hands === 'object' && file.hands !== null
}

/**
 * Whether stored grades still count for a file: graded from this exact
 * history, in a format still read correctly.
 *
 * NOT "graded by today's code" — that is isFresh, which the retired local
 * grader keeps using. On the server, a change to the rules is a new
 * GRADING_VERSION (gradingVersion.ts) and grades made by older rules stay,
 * tagged as older, until he regrades them. The code key is deliberately not an
 * input: it moves with every edit to a grading file, and matching it is what
 * turned a one-line rule fix into a regrade of his whole history.
 */
export function gradedFor(row: { version: number; sourceKey: string }, sourceKey: string): boolean {
  return row.version === ANALYSIS_VERSION && row.sourceKey === sourceKey
}

/** Strip the one non-serialisable field so the report can be written out. */
export function toCached(report: HandReport): CachedReport {
  return {
    ...report,
    // Every report written is stamped with the rules that made it — see
    // gradingVersion.ts for why that, and not the code fingerprint, is what
    // says a grade is old.
    grading: GRADING_VERSION,
    decisions: report.decisions.map(({ reAdvise, ...rest }) => {
      void reAdvise
      return rest
    }),
  }
}

/**
 * Restore a cached report to the shape the UI expects.
 *
 * `reAdvise: null` is the correct value, not a stub: fillReportEquities only
 * calls reAdvise when it is non-null and the solution is still heuristic, so a
 * null here is precisely what marks these verdicts as already final.
 */
export function fromCached(c: CachedReport): HandReport {
  return {
    ...c,
    decisions: c.decisions.map(d => ({ ...d, reAdvise: null })),
  }
}

// ——— Compile-time guard ———

/**
 * Keys whose type JSON cannot round-trip: functions, and anything containing one
 * (Date, Map and Set all qualify, by their methods). Recursion stops at
 * primitives — `string extends object` is false — so string properties do not
 * get mistaken for objects full of methods.
 */
type NonSerialisableKeys<T> = T extends object
  ? {
      [K in keyof T]-?: NonNullable<T[K]> extends (...args: never[]) => unknown
        ? K
        : NonNullable<T[K]> extends readonly (infer E)[]
          ? [NonSerialisableKeys<NonNullable<E>>] extends [never] ? never : K
          : [NonSerialisableKeys<NonNullable<T[K]>>] extends [never] ? never : K
    }[keyof T]
  : never

type AllSerialisable<T> = [NonSerialisableKeys<T>] extends [never] ? true : false

/** Instantiating this with `false` is the compile error. */
type Expect<T extends true> = T

/**
 * reAdvise was the field that forced this whole type to exist. The tripwire is
 * here so the next one is a build error rather than a value that vanishes
 * somewhere between the runner writing the file and the browser reading it.
 */
export type SerialisableAnalysis = Expect<AllSerialisable<AnalysisFile>>
