// A friend's account sees only a friend's data.
//
// Snapfold was one person's app: every table keyed by `user_id`, and every read
// and write naming 'me' through one process-wide constant. Accounts replaced
// that constant with the caller's own data id, threaded through every route —
// and the failure this file exists to catch is the quiet one: a single call
// that forgot its argument, or a cache that outlived the account it was filled
// for, and a friend is reading his hands, his grades or his coach's journal.
// Nothing about that would throw. It would just look like a working app.
//
// So these build the real function bundles with the real guard
// (scripts/build-functions.mjs), call them with a friend's session and with his,
// and check two things: what comes back, and — on a store stub that logs the
// account of every call — that a friend's request never named 'me' at all.
// Writes are checked to land under the friend's own data id.
//
// The store, the grader and the platform's waitUntil are stubs. Nothing here
// touches Neon, grades a real hand or sends an email.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { bundleFunctions } from '../scripts/build-functions.mjs'
import { sourceKeyOf } from '../server/analyze.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'online', 'functions')
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const outdir = fs.mkdtempSync(path.join(cache, 'accounts-'))
const COACH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-accounts-coach-'))
process.env.COACH_DIR = COACH_DIR

/**
 * online/lib/store.ts against Maps, keyed by data id exactly as the tables are.
 * Every call that takes an account records it in `calls`, so a test can ask
 * which accounts a request touched.
 */
const STORE = `
import zlib from 'node:zlib'
const W = () => globalThis.__world
const touch = (fn, id) => {
  if (typeof id !== 'string' || !/^(?:me|u\\d+)$/.test(id)) throw new Error(fn + ': no account given (' + JSON.stringify(id) + ')')
  W().calls.push({ fn, id })
  return (W().db[id] ??= { payloads: {}, coach: {}, history: {}, graded: {}, jobs: {}, v: 1 })
}
const gz = v => zlib.gzipSync(Buffer.from(JSON.stringify(v)))
const ungz = b => JSON.parse(zlib.gunzipSync(b).toString('utf8'))
export const OWNER_DATA_ID = 'me'
export const asDataId = v => { if (typeof v !== 'string' || !/^(?:me|u\\d+)$/.test(v)) throw new Error('not a data id'); return v }
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()

export async function loadTree(id) { return { ...touch('loadTree', id).coach } }
export async function loadCoachFile(id, rel) { return touch('loadCoachFile', id).coach[rel] ?? null }
export async function coachTreeStamp(id) { const d = touch('coachTreeStamp', id); return Object.keys(d.coach).length + '|' + d.v }
export async function saveTree(id, files) { const d = touch('saveTree', id); d.coach = { ...files }; d.v++; return Object.keys(d.coach).length + '|' + d.v }
export async function saveChanged(id, changed, removed) { const d = touch('saveChanged', id); d.coach = { ...(d.coach ?? {}), ...changed }; for (const r of removed) delete d.coach[r]; d.v++ }

// Storage answers on a later turn of the event loop, as a network call does —
// otherwise two requests can never interleave here, and a race could not show.
const io = () => new Promise(r => setTimeout(r, 5))
export async function readPayload(id, name) { const d = touch('readPayload', id); await io(); const p = d.payloads[name]; return p ? ungz(p.gz) : null }
export async function readPayloadGzip(id, name) { const p = touch('readPayloadGzip', id).payloads[name]; return p ? { gz: p.gz, at: p.meta.at ?? null } : null }
export async function readPayloadMeta(id, name) { const p = touch('readPayloadMeta', id).payloads[name]; return p ? p.meta : null }
export async function savePayload(id, name, gzipped, meta = {}) { const d = touch('savePayload', id); await io(); d.payloads[name] = { gz: gzipped, meta } }

// A file graded in parts is the pieces in d.parts; a whole one is its row in d.graded.
const partSets = (d, model) => {
  const by = {}
  for (const p of Object.values(d.parts ?? {})) if (p.model === model) (by[p.file] ??= []).push(p)
  return Object.entries(by).map(([file, ps]) => ({
    file, pieces: ps, split: ps, complete: ps.length === ps[0].parts, hands: Object.assign({}, ...ps.map(p => p.hands)),
  }))
}
const setOf = (file, r) => ({
  file,
  pieces: [{ file, part: 0, parts: 1, sourceKey: r.sourceKey, codeKey: r.codeKey, version: r.version, failed: r.failed, gradedAt: r.gradedAt }],
  complete: true,
  split: [],
})
export async function listGraded(id, model) {
  const d = touch('listGraded', id)
  return [...Object.entries(d.graded).filter(([k]) => k.startsWith(model + '|')).map(([k, r]) => setOf(k.slice(model.length + 1), r)), ...partSets(d, model)]
}
export async function readGraded(id, model, file) {
  const r = touch('readGraded', id).graded[model + '|' + file]
  return r ? { ...setOf(file, r), hands: r.hands } : null
}
export async function readAllGraded(id, model) {
  const d = touch('readAllGraded', id)
  return [...Object.entries(d.graded).filter(([k]) => k.startsWith(model + '|')).map(([k, r]) => ({ ...setOf(k.slice(model.length + 1), r), hands: r.hands })), ...partSets(d, model)]
}
export async function saveGraded(id, model, file, g) { touch('saveGraded', id).graded[model + '|' + file] = { ...g, gradedAt: new Date().toISOString() } }
export async function saveGradedPart(id, model, file, part, parts, g) { (touch('saveGradedPart', id).parts ??= {})[[model, file, part].join('|')] = { model, file, part, parts, ...g, gradedAt: new Date().toISOString() } }
export async function staleGrades(id, files) { const d = touch('staleGrades', id); for (const [k, r] of Object.entries(d.graded)) if (files.includes(k.slice(k.indexOf('|') + 1))) r.sourceKey = '' }
export async function startJob(id, model, file, part, parts, startedAt) {
  touch('startJob', id).jobs[[model, file, part, parts].join('|')] = { model, file, part, parts, state: 'running', startedAt, finishedAt: null, error: null, hands: null, failed: null, ms: null, slowest: null }
}
export async function finishJob(id, model, file, part, parts, startedAt, end) {
  const j = touch('finishJob', id).jobs[[model, file, part, parts].join('|')]
  if (j && j.startedAt === startedAt) Object.assign(j, { error: null }, end)
}
export async function listOpenJobs(id, model) { return Object.values(touch('listOpenJobs', id).jobs).filter(j => j.model === model && j.state !== 'done') }
export async function jobsFor(id, model, wanted) {
  return Object.values(touch('jobsFor', id).jobs).filter(j => j.model === model && wanted.some(w => w.file === j.file && w.part === j.part && w.parts === j.parts))
}
export async function listHistoryFiles(id) {
  await io()
  return Object.entries(touch('listHistoryFiles', id).history).map(([file, f]) => ({ file, sourceKey: f.sourceKey, hands: f.hands, bytes: f.text.length }))
}
export async function historyFileKey(id, file) { return touch('historyFileKey', id).history[file]?.sourceKey ?? null }
export async function readHistoryFile(id, file) { const f = touch('readHistoryFile', id).history[file]; return f ? { text: f.text, sourceKey: f.sourceKey } : null }
export async function saveHistoryFiles(id, files) { const d = touch('saveHistoryFiles', id); for (const f of files) d.history[f.file] = f }

// Leases as Postgres keeps them: one row per (account, name), taken only when
// free or expired, released only by its holder.
export async function acquireLease(id, name, holder, seconds) {
  touch('acquireLease', id)
  const k = id + '|' + name
  const cur = W().leases[k]
  if (cur && cur.until > Date.now()) return false
  W().leases[k] = { holder, until: Date.now() + seconds * 1000 }
  return true
}
export async function usedToday(id, what) { return touch('usedToday', id).used?.[what] ?? 0 }
export async function addUsedToday(id, what, n) { const u = (touch('addUsedToday', id).used ??= {}); if (W().countFails && what === 'grade-ms') throw new Error('asleep'); return (u[what] = (u[what] ?? 0) + n) }
export async function releaseLease(id, name, holder) {
  touch('releaseLease', id)
  const k = id + '|' + name
  if (W().leases[k]?.holder === holder) delete W().leases[k]
}

const users = () => W().users
const row = u => ({ id: u.id, email: u.email, dataId: u.dataId, owner: u.dataId === 'me' })
export async function findUser(email) { const u = users().find(u => u.email === normaliseEmail(email)); return u ? row(u) : null }
export async function findUserById(id) { W().userLookups++; const u = users().find(u => u.id === id); return u ? row(u) : null }
export const touchUser = async () => {}, adminDb = async () => ({ query: async () => [] })
export async function readAiKey(id) { const k = touch('readAiKey', id).aiKey; return k ? { ...k } : null }
export async function saveAiKey(id, row) { touch('saveAiKey', id).aiKey = { ...row } }
export async function deleteAiKey(id) { delete touch('deleteAiKey', id).aiKey }
// Solves as the table keeps them: (account, key), upsert; a list carries summaries only.
export class SolvesFull extends Error {}
export async function saveSolve(id, s, spot, result) { (touch('saveSolve', id).solves ??= {})[s.key] = { summary: s, spot, result } }
export async function listSolves(id, hand) { return Object.values(touch('listSolves', id).solves ?? {}).map(r => r.summary).filter(s => !hand || s.handId === hand) }
export async function readSolve(id, key) { const r = (touch('readSolve', id).solves ?? {})[key]; return r ? { ...r } : null }
export async function deleteSolve(id, key) { const d = touch('deleteSolve', id); const had = !!d.solves?.[key]; if (had) delete d.solves[key]; return had }
export async function reserveKeyCheck(id, perHour) { const d = touch('reserveKeyCheck', id); d.keyChecks = (d.keyChecks ?? 0) + 1; return d.keyChecks <= perHour }
const never = async () => { throw new Error('these tests never send a login code') }
export const reserveSolveRun = never, setSolveRunCall = never, finishSolveRun = never
export const openSolveCalls = async () => [], solvesStamp = async () => "0@", runningCallFor = async () => null
export const createUser = never, reserveLoginSend = never, invitesLocked = never, recordInviteMiss = never, releaseLoginSend = never,
  saveLoginCode = never, spendLoginAttempt = never, dropLoginCode = never
`

