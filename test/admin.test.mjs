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
export const saveBugReport = async (r, perDay, countTo) => {
  if (perDay !== null && W.bugs.filter(b => b.dataId === r.dataId).length >= perDay) return { saved: false }
  W.bugs.push({ id: String(W.bugs.length + 1), doneAt: null, ...r })
  return { saved: true, today: Math.min(W.bugs.length, countTo) }
}
export const listBugReports = async () => W.bugs
export const setBugDone = async (id, done) => {
  const b = W.bugs.find(b => b.id === id)
  if (b) b.doneAt = done ? 'now' : null
  return !!b
}
export const countWaiting = async () => W.requests.filter(r => r.status === 'pending').length
const month = { coachAnswers: 0, coachUnpriced: 0, coachUsd: 0, solves: 2, solveMs: 60000, gradedHands: 0, gradeMs: 0 }
export const readOverview = async () => ({
  accounts: [
    { email: 'him@example.com', owner: true, dataId: 'me', hands: 9, lastActiveAt: null, thisMonth: month, lastMonth: { ...month, solves: 0, solveMs: 0 } },
    { email: 'new@example.com', owner: false, dataId: 'u7', hands: 1200, lastActiveAt: '2026-12-01T00:00:00Z', thisMonth: { ...month, gradeMs: 3600000 }, lastMonth: month },
    { email: 'broken@example.com', owner: false, dataId: 'u8', hands: 5, lastActiveAt: null, thisMonth: month, lastMonth: month },
    { email: 'empty@example.com', owner: false, dataId: 'u9', hands: 0, lastActiveAt: null, thisMonth: month, lastMonth: month },
  ],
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
  stub('stub-grade-run', /\/gradeRun$/, `export const gradeProgress = async id => {
    if (id !== 'u7') throw Error('asked for ' + id)
    return { handsTotal: 1000, handsDone: 640, handsFailed: 0, handsRemaining: 360 }
  }`),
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
  W.bugs = []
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

test('the notice goes to the shared inbox when there is one, which opens nothing', async () => {
  reset()
  process.env.SNAPFOLD_NOTIFY_EMAIL = 'Hello@example.com'
  try {
    await ask('new@example.com')
    assert.deepEqual(sent.map(m => m.to), [['hello@example.com']])
    assert.equal((await admin(1)).statusCode, 200, 'the owner is still the login address')
  } finally {
    delete process.env.SNAPFOLD_NOTIFY_EMAIL
  }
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

test('requests stop at two hundred a day, and the form says so whoever asks', async () => {
  reset()
  for (let i = 0; i < 120; i++) assert.equal((await ask(`p${i}@example.com`)).statusCode, 200)
  assert.equal(sent.length, 50)
  assert.equal(W.requests.length, 120)
  assert.equal((await admin(1)).body.waiting, 120)
  for (let i = 120; i < 200; i++) assert.equal((await ask(`p${i}@example.com`)).statusCode, 200)
  const late = await ask('late@example.com')
  assert.equal(late.statusCode, 429)
  assert.match(late.body.error, /not saved.*tomorrow/)
  assert.equal(W.requests.length, 200)
  assert.deepEqual((await ask('friend@example.com')).body, late.body, 'the answer does not say who is known')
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
  const [me, fresh, broken, empty] = mine.body.accounts
  assert.equal(fresh.grading.handsDone, 640)
  assert.ok(fresh.thisMonth.gradeUsd > 0.1 && fresh.thisMonth.gradeUsd < 0.2, 'an hour of grading is about 15 cents')
  assert.ok(fresh.maxBytes > 0)
  assert.equal(me.maxBytes, null, 'the owner has no limit')
  // One account that cannot be read says so and does not take the page down.
  assert.deepEqual([me.grading, broken.grading, empty.grading], [null, null, null])
  assert.ok(mine.body.accounts.every(a => !('dataId' in a)), 'internal ids stay on the server')
})

test('a bug report is kept, emailed so a reply answers them, and can be marked done', async () => {
  reset()
  const report = (as, body) => call({ url: '/api/login?account=1', body: { action: 'report-bug', ...body }, as })
  assert.equal((await report(undefined, { text: 'x' })).statusCode, 401)
  assert.equal((await report(2, { text: '  ' })).statusCode, 400)
  assert.equal((await report(2, { text: 'x'.repeat(4001) })).statusCode, 400)
  assert.equal(W.bugs.length, 0)

  const r = await report(2, { text: 'It broke\nhere', page: '#/quiz', hand: 'Hand 12', version: '2.39', email: 'liar@example.com' })
  assert.deepEqual([r.statusCode, r.body], [200, { ok: true }])
  assert.equal(W.bugs[0].email, 'friend@example.com', 'the account says who, never the page')
  assert.deepEqual([sent[0].to, sent[0].reply_to], [['him@example.com'], 'friend@example.com'])
  assert.match(sent[0].text, /It broke\nhere[^]*Hand: Hand 12/)

  assert.equal((await admin(2, { action: 'bug-done', id: '1' })).statusCode, 403)
  assert.equal((await admin(1, { action: 'bug-done', id: '1' })).statusCode, 200)
  assert.equal((await admin(1)).body.bugs[0].doneAt, 'now')
  assert.equal((await admin(1, { action: 'bug-done', id: '9' })).statusCode, 404)

  resendFails = true
  assert.equal((await report(2, { text: 'again' })).statusCode, 200, 'kept even when the email is not sent')
  resendFails = false
  for (let i = 0; i < 18; i++) assert.equal((await report(2, { text: `n${i}` })).statusCode, 200)
  const over = await report(2, { text: 'one more' })
  assert.equal(over.statusCode, 429)
  assert.match(over.body.error, /20 reports.*not sent/)
  assert.equal(W.bugs.length, 20)
  for (let i = 0; i < 25; i++) assert.equal((await report(1, { text: `his ${i}` })).statusCode, 200, 'the owner has no limit')
  assert.ok(sent.length <= 20)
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
