// Logging in by email, and being remembered for it.
//
// The only route under /api that the middleware lets through unauthenticated,
// because proving who you are is what it is for. One route, a few actions — a
// new route would be a thirteenth function, and Vercel's plan stops at twelve.
//
//   send    {email, invite?} → a 6-digit code goes to that address, if it is a
//                              user's — or a new account is made for it first,
//                              when `invite` is the access code
//   verify  {email, code}    → right code: here is a cookie (session.ts). Wrong: no.
//   logout                   → the cookie, emptied
//   request-access {email, note?} → kept for him to approve (online/lib/admin.ts)
//
// And /api/admin, his admin page, rewritten to /api/login?admin=1 the same way
// /api/account is below; online/lib/admin.ts answers it, to him only.
//
// And /api/account — GET, plus POST for the coach's AI key — which vercel.json
// rewrites to /api/login?account=1, for the same reason. This file is the one function the build does not guard, so
// that path checks its own credentials, through the same resolveAccount the
// guard uses (online/lib/account.ts): no session, 401.
//
// SIGNUP is an access code, SNAPFOLD_INVITE_CODE, handed out by him. An unknown
// address with the right code gets an account (empty, its own data id) and then
// the ordinary emailed code; with a wrong code or none it gets the same "ok" as
// every other send and nothing happens. At most NEW_ACCOUNTS_PER_DAY accounts are
// made in any 24 hours, past which a right code also gets "ok" and nothing — the
// free email plan and the free database are shared by every account. After
// WRONG_INVITES_PER_HOUR wrong codes in an hour, from any addresses, signups are
// off for the rest of that hour. No SNAPFOLD_INVITE_CODE in the environment
// means no signups at all.
//
// It replaced a single shared password. The password's failure was that it lived
// only in his head; an inbox is somewhere he already never loses.
//
// A code belongs to the browser that asked for it. `send` hands that browser a
// random nonce in a ten-minute cookie (LOGIN_COOKIE) and the code is stored under
// the nonce, so `verify` only works from the same browser. That is what stops a
// stranger who knows his address from locking him out: their sends and their
// wrong guesses land on their own code, never on his.
//
// Limits are per ADDRESS (a new browser is free, so per-browser limits are none):
// one email a minute, thirty a day. The daily cap is what stops codes being
// farmed; the minute is what stops his inbox being flooded.
//
// Some answers are deliberately the same whatever the truth is:
//
//   - `send` says ok for an address that is nobody's, for a send inside the
//     minute, and past the daily cap — and every `send` answer takes at least
//     SEND_MIN_MS, so how long it took does not say which of those happened.
//     Otherwise the form is a free "is this person a Snapfold user" oracle.
//
// One answer is never faked: if Resend fails, the reply says the email could not
// be sent. "Code sent" over an empty inbox would be a failure reported as a fact.
//
// Only JSON is accepted. A form on some other site can POST here as text/plain
// without asking anyone, and that would let any page he visits log him out or
// send him codes; a JSON content type cannot be sent cross-site without the
// browser asking first, and nothing here answers that question.
import { createHash, randomBytes, randomInt } from 'node:crypto'

import { clearCookieHeader, cookieHeader, hmac, issue, readCookie, timingSafeEqual } from '../lib/session'
import {
  createUser,
  dropLoginCode,
  invitesLocked,
  recordInviteMiss,
  findUser,
  findUserById,
  normaliseEmail,
  releaseLoginSend,
  reserveLoginSend,
  saveLoginCode,
  spendLoginAttempt,
  readAiKey,
  saveAiKey,
  deleteAiKey,
  reserveKeyCheck,
  touchUser,
} from '../lib/store'
import { sendLoginCode } from '../lib/email'
import { accountOf, type Account } from '../lib/account'
import { reportBug } from '../lib/bugReport'
import { admin, requestAccess } from '../lib/admin'
import { checkKey, coachState, isProvider, KEY_CHECKS_PER_HOUR, sealedRow, type AiProvider } from '../lib/aiKey'

/** How long a code works. Long enough to switch to the mail app and back. */
export const CODE_TTL_SECONDS = 10 * 60

/** At most one email per address per this many seconds. */
export const RESEND_GAP_SECONDS = 60

/**
 * At most this many emails per address per 24 hours, to browsers that have never
 * logged in to it. Each code is five guesses, so this is what bounds guessing.
 */
export const SENDS_PER_DAY = 10

/** The same, for a browser that has (KNOWN_COOKIE). */
export const KNOWN_SENDS_PER_DAY = 30

