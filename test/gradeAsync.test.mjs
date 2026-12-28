// A grade answers at once, and how it ended is never lost.
//
// /api/grade used to hold the connection open for the whole grade, and minutes
// of silence on a connection is what something between his Mac and Vercel cuts:
// "read ETIMEDOUT" at thirty to sixty seconds, while the function carried on
// and saved the result. So it answers 202 and grades afterwards — which moves
// the failure somewhere nobody is waiting. These pin where it goes instead:
// into grade_jobs, where `plan` reads it as failed — not as fresh, not as
// "not graded yet", and not as running forever when the platform stopped the
// function mid-grade and it could not say so itself.
//
// The route is the real one, bundled; storage, the grader and the platform's
// waitUntil are stubbed, so nothing here touches a database or grades a hand.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** In-memory storage with the shape of online/lib/store.ts's grading half. */
const STORE = `
export const touchUser = async () => {}
import crypto from 'node:crypto'
const sha1 = text => crypto.createHash('sha1').update(Buffer.from(text, 'utf8')).digest('hex')
// Read through on every access: each test replaces the store with a clean one.
const S = new Proxy({}, { get: (_, k) => globalThis.__gradeStore[k] })
const jobKey = (m, f, p, n) => [m, f, p, n].join('|')
// Every call names its account first. These tests act as his ('me'); a call
// for anyone else, or none, is a bug in the route and fails loudly.
const me = id => { if (id !== 'me') throw new Error('store called for account ' + JSON.stringify(id)) }
export const OWNER_DATA_ID = 'me'
export const asDataId = v => v
export const findUserById = async () => null
export const acquireLease = async () => true
export const releaseLease = async () => {}
const set = r => ({
  file: r.file,
  pieces: [{ file: r.file, part: 0, parts: 1, sourceKey: r.sourceKey, codeKey: r.codeKey, version: r.version, failed: r.failed, gradedAt: r.gradedAt }],
  complete: true,
  split: [],
})
export const savePayload = async id => me(id)
// The history index: what plan reads instead of any file's text, counted so a
// test can see which reads a request made.
export const listHistoryFiles = async id => {
  me(id)
  S.reads.index++
  return Object.entries(S.files).map(([file, text]) => ({ file, sourceKey: sha1(text), hands: 1, bytes: text.length }))
}
export const historyFileKey = async (id, file) => { me(id); S.reads.key++; return file in S.files ? sha1(S.files[file]) : null }
export const readHistoryFile = async (id, file) => {
  me(id)
  S.reads.text++
  return file in S.files ? { text: S.files[file], sourceKey: sha1(S.files[file]) } : null
}
export const listGraded = async (id, model) => me(id) ?? Object.values(S.graded).filter(r => r.model === model).map(set)
export const readGraded = async (id, model, file) => { me(id); const r = S.graded[model + '|' + file]; return r ? { ...set(r), hands: r.hands } : null }
export const usedToday = async () => 0, addUsedToday = async () => 0
export const readAllGraded = async (id, model) => me(id) ?? Object.values(S.graded).filter(r => r.model === model).map(r => ({ ...set(r), hands: r.hands }))
export const saveGraded = async (id, model, file, g) => { me(id); S.graded[model + '|' + file] = { model, file, ...g, gradedAt: new Date().toISOString() } }
export const saveGradedPart = async () => { throw new Error('no parts in these tests') }
export const startJob = async (id, model, file, part, parts, startedAt) => {
  me(id)
  S.jobs[jobKey(model, file, part, parts)] = { model, file, part, parts, state: 'running', startedAt, finishedAt: null, error: null, hands: null, failed: null, ms: null, slowest: null }
}
export const finishJob = async (id, model, file, part, parts, startedAt, end) => {
  me(id)
  if (S.finishFails) throw new Error('database unreachable')
  const j = S.jobs[jobKey(model, file, part, parts)]
  if (j && j.startedAt === startedAt) Object.assign(j, { error: null }, end, { finishedAt: new Date().toISOString() })
}
const strip = ({ model: _, ...j }) => j
export const listOpenJobs = async (id, model) => me(id) ?? Object.values(S.jobs).filter(j => j.model === model && j.state !== 'done').map(strip)
export const jobsFor = async (id, model, wanted) => me(id) ??
  Object.values(S.jobs)
    .filter(j => j.model === model && wanted.some(w => w.file === j.file && w.part === j.part && w.parts === j.parts))
    .map(strip)
`

/** A grader that grades nothing: one report, or the error the test asks for. */
const GRADER = `
export const GRADING_KEY = 'k1'
export const GRADING_KEYS = { v1: 'k1', v2: null }
export const ANALYSIS_VERSION = 8
export const isFresh = (f, sourceKey, codeKey) => !!f && f.version === 8 && f.sourceKey === sourceKey && f.codeKey === codeKey
export const gradeHistoryText = async () => {
  const b = globalThis.__gradeBehaviour
  if (b.gate) await b.gate
  if (b.throws) throw new Error(b.throws)
  return { reports: { 'wx:1': { decisions: [] } }, parsed: 1, from: 0, to: 1, errors: [], slowest: [{ id: 'wx:1', index: 0, ms: 12 }] }
}
`

