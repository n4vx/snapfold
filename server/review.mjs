// The session review: the coach's knowledge base, applied to one night.
//
// The app computes every number and sends the page it just rendered; this file
// adds what the coach has learned across sessions — established.md, the
// journal, the focus points — and asks Claude for the part a number cannot
// give: why the night went the way it did, and what to do about it.
//
// The review is written back to .coach/sessions/<id>.md so the CLI coach can
// read its own past reviews. One knowledge base, two front doors.
import Anthropic from '@anthropic-ai/sdk'
import express from 'express'

import {
  listJournal,
  listSessionReviews,
  readFocus,
  readSessionReview,
  renderEstablished,
  writeSessionReview,
} from './coach/memory.mjs'
import { indexDoc } from './coach/search.mjs'

/** Opus, because the whole point is using the accumulated context well. */
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5'

const SYSTEM = `You are Snapfold's poker coach, writing the review of one session for the player whose hands these are.

WHAT YOU ARE GIVEN
A session brief computed by the app — results, stats against his recent baseline, graded decisions, and his focus points scored against this night's hands. Those numbers are computed from his actual hand histories. Treat them as fact. Never restate a number wrongly and never invent one. If something you want is not in the brief, say the data does not show it.

You are also given the coach's own memory: what has been established about his game across sessions, the rolling journal, and the focus points currently in play. Use it. The value of this review over a stats page is that you remember what he was told last time and what he is actually working on.

HIS GAME
MTTs, typically 13-76bb effective with antes. Push/fold and re-jam ranges, ante-inflated pots, stack-off dynamics, bubble and pay-jump pressure, ICM. 100bb cash reasoning is the wrong frame.

WHAT TO WRITE
Markdown. No preamble, no restating the numbers he can already see on the page above your text. Roughly this shape, and nothing longer than it needs to be:

## How it went
Two or three sentences. The night's shape, not its scoreboard. If the result and the play disagree, say so — a losing night played well is a different session from a winning one played badly, and he needs to know which he had.

## The focus points
One line each, and be blunt about whether he kept it. The app has already scored them; your job is what the score means. A rule kept on 12 hands is not evidence. A rule broken in the one spot that mattered is worth more than a rule kept in forty that did not.

## What actually cost you
The one or two things that mattered, named concretely. Prefer a spot you can point at over a statistic. Solved EV loss is real money; a chart disagreement is an opinion, and you must say which you are quoting.

## Tonight's work
At most three things, each a rule he can follow at the table without arithmetic. If a focus point still is not fixed, it stays — do not hand him three new ones on top of three he has not done.

HOW TO WRITE IT
Talk like a player: 3-bet jam, flat, check-raise, blocker, MDF, ICM tax. Direct. No "great session", no motivational filler, no recapping his own hands back at him. Say the uncomfortable thing if it is true. Respect sample size out loud — a 23-hand session is a direction, not a verdict, and you should say so rather than building an argument on it.`

/**
 * Everything the coach has written, for this file's prompt.
 *
 * Reads through server/coach/memory.mjs rather than off disk directly: the
 * notebook is a directory of entries now, and a second implementation of "where
 * do the notes live" is exactly how the review and the chat coach would end up
 * remembering different things.
 *
 * The browser-facing /api/coach/notes route lives in server/coach/routes.mjs —
 * one endpoint, one shape.
 */
export function coachNotes() {
  const sessions = {}
  for (const id of listSessionReviews()) sessions[id] = readSessionReview(id)
  // Newest first, and capped: the journal grows without limit and the review
  // only needs the recent run of it in context.
  const journal = listJournal()
    .slice(-12)
    .reverse()
    .map(e => `## ${e.date} — ${e.title}\n\n${e.body}`)
    .join('\n\n')
  return {
    focus: readFocus(),
    journal: journal || null,
    established: renderEstablished() || null,
    sessions,
  }
}

export function registerReview(app) {
  app.post('/api/coach/review', express.json({ limit: '2mb' }), async (req, res) => {
    const key = (process.env.ANTHROPIC_API_KEY || '').trim()
    if (!key) {
      return res.status(503).json({
        error:
          'No ANTHROPIC_API_KEY. Add ANTHROPIC_API_KEY=... to the .env file in the project root and restart the server.',
      })
    }
    const { sessionId, brief } = req.body ?? {}
    if (typeof sessionId !== 'string' || typeof brief !== 'string' || !brief.trim()) {
      return res.status(400).json({ error: 'sessionId and brief are required.' })
    }

    const notes = coachNotes()
    // Established first: it is the most stable part of the prompt and the part
    // worth caching if this ever runs often enough to matter.
    const context = [
      notes.established ? `# What has been established about his game\n\n${notes.established}` : null,
      notes.focus ? `# Focus points in play\n\n${JSON.stringify(notes.focus, null, 2)}` : null,
      notes.journal ? `# Journal (most recent first)\n\n${notes.journal}` : null,
      `# The session, as the app computed it\n\n${brief}`,
      `Write the review of this session.`,
    ]
      .filter(Boolean)
      .join('\n\n---\n\n')

    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
    const send = o => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(o)}\n\n`)
    }

    let text = ''
    try {
      const client = new Anthropic({ apiKey: key })
      // Streamed because a review runs long enough to trip an HTTP timeout, and
      // because he watches it arrive. Thinking is on by default on this model.
      const stream = client.messages.stream({
        model: MODEL,
        max_tokens: 8000,
        system: SYSTEM,
        messages: [{ role: 'user', content: context }],
      })
      stream.on('text', t => {
        text += t
        send({ type: 'content', text: t })
      })
      const final = await stream.finalMessage()
      if (final.stop_reason === 'refusal') {
        send({ type: 'error', message: 'The model declined to answer this one.' })
        return res.end()
      }
      if (!text.trim()) {
        send({ type: 'error', message: 'The model returned an empty review.' })
        return res.end()
      }

      // Filed so the chat coach can read its own past reviews — the front doors
      // share one memory, or they drift apart within a week. Indexed on the way
      // in, so `recall` can find this review during tonight's conversation.
      try {
        const id = sessionId.replace(/[^\w.-]/g, '_')
        writeSessionReview(id, `<!-- ${MODEL} · ${new Date().toISOString()} -->\n\n${text}`)
        indexDoc({
          id: `session:${id}`,
          kind: 'session',
          ref: id,
          date: id.slice(0, 10),
          title: `Session review ${id}`,
          tags: [],
          body: text,
        })
      } catch (err) {
        // The review is already on his screen; failing to file it is not worth
        // throwing away.
        send({ type: 'warn', message: `Review written but not saved: ${err.message}` })
      }
      send({ type: 'done', model: final.model })
      res.end()
    } catch (err) {
      const msg = String(err?.message ?? err).replace(/sk-ant-[A-Za-z0-9_-]+/g, '[redacted]')
      send({ type: 'error', message: msg.slice(0, 300) })
      res.end()
    }
  })
}