/** Grading, stubbed: one report per file, named after it, so where it lands is visible. */
const GRADER = `
export const GRADING_KEY = 'k1'
export const GRADING_KEYS = { v1: 'k1', v2: 'k2' }
export const ANALYSIS_VERSION = 8
export const isFresh = (f, sourceKey, codeKey) => !!f && f.version === 8 && f.sourceKey === sourceKey && f.codeKey === codeKey
export const gradeHistoryText = async (text, name, model, split) => {
  const W = globalThis.__world
  const what = split ? name + '#' + split.part + '/' + split.parts : name
  W.graded.push(what)
  W.clock += W.gradeMs
  if (W.broken?.(name)) throw new Error('broken file')
  if (W.gradeGate) await W.gradeGate
  return { reports: { ['graded:' + what]: { decisions: [] } }, parsed: 1, from: 0, to: 1, errors: [], slowest: [] }
}
`

/** The platform's waitUntil: the work is run and kept, so a test can wait for it. */
const AFTER = `
export const afterResponse = work => { globalThis.__world.after.push(work()); return true }
`

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

const ROUTES = [
  'data.ts',
  'analysis.ts',
  'analysis/status.ts',
  'grade.ts',
  'import.ts',
  'login.ts',
  'coach/threads.ts',
  'coach/notes.ts',
  'coach/thread.ts',
  'coach/thread/title.ts',
  'coach/focus.ts',
  'coach/chat.ts',
]
await bundleFunctions({
  entries: ROUTES.map(f => path.join(SRC, f)),
  outdir,
  plugins: [stub('stub-store', /\/store$/, STORE), stub('stub-grader', /\/grader$/, GRADER), stub('stub-after', /\/afterResponse$/, AFTER)],
})
const fn = {}
for (const r of ROUTES) {
  const name = r.replace(/\.ts$/, '')
  fn[name] = (await import(pathToFileURL(path.join(outdir, `${name}.js`)).href)).default
}
test.after(() => {
  fs.rmSync(outdir, { recursive: true, force: true })
  fs.rmSync(COACH_DIR, { recursive: true, force: true })
})

const SECRET = 'test-secret-accounts'
process.env.SESSION_SECRET = SECRET
process.env.SNAPFOLD_API_TOKEN = 'tok-owner'
process.env.SNAPFOLD_OWNER_EMAIL = 'him@example.com'
delete process.env.SNAPFOLD_FRIEND_MAX_BYTES
delete process.env.HISTORY_SINCE

