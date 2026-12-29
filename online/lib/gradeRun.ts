// Grading one account's files on the server — shared by /api/grade, which his
// Mac's script drives, and /api/import, which grades a friend's upload by
// itself. One implementation, so a file graded either way is the same row with
// the same freshness, and `plan` reads both the same.
//
// Moved here out of online/functions/grade.ts, whose header explains the
// design (one file per request, parts for long files, answer first and grade
// after, a row in grade_jobs for how every attempt ended). Everything is per
// account: the account's data id is the first argument of every function, and
// of every storage call they make.
import { randomUUID } from 'node:crypto'
import zlib from 'node:zlib'

import {
  acquireLease,
  addUsedToday,
  finishJob,
  historyFileKey,
  listGraded,
  listHistoryFiles,
  listOpenJobs,
  readAllGraded,
  readHistoryFile,
  releaseLease,
  saveGraded,
  saveGradedPart,
  savePayload,
  startJob,
  usedToday,
  type DataId,
  type GradedRow,
  type GradeJob,
} from './store'
import { ANALYSIS_VERSION, GRADING_KEYS, gradeHistoryText } from './grader'
import { withinHistoryWindow } from '../../server/parser.mjs'
import { gradedFor } from '../../src/lib/analysisCache'
import { sourceKeyOf } from '../../server/analyze.mjs'
import { newestHands } from '../../src/lib/historyFiles'
import { COOKIE, hmac, issue, timingSafeEqual } from './session'
import { siteUrl } from './siteUrl'
import { FRIEND_GRADE_MS_PER_DAY } from './limits'

const ANALYSIS = 'analysis.json.gz'

/**
 * The grading models this route will run. Anything else is an error rather
 * than a silent default.
 *
 * Each model's grades land in graded_files under their own name, and only
 * `publish` decides which of them the site is built from. v2 went live on 8
 * October 2026, after being scored against 457 shown-down hands; v1 stays
 * here so going back is one publish (`grade-online.mjs --model v1 --publish`),
 * not a code change.
 */
export const MODELS = new Set(['v1', 'v2'])

/**
 * `novaplays/x.txt` -> `x.txt`: the name the file has in its history folder.
 *
 * history.json.gz keys every export by account, and that key is what a row is
 * stored under — two accounts can hold the same file name. But the Mac's grader
 * parses each file under its bare name, and the parser writes that name onto
 * every hand, so the server must parse under the same one.
 */
export const nameOf = (key: string) => key.slice(key.indexOf('/') + 1)

/** A hand history, not a tournament summary — the same filter analyze.mjs applies. */
export const isHandFile = (key: string) => key.endsWith('.txt') && !key.endsWith('_summary.txt')

/**
 * Identifies a history file by its bytes, exactly as the Mac does.
 *
 * The Mac hashes the file on disk; the server only has its text, which the
 * upload read as UTF-8. Re-encoding gives back the same bytes for any file that
 * was valid UTF-8 to begin with — every one of his, checked on 7 October 2026 —
 * so the two keys agree. A file that was not would simply never match the
 * Mac's key, which reads as stale: the safe direction.
 */
const sourceKeyOfText = (text: string) => sourceKeyOf(Buffer.from(text, 'utf8'))

/** The most parts one file may be graded in — a guard against a typo, not a tuning knob. */
export const MAX_PARTS = 64

/**
 * vercel.json's maxDuration for this function. Grading after the response is
 * bound by it too, and a function stopped at the limit writes nothing — so a
 * job still `running` past it, plus a margin, was stopped and reads as failed.
 */
const TIME_LIMIT_MS = 800_000
const STOPPED_AFTER_MS = TIME_LIMIT_MS + 30_000

/**
 * A grading request as `plan` reports it.
 *
 * Never "still running" forever: a function the platform stopped cannot say
 * so, and a job that reads as running long after it can have finished is a
 * failure reported as progress.
 */
export function jobStatus(j: GradeJob, now = Date.now()): GradeJob {
  if (j.state !== 'running' || now - Date.parse(j.startedAt) <= STOPPED_AFTER_MS) return j
  return {
    ...j,
    state: 'failed',
    error: `never finished — still running ${Math.round((now - Date.parse(j.startedAt)) / 1000)}s after it started, so the function was stopped at its ${TIME_LIMIT_MS / 1000}s limit`,
  }
}

