// Grading on the server, so his Mac never runs the grader again.
//
// The raw Winamax exports are already here — one row per file in
// history_files, written by every sync — so the only thing the Mac did that
// the server could not was the arithmetic: a few minutes of solid CPU per
// tournament, which is what spun his fans up and, once, overheated the laptop.
// This route does that arithmetic instead, with the same routine
// (server/gradeHand.mjs) the Mac runs.
//
// Seven actions, all POST, all taking the grading model: 'v2' is what the site
// shows (a postflop bettor read from his whole line, src/lib/rangeLine.ts), and
// 'v1' is kept gradable and publishable as the way back:
//
//   { action: 'plan',    model }                     -> which files need grading, and
//                                                       which grade requests failed
//   { action: 'status',  model, jobs: [{file, part, parts}] }
//                                                    -> how these grade requests are going
//   { action: 'grade',   model, file [, part, parts] } -> start grading one file, or one part
//                                                       of it; answers 202 at once
//                                       [, wait: true] -> grade before answering, 200 with the result
//   { action: 'publish', model }                     -> make the stored grades what he sees
//   { action: 'export',  model, file }               -> one file's stored grades, to check them
//   { action: 'progress', model }                    -> how far grading by itself is, in hands
//   { action: 'continue', model, n, expires, signature } -> the server asking itself for the
//                                                       next run; nobody else can sign it
//
// One file per request, because a file is a few minutes of CPU and a request
// gets 800 seconds — or one part of a file, because one of his tournaments
// (OUTERSPACE, 139 hands) takes longer than that whole. Parts are graded
// against the whole file's opponent reads, so they merge into exactly what the
// whole file would have graded to; see gradeHands. scripts/grade-online.mjs
// decides what to ask for.
//
// `grade` answers before it grades. A long part is minutes of silence on an
// open connection, and something between his Mac and Vercel drops a connection
// that quiet — "read ETIMEDOUT" after thirty to sixty seconds, while the
// function kept working and saved its result. So the request is accepted with
// a 202, the grading runs after the response (lib/afterResponse.ts), and how it
// ended is written to grade_jobs, which `plan` reports. `wait: true` keeps the
// old behaviour, for tests and for looking at one file by hand.
//
// Every action is also sized for what it reads out of Postgres, which is
// metered: Neon's free plan allows 5GB a month, and this route once spent
// several GB in days — every grade and every progress check read the whole
// 1.5MB history payload — and got the project suspended, site and all. Now a
// grade reads its own file (KBs, and only once per warm instance), `plan`
// reads the index beside the files and never their text, and `status` reads
// the few job rows the script is waiting on.
//
// Grades land in their own table (graded_files) and change nothing
// he can see until `publish` assembles them into analysis.json.gz — the payload
// /api/analysis has always served. So a run that dies halfway leaves the site
// exactly as it was, and is finished by running it again.
//
// The work itself is online/lib/gradeRun.ts, shared with /api/import, which
// grades a friend's upload by itself. This route is his: only the owner
// account may start a grade or publish; any account may read its own plan,
// status, progress and export. `continue` is that grading carrying on when a
// run is out of time: only the server can make one (gradeRun.ts, askToContinue).
import {
  jobsFor,
  readGraded,
} from '../lib/store'
import { afterResponse } from '../lib/afterResponse'
import { sendJsonGzipped } from '../lib/send'
import { requireAccount } from '../lib/account'
import {
  GRADE_BUDGET_MS,
  MAX_PARTS,
  MODELS,
  gradePending,
  gradeProgress,
  gradingLimited,
  isContinuation,
  jobStatus,
  planFor,
  publishGrades,
  startGrade,
} from '../lib/gradeRun'

/**
 * `{ part, parts }` from a request, null for the whole file, or an error.
 *
 * One part of one is the whole file, and is stored as one: a split nobody
 * needed should not leave the file in the parts table.
 */
function splitOf(body: Record<string, any>): { part: number; parts: number } | null | string {
  if (body.part == null && body.parts == null) return null
  const part = Number(body.part)
  const parts = Number(body.parts)
  if (!Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) return `parts must be a whole number from 1 to ${MAX_PARTS}.`
  if (!Number.isInteger(part) || part < 0 || part >= parts) return `part must be a whole number from 0 to ${parts - 1}.`
  return parts === 1 ? null : { part, parts }
}

/** Vercel parses a JSON body; anything else arrives as a string or not at all. */
function bodyOf(req: any): Record<string, any> {
  const b = req.body
  if (b && typeof b === 'object') return b
  if (typeof b === 'string' && b.trim()) {
    try {
      return JSON.parse(b)
    } catch {
      return {}
    }
  }
  return {}
}