const session = await (async () => {
  const esbuild = (await import('esbuild')).default
  const out = path.join(outdir, 'session.mjs')
  await esbuild.build({ entryPoints: [path.join(ROOT, 'online', 'lib', 'session.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  return import(pathToFileURL(out).href)
})()

/** A one-hand tournament file, as Winamax writes it. */
function handFile(tourney, hero = 'pal') {
  return [
    `Winamax Poker - Tournament "${tourney}" buyIn: 0.80€ + 0.20€ level: 1 - HandId: #${tourney.length}77-1-1 - Holdem no limit (25/100/200) - 2026/11/10 21:00:00 UTC`,
    `Table: '${tourney}(1)#0' 6-max (real money) Seat #1 is the button`,
    'Seat 1: alice (5000)',
    `Seat 2: ${hero} (5000)`,
    '*** ANTE/BLINDS ***',
    'alice posts ante 25',
    `${hero} posts ante 25`,
    'alice posts small blind 100',
    `${hero} posts big blind 200`,
    '*** PRE-FLOP ***',
    `Dealt to ${hero} [As Ks]`,
    'alice folds',
    `${hero} collected 250 from pot`,
    '',
  ].join('\n')
}

const gz = v => zlib.gzipSync(Buffer.from(JSON.stringify(v)))
const HIS_FILE = 'novaplays/20261101_HIS(1)_real_holdem_no-limit.txt'

/** His account, full; the friend's, empty. */
function world() {
  globalThis.__world = {
    calls: [],
    after: [],
    leases: {},
    graded: [],
    gradeGate: null,
    clock: 0, // how far the pretend time has moved on, by gradeMs per grading
    gradeMs: 0,
    userLookups: 0,
    users: [
      { id: 7, email: 'him@example.com', dataId: 'me' },
      { id: 5, email: 'pal@example.com', dataId: 'u5' },
    ],
    db: {
      me: {
        v: 1,
        payloads: {
          'data.json.gz': { gz: gz({ hands: [{ id: 'wx:HIS-HAND' }], tournaments: [], heroNames: ['novaplays'] }), meta: { at: 'his-upload' } },
          'analysis.json.gz': { gz: gz({ reports: { 'wx:HIS-HAND': { his: true } }, files: 1 }), meta: { at: 'his-grades', hands: 1 } },
          'history.json.gz': { gz: gz({ [HIS_FILE]: 'HIS RAW TEXT' }), meta: {} },
        },
        coach: {
          'journal/2026-11-01.md': 'HIS SECRET JOURNAL',
          'threads/global.jsonl': JSON.stringify({ role: 'user', content: 'HIS SECRET THREAD' }) + '\n',
          'verdicts.json': JSON.stringify({ items: [{ handId: 'wx:HIS-HAND' }] }),
        },
        history: { [HIS_FILE]: { file: HIS_FILE, text: 'HIS RAW TEXT', sourceKey: 'his', hands: 1 } },
        graded: { ['v2|' + HIS_FILE]: { sourceKey: 'his', codeKey: 'k2', version: 8, hands: { 'wx:HIS-HAND': {} }, failed: 0, gradedAt: 'x' } },
        jobs: {},
      },
    },
  }
  return globalThis.__world
}

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined, headersSent: false, writableEnded: false, chunks: [] }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; res.writableEnded = true; return res }
  res.end = body => { if (body !== undefined) res.body = body; res.writableEnded = true; return res }
  res.write = c => { res.chunks.push(c); return true }
  res.on = () => res
  res.flushHeaders = () => { res.headersSent = true }
  return res
}

/** The JSON a route answered, whichever way it sent it (json, a string, or gzip bytes). */
function bodyOf(res) {
  const b = res.body
  if (Buffer.isBuffer(b)) return JSON.parse((res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(b) : b).toString('utf8'))
  if (typeof b === 'string') return JSON.parse(b)
  return b
}

async function call(name, { cookie, authorization, method = 'GET', url = '/api/' + name, body, agent } = {}) {
  const res = fakeRes()
  const headers = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = `snapfold_session=${cookie}`
  if (agent) headers['user-agent'] = agent
  if (authorization) headers.authorization = authorization
  await fn[name]({ method, url, headers, body }, res)
  return res
}

const FRIEND = await session.issue(5, 'u5', SECRET)
const HIM = await session.issue(7, 'me', SECRET)
const BEARER = 'Bearer tok-owner'

/** Which accounts the store was asked about since `from`. */
const touched = (from = 0) => new Set(globalThis.__world.calls.slice(from).map(c => c.id))
/** Nothing of his anywhere in this answer. */
const noneOfHis = (res, what) => {
  const text = JSON.stringify(bodyOf(res) ?? null) + res.chunks.join('')
  for (const mark of ['HIS-HAND', 'HIS SECRET', 'HIS RAW', HIS_FILE]) assert.ok(!text.includes(mark), `${what} leaked ${mark}`)
}

// ── reading ────────────────────────────────────────────────────────────────────

test('a new account reads an empty history — the normal shape, not a 404, and none of his', async () => {
  world()
  const res = await call('data', { cookie: FRIEND })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(bodyOf(res), { hands: [], tournaments: [], heroNames: [], heroName: null, duplicates: 0, hosted: true, empty: true })
  assert.deepEqual([...touched()], ['u5'])
})

test('a new account reads empty analysis and status, and none of his verdicts', async () => {
  world()
  const a = await call('analysis', { cookie: FRIEND })
  assert.equal(a.statusCode, 200)
  assert.deepEqual(bodyOf(a), { status: { state: 'empty', hands: 0, source: 'uploaded', revision: null }, files: [], reports: {} })
  const s = await call('analysis/status', { cookie: FRIEND })
  assert.equal(s.statusCode, 200)
  assert.equal(bodyOf(s).handsCached, 0)
  const v = await call('analysis/status', { cookie: FRIEND, url: '/api/coach/verdicts?part=verdicts' })
  assert.deepEqual(bodyOf(v), { items: [] })
  for (const r of [a, s, v]) noneOfHis(r, 'analysis')
  assert.deepEqual([...touched()], ['u5'])
})

test('his session, his token and his pre-accounts cookie all read his data', async () => {
  world()
  for (const creds of [{ cookie: HIM }, { authorization: BEARER }]) {
    const res = await call('data', creds)
    assert.equal(bodyOf(res).hands[0].id, 'wx:HIS-HAND')
  }
  assert.deepEqual([...touched()], ['me'])
})

test('his cookie from before accounts still works, and is swapped for one that names his account', async () => {
  const W = world()
  const body = `7.${Date.now() + 300 * 24 * 3600 * 1000}`
  const old = `${body}.${await session.hmac(body, SECRET)}`
  const res = await call('data', { cookie: old })
  assert.equal(res.statusCode, 200, 'not logged out')
  assert.equal(bodyOf(res).hands[0].id, 'wx:HIS-HAND')
  assert.equal(W.userLookups, 1, 'one lookup to learn whose it is')
  const fresh = session.readCookie(String(res.headers['set-cookie']).split(';')[0], session.COOKIE)
  const s = await session.verify(fresh, SECRET)
  assert.deepEqual([s.userId, s.dataId], [7, 'me'])
  // The new cookie needs no lookup.
  await call('data', { cookie: fresh })
  assert.equal(W.userLookups, 1)
})

test("a friend's pre-accounts cookie resolves to the friend, never to him", async () => {
  world()
  const body = `5.${Date.now() + 300 * 24 * 3600 * 1000}`
  const old = `${body}.${await session.hmac(body, SECRET)}`
  const res = await call('data', { cookie: old })
  assert.equal(bodyOf(res).empty, true)
  assert.deepEqual([...touched()], ['u5'])
})

test('a cookie edited to name his account is refused; a removed user gets no data', async () => {
  world()
  const [, , exp, sig] = FRIEND.split('.')
  assert.equal((await call('data', { cookie: `5.me.${exp}.${sig}` })).statusCode, 401)
  const body = `99.${Date.now() + 1000 * 3600}`
  const ghost = `${body}.${await session.hmac(body, SECRET)}`
  assert.equal((await call('data', { cookie: ghost })).statusCode, 401)
  assert.equal(touched().size, 0, 'nothing was read for either')
})

// ── grading ────────────────────────────────────────────────────────────────────

test('a friend may read their own grading plan, and may not start or publish grades', async () => {
  world()
  const plan = await call('grade', { cookie: FRIEND, method: 'POST', body: { action: 'plan', model: 'v2' } })
  noneOfHis(plan, 'plan')
  const status = await call('grade', { cookie: FRIEND, method: 'POST', body: { action: 'status', model: 'v2', jobs: [{ file: HIS_FILE, part: 0, parts: 1 }] } })
  assert.deepEqual(bodyOf(status), { jobs: [] })
  const exp = await call('grade', { cookie: FRIEND, method: 'POST', body: { action: 'export', model: 'v2', file: HIS_FILE } })
  assert.equal(exp.statusCode, 404, 'his file does not exist in their account')
  for (const action of ['grade', 'publish']) {
    const r = await call('grade', { cookie: FRIEND, method: 'POST', body: { action, model: 'v2', file: HIS_FILE } })
    assert.equal(r.statusCode, 403, action)
  }
  assert.deepEqual([...touched()], ['u5'])
})

// ── uploading ──────────────────────────────────────────────────────────────────

test("a friend's upload lands under their own account, and is graded there by itself", async () => {
  const W = world()
  const key = 'pal/20261110_FRIEND(1)_real_holdem_no-limit.txt'
  const text = handFile('FRIEND')
  const manifest = await call('import', { cookie: FRIEND, method: 'POST', body: { manifest: { [key]: text.length, [HIS_FILE]: 12 } } })
  assert.deepEqual(bodyOf(manifest).need.sort(), [HIS_FILE, key].sort(), 'his file is unknown to them')
  const up = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [key]: text } } })
  assert.equal(up.statusCode, 200)
  assert.equal(bodyOf(up).hands, 1)
  assert.equal(bodyOf(up).grading, true)
  await Promise.all(W.after)

  assert.deepEqual([...touched()], ['u5'], 'every call of the upload and its grading named the friend')
  const theirs = W.db.u5
  assert.deepEqual(Object.keys(theirs.history), [key])
  assert.ok(theirs.payloads['data.json.gz'] && theirs.payloads['history.json.gz'])
  assert.deepEqual(Object.keys(theirs.graded), ['v2|' + key], 'graded with the model the site shows')
  const published = JSON.parse(zlib.gunzipSync(theirs.payloads['analysis.json.gz'].gz))
  assert.deepEqual(Object.keys(published.reports), ['graded:20261110_FRIEND(1)_real_holdem_no-limit.txt'])

  // His account is exactly as it was.
  assert.deepEqual(Object.keys(W.db.me.history), [HIS_FILE])
  assert.equal(JSON.parse(zlib.gunzipSync(W.db.me.payloads['analysis.json.gz'].gz)).reports['wx:HIS-HAND'].his, true)

  // And each reads only their own.
  const data = bodyOf(await call('data', { cookie: FRIEND }))
  assert.equal(data.hands.length, 1)
  assert.equal(data.heroNames[0], 'pal')
  assert.equal(bodyOf(await call('data', { cookie: HIM })).hands[0].id, 'wx:HIS-HAND')
})

