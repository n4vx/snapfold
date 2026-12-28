// Solves on the solver service (modal/solver_app.py), seen from both ends that
// live in this repo: the /api/solves routes that forward and save
// (online/functions/analysis/status.ts, ?run / ?call / ?cancel), and the
// browser's poller (src/lib/remoteSolver.ts). The service is a fake `fetch`;
// nothing here touches the network, Modal or Neon.
//
// What would fail without throwing:
//   - a friend polling his call id and getting HIS solve saved into her library;
//   - a finished solve saved twice (server and browser) or not at all;
//   - a missing env var or a dead service shown as "the solve failed" instead
//     of an offer to solve on the device;
//   - a cancelled solve still running — and billing — on the service.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

import { bundleFunctions } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const outdir = fs.mkdtempSync(path.join(cache, 'remote-solve-'))
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

const STORE = `
export const touchUser = async () => {}
const W = () => globalThis.__solves
const acct = (fn, id) => { W().calls.push({ fn, id }); return (W().rows[id] ??= {}) }
export const OWNER_DATA_ID = 'me'
export const asDataId = v => v
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
export class SolvesFull extends Error {}
export async function saveSolve(id, s, spot, result) {
  if (W().failSave) throw new Error('database is asleep')
  acct('saveSolve', id)[s.key] = { summary: s, spot, result }
}
export async function reserveSolveRun(id, limits) {
  const runs = (W().runs ??= [])
  const mine = runs.filter(r => r.id === id)
  if (mine.filter(r => !r.finished).length >= limits.running) return { refused: 'running' }
  if (mine.length >= limits.perHour) return { refused: 'hourly' }
  runs.push({ id, runId: String(runs.length + 1), finished: false })
  return { id: String(runs.length) }
}
export async function setSolveRunCall(id, runId, callId, spotKey) {
  if (W().failSetCall) throw new Error('database hiccup')
  Object.assign(W().runs.find(r => r.runId === runId), { callId, spotKey })
}
export async function runningCallFor(id, spotKey) {
  return (W().runs ?? []).filter(r => r.id === id && r.spotKey === spotKey && !r.finished && r.callId).at(-1)?.callId ?? null
}
export async function finishSolveRun(id, ref) {
  for (const r of W().runs ?? []) if (r.id === id && (r.runId === ref.runId || (ref.callId && r.callId === ref.callId))) r.finished = true
}
export async function solvesStamp() { return "0@" }
export async function openSolveCalls(id) {
  return (W().runs ?? []).filter(r => r.id === id && !r.finished && r.callId).map(r => r.callId)
}
export async function listSolves(id) { return Object.values(acct('listSolves', id)).map(r => r.summary) }
export async function readSolve(id, key) { return acct('readSolve', id)[key] ?? null }
export async function deleteSolve(id, key) { const d = acct('deleteSolve', id); const had = key in d; delete d[key]; return had }
const unused = async () => { throw new Error('not in these tests') }
export const loadCoachFile = unused, readPayload = unused, readPayloadMeta = unused, findUser = unused,
  findUserById = unused, createUser = unused, reserveLoginSend = unused, invitesLocked = unused, recordInviteMiss = unused,
  releaseLoginSend = unused, saveLoginCode = unused, spendLoginAttempt = unused, dropLoginCode = unused
`

await bundleFunctions({
  entries: [path.join(ROOT, 'online', 'functions', 'analysis', 'status.ts')],
  outdir,
  plugins: [stub('stub-store', /\/store$/, STORE)],
})
const status = (await import(pathToFileURL(path.join(outdir, 'analysis', 'status.js')).href)).default

const SECRET = 'test-secret-remote'
process.env.SESSION_SECRET = SECRET
process.env.SNAPFOLD_API_TOKEN = 'tok-owner'
const sessionOut = path.join(outdir, 'session.mjs')
await esbuild.build({ entryPoints: [path.join(ROOT, 'online', 'lib', 'session.ts')], outfile: sessionOut, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
const session = await import(pathToFileURL(sessionOut).href)
const HIM = await session.issue(7, 'me', SECRET)
const FRIEND = await session.issue(5, 'u5', SECRET)

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; return res }
  res.end = body => { if (body !== undefined) res.body = typeof body === 'string' ? JSON.parse(body) : body; return res }
  return res
}
async function call(cookie, { method = 'GET', query = '', body } = {}) {
  const res = fakeRes()
  await status({ method, url: '/api/analysis/status?part=solves&' + query, headers: { cookie: `snapfold_session=${cookie}`, 'content-type': 'application/json' }, body }, res)
  return res
}

