// Have the server grade whatever is stale — from the Mac, without the Mac
// doing any of the grading.
//
// This only sends requests. Each one asks /api/grade to grade one history file
// — or one part of a long one — in its own function, so a full regrade is the
// server's CPU and none of the laptop's, which is the whole point: the Mac's
// grader ran its fans for most of an hour on a full regrade, and once
// overheated it.
//
//   node scripts/grade-online.mjs [--publish] [--files a,b] [--recent N]
//                                 [--model v1|v2] [--concurrency 4] [--split 40]
//                                 [--force] [--base URL]
//
//   --publish      afterwards, make the grades what the site shows. Off by
//                  default: grading changes nothing he can see until this runs,
//                  and it refuses to run while any file failed.
//   --files a,b    only these files — `account/name.txt` or the bare name. A file
//                  outside HISTORY_SINCE can be named and is graded anyway.
//   --recent N     only the files holding his most recent N hands (read from
//                  /api/data), skipping fresh ones unless --force. Together
//                  with --files, both sets.
//   --model M      which range model to grade and publish. Default v2 — a
//                  postflop bettor read from his whole line (src/lib/rangeLine.ts),
//                  live since 8 October 2026. v1 reads him from the board
//                  alone; each model's grades are stored apart, and
//                  scripts/compare-models.mjs puts the two side by side.
//
// Rolling back to v1 is one command, no code change:
//
//   node scripts/grade-online.mjs --model v1 --publish
//
// which grades whatever v1 rows are stale and publishes them over v2. It does
// NOT stick: SNAPFOLD SYNC runs this script with no --model, so the next sync
// grades and publishes v2 again. To stay on v1, change the default below.
//   --force        grade files whose stored grades are already fresh.
//   --split N      grade a file of more than N hands in parts of at most N,
//                  each its own request (default 30). A function gets 800
//                  seconds, and OUTERSPACE — 139 hands — did not finish in one:
//                  about 5 seconds a hand there. 30 is sized for the worst
//                  case, four parts packed onto one core at that rate — about
//                  600 seconds, where 40 would be over the limit.
//   --concurrency  grades running at once (default 4). Not 12: Vercel packs
//                  concurrent requests onto the same instance when it can, and
//                  grading is solid CPU, so a dozen at once shared one core and
//                  ran out the clock on the long files — three of 185 failed
//                  that way, one of them after the server had already saved it.
//
// Each request is answered at once and graded afterwards; the script then asks
// the server every twenty seconds how each one ended. It used to hold the connection
// open for the whole grade, and minutes of silence on a connection is what
// something between his Mac and Vercel cuts — "read ETIMEDOUT" while the server
// carried on and saved the result.
//
// Every request costs a read out of Postgres, and Postgres is metered: Neon's
// free plan allows 5GB a month, and three regrades under the old design —
// each grade and each progress check read the whole 1.5MB history — used it
// up and took the site down. `--dry-estimate` prints what a run would cost
// before sending anything; run it before any bulk job.
//
//   --dry-estimate print the requests and the database transfer this run
//                  would take, then stop. Reads one plan, grades nothing.
//   --budget MB    what this run may cost. Without it, a run estimated at more
//                  than 50MB of database transfer or 600 requests refuses to
//                  start, and prints the flag to pass; with it, a run whose
//                  estimate is over the budget refuses too. Either way the run
//                  stops once the bytes actually received pass the budget
//                  (50MB when not given).
//   --poll S       seconds between progress checks (default 20).
//
// And it stops itself, with nothing published, when something is wrong — a
// run left alone must not be able to do what the last one did:
//   - a response that mentions a quota (HTTP 402, "quota", "exceeded",
//     "suspended", Neon's neon:retryable): stops at once, no retry
//     (scripts/snapfoldApi.mjs, so every script that talks to the app does);
//   - five failures in a row — requests or grades;
//   - more than one grade in ten failing, once twenty have finished.
//
// Needs SNAPFOLD_API_TOKEN, which `vercel env pull .env.local` writes.
import { arg, BASE, mb, meter, post, QUOTA_RE, recentHands, stopForQuota } from './snapfoldApi.mjs'
import { keyFor } from '../server/analyze.mjs'

/** What the sync grades and publishes. See the rollback note in the header. */
const MODEL = arg('model', 'v2')
const CONCURRENCY = Math.max(1, Number(arg('concurrency', 4)) || 4)
const SPLIT = Math.max(1, Number(arg('split', 30)) || 30)
const PUBLISH = process.argv.includes('--publish')
const FORCE = process.argv.includes('--force')
const ONLY = arg('files')
  ?.split(',')
  .map(s => s.trim())
  .filter(Boolean)