interface PlanFile {
  file: string
  sourceKey: string
  bytes: number
  hands: number
  graded: boolean
  fresh: boolean
  /** When the newest of the rows speaking for it was written, or null if never graded. */
  gradedAt: string | null
  /**
   * Grade requests for this file whose latest attempt failed. Beside `fresh`,
   * not folded into it: a part can hold fresh grades from an earlier attempt
   * and still have just failed, and both are true.
   */
  failures: { part: number; parts: number; error: string; startedAt: string }[]
  /**
   * The newest split of this file, when it was graded in parts: how many, and
   * each part's freshness and time. A rerun after a part failed grades only the
   * rest, and a script that lost its connection mid-part can see whether the
   * server finished it anyway.
   */
  split: { parts: number; pieces: { part: number; fresh: boolean; gradedAt: string }[] } | null
}

/**
 * Exports this warm instance has already read, by account and file, with the
 * sourceKey they were read at. Keyed by account too: two accounts can hold a
 * file of the same name, and one must never be graded from the other's text.
 *
 * The parts of one long file are graded at the same time and often land on
 * the same instance, and each needs the whole file — its reads come from every
 * hand. Asking for the sourceKey alone is a few dozen bytes; the text is read
 * again only when it changed. Bounded, because an instance can live long.
 */
const held = new Map<string, { text: string; sourceKey: string }>()
const HELD_MAX = 24

async function historyText(dataId: DataId, file: string): Promise<{ text: string; sourceKey: string } | null> {
  const k = `${dataId}\u0000${file}`
  const mine = held.get(k)
  if (mine && (await historyFileKey(dataId, file)) === mine.sourceKey) return mine
  const row = await readHistoryFile(dataId, file)
  if (!row) return null
  held.delete(k)
  held.set(k, row)
  while (held.size > HELD_MAX) held.delete(held.keys().next().value!)
  return row
}

/**
 * Every history file inside the window, and whether its stored grades are
 * still the ones today's code would write.
 *
 * Outside the window is listed apart rather than dropped, because the Mac's
 * .analysis still holds reports for files it graded before HISTORY_SINCE moved
 * — so the live payload has them, and a publish without them would take those
 * hands' grades off the site. Naming one in `grade` grades it anyway, the way
 * `--file` outranks the window on the Mac.
 */