test('his upload is graded by the server, as everyone\'s is', async () => {
  const W = world()
  const key = 'novaplays/20261111_MINE(1)_real_holdem_no-limit.txt'
  const up = await call('import', { authorization: BEARER, method: 'POST', body: { files: { [key]: handFile('MINE', 'novaplays') } } })
  assert.equal(up.statusCode, 200)
  assert.equal(bodyOf(up).grading, true)
  assert.equal(W.after.length, 1)
  await Promise.all(W.after)
  assert.ok(W.graded.length > 0)
  assert.deepEqual([...touched()], ['me'])
})

test("a friend's history over the size cap is refused with 413, and nothing is written", async () => {
  const W = world()
  process.env.SNAPFOLD_FRIEND_MAX_BYTES = '1000'
  try {
    const big = handFile('BIG').padEnd(1500, '\n')
    const res = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { 'pal/big.txt': big } } })
    assert.equal(res.statusCode, 413)
    assert.match(bodyOf(res).error, /can hold/)
    assert.equal(bodyOf(res).maxBytes, 1000)
    assert.deepEqual(W.db.u5.history, {})
    assert.deepEqual(W.db.u5.payloads, {})
    assert.equal(W.after.length, 0)
    // His account has no cap.
    const his = await call('import', { authorization: BEARER, method: 'POST', body: { files: { 'novaplays/big.txt': big } } })
    assert.equal(his.statusCode, 200)
  } finally {
    delete process.env.SNAPFOLD_FRIEND_MAX_BYTES
  }
})

test('the default cap is 5 MB', async () => {
  world()
  const res = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { 'pal/huge.txt': 'x'.repeat(5 * 1024 * 1024 + 1) } } })
  assert.equal(res.statusCode, 413)
  assert.equal(bodyOf(res).maxBytes, 5 * 1024 * 1024)
})

// ── the coach ──────────────────────────────────────────────────────────────────

test("a friend's coach is their own, empty — none of his journal, threads or verdicts", async () => {
  world()
  const threads = await call('coach/threads', { cookie: FRIEND })
  assert.equal(threads.statusCode, 200, JSON.stringify(threads.body))
  assert.deepEqual(bodyOf(threads).threads, [])
  const notes = await call('coach/notes', { cookie: FRIEND })
  assert.equal(notes.statusCode, 200)
  const thread = await call('coach/thread', { cookie: FRIEND, url: '/api/coach/thread?scope=global' })
  assert.equal(thread.statusCode, 200)
  assert.deepEqual(bodyOf(thread).messages, [])
  const focus = await call('coach/focus', { cookie: FRIEND, method: 'POST', body: { items: [{ metric: 'no-such-metric' }] } })
  assert.equal(focus.statusCode, 400)
  for (const r of [threads, notes, thread, focus]) noneOfHis(r, 'the coach')
  assert.deepEqual([...touched()], ['u5'])
  for (const f of fs.readdirSync(COACH_DIR, { recursive: true })) {
    const full = path.join(COACH_DIR, String(f))
    if (fs.statSync(full).isFile() && !full.endsWith('index.db')) assert.ok(!fs.readFileSync(full, 'utf8').includes('HIS SECRET'), f)
  }
})

test("a friend's coach writes land under their account; his, read next on the same instance, are intact", async () => {
  const W = world()
  const r = await call('coach/thread/title', { cookie: FRIEND, method: 'POST', body: { scope: 'global', title: 'Friend chat' } })
  assert.equal(r.statusCode, 200)
  assert.deepEqual([...touched()], ['u5'])
  assert.equal(W.db.me.coach['journal/2026-11-01.md'], 'HIS SECRET JOURNAL')
  assert.equal(Object.keys(W.db.me.coach).length, 3, 'nothing written into his rows')

  const mark = W.calls.length
  const his = await call('coach/thread', { cookie: HIM, url: '/api/coach/thread?scope=global' })
  assert.equal(his.statusCode, 200)
  assert.equal(bodyOf(his).messages[0].content, 'HIS SECRET THREAD')
  assert.deepEqual([...touched(mark)], ['me'])
  assert.ok(!JSON.stringify(W.db.me.coach).includes('Friend chat'))
})

test('the coach does not run on his key for anyone else', async () => {
  world()
  const res = await call('coach/chat', { cookie: FRIEND, method: 'POST', body: { message: 'hi' } })
  assert.equal(res.statusCode, 409)
  assert.deepEqual(bodyOf(res), { error: 'Connect an AI key first.', needsKey: true })
  // Only whether the friend has a key of their own was read; nothing of his.
  assert.deepEqual([...touched()], ['u5'])
})

// ── /api/account ───────────────────────────────────────────────────────────────

test('/api/account answers who is logged in, and 401 to nobody', async () => {
  world()
  const url = '/api/login?account=1' // what vercel.json rewrites /api/account to
  const none = await call('login', { url })
  assert.equal(none.statusCode, 401, 'login.js is not guarded, so this path checks for itself')
  const forged = await call('login', { url, cookie: '5.u5.99999999999999.forged' })
  assert.equal(forged.statusCode, 401)

  const friend = await call('login', { url, cookie: FRIEND })
  assert.equal(friend.statusCode, 200)
  assert.deepEqual(bodyOf(friend), {
    email: 'pal@example.com',
    owner: false,
    coach: { connected: false, provider: null, last4: null, model: null, serverKey: false },
  })
  const him = await call('login', { url, cookie: HIM })
  assert.deepEqual(bodyOf(him), {
    email: 'him@example.com',
    owner: true,
    coach: { connected: false, provider: null, last4: null, model: null, serverKey: true },
  })
  const token = await call('login', { url, authorization: BEARER })
  assert.equal(bodyOf(token).owner, true)
  assert.equal(bodyOf(token).email, 'him@example.com')
})

test('vercel.json sends /api/account to the login function', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'))
  const rule = v.rewrites.find(r => r.source === '/api/account')
  assert.equal(rule?.destination, '/api/login?account=1')
  assert.ok(v.rewrites.indexOf(rule) < v.rewrites.length - 1, 'before the catch-all')
})