const RECENT = arg('recent') ? Math.max(1, Number(arg('recent')) || 0) : null
const ESTIMATE = process.argv.includes('--dry-estimate')
const BUDGET_MB = arg('budget') != null ? Number(arg('budget')) : null
/** Beyond either of these a run needs --budget: the run that burned the quota was ~1,000 requests. */
const LIMIT_MB = 50
const LIMIT_REQUESTS = 600
const budgetBytes = (BUDGET_MB ?? LIMIT_MB) * 1e6

/**
 * How often to ask how the grades are going. Each ask is one `status` — the
 * few job rows in flight, a few hundred bytes — and twenty seconds is soon
 * enough for a grade that takes minutes.
 */
const POLL_MS = Math.max(0.01, Number(arg('poll', 20)) || 20) * 1000

// For the Snapfold Sync Mac app (scripts/mac-app/): one machine-readable line
// per step (`@@progress step=graded done=3 total=9`), only when it asks. Its
// progress bar reads these. Values never hold spaces.
const progress = o => process.env.SNAPFOLD_PROGRESS && console.log('@@progress ' + Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' '))
const human = ms => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`)

/** Requests sent so far, by action — printed as one running line. */
const sent = { plan: 0, status: 0, grade: 0, publish: 0 }
const sentLine = () =>
  `requests sent: ${Object.values(sent).reduce((a, b) => a + b, 0)} ` +
  `(plan ${sent.plan}, grade ${sent.grade}, status ${sent.status}${sent.publish ? `, publish ${sent.publish}` : ''})`

/**
 * Stop the run: nothing more is sent, nothing is published.
 *
 * Grades already accepted keep running on the server — there is no way to
 * call them back — and finish or fail on their own; the next run's plan sees
 * how they ended.
 */
function halt(reason) {
  console.error(
    `\nSTOPPED: ${reason}\n` +
      `  Nothing further was sent and nothing was published. ${sentLine()} · ${mb(meter.total)} received.`
  )
  process.exit(2)
}

/**
 * The failure tripwires. Five failures in a row of any kind — a request that
 * failed, a grade the server reported failed — or more than one grade in ten
 * failing once twenty have finished, and the run stops: something is wrong
 * that retrying will only pay for again.
 */
const trip = { inARow: 0, finished: 0, failed: 0 }
function failure(reason, { grade = false } = {}) {
  trip.inARow++
  if (grade) {
    trip.finished++
    trip.failed++
  }
  if (trip.inARow >= 5) halt(`5 failures in a row — the last: ${reason}`)
  if (trip.finished >= 20 && trip.failed / trip.finished > 0.1) {
    halt(`${trip.failed} of ${trip.finished} grades failed (over 10%) — the last: ${reason}`)
  }
}
function success({ grade = false } = {}) {
  trip.inARow = 0
  if (grade) trip.finished++
}

async function call(payload) {
  sent[payload.action] = (sent[payload.action] ?? 0) + 1
  let answer
  try {
    answer = await post('/api/grade', { model: MODEL, ...payload })
  } catch (err) {
    // A grade's own failures are counted once, where its outcome is decided
    // (retryOrFail) — counting them here too would trip at three, not five.
    if (payload.action !== 'grade') failure(err.message)
    throw err
  }
  const { status, body } = answer
  if (meter.total > budgetBytes) {
    halt(`${mb(meter.total)} received — over the ${budgetBytes / 1e6}MB budget${BUDGET_MB == null ? ' (pass --budget to allow more)' : ''}`)
  }
  // 202 is how a grade is accepted; anything else outside 2xx is an error.
  if (status < 200 || status > 299) {
    if (payload.action !== 'grade') failure(`HTTP ${status}: ${body?.error ?? ''}`)
    const err = new Error(body?.error ?? `HTTP ${status}`)
    err.status = status
    err.body = body
    throw err
  }
  return body
}

const plan = await call({ action: 'plan' })
console.log(`Grading on ${BASE} · model ${MODEL} · server code ${plan.codeKey} · v${plan.version}`)

// The server stamps its grades with the key it was built with. If that is not
// what this checkout computes, the deployment is running different grading code
// from the code here — worth knowing before comparing the two.
const local = keyFor(MODEL)
if (plan.codeKey !== local) {
  console.log(`  ! this checkout's grading key is ${local} — the deployment was built from different code.`)
}

