// The lock on his hands.
//
// Hand histories name real opponents and show their cards at showdown, and the
// coach's notebook is the most private thing in the repo. All of it arrives from
// `/api`, every byte — so `/api` is private and nothing else is. The app itself,
// the static files and the Ranges page (which computes everything it shows in the
// browser and asks the server for nothing) are public, because none of them are
// his.
//
// What counts as /api, and which credentials open it, are decided in
// online/lib/auth.ts — one module, so that any second check inside the functions
// asks the same question rather than a copy of it. That file's header lists the
// ways in (session cookie, API token).
//
// The path is normalised before it is judged. `/%61pi/data` used to read as
// public here and be served as /api/data; see routedPath.
import { authorize, isLogin, isPrivate, routedPath } from './online/lib/auth'

export const config = {
  // Still everything, so the decision about what is public is made here in one
  // place rather than by whichever route happened to answer.
  matcher: '/((?!_vercel).*)',
}

/**
 * Let the request through, with extra headers on the response it gets.
 *
 * This is what `next()` from @vercel/functions does, written out so the
 * middleware bundle needs no package for it: `x-middleware-next: 1` means
 * "continue to the route", and every other header on this response is copied
 * onto the route's response. Returning undefined is the same thing with no
 * headers — the Edge wrapper turns it into exactly this Response.
 */
const continueWith = (headers: Record<string, string>): Response =>
  new Response(null, { headers: { ...headers, 'x-middleware-next': '1' } })

export default async function middleware(request: Request): Promise<Response | undefined> {
  const pathname = routedPath(new URL(request.url).pathname)
  if (!isPrivate(pathname)) return undefined

  // Fail closed before anything else, the login route included: without
  // SESSION_SECRET no session can be signed or checked.
  if (!process.env.SESSION_SECRET) return new Response('Not configured', { status: 503 })

  if (isLogin(pathname)) return undefined

  const verdict = await authorize({
    cookie: request.headers.get('cookie'),
    authorization: request.headers.get('authorization'),
  })
  if (verdict.ok) return verdict.renew ? continueWith({ 'set-cookie': verdict.renew }) : undefined
  if (verdict.status === 503) return new Response('Not configured', { status: 503 })

  /**
   * No `WWW-Authenticate`, on purpose: that header raises the browser's own
   * login popup. Without it the app gets the 401 itself and shows its login form.
   */
  return new Response(JSON.stringify({ error: 'Locked.' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  })
}
