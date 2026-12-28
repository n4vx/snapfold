// The notebook, exactly as /api/coach/notes returns it locally.
//
// Copied field for field from registerCoachRoutes rather than rewritten from what
// the fields appeared to mean: the first attempt at this returned `established`
// as a parsed object where the local one returns rendered markdown, and dropped
// focusHistory entirely. The app reads both. Two implementations of one endpoint
// is the drift rule 02 exists to prevent, and it does not stop being true because
// the endpoint is small.
//
// POST is the Quiz tab adding or removing a topic he typed. It lives here, not
// in a file of its own, because the Hobby plan caps the app at twelve functions
// and this one already reads the quiz state. Same shape as the local route.
import { coachErrorStatus, persistCoach, serializeTree, withCoach, siteWanted } from '../../lib/coach'
import { requireAccount } from '../../lib/account'

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)

    if (String(req.method ?? 'GET').toUpperCase() === 'POST') {
      const { action, title, id } = req.body ?? {}
      // The replayer's "correct this grade". Here for the same twelve-function
      // reason as the quiz topics; see editVerdict in server/coach/memory.mjs.
      if (action === 'verdict') {
        const out = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
          const before = serializeTree(dataId)
          const result = memory.editVerdict(req.body)
          if (!result.error) await persistCoach(dataId, before)
          return result
        })
        return res.status(out.error ? 400 : 200).json(out)
      }
      // "Mark reviewed" on the report's close calls; see editReviewed.
      if (action === 'reviewed') {
        const out = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
          const before = serializeTree(dataId)
          const result = memory.editReviewed(req.body)
          if (!result.error) await persistCoach(dataId, before)
          return result
        })
        return res.status(out.error ? 400 : 200).json(out)
      }
      // His pick on a multiple-choice quiz question, marked by the app from the
      // stored answer; see answerQuizQuestion in server/coach/memory.mjs.
      if (action === 'quiz-answer') {
        const out = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
          const before = serializeTree(dataId)
          const result = memory.answerQuizQuestion({ scope: req.body.scope, id: req.body.id, choice: req.body.choice })
          if (result.error) return result
          if (!result.repeat) await persistCoach(dataId, before)
          return { ...result, quiz: memory.readQuiz() }
        })
        return res.status(out.error ? 400 : 200).json(out)
      }
      if (action === 'add-topic' && (typeof title !== 'string' || !title.trim())) {
        return res.status(400).json({ error: 'title is required.' })
      }
      if (action === 'remove-topic' && (typeof id !== 'string' || !id)) {
        return res.status(400).json({ error: 'id is required.' })
      }
      if (action !== 'add-topic' && action !== 'remove-topic') {
        return res.status(400).json({ error: 'action must be add-topic or remove-topic.' })
      }
      const out = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
        const before = serializeTree(dataId)
        let body: Record<string, unknown>
        if (action === 'add-topic') {
          body = { id: memory.addQuizTopic({ title }).id }
        } else {
          // The conversation goes with the topic, or re-adding it later resumes
          // a quiz with no map behind it.
          const removed = memory.removeQuizTopic(id)
          if (removed) memory.deleteThread(`quiz_${id}`)
          body = { removed }
        }
        // Saved before answering: the tab reads the list back at once, and a
        // cold start must not re-hydrate the topic he just removed.
        await persistCoach(dataId, before)
        return { ...body, quiz: memory.readQuiz() }
      })
      return res.status(200).json(out)
    }

    const notes = await withCoach({ dataId, site: siteWanted(req) }, async ({ memory }) => {
      const sessions: Record<string, string> = {}
      for (const id of memory.listSessionReviews()) sessions[id] = memory.readSessionReview(id)
      return {
        established: memory.renderEstablished(),
        focus: memory.readFocus(),
        focusHistory: memory.readFocusHistory(),
        journal: memory.listJournal(),
        lessons: memory.listLessons(),
        workOn: memory.readWorkOn(),
        quiz: memory.readQuiz(),
        reviewed: memory.readReviewed(),
        sessions,
      }
    })
    res.status(200).json(notes)
  } catch (err: any) {
    res.status(coachErrorStatus(err)).json({ error: String(err?.message ?? err) })
  }
}