const byName = name => {
  const all = [...plan.files.map(f => f.file), ...plan.outside, ...plan.orphans]
  return all.filter(k => k === name || k.slice(k.indexOf('/') + 1) === name)
}

let todo
if (ONLY || RECENT) {
  todo = []
  const names = [...(ONLY ?? [])]
  if (RECENT) {
    // A hand knows its file by the name the parser gave it — bare, or
    // `account/name` when two accounts hold the same file — and byName reads
    // both spellings.
    // Unlike --files, already-fresh files are skipped unless --force: the
    // point of --recent is a quick top-up, and a fresh file is already done.
    const recent = await recentHands(RECENT)
    const files = [...new Set(recent.map(h => h.file))]
    const fresh = new Set(plan.files.filter(f => f.fresh).map(f => f.file))
    // a name with no file behind it is kept, so the loop below reports it
    const stale = files.filter(name => {
      const hits = byName(name)
      return FORCE || !hits.length || !hits.every(k => fresh.has(k))
    })
    console.log(
      `  his last ${recent.length} hands are in ${files.length} file(s), ${files.length - stale.length} already fresh.`
    )
    names.push(...stale)
  }
  for (const name of names) {
    const hits = byName(name)
    if (!hits.length) console.log(`  ! no history file called ${name}`)
    todo.push(...hits)
  }
} else {
  todo = plan.files.filter(f => FORCE || !f.fresh).map(f => f.file)
}
todo = [...new Set(todo)]

const freshCount = plan.files.filter(f => f.fresh).length
console.log(`  ${plan.files.length} file(s) in the window, ${freshCount} already fresh, ${todo.length} to grade.`)
if (plan.outside.length && !ONLY && !RECENT) {
  console.log(
    `  ${plan.outside.length} file(s) before HISTORY_SINCE are not graded unless named with --files:\n` +
      plan.outside.map(f => `      ${f}`).join('\n')
  )
}

/**
 * Each file as the requests that grade it: one, or one per part.
 *
 * Parts already fresh from an earlier run of the same split are skipped, so a
 * run that lost one part re-sends that part and not the other three.
 */
const planned = new Map(plan.files.map(f => [f.file, f]))
const jobs = []
for (const file of todo) {
  const n = plan.handCounts?.[file] ?? planned.get(file)?.hands ?? 0
  const parts = n > SPLIT ? Math.ceil(n / SPLIT) : 1
  const split = planned.get(file)?.split
  for (let part = 0; part < parts; part++) {
    const done = !FORCE && parts > 1 && split?.parts === parts && split.pieces.some(p => p.part === part && p.fresh)
    if (!done) jobs.push({ file, part, parts, size: Math.ceil(n / parts) })
  }
}
// Biggest first, so the long requests are not the last ones started — a run
// ends when its slowest request does.
jobs.sort((a, b) => b.size - a.size)
const label = j => (j.parts > 1 ? `${j.file} [part ${j.part + 1}/${j.parts}]` : j.file)

/**
 * What this run will read out of Postgres, before it reads it.
 *
 * Per request, from what each action selects:
 *   grade   its file's text, gzipped and base64'd — about 1/5.5 of the raw
 *           size, measured on his exports (10.3MB raw, 1.87MB stored) — once
 *           per file per warm instance, so a file in five parts is counted
 *           five times as the worst case; plus about 2KB of job rows and
 *           table checks.
 *   status  the in-flight jobs' rows, about 400 bytes each, every 20s.
 *   plan    the index and the graded rows' metadata — measured from this
 *           plan's own size, which is about what was selected.
 *   publish every stored report: about 100 bytes a hand.
 * Polls are estimated at 2 seconds a hand graded, four at a time; OUTERSPACE
 * ran at five, most files at under one.
 */
