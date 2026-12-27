// Staying logged in.
//
// He logs in by email: a six-digit code goes to his inbox, he types it, and the
// browser is handed this cookie (see online/functions/login.ts). Before that it
// was one shared password, and the password's problem was never the form — it
// was that a password lives in someone's head, so it gets forgotten, and the one
// thing worse than an app with a weak lock is an app its owner cannot open.
// An inbox is something he already never loses.
//
// The cookie carries who it belongs to, when it expires, and a signature over
// both, so the server can tell its own cookie from someone else's guess without
// storing a single session anywhere. That is deliberate and it is about money:
// the middleware checks it on every /api request, and a database read per
// request is a Neon bill per request (the free quota has been blown once
// already). Checking a signature costs nothing.
//
// Signed with SESSION_SECRET. Changing that secret invalidates every session
// ever issued, everywhere — which is the "log out all my devices" button, and it
// comes for free rather than needing a list of sessions to go and revoke. It is
// its own secret, not the old password: the password is going away, and the
// sessions must not go with it.
//
// Imported by BOTH the Edge middleware and the Node login function, so it uses
// only Web Crypto, which both have.

export const COOKIE = 'snapfold_session'

/**
 * A year. The failure this whole design exists to prevent is him being locked
 * out of his own hands, so a session outlasts any reasonable gap between visits.
 */
export const MAX_AGE_SECONDS = 365 * 24 * 60 * 60

/**
 * And it renews itself. Once a cookie has less than this left — that is, once it
 * is a month old — the next request he makes is answered with a fresh year. A
 * laptop he uses every week therefore never logs out; a browser he opened once
 * and forgot does, a year later. Renewing on every request instead would put a
 * Set-Cookie on every response for no gain.
 */
export const RENEW_BELOW_SECONDS = 335 * 24 * 60 * 60

const enc = new TextEncoder()

const b64url = (bytes: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/**
 * HMAC-SHA256, base64url. Exported because the login codes are stored as one of
 * these too (see login.ts): a code row read out of the database is not a code
 * anybody can type in.
 */
export async function hmac(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(message)))
}

export interface Session {
  userId: number
  /**
   * Whose data this session reads: 'me' for his account, 'u<id>' for anyone
   * else (see users.data_id in online/lib/store.ts). Null for a cookie issued
   * before accounts existed — `<id>.<expiry>.<sig>`, which only ever went to
   * him. Those are still accepted; online/lib/account.ts looks the account up
   * once and hands back a cookie in the new form.
   */
  dataId: string | null
  /** Epoch milliseconds. */
  expires: number
}

/** What a data id may look like. Anything else in a cookie is a forgery or a bug. */
export const DATA_ID_PATTERN = /^(?:me|u\d{1,10})$/

/**
 * `<user id>.<data id>.<expiry ms>.<signature>` — everything needed to check it
 * is in the string, the account included, so no request has to ask the
 * database whose data it may read.
 *
 * The signed body has three fields where the old one had two, so a signature
 * from one form can never be passed off as the other.
 */
export async function issue(userId: number, dataId: string, secret: string, now = Date.now()): Promise<string> {
  if (!DATA_ID_PATTERN.test(dataId)) throw new Error(`not a data id: ${JSON.stringify(dataId)}`)
  const body = `${userId}.${dataId}.${now + MAX_AGE_SECONDS * 1000}`
  return `${body}.${await hmac(body, secret)}`
}

/** The session a cookie carries, or null for anything forged, malformed or expired. */
export async function verify(token: string | null, secret: string, now = Date.now()): Promise<Session | null> {
  if (!token || !secret) return null
  // The current form, then the one issued before accounts (no data id).
  const m =
    /^(\d{1,10})\.(me|u\d{1,10})\.(\d{1,16})\.([A-Za-z0-9_-]+)$/.exec(token) ??
    /^(\d{1,10})()\.(\d{1,16})\.([A-Za-z0-9_-]+)$/.exec(token)
  if (!m) return null
  const [, id, dataId, expires, signature] = m
  const body = dataId ? `${id}.${dataId}.${expires}` : `${id}.${expires}`
  // Compared in constant time: a cookie is attacker-controlled input, and how
  // long a rejection takes must not narrow down what the right answer would
  // have been.
  if (!timingSafeEqual(await hmac(body, secret), signature)) return null
  if (Number(expires) < now) return null
  return { userId: Number(id), dataId: dataId || null, expires: Number(expires) }
}

/**
 * Anyone else's session is renewed once it is a day old, not a month: renewing
 * a friend's session is when the server checks that the account still exists
 * (online/lib/account.ts), so a deleted account loses access within a day —
 * at the cost of one lookup per friend per day. His never needs the check:
 * his row is the one that cannot be removed.
 */
export const FRIEND_RECHECK_SECONDS = 24 * 60 * 60

/** True once a session is old enough that the next request should hand out a fresh one. */
export const needsRenewal = (session: Session, now = Date.now()): boolean =>
  session.expires - now <
  (session.dataId === 'me' ? RENEW_BELOW_SECONDS : MAX_AGE_SECONDS - FRIEND_RECHECK_SECONDS) * 1000

/** Read one cookie out of a Cookie header without trusting it to be well formed. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(eq + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Secure, HttpOnly, Lax.
 *
 * HttpOnly because no script in this app has any reason to read it, and Lax
 * because every request that needs it is him opening his own pages.
 */
export const cookieHeader = (token: string): string =>
  `${COOKIE}=${token}; Path=/; Max-Age=${MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=Lax`

/** The same cookie, emptied and already expired — what logging out sends. */
export const clearCookieHeader = (): string =>
  `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
