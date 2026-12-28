// The list of conversations, as /api/coach/threads has always returned it.
import { coachErrorStatus, withCoach, siteWanted } from '../../lib/coach'
import { requireAccount } from '../../lib/account'

export default async function handler(req: unknown, res: any) {
  try {
    const { dataId } = requireAccount(req)
    const threads = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => memory.listThreads())
    res.status(200).json({ threads })
  } catch (err: any) {
    res.status(coachErrorStatus(err)).json({ error: String(err?.message ?? err) })
  }
}
