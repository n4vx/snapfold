// Logging in by an emailed code, and staying logged in.
//
// The door to his hand histories. These pin the parts that are easy to break
// quietly: a cookie that verifies after being edited, a code that survives more
// than five guesses, a send that says "sent" when Resend refused, an address
// that can be probed for whether it is a user, and a laptop that gets logged
// out because the cookie was never renewed — and a stranger who knows his
// address locking him out, and a URL with one encoded letter walking past the lock.
//
// The database is replaced by an in-memory copy of online/lib/store.ts's login
// helpers (same contract, documented there), and Resend by a stubbed fetch —
// these test the route and the middleware, not Neon. Nothing here sends email
// or touches the production database.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })

/** The login helpers of store.ts, against Maps. `globalThis.__loginStore` is the state. */
const fakeStore = `
const s = globalThis.__loginStore
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
// A user id maps to its data id the way users.data_id does: his row (7) is
// 'me', every other row is 'u' + its id.
const row = (email, id) => {
  const dataId = id === 7 ? 'me' : 'u' + id
  return { id, email, dataId, owner: dataId === 'me' }
}
export const OWNER_DATA_ID = 'me'
export const asDataId = v => {
  if (typeof v !== 'string' || !/^(?:me|u\d{1,10})$/.test(v)) throw new Error('not a data id')
  return v
}
export async function findUser(email) {
  const e = normaliseEmail(email)
  const id = s.users.get(e)
  return id ? row(e, id) : null
}
export async function findUserById(id) {
  for (const [email, uid] of s.users) if (uid === id) return row(email, uid)
  return null
}
export async function invitesLocked(limit) {
  const now = s.now()
  return s.inviteMisses.filter(at => at > now - 3600000).length >= limit
}
export async function recordInviteMiss() { s.inviteMisses.push(s.now()) }
export async function createUser(email, perDay) {
  const e = normaliseEmail(email)
  if (s.users.has(e)) return row(e, s.users.get(e))
  const now = s.now()
  if (s.created.filter(at => at > now - 86400000).length >= perDay) return null
  s.created.push(now)
  const id = ++s.nextUserId
  s.users.set(e, id)
  return row(e, id)
}
export async function reserveLoginSend(email, gap, perDay) {
  const now = s.now()
  const mine = s.sends.filter(r => r.email === email && r.at > now - 86400000)
  if (mine.length >= perDay || mine.some(r => r.at > now - gap * 1000)) return null
  const id = String(++s.nextId)
  s.sends.push({ id, email, at: now })
  return id
}
export async function releaseLoginSend(id) { s.sends = s.sends.filter(r => r.id !== id) }
export async function saveLoginCode(nonce, email, codeHash, ttl) {
  s.codes.set(nonce, { email, codeHash, expiresAt: s.now() + ttl * 1000, attempts: 0 })
}
export async function spendLoginAttempt(nonce, email, max) {
  const row = s.codes.get(nonce)
  if (!row || row.email !== email || row.attempts >= max || row.expiresAt <= s.now()) return null
  row.attempts += 1
  return { codeHash: row.codeHash, attempts: row.attempts }
}
export async function dropLoginCode(nonce) { s.codes.delete(nonce) }
export const touchUser = async () => {}, adminDb = async () => { throw new Error('the login tests never open the admin page') }
const noKeys = async () => { throw new Error('the login tests never touch AI keys') }
export const readAiKey = async () => null, saveAiKey = noKeys, deleteAiKey = noKeys, reserveKeyCheck = noKeys
`

const stubStore = {
  name: 'stub-store',
  setup(build) {
    build.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: 'store', namespace: 'stub-store' }))
    build.onLoad({ filter: /.*/, namespace: 'stub-store' }, () => ({ contents: fakeStore, loader: 'js' }))
  },
}

