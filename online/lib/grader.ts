// Grading on the server: one history file in, its reports out.
//
// The same routine as the Mac's grader — server/gradeHand.mjs, which both call —
// fed the same parse of the same text, with the same engine compiled a different
// way (see gradingEngine.ts). What differs is only how it runs: in-process, one
// hand after another, because a function answers one request and has no event
// loop worth keeping free, and worker threads would mean shipping a second
// bundle for them to load.
import path from 'node:path'

import * as engine from './gradingEngine'
import * as rangeLine from '../../src/lib/rangeLine'
import { gradeHands } from '../../server/gradeHand.mjs'
import { parseHandFile } from '../../server/parser.mjs'

/**
 * The fingerprint of the grading code, as the Mac would write it.
 *
 * keyFor() in server/analyze.mjs hashes the source files grading runs —
 * src/lib, the parser, the equity table — and none of those exist inside a
 * deployed function, which ships one bundled file. So it is computed when the
 * bundle is built, from the same files, and pasted in here by
 * scripts/build-functions.mjs. A report graded here then carries exactly the
 * codeKey a Mac-graded one would, and the two can be told apart from stale ones
 * by the same comparison.
 *
 * Null when this was bundled by anything else (a test, a stray esbuild). The
 * route refuses to write without it: a row stamped with a made-up key would
 * read as fresh, or as stale, for reasons that have nothing to do with the code.
 */
declare const __SNAPFOLD_GRADING_KEY__: string | undefined
declare const __SNAPFOLD_GRADING_KEY_V2__: string | undefined
export const GRADING_KEY: string | null =
  typeof __SNAPFOLD_GRADING_KEY__ === 'string' ? __SNAPFOLD_GRADING_KEY__ : null

/**
 * One key per grading model — keyFor('v1') and keyFor('v2'). v2's grades are
 * stored apart from v1's and go stale on their own code, so they carry their
 * own fingerprint.
 */
export const GRADING_KEYS: Record<string, string | null> = {
  v1: GRADING_KEY,
  v2: typeof __SNAPFOLD_GRADING_KEY_V2__ === 'string' ? __SNAPFOLD_GRADING_KEY_V2__ : null,
}

export const { ANALYSIS_VERSION, isFresh } = engine

/**
 * The preflop equity table, from inside the function bundle.
 *
 * vercel.json's includeFiles is what puts it there, at the same relative path
 * it has in the repo, under the function's working directory. Loaded by path
 * before the first hand rather than left to the engine's own lookup: without the
 * table the exact heads-up lookup quietly falls back to a simulation, which is a
 * different number rather than an error.
 */
const TABLE = path.join(process.cwd(), 'public', 'preflop-equity.bin')

export interface GradedFile {
  /** `{ handId: CachedReport }`, in file order, failures left out. */
  reports: Record<string, unknown>
  /** Hands the parser found in the whole file — graded or not. */
  parsed: number
  /** The hand indexes this call graded, `to` exclusive: the whole file unless a part was asked for. */
  from: number
  to: number
  errors: { id: string | null; message: string }[]
  /** The slowest hands this call graded, slowest first — what makes a long file long. */
  slowest: { id: string; index: number; ms: number }[]
}

/**
 * Which hands part `part` of `parts` covers, out of `n`.
 *
 * Counted on the server from the parse, never sent by the caller as indexes:
 * the script only knows roughly how many hands a file holds, and two parts
 * that each guessed their own edges could overlap or leave a hand out. Even
 * splits, every hand in exactly one part, in file order.
 */
export function partRange(n: number, part: number, parts: number): { from: number; to: number } {
  return { from: Math.floor((part * n) / parts), to: Math.floor(((part + 1) * n) / parts) }
}

/**
 * Grade one history file's text.
 *
 * `name` is the bare file name, never the `<account>/` key it is stored under:
 * analyze.mjs parses with the name as it sits in the history folder, and the
 * parser writes it onto every hand.
 *
 * `model` 'v2' reads a postflop bettor from his whole line (src/lib/rangeLine.ts)
 * — imported here directly, never through gradingEngine.ts, whose list is the
 * v1 fingerprint and is held equal to the Mac's.
 */
export async function gradeHistoryText(
  text: string,
  name: string,
  model = 'v1',
  split: { part: number; parts: number } | null = null
): Promise<GradedFile> {
  await engine.loadPreflopEquity(TABLE)
  const { hands } = parseHandFile(text, name)
  const { from, to } = split ? partRange(hands.length, split.part, split.parts) : { from: 0, to: hands.length }
  const errors: GradedFile['errors'] = []
  const timings: GradedFile['slowest'] = []
  const reports = (await gradeHands(engine, hands, {
    v2: model === 'v2' ? rangeLine : null,
    from,
    to,
    onError: (e: { id: string | null; message: string }) => errors.push(e),
    onProgress: (p: { id: string; index: number; ms: number }) => timings.push({ id: p.id, index: p.index, ms: p.ms }),
  })) as Record<string, unknown>
  const slowest = timings.sort((a, b) => b.ms - a.ms).slice(0, 5)
  return { reports, parsed: hands.length, from, to, errors, slowest }
}