const HERO = 'AhKd'
const ST = { bet: '33%, 75%', raise: 'a' }
const STREETS = { flop: ST, turn: ST, river: ST }
const SPOT = {
  input: {
    oopRange: 'AA,KK,AKs', ipRange: 'QQ,JJ', flop: ['Kh', 'Td', '4c'], startingPot: 5.5, effectiveStack: 40,
    sizes: { oop: STREETS, ip: STREETS }, line: [], targetExploitability: 0.02, maxIterations: 300,
  },
  hero: 'oop', heroCombo: HERO, heroAction: { kind: 'check', label: 'Check' },
  provenance: { oop: 'BB defend', ip: 'BTN open' }, chipEvOnly: true, key: 'spot-1',
}
const RESULT = {
  node: {
    player: 'oop',
    actions: [{ kind: 'check', label: 'Check' }, { kind: 'bet', to: 2.4, label: 'Bet 2.4' }],
    strategy: { [HERO]: [0.123456, 0.876544], QsQh: [1, 0] },
    ev: { [HERO]: [1.23456, 2.5], QsQh: [0, 0] },
    weights: { [HERO]: 1, QsQh: 0 },
    overall: [0.4, 0.6],
  },
  approximations: [], exploitability: 0.0412345, iterations: 120, ms: 61234, memoryMB: 2100.04,
}
const REQUEST = { handId: 'wx:9', step: 4, game: 'mtt', spot: SPOT }

/** The solver service: calls keep their meta, as /solve stores it. */
function fakeService({ down = false, token = 'svc-token' } = {}) {
  const svc = { calls: {}, seen: [], next: 1 }
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url)
    svc.seen.push({ path: u.pathname + u.search, method: init.method ?? 'GET' })
    if (down) throw new TypeError('fetch failed')
    if (init.headers?.authorization !== `Bearer ${token}`) return new Response('{}', { status: 401 })
    const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s })
    if (u.pathname === '/solve') {
      const body = JSON.parse(init.body)
      const id = `fc-${svc.next++}`
      svc.calls[id] = { state: 'running', meta: body.meta, input: body.input }
      return json({ callId: id })
    }
    const c = svc.calls[u.searchParams.get('id')]
    if (!c) return json({ detail: 'No solve with that id.' }, 404)
    if (u.pathname === '/status') {
      const { input, ...rest } = c
      return json(rest)
    }
    if (u.pathname === '/cancel') {
      c.state = 'cancelled'
      return json({ state: 'cancelled' })
    }
    return json({}, 404)
  }
  return svc
}
const world = () => (globalThis.__solves = { calls: [], rows: {} })
const realFetch = globalThis.fetch
test.after(() => { globalThis.fetch = realFetch })

function env(on = true) {
  if (on) {
    process.env.SOLVER_URL = 'https://solver.example/'
    process.env.SOLVER_TOKEN = 'svc-token'
  } else {
    delete process.env.SOLVER_URL
    delete process.env.SOLVER_TOKEN
  }
}

test('no SOLVER_URL on the site: an unreachable answer, not a failed solve', async () => {
  world(); env(false); fakeService()
  const r = await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })
  assert.equal(r.statusCode, 503)
  assert.equal(r.body.unreachable, true)
  assert.match(r.body.error, /SOLVER_URL/)
})