// ── uploads together, and grading once ─────────────────────────────────────────

const FILE = n => `pal/2026111${n}_T${n}(1)_real_holdem_no-limit.txt`

test('two uploads to one account at once both land: the second waits for the first', async () => {
  const W = world()
  const [a, b] = await Promise.all([
    call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(1)]: handFile('TONE') }, final: false } }),
    call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(2)]: handFile('TTWO') }, final: false } }),
  ])
  assert.equal(a.statusCode, 200)
  assert.equal(b.statusCode, 200)
  const history = JSON.parse(zlib.gunzipSync(W.db.u5.payloads['history.json.gz'].gz))
  assert.deepEqual(Object.keys(history).sort(), [FILE(1), FILE(2)], 'neither overwrote the other')
  assert.deepEqual(Object.keys(W.db.u5.history).sort(), [FILE(1), FILE(2)])
  assert.equal(W.leases['u5|import'], undefined, 'and the lease is given back')
})

test('two uploads at once cannot slip past the size cap between them', async () => {
  const W = world()
  const one = handFile('CAPPED')
  process.env.SNAPFOLD_FRIEND_MAX_BYTES = String(Math.floor(one.length * 3))
  try {
    const answers = await Promise.all([
      call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(3)]: one }, final: false } }),
      call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(4)]: one }, final: false } }),
    ])
    assert.deepEqual(answers.map(r => r.statusCode).sort(), [200, 413])
    assert.equal(Object.keys(W.db.u5.history).length, 1)
  } finally {
    delete process.env.SNAPFOLD_FRIEND_MAX_BYTES
  }
})

test('the cap is measured on the stored per-file rows', async () => {
  const W = world()
  // Rows the account already holds, with no history payload beside them.
  W.db.u5 = { payloads: {}, coach: {}, graded: {}, jobs: {}, v: 1, history: { 'pal/old.txt': { file: 'pal/old.txt', text: 'x'.repeat(900), sourceKey: 'o', hands: 1 } } }
  W.db.u5.history['pal/old.txt'].bytes = 900
  process.env.SNAPFOLD_FRIEND_MAX_BYTES = '1000'
  try {
    const res = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { 'pal/new.txt': 'y'.repeat(200) } } })
    assert.equal(res.statusCode, 413)
    assert.equal(bodyOf(res).bytes, 1100)
  } finally {
    delete process.env.SNAPFOLD_FRIEND_MAX_BYTES
  }
})

// ── more history than an account can hold ──────────────────────────────────────

/** `n` one-hand tournaments, one a day from 1 October, all the same size. */
const OCT = n => `pal/202610${String(n).padStart(2, '0')}_CAP(${n})_real_holdem_no-limit.txt`
const octFile = n => handFile('CAP' + String(n).padStart(2, '0'))
const withCap = async (bytes, run) => {
  process.env.SNAPFOLD_FRIEND_MAX_BYTES = String(bytes * 2) // these files are old: half is their share (historyFiles.ts)
  try {
    await run()
  } finally {
    delete process.env.SNAPFOLD_FRIEND_MAX_BYTES
  }
}
const sizesOf = files => Object.fromEntries(Object.entries(files).map(([k, t]) => [k, Buffer.byteLength(t)]))
const post = async (body, creds = { cookie: FRIEND }) => {
  const res = await call('import', { ...creds, method: 'POST', body })
  return { code: res.statusCode, ...bodyOf(res) }
}

test('a history over the cap keeps its most recent files, says so, and is not asked for twice', async () => {
  // It used to be refused whole: a new player with a big history got nothing in.
  const W = world()
  const all = Object.fromEntries([1, 2, 3, 4, 5].map(n => [OCT(n), octFile(n)]))
  await withCap(Buffer.byteLength(octFile(1)) * 3.5, async () => {
    const plan = await post({ manifest: sizesOf(all) })
    assert.deepEqual(plan.need, [OCT(5), OCT(4), OCT(3)], 'newest first')
    assert.deepEqual([plan.cap.keptFiles, plan.cap.leftOut, plan.cap.leftOutRecent], [3, 2, 0])
    assert.match(plan.cap.note, /2 files with older hands were left out/)
    // In two batches, as a big upload arrives.
    await post({ files: { [OCT(5)]: all[OCT(5)] }, final: false })
    const last = await post({ files: { [OCT(4)]: all[OCT(4)], [OCT(3)]: all[OCT(3)] }, final: true })
    assert.deepEqual([last.code, last.files, 'cap' in last], [200, 3, false])

    const again = await post({ manifest: sizesOf(all) })
    assert.deepEqual(again.need, [], 'the left-out files are not asked for again')
    assert.equal(again.cap.leftOut, 2, 'and it still says they are out')
    await Promise.all(W.after)
  })
})

test('a full account takes no newer file, says that plainly, and loses nothing', async () => {
  const W = world()
  await withCap(Buffer.byteLength(octFile(1)) * 2.5, async () => {
    await post({ files: { [OCT(1)]: octFile(1), [OCT(2)]: octFile(2) }, final: true })
    const more = { [OCT(9)]: octFile(9) }
    const plan = await post({ manifest: sizesOf(more) })
    assert.deepEqual(plan.need, [])
    assert.equal(plan.cap.leftOutRecent, 1)
    assert.match(plan.cap.note, /account is full .*1 file with newer hands could not be added/)
    // A client that sends it anyway is stopped by the server.
    const forced = await post({ files: more })
    assert.equal(forced.code, 413)
    assert.equal(forced.cap.leftOut, 1)
    assert.deepEqual(Object.keys(W.db.u5.history).sort(), [OCT(1), OCT(2)])
    await Promise.all(W.after)
  })
})

test('files sent without asking first are cut by the server the same way', async () => {
  const W = world()
  await withCap(Buffer.byteLength(octFile(1)) * 2.5, async () => {
    const r = await post({ files: Object.fromEntries([1, 2, 3].map(n => [OCT(n), octFile(n)])) })
    assert.deepEqual([r.code, r.added, r.cap.leftOut], [200, 2, 1])
    assert.deepEqual(Object.keys(W.db.u5.history).sort(), [OCT(2), OCT(3)])
    await Promise.all(W.after)
  })
})

test('his account is asked for everything, in the order offered, with no word of a cap', async () => {
  world()
  await withCap(10, async () => {
    const plan = await post({ manifest: { [OCT(1)]: 500, [OCT(2)]: 500 } }, { authorization: BEARER })
    assert.deepEqual(plan, { code: 200, need: [OCT(1), OCT(2)], known: 1 })
  })
})

/** One invented GGPoker cash hand: hero steals the blinds. `broken` prints a pot that does not add up. */
const ggHand = (n, broken = false) => `Poker Hand #HD${n}: Hold'em No Limit ($0.05/$0.1) - 2026/10/02 20:00:${String(n % 60).padStart(2, '0')}
Table 'NLHBlue1' 3-max Seat #1 is the button
Seat 1: Hero ($10 in chips)
Seat 2: aaaa1111 ($10 in chips)
Seat 3: bbbb2222 ($10 in chips)
aaaa1111: posts small blind $0.05
bbbb2222: posts big blind $0.1
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
Hero: raises $0.2 to $0.3
aaaa1111: folds
bbbb2222: folds
Uncalled bet ($0.2) returned to Hero
Hero collected $0.25 from pot
*** SUMMARY ***
Total pot $${broken ? '9' : '0.25'} | Rake $0 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
`

