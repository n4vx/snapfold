// The coach over HTTP.
//
//   GET  /api/coach/notes            the notebook, for display
//   POST /api/coach/notes            add or remove a quiz topic he typed
//   GET  /api/coach/thread?scope=    one conversation
//   GET  /api/coach/threads          what conversations exist
//   POST /api/coach/chat             SSE — one turn
//   POST /api/coach/focus            confirm a proposed set of rules
//
// `notes` carries the coach's lessons and its "what to work on" list too — they
// are read from the same notebook and there is no second endpoint for them.
//
// Loopback only, like the rest of this server: these endpoints spend an API key
// and read his entire hand history.
import express from 'express'

import { runTurn } from './agent.mjs'
import { appData, describeThread, engine, heroWindow } from './data.mjs'
import {
  addQuizTopic,
  appendThread,
  deleteThread,
  listJournal,
  listLessons,
  listSessionReviews,
  listThreads,
  readFocus,
  readFocusHistory,
  readQuiz,
  readSessionReview,
  removeQuizTopic,
  readThread,
  readWorkOn,
  readVerdicts,
  editVerdict,
  answerQuizQuestion,
  editReviewed,
  readReviewed,
  renderEstablished,
  setFocus,
  setThreadTitle,
} from './memory.mjs'
import { reindex } from './search.mjs'

/** Same window the tools use when they compute a baseline. */
const RECENT = 300

/**
 * A session review written before reviews became conversations.
 *
 * The Sessions page used to call a one-shot endpoint that wrote
 * `.coach/sessions/<id>.md` and nothing else; it is a thread now. Rather than
 * strand those reviews in a file no screen renders any more, the first time an
 * empty session thread is opened its saved review is written in as the opening
 * turn — so he can reply to a review he was given last week.
 *
 * Done on read, once, and only when the thread is genuinely empty. A migration
 * script would be tidier, except this has to catch reviews written by a version
 * of the app he may not have run the script under.
 */
function seedSessionThread(scope) {
  const existing = readThread(scope)
  if (existing.length || !scope.startsWith('session_')) return existing
  const review = readSessionReview(scope.slice(8))
  if (!review) return existing
  const body = review.replace(/^<!--[\s\S]*?-->\s*/, '').trim()
  if (!body) return existing
  return appendThread(scope, { role: 'assistant', content: body, seededFrom: 'session review' })
}