export async function planFor(dataId: DataId, model: string) {
  // Named apart from the file keys in the loop below. They were both `key`
  // once, and the inner one shadowed this: every row's codeKey was compared
  // with a file name, and nothing ever read as fresh.
  const codeKey = GRADING_KEYS[model] ?? null
  const [index, sets, open] = await Promise.all([
    listHistoryFiles(dataId),
    listGraded(dataId, model),
    listOpenJobs(dataId, model),
  ])
  // Never "nothing to grade": an empty index is a sync that has not run since
  // this table existed, and saying so is the only honest answer.
  if (!index.length) {
    throw new Error('history_files is empty — run the sync (scripts/upload-hands.mjs) once to fill it')
  }
  const now = Date.now()
  const jobs: Record<string, GradeJob[]> = {}
  for (const j of open) (jobs[j.file] ??= []).push(jobStatus(j, now))
  const graded = new Map(sets.map(s => [s.file, s]))
  // Fresh means "graded, from this exact history, in a format still read
  // correctly" — NOT "graded by today's code". A rule change is a new
  // GRADING_VERSION (src/lib/gradingVersion.ts): hands graded from then on
  // carry it, and older ones keep their grades, tagged as older, until he asks
  // for a regrade. Matching the code fingerprint here is what used to turn a
  // one-line rule fix into a regrade of his whole history on the next sync.
  //
  // So the code key is no longer an input. ANALYSIS_VERSION still is: bumping
  // it says stored grades can no longer be read correctly, and those must go.
  // The source key still is: new hands in a file mean the file is regraded,
  // with today's rules, which is "graded after the change" by definition.
  const freshRow = (r: GradedRow, sourceKey: string) => gradedFor(r, sourceKey)
  const inWindow: PlanFile[] = []
  const outside: string[] = []
  const handCounts: Record<string, number> = {}
  for (const { file, sourceKey, hands, bytes } of index) {
    if (!isHandFile(file)) continue
    handCounts[file] = hands
    if (!withinHistoryWindow(nameOf(file))) {
      outside.push(file)
      continue
    }
    const set = graded.get(file)
    // Fresh means every row that speaks for the file is fresh, and they cover
    // all of it — a file with three of its four parts graded is not done.
    const fresh = !!set && set.complete && set.pieces.every(r => freshRow(r, sourceKey))
    const split = set?.split.length
      ? {
          parts: set.split[0].parts,
          pieces: set.split.map(r => ({ part: r.part, fresh: freshRow(r, sourceKey), gradedAt: r.gradedAt })),
        }
      : null
    inWindow.push({
      file,
      sourceKey,
      bytes,
      hands,
      graded: !!set,
      fresh,
      gradedAt: set ? set.pieces.map(p => p.gradedAt).sort().pop()! : null,
      failures: (jobs[file] ?? [])
        .filter(j => j.state === 'failed')
        .map(j => ({ part: j.part, parts: j.parts, error: j.error ?? 'failed', startedAt: j.startedAt })),
      split,
    })
  }
  const known = new Set(index.map(f => f.file))
  return {
    model,
    codeKey,
    version: ANALYSIS_VERSION,
    files: inWindow,
    outside,
    // Every hand file's size, outside the window included, so the script can
    // split a file it was told to grade by name.
    handCounts,
    // Graded once, no longer in the history. Kept and published, as a stale
    // .analysis file on the Mac is — the hands still exist in his data.
    orphans: sets.filter(s => !known.has(s.file)).map(s => s.file),
  }
}

export type Split = { part: number; parts: number } | null

/**
 * Start grading one file (or one part of it) for this account: the job row is
 * written now, and `work` grades, stores the grades and records how it ended.
 * The caller decides whether `work` runs before or after its response.
 */
export async function startGrade(
  dataId: DataId,
  model: string,
  file: string,
  split: Split
): Promise<{ error: string; status: number } | { startedAt: string; part: number; parts: number; work: () => Promise<any> }> {
  // Without the build-time fingerprint a row would carry a key no Mac
  // could ever write, and would read stale — or fresh — for no reason.
  const key = GRADING_KEYS[model]
  if (!key) return { status: 500, error: 'This build has no grading key — bundle it with scripts/build-functions.mjs.' }
  if (!isHandFile(file)) return { status: 400, error: `"${file}" is not a hand history.` }
  const stored = await historyText(dataId, file)
  if (!stored) return { status: 404, error: `No history file "${file}".` }
  const text = stored.text

  const part = split?.part ?? 0
  const parts = split?.parts ?? 1
  const label = split ? `${file} part ${part + 1}/${parts}` : file
  // Written before anything is graded, so `plan` shows the request as
  // running from the moment it was accepted — and so a function stopped
  // mid-grade leaves a row that times out into a failure, not nothing.
  const startedAt = new Date().toISOString()
  await startJob(dataId, model, file, part, parts, startedAt)

  const work = async () => {
    const started = Date.now()
    try {
      const sourceKey = sourceKeyOfText(text)
      const { reports, parsed, from, to, errors, slowest } = await gradeHistoryText(text, nameOf(file), model, split)
      for (const e of errors) console.error(`grade ${label} ${e.id}: ${e.message.split('\n')[0]}`)
      // Stored even when some hands failed, as the Mac writes its file: one
      // broken hand must not cost the other hundred, and a missing key is
      // already a well-defined "not graded" that the browser fills in itself.
      const grades = { sourceKey, codeKey: key, version: ANALYSIS_VERSION, hands: reports, failed: errors.length }
      if (split) await saveGradedPart(dataId, model, file, part, parts, grades)
      else await saveGraded(dataId, model, file, grades)
      const hands = Object.keys(reports).length
      const ms = Date.now() - started
      await finishJob(dataId, model, file, part, parts, startedAt, { state: 'done', hands, failed: errors.length, ms, slowest })
      return {
        file,
        part,
        parts,
        from,
        to,
        parsed,
        hands,
        failed: errors.length,
        errors: errors.slice(0, 5).map(e => ({ id: e.id, message: e.message.split('\n')[0] })),
        // What a long file spends its time on — a handful of hands, usually,
        // each with a multiway simulation or a solve that does not come cheap.
        slowest,
        ms,
        startedAt,
      }
    } catch (err: any) {
      // Written down, because after a 202 there is nobody left to tell. If
      // even this write fails, the row stays `running` and times out into
      // a failure on its own — never into success.
      const message = String(err?.message ?? err)
      console.error(`grade ${label} failed: ${message}`)
      await finishJob(dataId, model, file, part, parts, startedAt, {
        state: 'failed',
        error: message.slice(0, 2000),
        ms: Date.now() - started,
      }).catch(e => console.error(`grade ${label}: could not record the failure: ${e?.message ?? e}`))
      throw err
    }
  }
  return { startedAt, part, parts, work }
}