/** The platform's waitUntil: present or not, and the work it was handed. */
const AFTER = `
export const afterResponse = work => {
  const a = globalThis.__after
  if (!a.available) return false
  a.pending.push(work())
  return true
}
`

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const dir = fs.mkdtempSync(path.join(cache, 'grade-route-'))
const outfile = path.join(dir, 'grade.mjs')
await esbuild.build({
  entryPoints: [path.join(ROOT, 'online', 'functions', 'grade.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  logLevel: 'silent',
  plugins: [
    // `/store`, not `/lib/store`: the grading itself is online/lib/gradeRun.ts,
    // which imports its neighbours as './store' and './grader'.
    stub('stub-store', /\/store$/, STORE),
    stub('stub-grader', /\/grader$/, GRADER),
    stub('stub-after', /\/afterResponse$/, AFTER),
  ],
})
const route = await import(pathToFileURL(outfile).href)
fs.rmSync(dir, { recursive: true, force: true })

const FILE = 'rioplays/20261006_ROCKET(1)_real_holdem_no-limit.txt'

/** A clean world for one test: one history file, nothing graded, waitUntil present. */
function fresh({ available = true, throws = null } = {}) {
  delete process.env.HISTORY_SINCE
  globalThis.__gradeStore = {
    files: { [FILE]: 'Winamax Poker - one hand\n' },
    graded: {},
    jobs: {},
    reads: { index: 0, key: 0, text: 0 },
  }
  globalThis.__gradeBehaviour = { throws }
  globalThis.__after = { available, pending: [] }
  return globalThis.__gradeStore
}

async function call(body) {
  let status = 0
  let json = null
  const res = {
    status(s) { status = s; return this },
    json(j) { json = j; return this },
    setHeader() {},
    end() {},
  }
  // The account the build's guard would have pinned: his.
  const req = { method: 'POST', body: { model: 'v1', ...body } }
  Object.defineProperty(req, Symbol.for('snapfold.account'), { value: { userId: null, dataId: 'me', owner: true } })
  await route.default(req, res)
  return { status, json }
}

const settle = () => Promise.allSettled(globalThis.__after.pending)
const plan = async () => (await call({ action: 'plan' })).json
const fileIn = p => p.files.find(f => f.file === FILE)
/** The one job these tests send, as the script's progress check sees it. */
const job = async () => (await call({ action: 'status', jobs: [{ file: FILE, part: 0, parts: 1 }] })).json.jobs[0]

test('a grade is accepted at once, shows as running, then as done with its timings', async () => {
  fresh()
  let release
  globalThis.__gradeBehaviour.gate = new Promise(r => (release = r))
  const accepted = await call({ action: 'grade', file: FILE })
  assert.equal(accepted.status, 202)
  assert.equal(accepted.json.accepted, true)
  assert.ok(accepted.json.startedAt)

  assert.equal((await job()).state, 'running')
  assert.equal(fileIn(await plan()).fresh, false)

  release()
  await settle()
  const ended = await job()
  assert.equal(ended.state, 'done')
  assert.equal(ended.startedAt, accepted.json.startedAt, 'the script matches its request to this row by startedAt')
  assert.equal(ended.hands, 1)
  assert.deepEqual(ended.slowest, [{ id: 'wx:1', index: 0, ms: 12 }])
  const after = await plan()
  assert.equal(fileIn(after).fresh, true)
  assert.deepEqual(fileIn(after).failures, [])
})

test('a grade that fails after answering reads as failed, with its reason', async () => {
  fresh({ throws: 'equity table: not found' })
  const accepted = await call({ action: 'grade', file: FILE })
  assert.equal(accepted.status, 202, 'the failure happens after the answer')
  await settle()

  const failed = await job()
  assert.equal(failed.state, 'failed')
  assert.match(failed.error, /equity table: not found/)
  const p = await plan()
  // Not fresh, and not merely "not graded": the plan says it failed and why.
  assert.equal(fileIn(p).fresh, false)
  assert.equal(fileIn(p).failures.length, 1)
  assert.match(fileIn(p).failures[0].error, /equity table/)
})

test('a grade the platform stopped reads as failed, not as running forever', async () => {
  const S = fresh()
  const row = (secondsAgo, state = 'running') => ({
    model: 'v1', file: FILE, part: 0, parts: 1, state,
    startedAt: new Date(Date.now() - secondsAgo * 1000).toISOString(),
    finishedAt: null, error: null, hands: null, failed: null, ms: null, slowest: null,
  })

  S.jobs.a = row(120)
  assert.equal((await job()).state, 'running', 'two minutes in is still a grade in progress')

  S.jobs.a = row(900)
  const stopped = await job()
  assert.equal(stopped.state, 'failed')
  assert.match(stopped.error, /never finished/)
  assert.equal(fileIn(await plan()).failures.length, 1, 'and plan lists it as a failure')
})

test('when not even the failure can be written, the job still ends as failed', async () => {
  const S = fresh({ throws: 'boom' })
  S.finishFails = true
  await call({ action: 'grade', file: FILE })
  await settle()
  // Nothing could be recorded, so the row is left running — and the time
  // limit, not a success, is what ends it.
  const left = Object.values(S.jobs)[0]
  assert.equal(left.state, 'running')
  left.startedAt = new Date(Date.now() - 900_000).toISOString()
  S.finishFails = false
  assert.equal((await job()).state, 'failed')
})

test('wait: true grades before answering, for tests and a look at one file', async () => {
  fresh()
  const r = await call({ action: 'grade', file: FILE, wait: true })
  assert.equal(r.status, 200)
  assert.equal(r.json.hands, 1)
  assert.equal(globalThis.__after.pending.length, 0, 'nothing was left to run after the answer')
  assert.equal((await job()).state, 'done')
})

test('wait: true still reports a failure as one, and records it', async () => {
  fresh({ throws: 'boom' })
  const r = await call({ action: 'grade', file: FILE, wait: true })
  assert.equal(r.status, 500)
  assert.match(r.json.error, /boom/)
  assert.equal((await job()).state, 'failed')
})

test('with nothing to keep the function alive, it grades before answering instead of accepting', async () => {
  fresh({ available: false })
  const r = await call({ action: 'grade', file: FILE })
  assert.equal(r.status, 200, 'never a 202 for work nothing will finish')
  assert.equal(r.json.hands, 1)
})

// The seam itself, unstubbed: it hands work to the platform only when the
// platform is there to keep it alive, and says so when it is not.
test('afterResponse uses the platform when there is one, and refuses when there is not', async () => {
  const dir = fs.mkdtempSync(path.join(cache, 'after-'))
  const out = path.join(dir, 'after.mjs')
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'afterResponse.ts')],
    outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
  })
  const { afterResponse } = await import(pathToFileURL(out).href)
  fs.rmSync(dir, { recursive: true, force: true })

  const CONTEXT = Symbol.for('@vercel/request-context')
  let ran = 0
  delete globalThis[CONTEXT]
  assert.equal(afterResponse(async () => ran++), false, 'no platform: the caller must grade before answering')
  assert.equal(ran, 0, 'and nothing was started that nothing would finish')

  const handed = []
  globalThis[CONTEXT] = { get: () => ({ waitUntil: p => handed.push(p) }) }
  try {
    assert.equal(afterResponse(async () => ran++), true)
    await Promise.all(handed)
    assert.equal(handed.length, 1)
    assert.equal(ran, 1)
  } finally {
    delete globalThis[CONTEXT]
  }
})