/**
 * Wrong codes a code survives. A million possible codes and five guesses is a
 * one-in-200,000 chance per code, and strangers get ten codes a day.
 */
export const MAX_ATTEMPTS = 5

/**
 * Wrong access codes, from all addresses together, in any hour before signups
 * stop for the rest of it. Per address would be no limit: a guesser types a new
 * address each time. Six-to-twelve-character codes do not fall to thirty
 * guesses an hour; a script trying thousands does not get them.
 */
export const WRONG_INVITES_PER_HOUR = 30

/** New accounts made in any rolling 24 hours, beyond which signups quietly stop. */
export const NEW_ACCOUNTS_PER_DAY = 10

/**
 * Whether `given` is the access code: trimmed, any case, compared in constant
 * time. Hashed first so the comparison is always of two equal-length strings —
 * how long a wrong guess takes must not say how long the right code is.
 * False whenever no code is configured: signups are off.
 */
export function inviteMatches(given: unknown, expected: string | undefined): boolean {
  const want = String(expected ?? '').trim().toLowerCase()
  if (!want) return false
  const digest = (v: string) => createHash('sha256').update(v).digest('hex')
  return timingSafeEqual(digest(String(given ?? '').trim().toLowerCase()), digest(want))
}

/** Every `send` answer takes at least this long. See the header. */
export const SEND_MIN_MS = 1000

/** A wrong code is slowed down: nothing to him typing once, a wall to a script. */
const WRONG_ANSWER_DELAY_MS = 250

/** The browser's claim on the code it asked for. Only this route ever sees it. */
export const LOGIN_COOKIE = 'snapfold_login'

const loginCookie = (nonce: string): string =>
  `${LOGIN_COOKIE}=${nonce}; Path=/api/login; Max-Age=${CODE_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`
const clearLoginCookie = (): string => `${LOGIN_COOKIE}=; Path=/api/login; Max-Age=0; HttpOnly; Secure; SameSite=Lax`

const WRONG = 'That code is not right.'
const DEAD = 'That code has expired. Send a new one.'

/**
 * What is stored for a code: an HMAC over the nonce, the address and the code,
 * keyed by SESSION_SECRET — so a code is only ever good for the browser and the
 * address it was sent to.
 */
export const codeHash = (nonce: string, email: string, code: string, secret: string): Promise<string> =>
  hmac(`login-code:${nonce}:${email}:${code}`, secret)

/** Six digits, leading zeros kept, from the OS's cryptographic generator. */
export const newCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0')

/**
 * A browser that has logged in to this address before. It gets its own allowance
 * of emails, so a stranger who keeps asking for codes for his address uses up
 * the strangers' allowance and never his. It logs nobody in: a code is still needed.
 */
export const KNOWN_COOKIE = 'snapfold_known'
const knownMark = (email: string, secret: string): Promise<string> => hmac(`known-browser:${email}`, secret)
const knownCookie = (mark: string): string =>
  `${KNOWN_COOKIE}=${mark}; Path=/api/login; Max-Age=${400 * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Lax`