/**
 * Make this account's stored grades what it sees: every file's hands merged
 * into analysis.json.gz, the payload /api/analysis serves.
 *
 * Assembled the way scripts/upload-hands.mjs assembles .analysis/: every
 * file's hands merged into one map, and `files` counting the files that had
 * anything to say. A file with no hands is a row here so that `plan` reads it
 * as done; the Mac never writes one, so it is not counted.
 */
export async function publishGrades(dataId: DataId, model: string) {
  const reports: Record<string, unknown> = {}
  let fileCount = 0
  for (const r of await readAllGraded(dataId, model)) {
    const failed = r.pieces.reduce((n, p) => n + p.failed, 0)
    if (!Object.keys(r.hands).length && !failed) continue
    Object.assign(reports, r.hands)
    fileCount++
  }
  const value = { reports, files: fileCount }
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 })
  // `model` says which grades are live, so a rollback can be checked
  // rather than assumed.
  const meta = { at: new Date().toISOString(), model, hands: Object.keys(reports).length, files: fileCount }
  await savePayload(dataId, ANALYSIS, gz, meta)
  return { ...meta, bytes: gz.length }
}

/** How often grading after an upload makes its progress visible. See gradePending. */
const PUBLISH_EVERY_MS = 60_000

/** The model a friend's upload is graded with: the one the site shows. */
export const FRIEND_MODEL = 'v2'

/**
 * How long a grading run holds its account's 'grade' lease: past the
 * function's time limit, so a run the platform stopped frees it by expiring.
 */
const GRADE_LEASE_SECONDS = Math.ceil(STOPPED_AFTER_MS / 1000)

/**
 * How long one run may keep starting work. Under the functions' 800s limit
 * (vercel.json) by more than one part of PART_HANDS hands takes, so the run
 * ends by itself: publishes, frees the lease and asks for the next run.
 */
export const GRADE_BUDGET_MS = 600_000

/**
 * Longer files are graded in parts of about this many hands, as
 * scripts/grade-online.mjs does. A single long tournament can outlast a whole
 * function; graded whole it would be stopped halfway, and everything after it
 * would wait. Parts already graded are kept, so the next run takes up the rest.
 */
const PART_HANDS = 30

/**
 * The most runs that may follow the first one by themselves. The newest 1,000
 * hands take about two runs in all; this leaves room for slow ones, and is the
 * end of it whatever else goes wrong.
 */
export const MAX_CONTINUATIONS = 4

/** What the server grades by itself for this account: see NEWEST_HANDS. */
const windowOf = (plan: { files: PlanFile[] }) => newestHands(plan.files)

/** The parts a file is graded in, less those already graded from its current hands. */
function partsLeft(f: PlanFile): Split[] {
  const parts = Math.min(MAX_PARTS, Math.ceil(f.hands / PART_HANDS))
  if (parts <= 1) return [null]
  const have = new Set(f.split?.parts === parts ? f.split.pieces.filter(p => p.fresh).map(p => p.part) : [])
  return Array.from({ length: parts }, (_, part) => ({ part, parts })).filter(p => !have.has(p.part))
}

