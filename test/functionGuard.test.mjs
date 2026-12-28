// The second lock: every deployed function checks credentials itself.
//
// The middleware is the first lock, and it was walked past once — `/%61pi/data`
// read as a public page to it and was served as /api/data. So each bundle that
// scripts/build-functions.mjs writes is wrapped in the same check
// (online/lib/auth.ts), and these build real bundles with that very wrapper and
// call them: no credentials is 401, the API token passes, the login route stays
// open, and a request that arrives through a vercel.json rewrite is judged by
// the function it reached, not the address it was sent to.
//
// The database is a stub (the store's verdict reader); nothing here touches Neon.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { bundleFunctions, routeOf } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'online', 'functions')
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const outdir = fs.mkdtempSync(path.join(cache, 'guard-'))

/** The store, reduced to the reads these routes make; the login helpers are never reached. */
const stubStore = {
  name: 'stub-store',
  setup(build) {
    build.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: 'store', namespace: 'stub-store' }))
    build.onLoad({ filter: /.*/, namespace: 'stub-store' }, () => ({
      loader: 'js',
      contents: `
        const his = id => { if (id !== 'me') throw new Error('read for ' + id) }
        export async function loadCoachFile(id) { his(id); return JSON.stringify({ items: ['stub'] }) }
        export async function readPayloadMeta(id) { his(id); return { hands: 3, at: 'x' } }
        export async function readPayload(id) { his(id); return null }
        export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
        export const OWNER_DATA_ID = 'me'
        export const asDataId = v => v
        const unused = async () => { throw new Error('the guard tests never log in') }
        export const findUser = unused, findUserById = unused, createUser = unused, reserveLoginSend = unused,
          invitesLocked = unused, recordInviteMiss = unused,
          releaseLoginSend = unused, saveLoginCode = unused, spendLoginAttempt = unused, dropLoginCode = unused,
          touchUser = unused, adminDb = unused,
          readAiKey = unused, saveAiKey = unused, deleteAiKey = unused, reserveKeyCheck = unused,
          saveSolve = unused, SolvesFull = Error, listSolves = unused, readSolve = unused, deleteSolve = unused,
          reserveSolveRun = unused, setSolveRunCall = unused, finishSolveRun = unused, openSolveCalls = async () => [], solvesStamp = async () => "0@", runningCallFor = async () => null
      `,
    }))
  },
}

await bundleFunctions({
  entries: ['login.ts', 'health.ts', 'analysis/status.ts'].map(f => path.join(SRC, f)),
  outdir,
  plugins: [stubStore],
})
const load = async name => (await import(pathToFileURL(path.join(outdir, `${name}.js`)).href)).default
const login = await load('login')
const health = await load('health')
const status = await load('analysis/status')
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

process.env.SESSION_SECRET = 'test-secret'
process.env.SNAPFOLD_API_TOKEN = 'tok-abcdef'

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; return res }
  res.end = body => { if (body !== undefined) res.body = body; return res }
  return res
}

async function call(fn, { url = '/', method = 'GET', headers = {} } = {}) {
  const res = fakeRes()
  await fn({ url, method, headers, body: undefined }, res)
  return res
}

const BEARER = { authorization: 'Bearer tok-abcdef' }

test('a route is named by its file', () => {
  assert.equal(routeOf(path.join(SRC, 'analysis', 'status.ts')), '/api/analysis/status')
  assert.equal(routeOf(path.join(SRC, 'login.ts')), '/api/login')
})

test('a built function refuses a request with no credentials', async () => {
  const res = await call(health, { url: '/api/health' })
  assert.equal(res.statusCode, 401)
  assert.deepEqual(JSON.parse(res.body), { error: 'Locked.' })
})

test('a built function lets the API token through to the handler', async () => {
  const res = await call(health, { url: '/api/health', headers: BEARER })
  assert.equal(res.statusCode, 200)
  assert.equal(JSON.parse(res.body).ok, true)
})

test('a wrong token, or a forged session cookie, is still refused', async () => {
  assert.equal((await call(health, { headers: { authorization: 'Bearer tok-abcdeg' } })).statusCode, 401)
  assert.equal((await call(health, { headers: { cookie: 'snapfold_session=1.99999999999999.forged' } })).statusCode, 401)
})

test('the login route answers without credentials, whatever the URL says', async () => {
  // A GET to /api/login is the handler's own 302 — proof the guard let it in.
  const res = await call(login, { url: '/api/login' })
  assert.equal(res.statusCode, 302)
  // And no other URL arriving at another function can borrow its exemption.
  assert.equal((await call(health, { url: '/api/login' })).statusCode, 401)
  assert.equal((await call(health, { url: '/%61pi/login' })).statusCode, 401)
})

test('a request rewritten by vercel.json is judged by the function it reached', async () => {
  // /api/coach/verdicts → /api/analysis/status?part=verdicts
  const url = '/api/coach/verdicts?part=verdicts'
  assert.equal((await call(status, { url })).statusCode, 401, 'no credentials: locked')
  const ok = await call(status, { url, headers: BEARER })
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, { items: ['stub'] })
  const direct = await call(status, { url: '/api/analysis/status?part=verdicts', headers: BEARER })
  assert.deepEqual(direct.body, { items: ['stub'] })
})

test('without SESSION_SECRET a built function fails closed', async () => {
  delete process.env.SESSION_SECRET
  try {
    assert.equal((await call(health, { headers: BEARER })).statusCode, 503)
  } finally {
    process.env.SESSION_SECRET = 'test-secret'
  }
})