test('a GGPoker upload says what was in it, and a file read better today is taken again', async () => {
  const W = world()
  const A = 'ggpoker/GG20261002-2000 - a.txt'
  const B = 'ggpoker/GG20261002-2100 - b.txt'
  const a = ggHand(101) + '\n' + ggHand(102)
  const b = ggHand(102) + '\n' + ggHand(103) + '\n' + ggHand(104, true)
  const first = await post({ files: { [A]: a }, final: false, counts: true })
  assert.deepEqual([first.seenHands, first.newHands, first.unreadHands], [2, 2, 0])
  const plan = await post({ manifest: sizesOf({ [A]: a, [B]: b }) })
  assert.deepEqual([plan.need, plan.knownHands], [[B], 2])
  const second = await post({ files: { [B]: b }, final: true, counts: true })
  assert.deepEqual([second.seenHands, second.newHands, second.unreadHands, second.hands], [3, 1, 1, 3])
  await Promise.all(W.after)

  // As if it was sent when the parser could read only one of its hands.
  const db = W.db.u5
  db.history[A].hands = 1
  assert.ok(db.graded['v2|' + A])
  assert.deepEqual((await post({ manifest: sizesOf({ [A]: a }) })).need, [A])
  assert.equal((await post({ files: { [A]: a }, final: false, counts: true })).added, 1)
  assert.equal(db.graded['v2|' + A].sourceKey, '', 'to be graded again, but shown until then')
  assert.equal(db.history[A].hands, 2)
  assert.deepEqual((await post({ manifest: sizesOf({ [A]: a }) })).need, [], 'once')
  await Promise.all(W.after)
  assert.notEqual(db.graded['v2|' + A].sourceKey, '', 'and then it was')

  // An older file that reads better today adds to the account, not to what this upload brought.
  const p = db.payloads['data.json.gz']
  const data = JSON.parse(zlib.gunzipSync(p.gz).toString('utf8'))
  p.gz = zlib.gzipSync(JSON.stringify({ ...data, hands: data.hands.slice(1) }))
  const C = 'ggpoker/GG20261002-2200 - c.txt'
  const third = await post({ files: { [C]: ggHand(105) }, final: true, counts: true })
  assert.deepEqual([third.seenHands, third.newHands, third.hands], [1, 1, 4])
  const held = await post({ manifest: sizesOf({ [B]: b }), counts: true })
  assert.deepEqual([held.knownHands, held.knownUnread], [3, 1])
  await Promise.all(W.after)
})

test('a second CoinPoker download adds its hands to the day already there', async () => {
  const W = world()
  const cpHand = n => `CoinPoker Hand #${n}: NLH (₮0.05/₮0.10) 2026/10/02 20:00:${n} GMT
Table '9' 3-max Seat #1 is the button
Seat 1: Hero (₮10 in chips)
Seat 2: aaaa1111 (₮10 in chips)
Seat 3: bbbb2222 (₮10 in chips)
aaaa1111: posts small blind ₮0.05
bbbb2222: posts big blind ₮0.10
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
Hero: raises ₮0.20 to ₮0.30
aaaa1111: folds
bbbb2222: folds
Hero: RETURN ₮0.20
*** SHOWDOWN ***
Hero collected ₮0.25 from pot
*** SUMMARY ***
Total pot ₮0.25 | Rake ₮0`
  const day = (...ns) => ns.map(cpHand).join('\n\n') + '\n'
  const K = 'coinpoker/CP20261002 cash.txt'
  const send = (text, final = false) => post({ files: { [K]: text }, final, counts: true })
  const got = r => [r.seenHands, r.newHands, r.hands]
  assert.deepEqual(got(await send(day(10, 11))), [2, 2, 2])
  assert.deepEqual(got(await send(day(11, 12))), [2, 1, 3], 'the hand sent before is not lost, nor counted as sent now')
  const again = await send(day(10))
  assert.deepEqual([again.added, again.seenHands], [0, 1])
  const held = await post({ manifest: sizesOf({ [K]: day(10, 11, 12) }), counts: true })
  assert.deepEqual([held.need, held.knownHands], [[], 3])
  // Other hands of that day, the same size to the byte.
  const other = await post({ manifest: sizesOf({ [K]: day(13, 14, 15) }), marks: { [K]: 'not the same' }, counts: true })
  assert.deepEqual(other.need, [K])
  // One stored cut short is put right by a whole copy, and is then a new hand.
  await send(cpHand(20).split('*** SUMMARY')[0])
  assert.deepEqual(got(await send(day(20), true)), [1, 1, 4])
  await Promise.all(W.after)
})

test('a CoinPoker tournament sent by hand and then by the Mac app is one, with its result', async () => {
  const W = world()
  const cpHand = (n, code) => `CoinPoker Hand #${n}: NLH (50/100) 2026/10/02 20:00:${n} GMT
Tournament '₮5 Daily' '77' 3-max Seat #1 is the button
Seat 1: Hero (1,000 in chips)
Seat 2: ${code} (1,000 in chips)
${code}: posts small blind 50
Hero: posts big blind 100
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
${code}: folds
Hero: RETURN 50
*** SHOWDOWN ***
Hero collected 100 from pot
*** SUMMARY ***
Total pot 100`
  const K = 'coinpoker/CP20261002 T77.txt'
  const R = 'coinpoker/CP20261002 T77_summary.txt'
  const result = (place, ...before) => ['CoinPoker Tournament #77', 'Name : ₮5 Daily', 'Buy-in : 5', 'Players : 90', ...before, `Entry : ${place} / 0`, ''].join('\n')
  const first = await post({ files: { [K]: [10, 11].map(n => cpHand(n, 'aaaa1111')).join('\n\n') }, final: false, counts: true })
  assert.deepEqual([first.hands, first.newHands, first.unread, first.tournaments], [2, 2, 0, 0])
  const app = await post({ files: { [K]: [11, 12].map(n => cpHand(n, 'bbbb2222')).join('\n\n'), [R]: result(40, 'Entry : ? / 0') }, final: false })
  assert.deepEqual([app.hands, app.tournaments, app.unread], [3, 1, 0])
  // The place moved while others could still buy in: same size, other content.
  const moved = await post({ manifest: sizesOf({ [R]: result(44, 'Entry : ? / 0') }), marks: { [R]: 'another' } })
  assert.deepEqual(moved.need, [R])
  assert.equal((await post({ files: { [R]: result(44, 'Entry : ? / 0') }, final: false })).added, 1)
  // The log has since dropped the first entry.
  assert.equal((await post({ files: { [R]: result(44) }, final: true })).added, 0)
  await Promise.all(W.after)
})

test('a Winamax upload is counted for the page, and not for the Mac app, which never asks', async () => {
  const W = world()
  const files = { [OCT(1)]: octFile(1) }
  const sent = await post({ files, final: false, counts: true })
  assert.deepEqual([sent.newHands, sent.unreadHands, sent.newHands], [sent.hands, 0, sent.seenHands])
  assert.equal((await post({ manifest: sizesOf(files), counts: true })).knownHands, sent.hands)
  assert.equal('knownHands' in (await post({ manifest: sizesOf(files) })), false)
  assert.equal('newHands' in (await post({ files: { [OCT(2)]: octFile(2) }, final: false })), false)
  await Promise.all(W.after)
})

test('a last batch with nothing in it still starts the grading of the ones before', async () => {
  const W = world()
  await post({ files: { [OCT(1)]: octFile(1) }, final: false })
  assert.equal(W.after.length, 0)
  await post({ files: { [OCT(1)]: octFile(1) }, final: true })
  assert.equal(W.after.length, 1)
  await Promise.all(W.after)
})