test('run → poll → done: forwarded with the account, saved once on the server, compacted', async () => {
  const w = world(); env(); const svc = fakeService()
  const start = await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })
  assert.equal(start.statusCode, 200)
  const id = start.body.callId
  assert.equal(svc.calls[id].meta.dataId, 'me')
  assert.deepEqual(svc.calls[id].input, SPOT.input, 'a spot within the rules goes through untouched')
  assert.equal(svc.seen[0].path, '/solve', 'trailing slash on SOLVER_URL is tolerated')

  svc.calls[id].progress = { iteration: 30, exploitability: 0.2, target: 0.055, threads: 64 }
  const running = await call(HIM, { query: `call=${id}` })
  assert.deepEqual(running.body, { state: 'running', progress: svc.calls[id].progress })
  assert.equal(w.calls.filter(c => c.fn === 'saveSolve').length, 0)

  Object.assign(svc.calls[id], { state: 'done', result: RESULT })
  const done = await call(HIM, { query: `call=${id}` })
  assert.equal(done.body.state, 'done')
  assert.equal(done.body.summary.key, 'spot-1')
  assert.equal(done.body.summary.handId, 'wx:9')
  assert.equal(done.body.result.node.strategy[HERO][0], 0.123, 'compacted like a browser upload')
  assert.ok(!('QsQh' in done.body.result.node.strategy), 'zero-weight combos dropped')
  assert.deepEqual(w.calls.filter(c => c.fn === 'saveSolve').map(c => c.id), ['me'])
  assert.ok(w.rows.me['spot-1'])
})

test("a friend polling or cancelling his call id gets nothing — and nothing is saved under her", async () => {
  const w = world(); env(); const svc = fakeService()
  const id = (await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId
  Object.assign(svc.calls[id], { state: 'done', result: RESULT })
  assert.equal((await call(FRIEND, { query: `call=${id}` })).statusCode, 404)
  assert.equal((await call(FRIEND, { method: 'POST', query: `cancel=${id}` })).statusCode, 404)
  assert.equal(svc.calls[id].state, 'done')
  assert.equal(w.calls.filter(c => c.fn === 'saveSolve').length, 0)
  assert.equal((await call(HIM, { query: 'call=fc-unknown' })).statusCode, 404)
})

test('cancel reaches the service; a failed solve and a failed save are each said', async () => {
  const w = world(); env(); const svc = fakeService()
  const a = (await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId
  const c = await call(HIM, { method: 'POST', query: `cancel=${a}` })
  assert.deepEqual(c.body, { state: 'cancelled' })
  assert.ok(svc.seen.some(s => s.path === `/cancel?id=${a}` && s.method === 'POST'))
  assert.deepEqual((await call(HIM, { query: `call=${a}` })).body, { state: 'cancelled' })

  const b = (await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId
  Object.assign(svc.calls[b], { state: 'failed', error: 'This spot is too big to solve on this device: …' })
  assert.deepEqual((await call(HIM, { query: `call=${b}` })).body, { state: 'failed', error: 'This spot is too big to solve on this device: …' })

  const d = (await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId
  Object.assign(svc.calls[d], { state: 'done', result: RESULT })
  w.failSave = true
  const r = await call(HIM, { query: `call=${d}` })
  assert.equal(r.body.state, 'done')
  assert.match(r.body.saveError, /asleep/)
  assert.ok(r.body.result)
})

test('a dead service or a wrong token is "unreachable"; a malformed spot is a 400', async () => {
  world(); env(); fakeService({ down: true })
  const down = await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })
  assert.equal(down.statusCode, 503)
  assert.equal(down.body.unreachable, true)
  fakeService({ token: 'other' })
  const refused = await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })
  assert.equal(refused.statusCode, 503)
  assert.match(refused.body.error, /token/)
  fakeService()
  const bad = await call(HIM, { method: 'POST', query: 'run=1', body: { ...REQUEST, spot: { ...SPOT, input: { line: [] } } } })
  assert.equal(bad.statusCode, 400)
  const big = await call(HIM, { method: 'POST', query: 'run=1', body: JSON.stringify({ ...REQUEST, pad: 'x'.repeat(200_000) }) })
  assert.equal(big.statusCode, 413)
})