export function registerCoachRoutes(app) {
  // Built once at boot from what is on disk. Cheap at this scale, and it means a
  // notebook edited by hand between runs is never invisible to recall.
  try {
    reindex()
  } catch (err) {
    console.error('coach: could not build the notebook index —', err.message)
  }

  app.get('/api/coach/notes', (_req, res) => {
    const sessions = {}
    for (const id of listSessionReviews()) sessions[id] = readSessionReview(id)
    res.json({
      established: renderEstablished(),
      focus: readFocus(),
      focusHistory: readFocusHistory(),
      journal: listJournal(),
      // What the coach has put on his screen rather than in its own notebook:
      // the pages on the Lessons tab and the unscored half of "What to work on".
      lessons: listLessons(),
      workOn: readWorkOn(),
      // The Quiz tab's state: topics, their skill maps, what is due.
      quiz: readQuiz(),
      // Close calls he marked reviewed on the report; see editReviewed.
      reviewed: readReviewed(),
      sessions,
    })
  })

  /**
   * The Quiz tab's own writes: a topic he typed, added or removed. Folded into
   * the notes route because the hosted twin has to be — Vercel's function cap —
   * and the two must stay the same shape. Removing a topic takes its
   * conversation with it, or re-adding it later resumes a quiz with no map.
   * Lesson topics are not removable; removeQuizTopic says so with a false.
   */
  app.post('/api/coach/notes', express.json({ limit: '16kb' }), (req, res) => {
    const { action, title, id } = req.body ?? {}
    if (action === 'verdict') {
      const out = editVerdict(req.body)
      return res.status(out.error ? 400 : 200).json(out)
    }
    if (action === 'reviewed') {
      const out = editReviewed(req.body)
      return res.status(out.error ? 400 : 200).json(out)
    }
    // His pick on a multiple-choice question, marked by the app. See answerQuizQuestion.
    if (action === 'quiz-answer') {
      const out = answerQuizQuestion({ scope: req.body.scope, id: req.body.id, choice: req.body.choice })
      if (out.error) return res.status(400).json(out)
      if (!out.repeat) {
        try {
          reindex()
        } catch {
          /* the answer is saved either way */
        }
      }
      return res.json({ ...out, quiz: readQuiz() })
    }
    if (action === 'add-topic') {
      if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'title is required.' })
      const added = addQuizTopic({ title })
      return res.json({ id: added.id, quiz: readQuiz() })
    }
    if (action === 'remove-topic') {
      if (typeof id !== 'string' || !id) return res.status(400).json({ error: 'id is required.' })
      const removed = removeQuizTopic(id)
      if (removed && deleteThread(`quiz_${id}`)) {
        try {
          reindex()
        } catch {
          /* the thread is gone either way */
        }
      }
      return res.json({ removed, quiz: readQuiz() })
    }
    res.status(400).json({ error: 'action must be add-topic or remove-topic.' })
  })

  // Decisions he agreed to re-grade. Small, and read by every screen that counts
  // verdicts — which is why it is its own route and not part of the notebook.
  // Hosted: answered by online/functions/analysis/status.ts via a rewrite in
  // vercel.json — a function of its own would be one past the Hobby limit.
  app.get('/api/coach/verdicts', (_req, res) => res.json({ items: readVerdicts() }))

  app.get('/api/coach/threads', (_req, res) => res.json({ threads: listThreads() }))

  app.get('/api/coach/thread', async (req, res) => {
    const scope = String(req.query.scope || 'global')
    res.json({ scope, messages: await describeThread(seedSessionThread(scope)) })
  })

  app.post('/api/coach/thread/title', express.json({ limit: '16kb' }), (req, res) => {
    const { scope, title } = req.body ?? {}
    if (typeof scope !== 'string' || !scope) return res.status(400).json({ error: 'scope is required.' })
    res.json({ scope, title: setThreadTitle(scope, title) })
  })

  app.delete('/api/coach/thread', express.json({ limit: '16kb' }), (req, res) => {
    const scope = String(req.query.scope || req.body?.scope || '')
    if (!scope) return res.status(400).json({ error: 'scope is required.' })
    const gone = deleteThread(scope)
    // The index still holds its exchanges, and recall would surface a
    // conversation he deliberately deleted. Rebuilt rather than patched: it is
    // milliseconds, and "delete means gone" has to be true without exception.
    if (gone) {
      try {
        reindex()
      } catch {
        /* the file is gone either way; a stale index is the lesser problem */
      }
    }
    res.json({ deleted: gone })
  })

  app.post('/api/coach/chat', express.json({ limit: '256kb' }), async (req, res) => {
    const { scope = 'global', message, viewing = null, openingOnly = false, readOnly = false } = req.body ?? {}
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'A message is required.' })
    }

    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
    const send = o => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(o)}\n\n`)
    }

    // Watch res, not req: since Node 16 the request stream emits 'close' as soon
    // as express.json drains the body, which would abort every turn instantly.
    const ac = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) ac.abort()
    })

    try {
      await runTurn({
        scope: String(scope),
        message,
        viewing: typeof viewing === 'string' && viewing ? viewing : null,
        openingOnly: !!openingOnly,
        readOnly: !!readOnly,
        onEvent: send,
        signal: ac.signal,
      })
    } catch (err) {
      // Configuration failures (a missing key) land here rather than in the
      // stream, and they are the ones worth stating plainly.
      send({ type: 'error', message: String(err?.message ?? err).slice(0, 300) })
    }
    if (!res.writableEnded) res.end()
  })

  /**
   * Confirm a proposed set of rules.
   *
   * The client sends back only what he agreed to — the rules and their targets.
   * Every baseline is recomputed here from the hands as they stand, and any
   * baseline in the request body is ignored outright. The number he gets scored
   * against for the next fortnight has to come from his hands, not from a model
   * and not from a request body.
   */
  app.post('/api/coach/focus', express.json({ limit: '64kb' }), async (req, res) => {
    const { items, note = '' } = req.body ?? {}
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'items is required.' })
    }
    try {
      const eng = await engine()
      const bad = items.filter(i => !i?.metric || !eng.FOCUS_METRICS[i.metric])
      if (bad.length) {
        return res.status(400).json({ error: `Unknown metric(s): ${bad.map(b => b?.metric).join(', ')}` })
      }
      const data = appData()
      const recent = heroWindow(data, RECENT)
      const now = eng.focusMetrics(recent, data.heroNames)

      const next = setFocus({
        setAt: new Date().toISOString().slice(0, 10),
        note: String(note).slice(0, 400),
        baseline: Object.fromEntries(items.map(i => [i.metric, Math.round(now[i.metric] * 10) / 10])),
        baselineHands: recent.length,
        items: items.map(i => ({
          rule: String(i.rule ?? '').slice(0, 400),
          metric: i.metric,
          target: typeof i.target === 'number' ? i.target : null,
        })),
      })
      res.json({ focus: next })
    } catch (err) {
      res.status(500).json({ error: String(err?.message ?? err).slice(0, 300) })
    }
  })
}