test("whose folder is whose: only the caller's own players", async () => {
  const W = world()
  await post({ files: { 'Old Pal/a.txt': handFile('AAA', 'pal') }, final: false })
  assert.deepEqual(await post({ accounts: true }), { code: 200, accounts: { pal: 'Old Pal' } })
  assert.deepEqual([...touched()], ['u5'])
  assert.equal(W.after.length, 0)
})

test('one grading run per account: a second trigger leaves, and the first grades what arrived meanwhile', async () => {
  const W = world()
  let open
  W.gradeGate = new Promise(r => (open = r))
  // The first upload's grading starts and is held mid-file.
  const first = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(5)]: handFile('TFIVE') } } })
  assert.equal(bodyOf(first).grading, true)
  await new Promise(r => setTimeout(r, 10))
  // A second upload while it runs: its trigger finds the lease taken.
  const second = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(6)]: handFile('TSIX') } } })
  assert.equal(second.statusCode, 200)
  open()
  const runs = await Promise.all(W.after)
  assert.deepEqual(runs.map(r => r.skipped ?? 'ran').sort(), ['already grading', 'ran'])
  assert.deepEqual(W.graded.sort(), [FILE(5), FILE(6)].map(f => f.slice(4)).sort(), 'each file graded once, both graded')
  assert.equal(W.leases['u5|grade'], undefined, 'the lease is released')
})

test('batches marked not-final do not start grading; the final one does', async () => {
  const W = world()
  const a = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(7)]: handFile('TSEVEN') }, final: false } })
  assert.equal(bodyOf(a).grading, false)
  assert.equal(W.after.length, 0)
  const b = await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(8)]: handFile('TEIGHT') }, final: true } })
  assert.equal(bodyOf(b).grading, true)
  await Promise.all(W.after)
  assert.equal(W.graded.length, 2, 'one run grades the whole upload')
})

test('a manifest that needs nothing starts grading at most once in ten minutes', async () => {
  const W = world()
  const text = handFile('TNINE')
  await call('import', { cookie: FRIEND, method: 'POST', body: { files: { [FILE(9)]: text }, final: false } })
  for (let i = 0; i < 3; i++) {
    const m = await call('import', { cookie: FRIEND, method: 'POST', body: { manifest: { [FILE(9)]: Buffer.byteLength(text) } } })
    assert.deepEqual(bodyOf(m).need, [])
  }
  assert.equal(W.after.length, 1)
  await Promise.all(W.after)
})

// ── grading a new account by itself ────────────────────────────────────────────
//
// Shortest files first meant a new player's latest session was graded last, and
// a run that was out of time simply stopped until the next upload.

/** A stored file of `hands` hands, `day` days into October 2026. */
const stored = (day, hands, name = 'PLAY') => {
  const file = `pal/${20261000 + day}_${name}(${day})_real_holdem_no-limit.txt`
  const text = 'text of ' + file
  return { file, text, sourceKey: sourceKeyOf(Buffer.from(text)), hands }
}
const bare = f => f.file.slice(4)

/**
 * The friend's account holding these files, a clock that only grading moves,
 * and the site's own address wired to the real /api/grade function.
 */
async function gradingWorld(files, run, { gradeMs = 0, answer = null } = {}) {
  const W = world()
  W.db.u5 = { payloads: {}, coach: {}, history: Object.fromEntries(files.map(f => [f.file, f])), graded: {}, jobs: {}, v: 1 }
  W.gradeMs = gradeMs
  W.asked = []
  const { fetch } = globalThis
  const { now } = Date
  const { error } = console
  W.errors = []
  Date.now = () => now() + W.clock
  console.error = (...a) => W.errors.push(a.join(' '))
  process.env.SNAPFOLD_URL = 'https://site.test'
  globalThis.fetch = async (url, init) => {
    W.asked.push({ url, init, leased: !!W.leases['u5|grade'] })
    if (answer) return answer()
    const cookie = init.headers.cookie.replace('snapfold_session=', '')
    const res = await call('grade', { cookie, method: init.method, body: JSON.parse(init.body) })
    return { status: res.statusCode }
  }
  /** Start grading the way an upload's last, empty batch does, and wait for every run after it. */
  W.start = async () => {
    const from = W.after.length
    await post({ files: {}, final: true })
    for (let i = from; i < W.after.length; i++) await W.after[i]
    return Promise.all(W.after.slice(from))
  }
  try {
    await run(W)
  } finally {
    globalThis.fetch = fetch
    Date.now = now
    console.error = error
    delete process.env.SNAPFOLD_URL
  }
}
const progress = async (creds = { cookie: FRIEND }) => bodyOf(await call('grade', { ...creds, method: 'POST', body: { action: 'progress', model: 'v2' } }))

test('the newest session is graded first, however long it is', async () => {
  const files = [stored(3, 5), stored(20, 25), stored(11, 1)]
  await gradingWorld(files, async W => {
    await W.start()
    assert.deepEqual(W.graded, [files[1], files[2], files[0]].map(bare))
  })
})

test('only the newest 1,000 hands are graded, in whole files, and the progress ends there', async () => {
  // 30 hands a day: 34 days make 1,020, and the oldest six are outside.
  const files = Array.from({ length: 40 }, (_, i) => stored(i + 1, 30))
  await gradingWorld(files, async W => {
    assert.deepEqual(await progress(), { handsTotal: 1020, handsDone: 0, handsFailed: 0, handsRemaining: 1020 })
    await W.start()
    assert.deepEqual(W.graded, files.slice(6).reverse().map(bare))
    assert.deepEqual(await progress(), { handsTotal: 1020, handsDone: 1020, handsFailed: 0, handsRemaining: 0 })
    assert.equal(W.asked.length, 0, 'finished in time, so nothing carries on')

    // A session played later is always inside, and what was graded stays graded.
    const tonight = stored(60, 12, 'TONIGHT')
    W.db.u5.history[tonight.file] = tonight
    W.graded.length = 0
    await W.start()
    assert.deepEqual(W.graded, [bare(tonight)])
    assert.equal(Object.keys(W.db.u5.graded).length, 35)
    assert.equal((await progress()).handsRemaining, 0)
  })
})

test('out of time, the server carries on by itself until the hands are graded', async () => {
  const files = Array.from({ length: 10 }, (_, i) => stored(i + 1, 10))
  await gradingWorld(files, async W => {
    const runs = await W.start()
    assert.deepEqual(W.graded, [...files].reverse().map(bare), 'each file once, newest first across the runs')
    assert.deepEqual(runs.map(r => r.continued ?? null), [1, 2, null])
    assert.ok(W.asked.every(a => a.url === 'https://site.test/api/grade' && !a.leased), 'the lease is free before the next run is asked for')
    assert.equal(W.leases['u5|grade'], undefined)
    assert.deepEqual([...touched()], ['u5'])
  }, { gradeMs: 150_000 })
})

test('a tournament longer than a whole run is graded in parts, and taken up where it stopped', async () => {
  const long = stored(9, 300, 'LONG')
  await gradingWorld([long, stored(2, 5)], async W => {
    await W.start()
    assert.equal(W.asked.length, 2)
    assert.deepEqual(W.graded, [...Array.from({ length: 10 }, (_, i) => `${bare(long)}#${i}/10`), bare(stored(2, 5))])
    assert.equal((await progress()).handsRemaining, 0)
  }, { gradeMs: 150_000 })
})