/**
 * Grade what is not graded yet of this account's newest hands, newest first,
 * publishing as it goes so grades appear while the rest are graded — at most
 * once a minute, and once at the end, because a publish reads every graded row
 * of the account back, and doing that after every file is a read of the whole
 * history per file.
 *
 * Only the newest NEWEST_HANDS hands (src/lib/historyFiles.ts), worked out
 * again from the stored files each time the plan is read. Grades already made
 * are kept when their file falls out of it.
 *
 * For every account, after an upload (online/functions/import.ts). It publishes
 * FRIEND_MODEL, so a rollback to v1 (scripts/grade-online.mjs) must change that too.
 *
 * One run per account at a time, across every instance: the run takes the
 * account's 'grade' lease (store.ts, acquireLease) or does nothing. Checking
 * for a running job first and then starting was a check-then-act — two uploads
 * landing together both saw nothing running and both graded everything. And
 * because a second upload's trigger now finds the lease taken and leaves, the
 * run re-reads the plan when its list is done, so files that arrived while it
 * worked are graded by it rather than by nobody.
 *
 * Stops starting work once `budgetMs` has gone, so the function is never
 * stopped at its time limit. If that left work undone, a fresh run is asked to
 * carry on (askToContinue below), with nothing open in anybody's browser —
 * unless this run graded nothing, or it is the last of MAX_CONTINUATIONS. The
 * lease is freed first: the next run would otherwise find it taken and leave.
 * If an upload's own run takes it in between, that run does the same work.
 *
 * An account gets FRIEND_GRADE_MS_PER_DAY of this a day (limits.ts), however
 * many uploads ask for it. Past that nothing more is graded or asked for today;
 * the next day's first upload or sync takes up the rest.
 *
 * Never throws: it runs after the response, and every failure is already in
 * grade_jobs, which `plan` reports.
 */
export async function gradePending(dataId: DataId, budgetMs: number, continuation = 0) {
  const model = FRIEND_MODEL
  const started = Date.now()
  let leftToday = 0
  let limited = false
  const outOfTime = () => (limited ||= leftToday <= 0) || Date.now() - started > budgetMs
  const done: string[] = []
  const holder = randomUUID()
  let leased = false
  let progressed = false
  let finished = false
  try {
    leased = await acquireLease(dataId, 'grade', holder, GRADE_LEASE_SECONDS)
    if (!leased) return { graded: done, skipped: 'already grading' }
    leftToday = FRIEND_GRADE_MS_PER_DAY - (await usedToday(dataId, 'grade-ms'))
    let published = Date.now()
    let unpublished = false
    const tried = new Set<string>()
    while (!outOfTime()) {
      let plan
      try {
        plan = await planFor(dataId, model)
      } catch {
        return { graded: done, skipped: 'nothing uploaded' }
      }
      // A file whose last attempt failed is not tried again by itself: it would
      // fail again on every upload. The browser grades its hands on view, as it
      // does any ungraded hand.
      const todo = windowOf(plan).filter(f => !f.fresh && !f.failures.length && !tried.has(f.file))
      if (!todo.length) {
        finished = true
        break
      }
      for (const f of todo) {
        if (outOfTime()) break
        tried.add(f.file)
        let whole = true
        for (const split of partsLeft(f)) {
          if (outOfTime()) {
            whole = false
            break
          }
          const job = await startGrade(dataId, model, f.file, split)
          if ('error' in job) {
            whole = false
            break
          }
          const from = Date.now()
          try {
            await job.work()
            progressed = true
            unpublished = true
          } catch {
            whole = false // recorded in grade_jobs by work()
          }
          const spent = Date.now() - from
          leftToday -= spent
          // Not worth losing the grades just made: they are published further down.
          await addUsedToday(dataId, 'grade-ms', spent).catch(e => console.error(`grade pending ${dataId}: time not counted: ${e?.message ?? e}`))
          if (unpublished && Date.now() - published > PUBLISH_EVERY_MS) {
            await publishGrades(dataId, model)
            published = Date.now()
            unpublished = false
          }
        }
        if (whole) done.push(f.file)
      }
    }
    if (unpublished) await publishGrades(dataId, model)
  } catch (err: any) {
    console.error(`grade pending ${dataId}: ${err?.message ?? err}`)
    finished = true // something is wrong with storage; the next upload tries again
  } finally {
    if (leased) await releaseLease(dataId, 'grade', holder).catch(() => {})
  }
  const carryOn = !finished && !limited && progressed && continuation < MAX_CONTINUATIONS
  if (carryOn) await askToContinue(dataId, continuation + 1)
  return { graded: done, ...(limited ? { limited } : {}), ...(carryOn ? { continued: continuation + 1 } : {}) }
}