function estimate() {
  const sizes = new Map(plan.files.map(f => [f.file, f.bytes]))
  const gradeBytes = jobs.reduce((n, j) => n + (sizes.get(j.file) ?? 50_000) / 5.5 + 2_000, 0)
  const handsToGrade = jobs.reduce((n, j) => n + j.size, 0)
  const seconds = (handsToGrade * 2) / CONCURRENCY
  const polls = Math.ceil(seconds / (POLL_MS / 1000))
  const statusBytes = polls * (CONCURRENCY * 400 + 500)
  const planBytes = JSON.stringify(plan).length
  const publishBytes = PUBLISH ? plan.files.reduce((n, f) => n + f.hands, 0) * 100 : 0
  const bytes = gradeBytes + statusBytes + planBytes + publishBytes
  const requests = 1 + jobs.length + polls + (PUBLISH ? 1 : 0)
  const m = b => `${(b / 1e6).toFixed(2)}MB`
  const text =
    `estimate · ${jobs.length} grade request(s), about ${handsToGrade} hands, ~${Math.round(seconds / 60)} min\n` +
    `  requests  ${requests}: plan 1 · grade ${jobs.length} · status ~${polls}${PUBLISH ? ' · publish 1' : ''}\n` +
    `  database  grade ~${m(gradeBytes)} · status ~${m(statusBytes)} · plan ~${m(planBytes)}` +
    `${PUBLISH ? ` · publish ~${m(publishBytes)}` : ''}\n` +
    `            total ~${m(bytes)} out of Postgres`
  return { bytes, requests, text }
}

const est = estimate()
if (ESTIMATE) {
  console.log(`\n${est.text}`)
  process.exit(0)
}
// The budget gate, before a single grade is sent.
const overDefault = est.bytes > LIMIT_MB * 1e6 || est.requests > LIMIT_REQUESTS
if (BUDGET_MB == null && overDefault) {
  console.error(
    `\n${est.text}\n\nRefusing to start: over ${LIMIT_MB}MB or ${LIMIT_REQUESTS} requests. ` +
      `If this is intended, run again with --budget ${Math.ceil((est.bytes / 1e6) * 1.5)} (MB).`
  )
  process.exit(2)
}
if (BUDGET_MB != null && est.bytes > BUDGET_MB * 1e6) {
  console.error(`\n${est.text}\n\nRefusing to start: the estimate is over --budget ${BUDGET_MB}MB.`)
  process.exit(2)
}
if (jobs.some(j => j.parts > 1)) {
  console.log(`  ${jobs.length} request(s): files over ${SPLIT} hands go in parts.`)
}

progress({ step: 'grading', total: jobs.length, hands: jobs.reduce((n, j) => n + j.size, 0) })
const t0 = Date.now()
const failedFiles = new Set()
const slowest = []
let done = 0
let hands = 0
let handFailures = 0

/** The server's own limit is 800s; past this, a job is not coming back. */
const GIVE_UP_MS = 860_000
/**
 * A request whose answer was lost and which never shows up in `plan` did not
 * reach the server. A minute is long enough to be sure without waiting out the
 * whole limit for it.
 */
const NEVER_ARRIVED_MS = 60_000

const sleep = ms => new Promise(r => setTimeout(r, ms))

function report(job, r) {
  success({ grade: true })
  done++
  hands += r.hands ?? 0
  handFailures += r.failed ?? 0
  const top = r.slowest?.[0]
  for (const h of r.slowest ?? []) slowest.push({ ...h, file: job.file })
  console.log(
    `  ${String(done).padStart(3)}/${jobs.length}  ${label(job)}  ${r.hands} hands` +
      (r.from != null && job.parts > 1 ? ` (#${r.from + 1}–${r.to} of ${r.parsed})` : '') +
      `${r.failed ? `, ${r.failed} failed` : ''}  ${human(r.ms ?? 0)}` +
      (top && top.ms >= 5000 ? `  · slowest #${top.index + 1} ${human(top.ms)}` : '') +
      `  · ${Object.values(sent).reduce((a, b) => a + b, 0)} requests, ${mb(meter.total)} received`
  )
  for (const e of r.errors ?? []) console.log(`        ! ${e.id}: ${e.message}`)
  progress({ step: 'graded', done, total: jobs.length, hands })
}

const queue = [...jobs]
const inflight = new Set()

/** Once more from the front of the queue, or failed for good on the second time. */
function retryOrFail(job, reason) {
  failure(`${label(job)}: ${reason}`, { grade: true })
  if (job.attempts < 2) {
    console.log(`  … ${label(job)}: ${reason} — retrying`)
    queue.unshift(job)
    return
  }
  done++
  failedFiles.add(job.file)
  console.log(`  ${String(done).padStart(3)}/${jobs.length}  ${label(job)}  FAILED: ${reason}`)
  progress({ step: 'graded', done, total: jobs.length, hands, failed: failedFiles.size })
}

/**
 * Ask the server to grade one job. It answers at once — 202 and the time it
 * started — and the job is then followed through `plan`. A server with no way
 * to grade after answering grades first and answers 200 with the result,
 * which is reported straight away.
 */