test('carrying on cannot loop: a hard limit on runs, and none after a run that graded nothing', async () => {
  const files = Array.from({ length: 20 }, (_, i) => stored(i + 1, 10))
  await gradingWorld(files, async W => {
    await W.start()
    assert.equal(W.graded.length, 5, 'the first run and four more, one slow file each')
    assert.equal(W.asked.length, 4)
  }, { gradeMs: 700_000 })
  await gradingWorld(files, async W => {
    W.broken = () => true
    await W.start()
    assert.equal(W.asked.length, 0)
    assert.equal(W.graded.length, 1)
    // The failed file is not tried again, and is not waited for either.
    await W.start()
    assert.equal(new Set(W.graded).size, W.graded.length)
    assert.equal((await progress()).handsFailed, 20)
  }, { gradeMs: 700_000 })
})

test('a next run that cannot be started is logged without its credentials, and nothing breaks', async () => {
  const files = [stored(1, 10), stored(2, 10)]
  await gradingWorld(files, async W => {
    await W.start()
    assert.equal(W.graded.length, 1)
    assert.match(W.errors.join('\n'), /run 1 was not started: answered 508/)
    const sent = JSON.parse(W.asked[0].init.body)
    for (const secret of [SECRET, sent.signature, W.asked[0].init.headers.cookie]) assert.ok(!W.errors.join('\n').includes(secret))
  }, { gradeMs: 700_000, answer: () => ({ status: 508 }) })
})

test('grading stops at ninety minutes a day, says so, and takes up the rest the next day', async () => {
  const files = Array.from({ length: 20 }, (_, i) => stored(i + 1, 10))
  await gradingWorld(files, async W => {
    W.db.u5.used = { 'grade-ms': 80 * 60_000 }
    await W.start()
    assert.equal(W.graded.length, 2, 'ten minutes were left, and the file under way is finished')
    assert.equal(W.asked.length, 0, 'no next run is asked for')
    assert.deepEqual(await progress(), { handsTotal: 200, handsDone: 20, handsFailed: 0, handsRemaining: 180, limited: true })
    // Sending altered files again buys nothing.
    await W.start()
    assert.equal(W.graded.length, 2)
    W.db.u5.used = {} // the next day
    await W.start()
    assert.ok(W.graded.length > 2)
    assert.equal((await progress()).limited, undefined)
  }, { gradeMs: 400_000 })
})

test('grades are still published when the time spent could not be counted', async () => {
  const files = [stored(1, 10), stored(2, 10)]
  await gradingWorld(files, async W => {
    W.countFails = true
    await W.start()
    assert.equal(W.graded.length, 2)
    assert.equal(Object.keys(JSON.parse(zlib.gunzipSync(W.db.u5.payloads['analysis.json.gz'].gz)).reports).length, 2)
  })
})

test('an account sends 200 uploads a day, his any number, and a refused one says so', async () => {
  const W = world()
  const send = (creds, n) => post({ files: { [FILE(n)]: handFile('UP' + n) }, final: false }, creds)
  for (const id of ['u5', 'me']) (W.db[id] ??= { payloads: {}, coach: {}, history: {}, graded: {}, jobs: {}, v: 1 }).used = { uploads: 199 }
  assert.equal((await send({ cookie: FRIEND }, 1)).code, 200)
  const over = await send({ cookie: FRIEND }, 2)
  assert.equal(over.code, 429)
  assert.match(over.error, /not added.*tomorrow/)
  assert.deepEqual(Object.keys(W.db.u5.history), [FILE(1)])
  assert.equal((await send({ cookie: FRIEND }, 1)).code, 200, 'sending what is already there is not an upload')
  for (const n of [1, 2, 3]) assert.equal((await send({ cookie: HIM }, n)).code, 200)
})

test('nobody but the server can ask for the next run', async () => {
  const files = [stored(1, 10), stored(2, 10)]
  await gradingWorld(files, async W => {
    await W.start()
    const real = JSON.parse(W.asked[0].init.body)
    const before = W.after.length
    const ask = async (creds, body) => (await call('grade', { ...creds, method: 'POST', body })).statusCode
    assert.equal(await ask({}, real), 401, 'a stranger, even with a real signature')
    assert.equal(await ask({ cookie: FRIEND }, { action: 'continue', model: 'v2', n: 1 }), 403, 'a player without one')
    assert.equal(await ask({ cookie: FRIEND }, { ...real, n: 2 }), 403, 'another run number')
    assert.equal(await ask({ cookie: FRIEND }, { ...real, expires: real.expires + 1 }), 403, 'a later time')
    assert.equal(await ask({ cookie: await session.issue(6, 'u6', SECRET) }, real), 403, 'another account')
    assert.equal(await ask({ authorization: BEARER }, real), 403, 'and never his')
    W.clock += 121_000
    assert.equal(await ask({ cookie: FRIEND }, real), 403, 'or two minutes later')
    assert.equal(W.after.length, before, 'none of them started anything')
  }, { gradeMs: 700_000, answer: () => ({ status: 202 }) })
})

test('his account has the same window as any other; plan still lists every file', async () => {
  const W = world()
  for (let i = 1; i <= 40; i++) W.db.me.history[`novaplays/f${i}.txt`] = { ...stored(i, 30), file: `novaplays/f${i}.txt` }
  const plan = bodyOf(await call('grade', { authorization: BEARER, method: 'POST', body: { action: 'plan', model: 'v2' } }))
  assert.equal(plan.files.length, 41)
  const p = await progress({ cookie: HIM })
  assert.ok(p.handsTotal >= 1000 && p.handsTotal < 1200 && p.handsRemaining > 0)
  assert.equal(W.after.length, 0)
})

// ── a removed account ──────────────────────────────────────────────────────────

test("deleting a friend's users row ends their access at the next daily check", async () => {
  const W = world()
  const dayOld = await session.issue(5, 'u5', SECRET, Date.now() - 2 * 24 * 60 * 60 * 1000)
  // Still a user: checked, and handed a fresh cookie.
  const ok = await call('data', { cookie: dayOld })
  assert.equal(ok.statusCode, 200)
  assert.equal(W.userLookups, 1)
  const fresh = session.readCookie(String(ok.headers['set-cookie']).split(';')[0], session.COOKIE)
  assert.equal((await session.verify(fresh, SECRET)).dataId, 'u5')
  // A fresh cookie is not checked again until it is a day old.
  await call('data', { cookie: fresh })
  assert.equal(W.userLookups, 1)

  // Removed.
  W.users = W.users.filter(u => u.id !== 5)
  const gone = await call('data', { cookie: dayOld })
  assert.equal(gone.statusCode, 401)
  assert.equal(gone.headers['set-cookie'], undefined, 'and no renewal')
  assert.equal((await call('login', { url: '/api/login?account=1', cookie: dayOld })).statusCode, 401)
})

test('his session is never looked up, however old', async () => {
  const W = world()
  W.users = W.users.filter(u => u.id !== 7)
  const old = await session.issue(7, 'me', SECRET, Date.now() - 40 * 24 * 60 * 60 * 1000)
  const res = await call('data', { cookie: old })
  assert.equal(res.statusCode, 200)
  assert.equal(W.userLookups, 0)
})

test('an upload remembers whether the Mac app or the website sent it', async () => {
  const W = world()
  for (const [agent, via] of [['Snapfold-Mac/1.0', 'app'], ['Mozilla/5.0', 'site']]) {
    const res = await call('import', { cookie: FRIEND, method: 'POST', agent, body: { files: { [`pal/20261001_${via}.txt`]: handFile(via.toUpperCase()) } } })
    assert.equal(res.statusCode, 200)
    assert.equal(W.db.u5.payloads['history.json.gz'].meta.via, via)
  }
})