test('a spot asking for more effort than the rules is clamped; a wide or long one is refused', async () => {
  world(); env(); const svc = fakeService()
  const greedy = { ...REQUEST, spot: { ...SPOT, input: { ...SPOT.input, targetExploitability: 0.0001, maxIterations: 100000 } } }
  const id = (await call(HIM, { method: 'POST', query: 'run=1', body: greedy })).body.callId
  // 0.1bb floor over a 5.5bb pot beats the 1% share
  assert.ok(Math.abs(svc.calls[id].input.targetExploitability - 0.1 / 5.5) < 1e-12)
  assert.equal(svc.calls[id].input.maxIterations, 300)
  const wide = { flop: { bet: '10%, 20%, 30%, 40%, 50%', raise: 'a' }, turn: ST, river: ST }
  const r1 = await call(HIM, { method: 'POST', query: 'run=1', body: { ...REQUEST, spot: { ...SPOT, input: { ...SPOT.input, sizes: { oop: wide, ip: STREETS } } } } })
  assert.equal(r1.statusCode, 400)
  assert.match(r1.body.error, /more than 4 sizes/)
  const line = Array.from({ length: 41 }, () => ({ kind: 'action', player: 'oop', action: 'check' }))
  const r2 = await call(HIM, { method: 'POST', query: 'run=1', body: { ...REQUEST, spot: { ...SPOT, input: { ...SPOT.input, line } } } })
  assert.equal(r2.statusCode, 400)
})

/** The same request, a different spot (its own key). */
const spotReq = k => ({ ...REQUEST, spot: { ...REQUEST.spot, key: k } })

