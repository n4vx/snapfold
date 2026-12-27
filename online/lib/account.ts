// Whose request this is — the account every function reads and writes as.
//
// online/lib/auth.ts decides WHETHER a request may in, and is shared with the
// Edge middleware, so it cannot touch the database. This decides WHOSE data the
// request gets, from the same verdict, and may. Every serverless function is
// wrapped by scripts/build-functions.mjs in a guard that calls resolveAccount
// once and pins the answer to the request; the handler then asks accountOf(req)
// and gets that same answer back. One decision, made once, so the lock and the
// data it opens cannot disagree.
//
// The account rides in the signed session cookie (`<userId>.<dataId>.<exp>.<sig>`,
// online/lib/session.ts) rather than being looked up per request: every /api
// call already checks that signature for free, and a database read per request
// is a Neon bill per request — the free quota has been blown before. The data
// id never changes for a user, so a cookie cannot carry a stale one.
//
// Three cases do reach the database:
//   - a cookie issued before accounts (`<userId>.<exp>.<sig>`), which names its
//     user but not its data. Looked up by id once, and answered with a cookie in
//     the new form, so it is once per browser, not once per request. Nobody is
//     logged out by the change.
//   - a friend's session once it is a day old (FRIEND_RECHECK_SECONDS in
//     session.ts): renewed only if the users row still exists, else 401. That
//     is what makes deleting a friend's row end their access, within a day.
//   - /api/account, which shows the address and so has to read it.
//
// The API token and the old password are his, so they are the owner account
// 'me' — the sync, the grading script and curl all act as him.
import { authorize, type Credentials } from './auth'
import { cookieHeader, issue } from './session'
import { findUserById, OWNER_DATA_ID, asDataId, touchUser, type DataId } from './store'

export interface Account {
  /** users.id, or null for the API token, which is his but is no user row. */
  userId: number | null
  /** Whose rows this request reads and writes. Never defaulted. */
  dataId: DataId
  /** His account: true exactly when dataId is 'me'. */
  owner: boolean
}

export type Resolved =
  | { ok: true; account: Account; setCookie?: string }
  | { ok: false; status: 401 | 503 }

const credentialsOf = (req: any): Credentials => {
  const h = (req && req.headers) || {}
  return { cookie: h.cookie ?? null, authorization: h.authorization ?? null }
}

/**
 * The account behind these credentials, or the status to refuse with.
 *
 * `setCookie` is a fresh session to hand back: a renewal (the same one the
 * middleware gives), or the upgrade of a cookie from before accounts.
 */
export async function resolveAccount(
  credentials: Credentials,
  env: Record<string, string | undefined> = process.env
): Promise<Resolved> {
  const verdict = await authorize(credentials, env)
  if (!verdict.ok) return verdict
  const { who } = verdict
  if (who.kind === 'owner-key') return { ok: true, account: { userId: null, dataId: OWNER_DATA_ID, owner: true } }

  if (who.dataId && who.recheck) {
    // A friend's session due for renewal: renewed only if the account is
    // still there and still this data id. Deleting a users row is how an
    // account is removed, and this is where that takes effect.
    const user = await findUserById(who.userId)
    if (!user || user.dataId !== who.dataId) return { ok: false, status: 401 }
    // For the admin page's "last active". Never worth refusing a request over.
    await touchUser(user.id).catch(err => console.warn('account: last seen not saved', err))
    return {
      ok: true,
      account: { userId: user.id, dataId: user.dataId, owner: user.owner },
      setCookie: cookieHeader(await issue(user.id, user.dataId, env.SESSION_SECRET!)),
    }
  }

  if (who.dataId) {
    const dataId = asDataId(who.dataId)
    return {
      ok: true,
      account: { userId: who.userId, dataId, owner: dataId === OWNER_DATA_ID },
      setCookie: verdict.renew,
    }
  }

  // A cookie from before accounts: correctly signed, so its user id is real,
  // but its data has to be asked for. A user who no longer exists gets no data.
  const user = await findUserById(who.userId)
  if (!user) return { ok: false, status: 401 }
  return {
    ok: true,
    account: { userId: user.id, dataId: user.dataId, owner: user.owner },
    setCookie: cookieHeader(await issue(user.id, user.dataId, env.SESSION_SECRET!)),
  }
}

/**
 * Where the guard pins the account on the request. A symbol, so nothing that
 * arrives over HTTP — a header, a body field, a query string — can name it.
 */
const PINNED = Symbol.for('snapfold.account')

/** Called by the guard in scripts/build-functions.mjs, once, before the handler. */
export function pinAccount(req: any, account: Account): void {
  Object.defineProperty(req, PINNED, { value: Object.freeze({ ...account }), enumerable: false })
}

/**
 * The account this request acts as.
 *
 * Inside a guarded function this is the guard's answer. The login function is
 * not guarded (it is how a session gets made), so on that path — /api/account
 * reaches it through a rewrite — this resolves the credentials itself, through
 * the very same resolveAccount, and passes any fresh cookie on. Null means no
 * valid credentials: answer 401.
 */
export async function accountOf(req: any, res?: any): Promise<Account | null> {
  const pinned = req?.[PINNED] as Account | undefined
  if (pinned) return pinned
  const r = await resolveAccount(credentialsOf(req))
  if (!r.ok) return null
  if (r.setCookie && res?.setHeader) res.setHeader('set-cookie', r.setCookie)
  pinAccount(req, r.account)
  return r.account
}

/**
 * The account, or a thrown error — for handlers behind the guard, where a
 * missing account is a bug in the build rather than a stranger at the door.
 * Throwing is the safe failure: it can only ever become a 500, never 'me'.
 */
export function requireAccount(req: any): Account {
  const pinned = req?.[PINNED] as Account | undefined
  if (!pinned) throw new Error('no account on this request — is the function built behind the guard?')
  return pinned
}
