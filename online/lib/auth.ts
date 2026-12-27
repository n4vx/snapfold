// Who may read /api — decided in one place.
//
// The Edge middleware (middleware.ts) asks this on every request. It lives here
// rather than inside the middleware so that a second check — the same question
// asked again inside each serverless function, as defence in depth — would
// import this very module instead of growing a second copy. Two copies of a
// lock diverge, and the one that drifts is the one that lets people in.
//
// Web Crypto only (via session.ts), because the Edge runtime has nothing else.
//
// The ways in, cheapest first:
//
//   the session cookie — what the emailed-code login sets (online/functions/login.ts).
//                        A signature check, no database: this runs on every /api
//                        request, and a Neon read per request is a Neon bill per
//                        request.
//   the API token      — `Authorization: Bearer $SNAPFOLD_API_TOKEN`, for the sync,
//                        the grading script, the eval, and curl. Anything that is
//                        not a browser and cannot read an inbox.
//   nothing            — 401, which the app renders as the login form.
import { COOKIE, cookieHeader, issue, needsRenewal, readCookie, timingSafeEqual, verify } from './session'

/**
 * The path the router will actually serve, or null if it cannot be worked out.
 *
 * `new URL(...).pathname` keeps percent-encoding, and Vercel's router decodes it:
 * `/%61pi/data` and `/api%2Fdata` read as public here and were served as
 * /api/data — the lock was open to anyone who encoded one letter. So decode until
 * nothing changes (a double encoding is `%2561`), fold backslashes and doubled
 * slashes, resolve `..`, and lowercase. Anything that refuses to normalise is
 * null, and null is treated as private.
 */
export function routedPath(raw: string): string | null {
  let p = raw
  for (let i = 0; ; i++) {
    // Still changing after five rounds is nobody's real address: locked.
    if (i === 5) return null
    let next: string
    try {
      next = decodeURIComponent(p)
    } catch {
      return null
    }
    if (next === p) break
    p = next
  }
  // Collapsed BEFORE parsing: `new URL('//api/data', base)` reads `api` as a host.
  p = ('/' + p.replace(/\\/g, '/')).replace(/\/{2,}/g, '/')
  try {
    p = new URL(p, 'http://x').pathname
  } catch {
    return null
  }
  return p.replace(/\/{2,}/g, '/').toLowerCase()
}

/** Only `/api` holds anything of his; a path that will not normalise is treated as his. */
export const isPrivate = (path: string | null): boolean =>
  path === null || path === '/api' || path.startsWith('/api/')

/**
 * The one route that must answer without a session, because answering is how a
 * session gets made. It does its own checking — see online/functions/login.ts.
 */
export const isLogin = (path: string | null): boolean => path === '/api/login'

/**
 * Who the credentials belong to, as far as they say without a database.
 *
 * A session names its user and (since accounts) its data id. The API token and
 * the old password were only ever his, so they are his account, 'me'. A session
 * from before accounts has `dataId: null`: online/lib/account.ts resolves it.
 */
export type Holder =
  | {
      kind: 'session'
      userId: number
      dataId: string | null
      /**
       * Due for renewal, and not his: renewing means checking the account still
       * exists, which needs the database, so the middleware lets it through
       * unrenewed and the function's guard checks (online/lib/account.ts).
       */
      recheck?: boolean
    }
  | { kind: 'owner-key' }

export type Verdict =
  | { ok: true; who: Holder; renew?: string }
  | { ok: false; status: 401 | 503 }

export interface Credentials {
  cookie: string | null
  authorization: string | null
}

/**
 * Whether these credentials open /api. `renew` is a Set-Cookie value to attach to
 * the response when the session is old enough to be handed a fresh year (see
 * RENEW_BELOW_SECONDS in session.ts), so a laptop he uses never logs out.
 */
export async function authorize(
  { cookie, authorization }: Credentials,
  env: Record<string, string | undefined> = process.env
): Promise<Verdict> {
  const secret = env.SESSION_SECRET
  // Fail closed. A missing secret means misconfiguration, and the safe reading
  // of "nothing to check against" is "let nobody in", never "let everybody in".
  if (!secret) return { ok: false, status: 503 }

  const session = await verify(readCookie(cookie, COOKIE), secret)
  if (session) {
    const who: Holder = { kind: 'session', userId: session.userId, dataId: session.dataId }
    // A pre-accounts cookie is not renewed here: renewing means writing its
    // data id, and only the database knows that. The function it reaches
    // swaps it for a new one (online/lib/account.ts). Nor is anyone else's:
    // their renewal is when the account is checked to still exist.
    if (!needsRenewal(session) || !session.dataId) return { ok: true, who }
    if (session.dataId !== 'me') return { ok: true, who: { ...who, recheck: true } }
    return { ok: true, who, renew: cookieHeader(await issue(session.userId, session.dataId, secret)) }
  }

  const header = authorization ?? ''

  const token = env.SNAPFOLD_API_TOKEN
  if (token && header.startsWith('Bearer ') && timingSafeEqual(header.slice(7).trim(), token))
    return { ok: true, who: { kind: 'owner-key' } }

  return { ok: false, status: 401 }
}
