// Work that carries on after the response has gone.
//
// Grading a long part takes minutes, and a request held open that long with
// nothing on the wire gets cut somewhere between his Mac and Vercel — "read
// ETIMEDOUT" after thirty to sixty idle seconds, while the function was still
// working and went on to save its result. So /api/grade answers at once and
// grades afterwards, and the script asks `plan` how it went.
//
// Vercel keeps a function alive past its response only for promises handed to
// its `waitUntil`, still within maxDuration. A promise merely left running is
// frozen with the instance whenever the platform likes, which would read as a
// grade that started and never ended.
//
// The `waitUntil` comes from the request context Vercel's runtime puts on
// globalThis under this symbol — the same lookup @vercel/functions makes.
// That package is the intended source, once he agrees to the dependency; until
// then this reads the context directly. Switching is one line — the
// `platformWaitUntil` below becomes
//
//   import { waitUntil as platformWaitUntil } from '@vercel/functions'
//
// — and the context check stays either way, because the package's waitUntil
// does nothing at all when there is no context, which would accept work and
// then drop it.
//
// When there is no such context — a test, a local run, or a platform that
// stopped providing it — this returns false and the caller must do the work
// before answering instead. Accepting work that nothing will keep alive is the
// one outcome worse than a slow response.
const CONTEXT = Symbol.for('@vercel/request-context')

type Context = { waitUntil?: (p: Promise<unknown>) => void }

const context = () => (globalThis as any)[CONTEXT]?.get?.() as Context | undefined

/** The platform's waitUntil — the line that becomes the @vercel/functions import. */
const platformWaitUntil = (p: Promise<unknown>) => context()!.waitUntil!(p)

/** Hand `work` to the platform to finish after the response. False when it cannot be. */
export function afterResponse(work: () => Promise<unknown>): boolean {
  if (typeof context()?.waitUntil !== 'function') return false
  platformWaitUntil(work())
  return true
}
