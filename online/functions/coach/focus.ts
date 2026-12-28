// Confirm a proposed set of focus rules.
//
// Mirrors the local route exactly, including the part that matters most: every
// baseline is recomputed here from the hands as they stand, and any baseline in
// the request body is ignored outright. The number he gets scored against for the
// next fortnight has to come from his hands, not from a model and not from a
// request body — that is true whichever server is answering.
import { persistCoach, serializeTree, coachErrorStatus, withCoach, siteWanted } from '../../lib/coach'
import { requireAccount } from '../../lib/account'

/** The recent window a focus baseline is measured over. Same as the local route. */
const RECENT = 300

export default async function handler(req: any, res: any) {
  const { items, note = '' } = req.body ?? {}
  if (!Array.isArray(items) || !items.length) {
    return res.status(400).json({ error: 'items is required.' })
  }
  try {
    const { dataId } = requireAccount(req)
    const out = await withCoach({ dataId, site: siteWanted(req) }, async ({ data, memory }) => {
      const eng = await data.engine()
      const bad = items.filter((i: any) => !i?.metric || !eng.FOCUS_METRICS[i.metric])
      if (bad.length) {
        return { status: 400, body: { error: `Unknown metric(s): ${bad.map((b: any) => b?.metric).join(', ')}` } }
      }
      const appData = data.appData()
      const recent = data.heroWindow(appData, RECENT)
      const now = eng.focusMetrics(recent, appData.heroNames)

      const before = serializeTree(dataId)
      const next = memory.setFocus({
        setAt: new Date().toISOString().slice(0, 10),
        note: String(note).slice(0, 400),
        baseline: Object.fromEntries(
          items.map((i: any) => [i.metric, Math.round(now[i.metric] * 10) / 10])
        ),
        baselineHands: recent.length,
        items: items.map((i: any) => ({
          rule: String(i.rule ?? '').slice(0, 400),
          metric: i.metric,
          target: typeof i.target === 'number' ? i.target : null,
        })),
      })
      await persistCoach(dataId, before)
      return { status: 200, body: { focus: next } }
    })
    res.status(out.status).json(out.body)
  } catch (err: any) {
    res.status(coachErrorStatus(err)).json({ error: String(err?.message ?? err).slice(0, 300) })
  }
}