async function submit(job) {
  job.attempts = (job.attempts ?? 0) + 1
  job.sentAt = Date.now()
  job.startedAt = null
  try {
    const r = await call({ action: 'grade', file: job.file, ...(job.parts > 1 ? { part: job.part, parts: job.parts } : {}) })
    if (!r.accepted) return report(job, r)
    job.startedAt = r.startedAt
    inflight.add(job)
  } catch (err) {
    // A 4xx is an answer, not a hiccup — the same request will get it again.
    if (err.status >= 400 && err.status < 500) {
      job.attempts = 2
      return retryOrFail(job, err.message)
    }
    // A 5xx is an answer too: the request arrived and was refused before any
    // grading was accepted. Once more, then failed — and counted either way.
    if (err.status >= 500) return retryOrFail(job, err.message)
    // No answer. The request may still have arrived and started, so it is
    // followed like any other: status shows an attempt that began after it
    // was sent, or nothing — and nothing for a minute means it never arrived.
    job.lostAnswer = err.message
    inflight.add(job)
  }
}

/** What status says about one in-flight job: its attempt, if the server has one. */
function attemptOf(rows, job) {
  const j = rows.find(x => x.file === job.file && x.part === job.part && x.parts === job.parts)
  if (!j) return null
  if (job.startedAt) return j.startedAt === job.startedAt ? j : null
  return Date.parse(j.startedAt) >= job.sentAt - 5000 ? j : null
}

while (queue.length || inflight.size) {
  // At most CONCURRENCY grading at once — counted from what the server says is
  // still running, not from what was sent, since sending takes no time at all.
  while (inflight.size < CONCURRENCY && queue.length) await submit(queue.shift())
  if (!inflight.size) continue
  await sleep(POLL_MS)

  let p
  try {
    const wanted = [...inflight].map(j => ({ file: j.file, part: j.part, parts: j.parts }))
    p = (await call({ action: 'status', jobs: wanted })).jobs ?? []
  } catch (err) {
    console.log(`  … could not read progress (${err.message}); asking again`)
    continue
  }
  const now = Date.now()
  for (const job of [...inflight]) {
    const a = attemptOf(p, job)
    if (a?.state === 'done') {
      inflight.delete(job)
      report(job, a)
    } else if (a?.state === 'failed') {
      inflight.delete(job)
      // A grade can fail on a quota after its request was answered — the
      // reason arrives here, inside a 200, where the request helper does not
      // look. Same stop.
      if (QUOTA_RE.test(a.error ?? '')) stopForQuota(`${label(job)}: ${a.error}`)
      retryOrFail(job, a.error ?? 'failed on the server')
    } else if (!a && job.lostAnswer && now - job.sentAt > NEVER_ARRIVED_MS) {
      inflight.delete(job)
      retryOrFail(job, `${job.lostAnswer}, and the server never started it`)
    } else if (now - job.sentAt > GIVE_UP_MS) {
      inflight.delete(job)
      retryOrFail(job, `no result after ${GIVE_UP_MS / 1000}s`)
    }
  }
}

console.log(
  `\ndone · ${todo.length - failedFiles.size}/${todo.length} file(s) · ${hands} hands` +
    `${handFailures ? ` · ${handFailures} hand(s) failed` : ''} · ${human(Date.now() - t0)}`
)
console.log(sentLine())

// What the time went on, so a slow file can be looked at rather than guessed at.
slowest.sort((a, b) => b.ms - a.ms)
if (slowest.length && slowest[0].ms >= 5000) {
  console.log('\nslowest hands:')
  for (const h of slowest.slice(0, 10)) console.log(`  ${human(h.ms).padStart(7)}  ${h.id}  (#${h.index + 1} in ${h.file})`)
}

if (failedFiles.size) {
  console.log(`\n${failedFiles.size} file(s) did not grade:\n${[...failedFiles].map(f => `  ${f}`).join('\n')}`)
  if (PUBLISH) console.log('\nNot publishing: the site keeps what it had. Run this again to finish.')
  process.exit(1)
}

if (PUBLISH) {
  const r = await call({ action: 'publish' })
  console.log(`\nPublished · ${r.hands} hand reports from ${r.files} files · ${(r.bytes / 1024).toFixed(0)}KB`)
  progress({ step: 'published', hands: r.hands, files: r.files })
} else {
  console.log('\nNot published — the site still shows the previous analysis. Add --publish to switch it.')
}
