// Rename a conversation.
import { persistCoach, serializeTree, coachErrorStatus, withCoach, siteWanted } from '../../../lib/coach'
import { requireAccount } from '../../../lib/account'

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)
    const { scope, title } = req.body ?? {}
    if (typeof scope !== 'string' || !scope) {
      return res.status(400).json({ error: 'scope is required.' })
    }
    const saved = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
      const before = serializeTree(dataId)
      const out = memory.setThreadTitle(scope, title)
      await persistCoach(dataId, before)
      return out
    })
    res.status(200).json({ scope, title: saved })
  } catch (err: any) {
    res.status(coachErrorStatus(err)).json({ error: String(err?.message ?? err) })
  }
}
