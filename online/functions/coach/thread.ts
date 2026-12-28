// One conversation: read it, or delete it.
//
// GET and DELETE share a file because Vercel routes by path, not by method — the
// local server registers them separately on the same path and this is the same
// thing spelled for a different router.
import { persistCoach, serializeTree, coachErrorStatus, withCoach, siteWanted } from '../../lib/coach'
import { requireAccount } from '../../lib/account'

/**
 * A session thread opens with the written review, if one exists and nothing has
 * been said yet. Same seeding the local server does — without it, opening a
 * session's conversation shows an empty box beside a review he already has.
 */
function seedSessionThread(memory: any, scope: string) {
  const existing = memory.readThread(scope)
  if (existing.length || !scope.startsWith('session_')) return existing
  const review = memory.readSessionReview(scope.slice(8))
  if (!review) return existing
  const body = review.replace(/^<!--[\s\S]*?-->\s*/, '').trim()
  if (!body) return existing
  return memory.appendThread(scope, { role: 'assistant', content: body, seededFrom: 'session review' })
}

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)
    const url = new URL(req.url, 'http://localhost')
    const method = String(req.method ?? 'GET').toUpperCase()

    if (method === 'DELETE') {
      const scope = String(url.searchParams.get('scope') || req.body?.scope || '')
      if (!scope) return res.status(400).json({ error: 'scope is required.' })
      const gone = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
        const before = serializeTree(dataId)
        const deleted = memory.deleteThread(scope)
        // Delete has to mean gone, so the memory goes back up before answering —
        // otherwise the next cold start re-hydrates the conversation he deleted.
        if (deleted) await persistCoach(dataId, before)
        return deleted
      })
      return res.status(200).json({ deleted: gone })
    }

    const scope = String(url.searchParams.get('scope') || 'global')
    const messages = await withCoach({ dataId, site: siteWanted(req) }, async ({ data, memory }) => {
      const before = serializeTree(dataId)
      // Described on the way out, so the hands an answer opened arrive as links
      // he can read — see describeThread in server/coach/data.mjs.
      const out = await data.describeThread(seedSessionThread(memory, scope))
      await persistCoach(dataId, before)
      return out
    })
    res.status(200).json({ scope, messages })
  } catch (err: any) {
    res.status(coachErrorStatus(err)).json({ error: String(err?.message ?? err) })
  }
}