// What the requests read out of Postgres — the reason for this design. The
// grading used to read the whole 1.5MB history for every grade and every
// progress check, and that used up Neon's monthly allowance in days and took
// the site down. Counted on the stub, by kind of read.
test('plan reads the index, never a file; status reads neither', async () => {
  const S = fresh()
  await plan()
  assert.deepEqual(S.reads, { index: 1, key: 0, text: 0 })
  await job()
  assert.deepEqual(S.reads, { index: 1, key: 0, text: 0 }, 'a progress check touches no history at all')
})

test('a grade reads only its own file, and a warm instance reads it once', async () => {
  // A file no other test grades: the module, like a warm instance, still
  // holds the ones they did.
  const S = fresh()
  const mine = 'rioplays/20261007_ONLY HERE(9)_real_holdem_no-limit.txt'
  S.files[mine] = 'Winamax Poker - a hand\n'
  S.files['rioplays/other.txt'] = 'Winamax Poker - another\n'
  await call({ action: 'grade', file: mine, wait: true })
  assert.equal(S.reads.text, 1)
  // The next part of the same file, same text: its key is checked, its text is not re-read.
  await call({ action: 'grade', file: mine, wait: true })
  assert.equal(S.reads.text, 1)
  assert.equal(S.reads.key, 1)
  // Changed since: read again, because the held copy is no longer that file.
  S.files[mine] = 'Winamax Poker - a hand\nWinamax Poker - and a second\n'
  await call({ action: 'grade', file: mine, wait: true })
  assert.equal(S.reads.text, 2)
  assert.equal(S.reads.index, 0, 'grading never reads the index')
})

test('an empty history index is said out loud, not read as nothing to grade', async () => {
  const S = fresh()
  S.files = {}
  const r = await call({ action: 'plan' })
  assert.equal(r.status, 500)
  assert.match(r.json.error, /history_files is empty/)
})
