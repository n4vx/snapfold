// Asking for access, and the page where he approves it.
//
// What must not break quietly: anyone but him reading the page (it lists every
// account's address) or approving themselves; an approval that says "emailed"
// when the email failed; and a flood of requests using up the day's emails,
// which login codes come out of too.
//
// The real login function, with the database replaced by the two stubs below
// and Resend by a stubbed fetch. Nothing here sends email or touches Neon.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })

const W = (globalThis.__admin = { users: new Map(), requests: [], nextUser: 1, created: [] })

const STORE = `
const W = globalThis.__admin
export const OWNER_DATA_ID = 'me'
export const asDataId = v => v
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
const row = (email, id) => ({ id, email, dataId: id === 1 ? 'me' : 'u' + id, owner: id === 1 })
export const findUserById = async id => { for (const [e, i] of W.users) if (i === id) return row(e, i); return null }
export const findUser = async e => (W.users.has(e) ? row(e, W.users.get(e)) : null)
export const createUser = async (e, perDay) => {
  if (!W.users.has(e)) { W.users.set(e, ++W.nextUser); W.created.push({ e, perDay }) }
  return row(e, W.users.get(e))
}
export const touchUser = async () => {}
const never = async () => { throw new Error('not used here') }
export const dropLoginCode = never, invitesLocked = never, recordInviteMiss = never, releaseLoginSend = never,
  reserveLoginSend = never, saveLoginCode = never, spendLoginAttempt = never, readAiKey = never, saveAiKey = never,
  deleteAiKey = never, reserveKeyCheck = never, adminDb = never
`
const ADMIN_STORE = `
const W = globalThis.__admin
const find = id => W.requests.find(r => r.id === id)
export const saveAccessRequest = async (email, note, perDay) => {
  if (W.requests.length >= perDay) return { state: 'full' }
  if (W.users.has(email) || W.requests.some(r => r.email === email)) return { state: 'known' }
  W.requests.push({ id: String(W.requests.length + 1), email, note, status: 'pending', invitedAt: null })
  return { state: 'new', today: W.requests.length }
}
export const findAccessRequest = async id => (find(id) ? { ...find(id) } : null)
export const decideAccessRequest = async (id, status) => { find(id).status = status }
export const markInvited = async id => { find(id).invitedAt = 'now' }
export const listAccessRequests = async () => W.requests
const month = { coachAnswers: 0, coachUnpriced: 0, coachUsd: 0, solves: 2, solveMs: 60000, gradedHands: 0, gradeMs: 0 }
export const readOverview = async () => ({
  accounts: [{ email: 'him@example.com', thisMonth: month, lastMonth: { ...month, solves: 0, solveMs: 0 } }],
  databaseBytes: 5, coachSince: null,
})
`
const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})
async function bundle(entry, plugins = []) {
  const outfile = path.join(cache, `admin-${path.basename(entry, '.ts')}-${process.pid}.mjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, entry)], outfile, bundle: true, platform: 'node', format: 'esm',
    target: 'node22', packages: 'external', logLevel: 'silent', plugins,
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(outfile, { force: true })
  }
}

const { default: login } = await bundle('online/functions/login.ts', [
  stub('stub-admin-store', /\/adminStore$/, ADMIN_STORE),
  stub('stub-store', /\/store$/, STORE),
])
const session = await bundle('online/lib/session.ts')
const { coachCostUsd, solveCostUsd } = await bundle('online/lib/aiCost.ts')
const { default: middleware } = await bundle('middleware.ts')

const SECRET = 'test-secret'
process.env.SESSION_SECRET = SECRET
process.env.RESEND_API_KEY = 'test'
process.env.RESEND_FROM = 'Snapfold <login@example.com>'
process.env.SNAPFOLD_URL = 'https://example.com'
process.env.SNAPFOLD_OWNER_EMAIL = 'Him@example.com'
delete process.env.SNAPFOLD_API_TOKEN

const sent = []
let resendFails = false
globalThis.fetch = async (_url, init) => {
  if (resendFails) return new Response('no', { status: 500 })
  sent.push(JSON.parse(init.body))
  return new Response('{}', { status: 200 })
}
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a)

const reset = () => {
  W.users = new Map([['him@example.com', 1], ['friend@example.com', 2]])
  W.nextUser = 2
  W.requests = []
  W.created = []
  sent.length = 0
  resendFails = false
}

async function call({ url = '/api/login', method = 'POST', body, as, type = 'application/json' }) {
  const cookie = as ? `${session.COOKIE}=${await session.issue(as, as === 1 ? 'me' : `u${as}`, SECRET)}` : undefined
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k] = v }
  res.status = c => { res.statusCode = c; return res }
  res.json = b => { res.body = b; return res }
  res.end = () => res
  await login({ url, method, headers: { 'content-type': type, cookie }, body }, res)
  return res
}
const ask = (email, note) => call({ body: { action: 'request-access', email, note } })
const admin = (as, body) => call({ url: '/api/login?admin=1', method: body ? 'POST' : 'GET', body, as })

test('a request is kept and he is told, with a link that approves nothing', async () => {
  reset()
  const r = await ask(' New@Example.com ', 'I play\nthe 2€ KO')
  assert.deepEqual([r.statusCode, r.body], [200, { ok: true }])
  assert.equal(W.requests[0].email, 'new@example.com')
  assert.equal(W.requests[0].note, 'I play the 2€ KO')
  assert.deepEqual(sent[0].to, ['him@example.com'])
  assert.match(sent[0].text, /https:\/\/example\.com\/admin\n/)
  assert.equal(W.created.length, 0, 'asking does not make an account')
})

test('an address that is already known gets the same answer, and nothing is sent', async () => {
  reset()
  assert.deepEqual((await ask('friend@example.com')).body, { ok: true })
  await ask('new@example.com')
  assert.deepEqual((await ask('new@example.com')).body, { ok: true })
  assert.equal(W.requests.length, 1)
  assert.equal(sent.length, 1)
})

test('nonsense is refused, and a failed email to him does not lose the request', async () => {
  reset()
  for (const bad of ['', 'nope', 'a@b', 'a@b.com, c@d.com', undefined]) assert.equal((await ask(bad)).statusCode, 400, String(bad))
  resendFails = true
  assert.equal((await ask('new@example.com')).statusCode, 200)
  assert.equal(W.requests.length, 1)
})

test('a flood stops emailing him at ten, and stops being kept at fifty', async () => {
  reset()
  for (let i = 0; i < 50; i++) assert.equal((await ask(`p${i}@example.com`)).statusCode, 200)
  assert.equal(sent.length, 10)
  assert.equal((await ask('late@example.com')).statusCode, 429)
})

test('only his account opens the page or answers a request', async () => {
  reset()
  await ask('new@example.com')
  assert.equal((await admin(null)).statusCode, 401)
  assert.equal((await admin(2)).statusCode, 403)
  assert.equal((await admin(2, { action: 'approve', id: '1' })).statusCode, 403)
  assert.equal(W.requests[0].status, 'pending')
  const mine = await admin(1)
  assert.equal(mine.statusCode, 200)
  assert.equal(mine.body.requests.length, 1)
  assert.ok(mine.body.accounts[0].thisMonth.solveUsd > 0)
  assert.equal(mine.body.accounts[0].lastMonth.solveUsd, 0)
})

test('the middleware keeps /api/admin locked too', async () => {
  const res = await middleware(new Request('https://admin.example.com/api/admin'))
  assert.equal(res.status, 401)
})

test('another site cannot post an approval as a plain form', async () => {
  reset()
  await ask('new@example.com')
  const r = await call({ url: '/api/login?admin=1', body: '{"action":"approve","id":"1"}', as: 1, type: 'text/plain' })
  assert.equal(r.statusCode, 415)
  assert.equal(W.created.length, 0)
})

test('approving makes the account once and emails them where to log in', async () => {
  reset()
  await ask('new@example.com')
  sent.length = 0
  assert.deepEqual((await admin(1, { action: 'approve', id: '1' })).body, { ok: true, emailed: true })
  assert.deepEqual((await admin(1, { action: 'approve', id: '1' })).body, { ok: true, emailed: true })
  assert.equal(W.created.length, 1)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, ['new@example.com'])
  assert.match(sent[0].text, /https:\/\/example\.com /)
  assert.equal((await admin(1, { action: 'decline', id: '1' })).statusCode, 409)
})

test('when their email fails he is told so, and can send it again', async () => {
  reset()
  await ask('new@example.com')
  resendFails = true
  assert.deepEqual((await admin(1, { action: 'approve', id: '1' })).body, { ok: true, emailed: false })
  assert.equal(W.created.length, 1, 'the account exists all the same')
  resendFails = false
  assert.deepEqual((await admin(1, { action: 'resend', id: '1' })).body, { ok: true, emailed: true })
})

test('declining emails nobody, and can be changed to a yes', async () => {
  reset()
  await ask('new@example.com')
  sent.length = 0
  assert.equal((await admin(1, { action: 'decline', id: '1' })).statusCode, 200)
  assert.equal(sent.length, 0)
  assert.equal(W.created.length, 0)
  assert.deepEqual((await admin(1, { action: 'approve', id: '1' })).body, { ok: true, emailed: true })
  assert.equal((await admin(1, { action: 'approve', id: '9' })).statusCode, 404)
})

test('coach cost is per token, and an unlisted model is unknown rather than free', () => {
  const t = { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 }
  assert.equal(coachCostUsd('claude-sonnet-5', t).toFixed(2), '14.70')
  assert.equal(coachCostUsd('some-new-model', t), null)
  assert.equal(solveCostUsd(0, 0), 0)
})