test('two solves at once per account, the third waits; a finished one frees its place', async () => {
  world(); env(); const svc = fakeService()
  const a = (await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s1') })).body.callId
  assert.ok((await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s2') })).body.callId)
  const third = await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s3') })
  assert.equal(third.statusCode, 429)
  assert.match(third.body.error, /already running/)
  assert.equal(Object.keys(svc.calls).length, 2, 'the refused start never reached the service')
  assert.equal((await call(FRIEND, { method: 'POST', query: 'run=1', body: spotReq('s4') })).statusCode, 200, 'limits are per account')
  Object.assign(svc.calls[a], { state: 'failed', error: 'x' })
  await call(HIM, { query: `call=${a}` })
  assert.equal((await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s5') })).statusCode, 200)
})

test('a solve nobody watched is saved when he next lists his solves, and frees its place', async () => {
  const w = world(); env(); const svc = fakeService()
  const a = (await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s6') })).body.callId
  const b = (await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s7') })).body.callId
  // The card was closed and the coach stopped waiting: nothing polls. One lands, one vanishes.
  Object.assign(svc.calls[a], { state: 'done', result: RESULT })
  delete svc.calls[b]
  const list = await call(HIM)
  assert.equal(list.statusCode, 200)
  assert.equal(list.body.items.length, 1, 'the finished one was collected and saved')
  assert.ok(w.runs.every(r => r.finished), 'both stop counting as running')
  assert.equal((await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s8') })).statusCode, 200)
  // A friend's list never touches his runs.
  const before = svc.seen.length
  await call(FRIEND)
  assert.equal(svc.seen.length, before)
})

test('a start the service accepted but this side failed to record is cancelled, not left running', async () => {
  world(); env(); const svc = fakeService()
  const W = globalThis.__solves
  W.runs = []
  const orig = W.failSetCall
  W.failSetCall = true
  await call(HIM, { method: 'POST', query: 'run=1', body: spotReq('s9') }).catch(() => null)
  W.failSetCall = orig
  assert.equal(Object.values(svc.calls)[0].state, 'cancelled')
  assert.ok(W.runs.every(r => r.finished))
})

test('starting a spot that is already solving joins that solve: no second charge, no slot used', async () => {
  world(); env(); const svc = fakeService()
  const a = (await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId
  const again = await call(HIM, { method: 'POST', query: 'run=1', body: REQUEST })
  assert.equal(again.body.callId, a)
  assert.equal(Object.keys(svc.calls).length, 1, 'the service ran it once')
  assert.equal(globalThis.__solves.runs.length, 1, 'one slot, one hourly start')
  assert.ok((await call(FRIEND, { method: 'POST', query: 'run=1', body: REQUEST })).body.callId !== a, 'never joins another account')
})

// ── the browser's poller ────────────────────────────────────────────────────

const clientOut = path.join(outdir, 'remoteSolver.mjs')
// api.ts brings React with it; only its LockedError is used here.
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src', 'lib', 'remoteSolver.ts')], outfile: clientOut, bundle: true, platform: 'neutral', format: 'esm', logLevel: 'silent',
  plugins: [stub('stub-api', /^\.\/api$/, 'export class LockedError extends Error {}')],
})
const { solveRemote, SolverUnreachableError } = await import(pathToFileURL(clientOut).href)

/** /api/solves as the browser sees it, scripted: each poll answers the next state. */
function fakeApi(polls, { start = { status: 200, body: { callId: 'fc-9' } } } = {}) {
  const seen = []
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url, method: init.method ?? 'GET', body: init.body })
    const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s })
    if (url === '/api/solves?run=1') return json(start.body, start.status)
    if (url.startsWith('/api/solves?call=')) return json(polls.length > 1 ? polls.shift() : polls[0])
    if (url.startsWith('/api/solves?cancel=')) return json({ state: 'cancelled' })
    throw new Error('unexpected ' + url)
  }
  return seen
}

test('the poller reports progress, returns the result, and hands back the save — it never posts one', async () => {
  const seen = fakeApi([
    { state: 'running', progress: null },
    { state: 'running', progress: { iteration: 20, exploitability: 0.3, target: 0.055, threads: 64 } },
    { state: 'done', result: RESULT, summary: { key: 'spot-1' } },
  ])
  const progress = []
  let saved
  const r = await solveRemote(SPOT.input, { record: REQUEST, pollMs: 1, onProgress: p => progress.push(p), onSaved: o => (saved = o) })
  assert.equal(r.iterations, 120)
  assert.deepEqual(progress.map(p => p.phase), ['loading', 'building', 'solving'])
  assert.equal(progress[2].iteration, 20)
  assert.equal(progress[2].maxIterations, 300)
  assert.deepEqual(saved, { summary: { key: 'spot-1' } })
  assert.deepEqual(JSON.parse(seen[0].body), REQUEST)
  assert.equal(seen.filter(s => s.url === '/api/solves' && s.method === 'POST').length, 0, 'no second save from the browser')
})

test('cancelling stops polling and tells the service; unreachable and failure are told apart', async () => {
  const seen = fakeApi([{ state: 'running', progress: null }])
  const ac = new AbortController()
  const p = solveRemote(SPOT.input, { record: REQUEST, pollMs: 5, signal: ac.signal })
  setTimeout(() => ac.abort(), 30)
  await assert.rejects(p, e => e.name === 'AbortError')
  await new Promise(r => setTimeout(r, 10))
  assert.ok(seen.some(s => s.url === '/api/solves?cancel=fc-9' && s.method === 'POST'))
  const polls = seen.filter(s => s.url.includes('call=')).length
  await new Promise(r => setTimeout(r, 30))
  assert.equal(seen.filter(s => s.url.includes('call=')).length, polls, 'no polling after cancel')

  // The card went away (not his Stop): polling ends, the solve is left to the server.
  const seen2 = fakeApi([{ state: 'running', progress: null }])
  const ac2 = new AbortController()
  const p2 = solveRemote(SPOT.input, { record: REQUEST, pollMs: 5, signal: ac2.signal, cancelOnAbort: () => false })
  setTimeout(() => ac2.abort(), 30)
  await assert.rejects(p2, e => e.name === 'AbortError')
  await new Promise(r => setTimeout(r, 10))
  assert.ok(!seen2.some(s => s.url.includes('cancel=')), 'no cancel when the card merely closed')

  fakeApi([], { start: { status: 503, body: { error: 'The solver service could not be reached (fetch failed).', unreachable: true } } })
  await assert.rejects(solveRemote(SPOT.input, { record: REQUEST, pollMs: 1 }), e => e instanceof SolverUnreachableError && /reached/.test(e.message))

  fakeApi([{ state: 'failed', error: 'This spot is too big to solve on this device: it needs about 9.2 GB' }])
  await assert.rejects(solveRemote(SPOT.input, { record: REQUEST, pollMs: 1 }), e => !(e instanceof SolverUnreachableError) && /too big/.test(e.message))
})