/** Has this account had its grading for today? */
export const gradingLimited = async (dataId: DataId) => (await usedToday(dataId, 'grade-ms')) >= FRIEND_GRADE_MS_PER_DAY

// ————————————————————————————————————————————————————————— carrying on
//
// A run that ran out of time asks /api/grade for the next one: a request from
// the server to itself, answered at once with a 202 and worked on afterwards.
//
// It carries two things, both made from SESSION_SECRET, which only the server
// has. A session for the one account being graded, so the locks in front of
// every function (middleware.ts and the guard) pin the request to that account
// and it cannot touch another. And a signature over the account, the run's
// number and a time two minutes ahead: a player has a session of their own but
// cannot make this, so they can neither start a run nor reset the count.

const CONTINUE_FOR_MS = 120_000

const continuationMessage = (dataId: DataId, n: number, expires: number) => `grade-continue:${dataId}:${n}:${expires}`

/** Was this `continue` request made by the server, for this account, just now? */
export async function isContinuation(dataId: DataId, body: Record<string, any>): Promise<boolean> {
  const secret = process.env.SESSION_SECRET
  const { n, expires, signature } = body
  if (!secret || typeof signature !== 'string') return false
  if (!Number.isInteger(n) || n < 1 || n > MAX_CONTINUATIONS) return false
  if (!Number.isInteger(expires) || expires < Date.now()) return false
  return timingSafeEqual(await hmac(continuationMessage(dataId, n, expires), secret), signature)
}

/**
 * Never throws, and never logs what it sent. If it does not get through, the
 * rest waits for the account's next upload or sync, which starts a run too.
 */
async function askToContinue(dataId: DataId, n: number): Promise<void> {
  try {
    const secret = process.env.SESSION_SECRET
    const user = /^u(\d+)$/.exec(dataId) // 'u' + users.id (store.ts, createUser); never his
    if (!secret || !user) throw new Error('no session can be made for this account')
    const expires = Date.now() + CONTINUE_FOR_MS
    const res = await fetch(`${siteUrl()}/api/grade`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${COOKIE}=${await issue(Number(user[1]), dataId, secret)}`,
      },
      body: JSON.stringify({
        action: 'continue',
        model: FRIEND_MODEL,
        n,
        expires,
        signature: await hmac(continuationMessage(dataId, n, expires), secret),
      }),
      redirect: 'manual', // the session goes to our own address and nowhere else
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status !== 202) throw new Error(`answered ${res.status}`)
  } catch (err: any) {
    console.error(`grade pending ${dataId}: run ${n} was not started: ${err?.message ?? err}`)
  }
}

/**
 * How far that grading is, in hands: only the files it will grade, so it ends.
 * A file whose grading failed is over too, and counted apart — it is not graded.
 */
export async function gradeProgress(dataId: DataId) {
  let handsTotal = 0
  let handsDone = 0
  let handsFailed = 0
  for (const f of windowOf(await planFor(dataId, FRIEND_MODEL))) {
    handsTotal += f.hands
    if (f.fresh) handsDone += f.hands
    else if (f.failures.length) handsFailed += f.hands
    else {
      const left = partsLeft(f)
      const parts = left[0]?.parts
      if (parts) handsDone += Math.floor((f.hands * (parts - left.length)) / parts)
    }
  }
  return { handsTotal, handsDone, handsFailed, handsRemaining: handsTotal - handsDone - handsFailed }
}