async function isKnownBrowser(req: any, email: string, secret: string): Promise<boolean> {
  const held = readCookie(req.headers?.cookie ?? null, KNOWN_COOKIE)
  return !!held && !!email && timingSafeEqual(held, await knownMark(email, secret))
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

function isJson(req: any): boolean {
  const type = String(req.headers?.['content-type'] ?? '')
  return type.split(';')[0].trim().toLowerCase() === 'application/json'
}

function bodyOf(req: any): Record<string, unknown> {
  const b = req.body
  if (b && typeof b === 'object') return b
  if (typeof b === 'string') {
    try {
      const parsed = JSON.parse(b)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

/**
 * The send itself. Returns the status and body to answer with; the caller pads
 * the time and sets the cookie.
 */
async function send(email: string, invite: unknown, nonce: string, secret: string, known: boolean): Promise<[number, object]> {
  const OK: [number, object] = [200, { ok: true }]
  let user = email ? await findUser(email) : null
  const tried = String(invite ?? '').trim()
  if (!user && email && tried && String(process.env.SNAPFOLD_INVITE_CODE ?? '').trim()) {
    // Too many wrong codes this hour, from anyone: signups are off until it
    // rolls on, right code or not. Same "ok" — and a line in the log for him.
    if (await invitesLocked(WRONG_INVITES_PER_HOUR)) {
      console.warn(`login: signups paused, ${WRONG_INVITES_PER_HOUR} wrong access codes in the last hour`)
    } else if (inviteMatches(tried, process.env.SNAPFOLD_INVITE_CODE)) {
      user = await createUser(email, NEW_ACCOUNTS_PER_DAY)
      // Over the day's cap: the same "ok" as a wrong code, so the form says
      // nothing about it to a stranger — and a line in the log for him.
      if (!user) console.warn(`login: signup refused, ${NEW_ACCOUNTS_PER_DAY} new accounts already made in 24h`)
    } else {
      await recordInviteMiss()
    }
  }
  if (!user) return OK

  const reserved = await reserveLoginSend(known ? `known:${email}` : email, RESEND_GAP_SECONDS, known ? KNOWN_SENDS_PER_DAY : SENDS_PER_DAY)
  if (!reserved) return OK

  const code = newCode()
  await saveLoginCode(nonce, email, await codeHash(nonce, email, code, secret), CODE_TTL_SECONDS)
  try {
    await sendLoginCode(email, code)
  } catch (err) {
    // The code was never delivered, so neither it nor the send counts —
    // otherwise the minute's gap would block the retry he is about to press.
    console.error('login: could not send code', err)
    await dropLoginCode(nonce).catch(() => {})
    await releaseLoginSend(reserved).catch(() => {})
    return [502, { error: 'Could not send the email.' }]
  }
  return OK
}

/**
 * /api/account — who is logged in, and the coach's AI key, for the settings
 * screen.
 *
 *   GET                              → {email, owner, coach}
 *   POST {action:'set-key', provider, key}
 *                                    → the key is tried with one tiny call, and
 *                                      stored sealed only if the provider takes it
 *   POST {action:'remove-key'}       → forgotten
 *   POST {action:'report-bug', text, page, hand, version, browser}
 *                                    → kept and emailed (online/lib/bugReport.ts)
 *
 * `coach` never holds the key: provider, last four characters, model, and
 * `serverKey` — whether the coach runs on the server's key (his account, with
 * no key of its own). See online/lib/aiKey.ts.
 */
async function account(req: any, res: any) {
  const who = await accountOf(req, res)
  if (!who) return res.status(401).json({ error: 'Locked.' })

  if (req.method === 'POST') {
    if (!isJson(req)) return res.status(415).json({ error: 'Send JSON.' })
    const body = bodyOf(req)
    if (body.action === 'remove-key') {
      await deleteAiKey(who.dataId)
      return res.status(200).json({ ok: true, coach: coachState(who, null) })
    }
    if (body.action === 'set-key') return setKey(who, body, res)
    if (body.action === 'report-bug') {
      const answer = await reportBug({ dataId: who.dataId, email: await emailOf(who) }, body)
      return res.status(answer[0]).json(answer[1])
    }
    return res.status(400).json({ error: 'Unknown account action.' })
  }
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET or POST only' })

  const user = who.userId != null ? await findUserById(who.userId) : null
  // Browsers that logged in before this mark existed get it here. Beside the
  // renewed session accountOf may just have set, never instead of it.
  const secret = process.env.SESSION_SECRET
  const address = user?.email
  if (secret && address && !(await isKnownBrowser(req, address, secret))) {
    const set = res.getHeader?.('set-cookie')
    res.setHeader('set-cookie', [...(set ? [].concat(set) : []), knownCookie(await knownMark(address, secret))])
  }
  const email = user?.email ?? ownerEmail(who)
  return res.status(200).json({ email, owner: who.owner, coach: coachState(who, await readAiKey(who.dataId)) })
}

const providerLabel = (p: AiProvider) => (p === 'deepseek' ? 'DeepSeek' : 'Claude')

async function setKey(who: Account, body: Record<string, unknown>, res: any) {
  const provider = body.provider
  if (!isProvider(provider)) return res.status(400).json({ error: 'Pick Claude or DeepSeek.' })
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  if (key.length < 20 || key.length > 400 || /\s/.test(key)) {
    return res.status(400).json({ error: 'That does not look like an API key.' })
  }
  // Checked before spending a check: with no secret nothing could be stored, so
  // asking the provider would be a free key tester.
  const row = sealedRow(who.dataId, provider, key)
  if (!row) return res.status(503).json({ error: 'AI keys cannot be stored on this deployment yet.' })
  if (!(await reserveKeyCheck(who.dataId, KEY_CHECKS_PER_HOUR))) {
    return res.status(429).json({ error: 'Too many keys tried in the last hour. Try again later.' })
  }
  const checked = await checkKey(provider, key, row.model ?? undefined)
  if (!checked.ok) {
    const name = providerLabel(provider)
    return checked.refused
      ? res.status(400).json({ error: `${name} refused that key: ${checked.reason}` })
      : res.status(502).json({ error: `Could not check the key with ${name}: ${checked.reason}` })
  }
  await saveAiKey(who.dataId, row)
  return res.status(200).json({ ok: true, coach: coachState(who, row) })
}

/** The token has no user row; it is his, so his address is the owner's. */
const ownerEmail = (who: Account) => (who.owner ? normaliseEmail(process.env.SNAPFOLD_OWNER_EMAIL) || null : null)
const emailOf = async (who: Account) =>
  (who.userId != null ? (await findUserById(who.userId))?.email : null) ?? ownerEmail(who)

export default async function handler(req: any, res: any) {
  res.setHeader('cache-control', 'no-store')

  const asked = new URL(req.url ?? '/', 'http://localhost').searchParams
  if (asked.get('admin') === '1') return admin(req, res, isJson(req) ? bodyOf(req) : null)
  if (asked.get('account') === '1') return account(req, res)

  if (req.method !== 'POST') {
    // A GET here means someone opening the URL. Send them to the app rather than
    // 405ing at a person who has simply arrived at the wrong door.
    res.statusCode = 302
    res.setHeader('location', '/')
    return res.end()
  }

  if (!isJson(req)) return res.status(415).json({ error: 'Send JSON.' })

  const body = bodyOf(req)
  const action = body.action

  if (action === 'logout') {
    res.statusCode = 200
    res.setHeader('set-cookie', [clearCookieHeader(), clearLoginCookie()])
    return res.json({ ok: true })
  }

  const secret = process.env.SESSION_SECRET
  if (!secret) {
    // Fail closed, and say why. Without the secret no code can be stored and no
    // session signed, so there is no way to log in that would be safe.
    res.statusCode = 503
    return res.json({ error: 'Login is not configured on this deployment.' })
  }

  const email = normaliseEmail(body.email)

  if (action === 'request-access') {
    // Padded like a send: how long it took must not say the address is known.
    const started = Date.now()
    let answer: [number, object]
    try {
      answer = await requestAccess(body)
    } finally {
      await wait(Math.max(0, SEND_MIN_MS - (Date.now() - started)))
    }
    return res.status(answer[0]).json(answer[1])
  }

  if (action === 'send') {
    const started = Date.now()
    // The browser keeps the nonce it already holds. A second press inside the
    // minute sends nothing — and if it handed out a new nonce, the code already
    // in his inbox would stop working. A new code under the same nonce simply
    // replaces the old one.
    const held = readCookie(req.headers?.cookie ?? null, LOGIN_COOKIE)
    const nonce = held && /^[A-Za-z0-9_-]{32}$/.test(held) ? held : randomBytes(24).toString('base64url')
    let answer: [number, object]
    try {
      answer = await send(email, body.invite, nonce, secret, await isKnownBrowser(req, email, secret))
    } finally {
      await wait(Math.max(0, SEND_MIN_MS - (Date.now() - started)))
    }
    const [status, out] = answer
    if (status === 200) res.setHeader('set-cookie', loginCookie(nonce))
    return res.status(status).json(out)
  }

  if (action === 'verify') {
    const code = String(body.code ?? '').replace(/\s+/g, '')
    const nonce = readCookie(req.headers?.cookie ?? null, LOGIN_COOKIE) ?? ''
    const live = email && nonce ? await spendLoginAttempt(nonce, email, MAX_ATTEMPTS) : null
    if (!live) {
      await wait(WRONG_ANSWER_DELAY_MS)
      return res.status(401).json({ error: DEAD })
    }

    if (!/^\d{6}$/.test(code) || !timingSafeEqual(await codeHash(nonce, email, code, secret), live.codeHash)) {
      await wait(WRONG_ANSWER_DELAY_MS)
      // The guess that used up the last attempt killed the code; say so now,
      // rather than inviting a sixth try that can only be refused.
      return res.status(401).json({ error: live.attempts >= MAX_ATTEMPTS ? DEAD : WRONG })
    }

    const user = await findUser(email)
    await dropLoginCode(nonce)
    if (!user) {
      // The code was right but the address is no longer a user. Rare enough to be
      // a removed account, and a removed account does not get a session.
      return res.status(401).json({ error: DEAD })
    }
    await touchUser(user.id).catch(err => console.warn('login: last seen not saved', err))
    res.statusCode = 200
    res.setHeader('set-cookie', [cookieHeader(await issue(user.id, user.dataId, secret)), clearLoginCookie(), knownCookie(await knownMark(email, secret))])
    return res.json({ ok: true })
  }

  return res.status(400).json({ error: 'Unknown login action.' })
}