async function bundle(entry, name, plugins = []) {
  const outfile = path.join(cache, `${name}-${process.pid}.mjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent',
    plugins,
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(outfile, { force: true })
  }
}

const SECRET = 'test-secret-not-the-real-one'
const OWNER = 'him@example.com'

let clock = Date.parse('2026-11-14T20:00:00Z')
globalThis.__loginStore = {
  users: new Map([[OWNER, 7]]),
  codes: new Map(),
  sends: [],
  nextId: 0,
  created: [],
  inviteMisses: [],
  nextUserId: 100,
  now: () => clock,
}

const session = await bundle('online/lib/session.ts', 'session')
const login = await bundle('online/functions/login.ts', 'login', [stubStore])
const { default: middleware } = await bundle('middleware.ts', 'middleware')
const auth = await bundle('online/lib/auth.ts', 'auth')
const { normaliseEmail } = await bundle('online/lib/store.ts', 'store')

/** Resend, stubbed: records what would have been sent, or fails on request. */
const sent = []
let resendFails = false
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://api.resend.com/emails')
  if (resendFails) return new Response('{"message":"nope"}', { status: 500 })
  sent.push(JSON.parse(init.body))
  return new Response('{"id":"x"}', { status: 200 })
}

/**
 * Timers, stubbed: the route's deliberate delays are recorded and skipped, so a
 * test can see a send was padded to a second without waiting a second for it.
 */
const waits = []
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (fn, ms, ...args) => {
  waits.push(ms)
  return realSetTimeout(fn, 0, ...args)
}

process.env.SESSION_SECRET = SECRET
process.env.RESEND_API_KEY = 'test'
process.env.RESEND_FROM = 'Snapfold <login@example.com>'
process.env.SNAPFOLD_URL = 'https://example.com'
process.env.SNAPFOLD_API_TOKEN = 'tok-123456'

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; return res }
  res.end = () => res
  return res
}

/** A browser: keeps the cookies /api/login hands it, and sends them back. */
function browser() {
  const jar = new Map()
  return {
    jar,
    async post(body, contentType = 'application/json') {
      const res = fakeRes()
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
      await login.default({ method: 'POST', headers: { 'content-type': contentType, cookie }, body }, res)
      const set = res.headers['set-cookie']
      for (const c of [].concat(set ?? [])) {
        const [pair] = c.split(';')
        const eq = pair.indexOf('=')
        const name = pair.slice(0, eq)
        const value = pair.slice(eq + 1)
        if (/Max-Age=0/.test(c)) jar.delete(name)
        else jar.set(name, value)
      }
      return res
    },
  }
}

/** The code in the last email, read from its subject the way his phone would. */
const lastCode = () => /(\d{6})$/.exec(sent.at(-1).subject)[1]
const otherThan = code => (code === '000000' ? '111111' : '000000')

const reset = () => {
  globalThis.__loginStore.codes.clear()
  globalThis.__loginStore.sends = []
  sent.length = 0
  waits.length = 0
  resendFails = false
  clock += 10 * 60 * 1000
}

const EXPIRED = { error: 'That code has expired. Send a new one.' }
const WRONG = { error: 'That code is not right.' }

// ── session cookie ─────────────────────────────────────────────────────────────

test('a session cookie names its user and verifies', async () => {
  const token = await session.issue(7, 'me', SECRET, 1_000)
  assert.match(token, /^7\.me\.\d+\.[A-Za-z0-9_-]+$/)
  const s = await session.verify(token, SECRET, 2_000)
  assert.deepEqual(s, { userId: 7, dataId: 'me', expires: 1_000 + session.MAX_AGE_SECONDS * 1000 })
})

test('an edited, expired, or differently signed cookie is refused', async () => {
  const token = await session.issue(7, 'u7', SECRET, 1_000)
  const [, dataId, exp, sig] = token.split('.')
  assert.equal(await session.verify(`8.${dataId}.${exp}.${sig}`, SECRET, 2_000), null, 'another user id')
  assert.equal(await session.verify(`7.me.${exp}.${sig}`, SECRET, 2_000), null, "a friend's cookie edited to read his data")
  assert.equal(await session.verify(`7.${dataId}.${Number(exp) + 1}.${sig}`, SECRET, 2_000), null, 'a longer expiry')
  assert.equal(await session.verify(`7.${exp}.${sig}`, SECRET, 2_000), null, 'the data id dropped to pass as an old cookie')
  assert.equal(await session.verify(token, 'rotated', 2_000), null, 'rotating the secret logs everyone out')
  assert.equal(await session.verify(token, SECRET, Number(exp) + 1), null, 'past its expiry')
  assert.equal(await session.verify('garbage', SECRET), null)
  assert.equal(await session.verify(null, SECRET), null)
})

test('a cookie is renewed once it is a month old, not before', async () => {
  const issued = 1_000
  const s = await session.verify(await session.issue(7, 'me', SECRET, issued), SECRET, issued)
  const day = 24 * 60 * 60 * 1000
  assert.equal(session.needsRenewal(s, issued + 29 * day), false)
  assert.equal(session.needsRenewal(s, issued + 31 * day), true)
})

// ── send ───────────────────────────────────────────────────────────────────────

test('send emails a 6-digit code to a user, and binds it to the asking browser', async () => {
  reset()
  const b = browser()
  const res = await b.post({ action: 'send', email: '  Him@Example.COM ' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true })
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, [OWNER], 'the address is normalised')
  assert.match(sent[0].subject, /^Your Snapfold code: \d{6}$/)
  assert.match(
    [].concat(res.headers['set-cookie'])[0],
    /^snapfold_login=[A-Za-z0-9_-]{32}; Path=\/api\/login; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/
  )
  const row = globalThis.__loginStore.codes.get(b.jar.get('snapfold_login'))
  assert.equal(row.email, OWNER)
  assert.ok(!row.codeHash.includes(lastCode()), 'the stored value is not the code')
})

test('send says ok to an address that is nobody, sends nothing, and takes as long', async () => {
  reset()
  const res = await browser().post({ action: 'send', email: 'stranger@example.com' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true })
  assert.equal(sent.length, 0)
  assert.ok(waits.some(ms => ms >= 900), `padded towards ${login.SEND_MIN_MS}ms (waited ${waits})`)
})

test('every send answer is padded to the same minimum, the real one included', async () => {
  reset()
  await browser().post({ action: 'send', email: OWNER })
  assert.equal(sent.length, 1)
  assert.ok(waits.some(ms => ms >= 900 && ms <= login.SEND_MIN_MS), `waited ${waits}`)
})

test('a second press inside a minute sends nothing — and the code already sent still works', async () => {
  reset()
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const first = lastCode()
  clock += 30_000
  const again = await b.post({ action: 'send', email: OWNER })
  assert.equal(again.statusCode, 200)
  assert.equal(sent.length, 1, 'no second email')
  const r = await b.post({ action: 'verify', email: OWNER, code: first })
  assert.equal(r.statusCode, 200, 'the second press did not orphan the first code')
})

test('after a minute a new code replaces the old one in the same browser', async () => {
  reset()
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const first = lastCode()
  clock += 61_000
  await b.post({ action: 'send', email: OWNER })
  assert.equal(sent.length, 2)
  if (lastCode() !== first) {
    assert.equal((await b.post({ action: 'verify', email: OWNER, code: first })).statusCode, 401)
  }
  assert.equal((await b.post({ action: 'verify', email: OWNER, code: lastCode() })).statusCode, 200)
})

test('ten emails a day per address to browsers it does not know, and no more', async () => {
  reset()
  for (let i = 0; i < 10; i++) {
    await browser().post({ action: 'send', email: OWNER })
    clock += 61_000
  }
  assert.equal(sent.length, 10)
  const over = await browser().post({ action: 'send', email: OWNER })
  assert.deepEqual(over.body, { ok: true }, 'the cap answers like any other send')
  assert.equal(sent.length, 10, 'but sends nothing')
  clock += 24 * 60 * 60 * 1000
  await browser().post({ action: 'send', email: OWNER })
  assert.equal(sent.length, 11, 'a day later it sends again')
})

test('a failed send is reported as a failure, and does not block the retry', async () => {
  reset()
  const b = browser()
  resendFails = true
  const res = await b.post({ action: 'send', email: OWNER })
  assert.equal(res.statusCode, 502)
  assert.deepEqual(res.body, { error: 'Could not send the email.' })
  assert.equal(globalThis.__loginStore.sends.length, 0, 'the failed send does not count')
  assert.equal(globalThis.__loginStore.codes.size, 0, 'nor does its code linger')
  resendFails = false
  const retry = await b.post({ action: 'send', email: OWNER })
  assert.equal(retry.statusCode, 200)
  assert.equal(sent.length, 1, 'the retry went out at once')
})

// ── verify ─────────────────────────────────────────────────────────────────────

test('the right code logs in once: a cookie for the user, and the code is used up', async () => {
  reset()
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const code = lastCode()
  const res = await b.post({ action: 'verify', email: 'HIM@example.com', code })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true })
  const [cookie, cleared] = res.headers['set-cookie']
  assert.match(cookie, /^snapfold_session=7\.me\.\d+\.[^;]+; Path=\/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax$/)
  assert.match(cleared, /^snapfold_login=; Path=\/api\/login; Max-Age=0;/)
  const token = session.readCookie(cookie.split(';')[0], session.COOKIE)
  assert.equal((await session.verify(token, SECRET)).userId, 7)

  const replay = await b.post({ action: 'verify', email: OWNER, code })
  assert.equal(replay.statusCode, 401)
  assert.deepEqual(replay.body, EXPIRED)
})

test('a wrong code is refused; the fifth wrong one kills the code, even for the right one after', async () => {
  reset()
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const code = lastCode()
  for (let i = 1; i <= 4; i++) {
    const r = await b.post({ action: 'verify', email: OWNER, code: otherThan(code) })
    assert.equal(r.statusCode, 401)
    assert.deepEqual(r.body, WRONG, `attempt ${i}`)
  }
  const fifth = await b.post({ action: 'verify', email: OWNER, code: otherThan(code) })
  assert.deepEqual(fifth.body, EXPIRED)
  const right = await b.post({ action: 'verify', email: OWNER, code })
  assert.equal(right.statusCode, 401)
  assert.equal(right.headers['set-cookie'], undefined)
})

test('a code only works in the browser that asked for it', async () => {
  reset()
  await browser().post({ action: 'send', email: OWNER })
  const r = await browser().post({ action: 'verify', email: OWNER, code: lastCode() })
  assert.equal(r.statusCode, 401)
  assert.deepEqual(r.body, EXPIRED)
})

test('a stranger typing his address cannot lock him out: their guesses never touch his code', async () => {
  reset()
  const him = browser()
  const stranger = browser()
  await him.post({ action: 'send', email: OWNER })
  const code = lastCode()
  // The stranger presses send (inside the minute: nothing goes out) and guesses away.
  await stranger.post({ action: 'send', email: OWNER })
  for (let i = 0; i < 6; i++) await stranger.post({ action: 'verify', email: OWNER, code: otherThan(code) })
  assert.equal(sent.length, 1)
  const r = await him.post({ action: 'verify', email: OWNER, code })
  assert.equal(r.statusCode, 200, 'his code still works')
})

test('a code older than ten minutes is expired', async () => {
  reset()
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const code = lastCode()
  clock += 10 * 60 * 1000 + 1
  const r = await b.post({ action: 'verify', email: OWNER, code })
  assert.equal(r.statusCode, 401)
  assert.deepEqual(r.body, EXPIRED)
})

test('a code is only good for the address it was sent to', async () => {
  reset()
  globalThis.__loginStore.users.set('other@example.com', 9)
  const b = browser()
  await b.post({ action: 'send', email: OWNER })
  const r = await b.post({ action: 'verify', email: 'other@example.com', code: lastCode() })
  assert.equal(r.statusCode, 401)
  globalThis.__loginStore.users.delete('other@example.com')
})

// ── signup ─────────────────────────────────────────────────────────────────────

const INVITE = 'RiverRatClub'
const STRANGER = 'friend@example.com'
const signupReset = () => {
  reset()
  const st = globalThis.__loginStore
  for (const [e, id] of [...st.users]) if (id !== 7) st.users.delete(e)
  st.created = []
  st.inviteMisses = []
  process.env.SNAPFOLD_INVITE_CODE = INVITE
}

test('an unknown address with the access code gets an account of its own, then a code', async () => {
  signupReset()
  const b = browser()
  const res = await b.post({ action: 'send', email: STRANGER, invite: '  riverratclub ' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true })
  assert.equal(sent.length, 1, 'the code went out')
  assert.ok(waits.some(ms => ms >= 900), 'padded like every other send')
  const id = globalThis.__loginStore.users.get(STRANGER)
  assert.ok(id && id !== 7)

  const ok = await b.post({ action: 'verify', email: STRANGER, code: lastCode() })
  assert.equal(ok.statusCode, 200)
  const token = session.readCookie(ok.headers['set-cookie'][0].split(';')[0], session.COOKIE)
  const s = await session.verify(token, SECRET)
  assert.deepEqual([s.userId, s.dataId], [id, 'u' + id], 'its own data id, never his')
})

test('a wrong access code, or none, answers the same and makes nothing', async () => {
  for (const invite of ['wrong', '', undefined, 'RIVERRATCLUBX']) {
    signupReset()
    const res = await browser().post({ action: 'send', email: STRANGER, invite })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body, { ok: true })
    assert.equal(sent.length, 0, `nothing sent for ${JSON.stringify(invite)}`)
    assert.equal(globalThis.__loginStore.users.has(STRANGER), false, 'and no account')
    assert.ok(waits.some(ms => ms >= 900), 'and just as slow')
  }
})

test('without SNAPFOLD_INVITE_CODE nobody can sign up, whatever they type', async () => {
  signupReset()
  delete process.env.SNAPFOLD_INVITE_CODE
  for (const invite of ['', undefined, 'undefined', INVITE]) {
    await browser().post({ action: 'send', email: STRANGER, invite })
  }
  assert.equal(sent.length, 0)
  assert.equal(globalThis.__loginStore.users.has(STRANGER), false)
})

test('at most ten new accounts a day; the eleventh hears ok and gets nothing', async () => {
  signupReset()
  for (let i = 0; i < 10; i++) {
    clock += 2 * 60 * 1000
    await browser().post({ action: 'send', email: `f${i}@example.com`, invite: INVITE })
  }
  assert.equal(sent.length, 10)
  const warned = []
  const warn = console.warn
  console.warn = m => warned.push(m)
  try {
    const res = await browser().post({ action: 'send', email: 'eleventh@example.com', invite: INVITE })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body, { ok: true }, 'the cap answers like any other send')
  } finally {
    console.warn = warn
  }
  assert.equal(sent.length, 10, 'no code for the eleventh')
  assert.equal(globalThis.__loginStore.users.has('eleventh@example.com'), false)
  assert.ok(warned.some(m => /10 new accounts/.test(m)), 'and a line in the log for him')

  // A day later there is room again.
  clock += 24 * 60 * 60 * 1000
  await browser().post({ action: 'send', email: 'eleventh@example.com', invite: INVITE })
  assert.equal(globalThis.__loginStore.users.has('eleventh@example.com'), true)
})

test('the access code changes nothing for an address that already has an account', async () => {
  signupReset()
  const res = await browser().post({ action: 'send', email: OWNER, invite: INVITE })
  assert.deepEqual(res.body, { ok: true })
  assert.equal(globalThis.__loginStore.users.get(OWNER), 7, 'his row, untouched')
  assert.equal(globalThis.__loginStore.created.length, 0)
})

test('thirty wrong access codes in an hour, from any addresses, pause signups for everyone', async () => {
  signupReset()
  for (let i = 0; i < login.WRONG_INVITES_PER_HOUR; i++) {
    await browser().post({ action: 'send', email: `guess${i}@example.com`, invite: `wrong${i}` })
  }
  assert.equal(globalThis.__loginStore.inviteMisses.length, 30)
  const warned = []
  const warn = console.warn
  console.warn = m => warned.push(m)
  try {
    const res = await browser().post({ action: 'send', email: STRANGER, invite: INVITE })
    assert.deepEqual(res.body, { ok: true }, 'the same answer as always')
  } finally {
    console.warn = warn
  }
  assert.equal(globalThis.__loginStore.users.has(STRANGER), false, 'even the right code makes nothing')
  assert.equal(sent.length, 0)
  assert.ok(warned.some(m => /signups paused/.test(m)))
  // Known users are not affected: he still logs in.
  await browser().post({ action: 'send', email: OWNER })
  assert.equal(sent.length, 1)
  // An hour on, the right code works again.
  clock += 61 * 60 * 1000
  await browser().post({ action: 'send', email: STRANGER, invite: INVITE })
  assert.equal(globalThis.__loginStore.users.has(STRANGER), true)
})

test('an empty access field is not a wrong guess; nor is anything when signups are off', async () => {
  signupReset()
  await browser().post({ action: 'send', email: STRANGER, invite: '   ' })
  await browser().post({ action: 'send', email: STRANGER })
  delete process.env.SNAPFOLD_INVITE_CODE
  await browser().post({ action: 'send', email: STRANGER, invite: 'anything' })
  assert.equal(globalThis.__loginStore.inviteMisses.length, 0)
})

test('the access code is compared case- and space-insensitively, and never matches when unset', () => {
  assert.equal(login.inviteMatches(' riverratclub\n', 'RiverRatClub'), true)
  assert.equal(login.inviteMatches('riverratclu', 'RiverRatClub'), false)
  assert.equal(login.inviteMatches('', ''), false)
  assert.equal(login.inviteMatches(undefined, undefined), false)
  assert.equal(login.inviteMatches('x', '   '), false)
})

test("strangers using up an address's emails do not lock out a browser that has logged in before", async () => {
  reset()
  const his = browser()
  await his.post({ action: 'send', email: OWNER })
  await his.post({ action: 'verify', email: OWNER, code: lastCode() })
  await his.post({ action: 'logout' })
  assert.ok(his.jar.get(login.KNOWN_COOKIE), 'logging out keeps the mark')
  for (let i = 0; i < login.SENDS_PER_DAY + 5; i++) {
    clock += 61_000
    await browser().post({ action: 'send', email: OWNER })
  }
  const before = sent.length
  await browser().post({ action: 'send', email: OWNER })
  assert.equal(sent.length, before, 'the strangers have run out')
  await his.post({ action: 'send', email: OWNER })
  assert.equal(sent.length, before + 1, 'he has not')
  assert.equal((await his.post({ action: 'verify', email: OWNER, code: lastCode() })).statusCode, 200)
})

test('a browser already logged in gets the mark the next time it opens the app', async () => {
  reset()
  const his = browser()
  await his.post({ action: 'send', email: OWNER })
  await his.post({ action: 'verify', email: OWNER, code: lastCode() })
  const mark = his.jar.get(login.KNOWN_COOKIE)
  const open = async cookie => {
    const res = fakeRes()
    await login.default({ method: 'GET', url: '/api/login?account=1', headers: { cookie } }, res)
    return [].concat(res.headers['set-cookie'] ?? []).join('\n')
  }
  const session1 = `${session.COOKIE}=${his.jar.get(session.COOKIE)}`
  assert.match(await open(session1), new RegExp(`${login.KNOWN_COOKIE}=${mark};`))
  assert.doesNotMatch(await open(`${session1}; ${login.KNOWN_COOKIE}=${mark}`), new RegExp(login.KNOWN_COOKIE))
})

test('a made-up mark, or one for another address, is worth nothing', async () => {
  reset()
  const b = browser()
  b.jar.set(login.KNOWN_COOKIE, 'x'.repeat(43))
  await b.post({ action: 'send', email: OWNER })
  assert.equal(globalThis.__loginStore.sends.at(-1).email, OWNER)
})

test('logout empties both cookies', async () => {
  const r = await browser().post({ action: 'logout' })
  assert.equal(r.statusCode, 200)
  const [s, l] = r.headers['set-cookie']
  assert.match(s, /^snapfold_session=; Path=\/; Max-Age=0;/)
  assert.match(l, /^snapfold_login=; Path=\/api\/login; Max-Age=0;/)
})

test('anything but JSON is refused, so another site cannot post a form here', async () => {
  reset()
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', '']) {
    const out = await browser().post({ action: 'logout' }, type)
    assert.equal(out.statusCode, 415, `logout as ${type || 'no type'}`)
    assert.equal(out.headers['set-cookie'], undefined)
    const send = await browser().post({ action: 'send', email: OWNER }, type)
    assert.equal(send.statusCode, 415, `send as ${type || 'no type'}`)
  }
  assert.equal(sent.length, 0)
  assert.equal((await browser().post({ action: 'logout' }, 'application/json; charset=utf-8')).statusCode, 200)
})

test('without SESSION_SECRET, login refuses rather than signing with nothing', async () => {
  delete process.env.SESSION_SECRET
  try {
    const r = await browser().post({ action: 'send', email: OWNER })
    assert.equal(r.statusCode, 503)
  } finally {
    process.env.SESSION_SECRET = SECRET
  }
})

test('emails are trimmed and lowercased by the store too', () => {
  assert.equal(normaliseEmail('  A@B.Com '), 'a@b.com')
  assert.equal(normaliseEmail(undefined), '')
})

// ── which paths are locked ─────────────────────────────────────────────────────

test('an encoded, doubled, dotted or upper-case /api is still /api', () => {
  // Each of these was, or would have been, served as /api/data while the lock
  // read it as a public page.
  for (const p of [
    '/%61pi/data',
    '/api%2Fdata',
    '/%2561pi/data',
    '//api/data',
    '/API/data',
    '/x/../api/data',
    '/x/%2e%2e/api/data',
  ]) {
    assert.equal(auth.isPrivate(auth.routedPath(p)), true, p)
  }
})

test('a path that will not decode is locked, not waved through', () => {
  assert.equal(auth.routedPath('/%E0%A4%A'), null)
  assert.equal(auth.isPrivate(auth.routedPath('/%E0%A4%A')), true)
})

test('the app, its files and Ranges stay public', () => {
  for (const p of ['/', '/assets/a.js', '/ranges']) assert.equal(auth.isPrivate(auth.routedPath(p)), false, p)
})

// ── middleware ─────────────────────────────────────────────────────────────────

const req = (p, headers = {}) => new Request(`https://example.com${p}`, { headers })

test('the app and Ranges are public; /api is locked; /api/login is open', async () => {
  assert.equal(await middleware(req('/')), undefined)
  assert.equal(await middleware(req('/ranges')), undefined)
  assert.equal((await middleware(req('/api/data'))).status, 401)
  assert.equal(await middleware(req('/api/login')), undefined)
})

test('the middleware locks an encoded /api too', async () => {
  for (const p of ['/%61pi/data', '/api%2Fdata', '/%2561pi/data', '/API/data']) {
    const res = await middleware(req(p))
    assert.equal(res?.status, 401, p)
  }
})

test('a fresh session cookie passes with no Set-Cookie; a month-old one is renewed', async () => {
  const fresh = await session.issue(7, 'me', SECRET)
  assert.equal(await middleware(req('/api/data', { cookie: `a=b; snapfold_session=${fresh}` })), undefined)

  const old = await session.issue(7, 'me', SECRET, Date.now() - 40 * 24 * 60 * 60 * 1000)
  const res = await middleware(req('/api/data', { cookie: `snapfold_session=${old}` }))
  assert.equal(res.headers.get('x-middleware-next'), '1', 'the request continues to the route')
  const renewed = session.readCookie(res.headers.get('set-cookie').split(';')[0], session.COOKIE)
  const s = await session.verify(renewed, SECRET)
  assert.equal(s.userId, 7)
  assert.equal(s.dataId, 'me', 'renewal keeps the account')
  assert.equal(session.needsRenewal(s), false, 'a whole year again')
})

/** A cookie in the form issued before accounts: `<id>.<expiry>.<sig>`, no data id. */
async function preAccountsCookie(userId, now = Date.now()) {
  const body = `${userId}.${now + session.MAX_AGE_SECONDS * 1000}`
  return `${body}.${await session.hmac(body, SECRET)}`
}

test('a cookie from before accounts still opens the app — his current one keeps working', async () => {
  const old = await preAccountsCookie(7, Date.now() - 24 * 60 * 60 * 1000)
  const s = await session.verify(old, SECRET)
  assert.deepEqual([s.userId, s.dataId], [7, null], 'accepted, and says it does not know its account')
  // The middleware lets it through without renewing: renewing needs the data
  // id, which only the database knows (the function swaps it — see the guard).
  assert.equal(await middleware(req('/api/data', { cookie: `snapfold_session=${old}` })), undefined)
  // Even a month-old one is let through, never logged out for being old-form.
  const month = await preAccountsCookie(7, Date.now() - 40 * 24 * 60 * 60 * 1000)
  assert.equal(await middleware(req('/api/data', { cookie: `snapfold_session=${month}` })), undefined)
})

test("a friend's session is due for its check after a day; his after a month, as before", async () => {
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  const friend = await session.verify(await session.issue(5, 'u5', SECRET, now - 2 * day), SECRET, now)
  assert.equal(session.needsRenewal(friend, now), true)
  assert.equal(session.needsRenewal(await session.verify(await session.issue(5, 'u5', SECRET, now - day / 2), SECRET, now), now), false)
  const his = await session.verify(await session.issue(7, 'me', SECRET, now - 2 * day), SECRET, now)
  assert.equal(session.needsRenewal(his, now), false)
})

test("the middleware never renews a friend's session — renewing is when the account is checked, which needs the database", async () => {
  const old = await session.issue(5, 'u5', SECRET, Date.now() - 2 * 24 * 60 * 60 * 1000)
  assert.equal(await middleware(req('/api/data', { cookie: `snapfold_session=${old}` })), undefined, 'through, unrenewed')
  const v = await auth.authorize({ cookie: `snapfold_session=${old}`, authorization: null })
  assert.equal(v.ok, true)
  assert.equal(v.renew, undefined)
  assert.equal(v.who.recheck, true, 'left for the function to check')
})

test('a forged cookie is locked out', async () => {
  const res = await middleware(req('/api/data', { cookie: 'snapfold_session=7.99999999999999.forged' }))
  assert.equal(res.status, 401)
})

test('the API token lets scripts in; a wrong one does not', async () => {
  assert.equal(await middleware(req('/api/data', { authorization: 'Bearer tok-123456' })), undefined)
  assert.equal((await middleware(req('/api/data', { authorization: 'Bearer tok-123457' }))).status, 401)
})

test('a password opens nothing', async () => {
  assert.equal((await middleware(req('/api/data', { authorization: `Basic ${btoa(':tok-123456')}` }))).status, 401)
})

test('without SESSION_SECRET the middleware fails closed', async () => {
  delete process.env.SESSION_SECRET
  try {
    assert.equal((await middleware(req('/api/data', { authorization: 'Bearer tok-123456' }))).status, 503)
    assert.equal((await middleware(req('/api/login'))).status, 503)
  } finally {
    process.env.SESSION_SECRET = SECRET
  }
})