export default async function handler(req: any, res: any) {
  try {
    if (String(req.method ?? '').toUpperCase() !== 'POST') {
      return res.status(405).json({ error: 'POST only' })
    }
    const { dataId, owner } = requireAccount(req)
    const body = bodyOf(req)
    const model = String(body.model ?? '')
    if (!MODELS.has(model)) {
      return res.status(400).json({ error: `Unknown model "${model}". Known: ${[...MODELS].join(', ')}.` })
    }

    // Grading costs minutes of CPU per file, so only his account asks for it
    // by hand. Anyone else's upload is graded by itself (/api/import →
    // gradePending); they may still read how that is going.
    if (!owner && (body.action === 'grade' || body.action === 'publish')) {
      return res.status(403).json({ error: 'Your uploads are graded automatically.' })
    }

    switch (body.action) {
      case 'plan':
        return res.status(200).json(await planFor(dataId, model))

      case 'grade': {
        const file = String(body.file ?? '')
        const split = splitOf(body)
        if (typeof split === 'string') return res.status(400).json({ error: split })
        const job = await startGrade(dataId, model, file, split)
        if ('error' in job) return res.status(job.status).json({ error: job.error })
        const { part, parts, startedAt, work } = job

        // The failure is already in grade_jobs; the catch only stops it being
        // an unhandled rejection after the response.
        if (!body.wait && afterResponse(() => work().catch(() => {}))) {
          return res.status(202).json({ accepted: true, file, part, parts, startedAt })
        }
        return res.status(200).json(await work())
      }

      case 'status': {
        // The few requests the script is waiting on, and nothing else: it asks
        // every twenty seconds for as long as grading runs, so this is the
        // action whose size is multiplied by the hour.
        const wanted = Array.isArray(body.jobs) ? body.jobs.slice(0, MAX_PARTS) : []
        const keys = wanted
          .map((j: any) => ({ file: String(j?.file ?? ''), part: Number(j?.part ?? 0), parts: Number(j?.parts ?? 1) }))
          .filter((j: { file: string; part: number; parts: number }) => j.file && Number.isInteger(j.part) && Number.isInteger(j.parts))
        const now = Date.now()
        return res.status(200).json({ jobs: (await jobsFor(dataId, model, keys)).map(j => jobStatus(j, now)) })
      }

      case 'progress':
        // The upload page asks while it is open. His hands are not graded by
        // themselves, so for him there is nothing to follow.
        if (owner) return res.status(200).json({ handsTotal: 0, handsDone: 0, handsFailed: 0, handsRemaining: 0 })
        {
          const p = await gradeProgress(dataId)
          // Only while something is left: `limited` says it waits for tomorrow.
          const limited = p.handsRemaining > 0 && (await gradingLimited(dataId))
          return res.status(200).json({ ...p, ...(limited ? { limited } : {}) })
        }

      case 'continue': {
        if (owner || !(await isContinuation(dataId, body))) {
          return res.status(403).json({ error: 'Your uploads are graded automatically.' })
        }
        // Answered at once: the run that asked is near its own time limit.
        if (!afterResponse(() => gradePending(dataId, GRADE_BUDGET_MS, body.n))) {
          return res.status(503).json({ error: 'Nothing here would keep the grading running.' })
        }
        return res.status(202).json({ accepted: true })
      }

      case 'publish': {
        // Refuses a partial set unless told otherwise. A file with no fresh row
        // would publish without grades, and its hands would lose their verdicts
        // on the site — the very thing this whole route exists to avoid.
        const plan = await planFor(dataId, model)
        const notReady = plan.files.filter(f => !f.fresh).map(f => f.file)
        if (notReady.length && !body.partial) {
          return res.status(409).json({
            error: `${notReady.length} file(s) have no grades for their current hands. Grade them first, or send partial: true.`,
            notReady,
          })
        }
        const published = await publishGrades(dataId, model)
        return res.status(200).json({ ...published, notReady })
      }

      case 'export': {
        const file = String(body.file ?? '')
        const set = await readGraded(dataId, model, file)
        if (!set) return res.status(404).json({ error: `"${file}" has not been graded under ${model}.` })
        // The shape a whole-file row always had, so the comparison scripts read
        // a file graded in parts exactly like one graded whole. A key the parts
        // disagree on is null: they were graded from different text or code,
        // which is worth seeing rather than averaging away.
        const same = (k: 'sourceKey' | 'codeKey' | 'version') =>
          set.pieces.every(p => p[k] === set.pieces[0][k]) ? set.pieces[0][k] : null
        return sendJsonGzipped(res, {
          file,
          sourceKey: same('sourceKey'),
          codeKey: same('codeKey'),
          version: same('version'),
          failed: set.pieces.reduce((n, p) => n + p.failed, 0),
          gradedAt: set.pieces.map(p => p.gradedAt).sort().pop(),
          parts: set.pieces.length,
          complete: set.complete,
          hands: set.hands,
        })
      }

      default:
        return res.status(400).json({ error: 'Send action: plan, status, grade, publish, export or progress.' })
    }
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}
