// The browser's side of /api/coach/chat.
//
// Resolves rather than rejects: every failure is delivered through onError, so
// callers keep a single place to unwind their UI state. Both surfaces that use
// this — the Coach tab and the per-hand panel — rely on that.
//
// What is new is the middle of a turn. The coach looks things up and sometimes
// writes to its own notebook before it answers, and both are surfaced as events
// rather than hidden — a coach that edits its memory invisibly is one you cannot
// trust, and a forty-second pause with nothing on screen reads as a hang.

import { markNeedsKey } from './account'
import { errorSaid } from './errorSaid'
import type { HandCard } from './handCard'
import type { SolveSpot } from './solverTypes'
import type { Game } from './gameFormat'

export type CoachRole = 'user' | 'assistant'

export interface CoachTurn {
  role: CoachRole
  content: string
  at?: string
  /**
   * The hand that was on screen when this was asked.
   *
   * Stored per message rather than per thread, because a hand-review
   * conversation moves: he asks about one hand, steps to the next, and keeps
   * talking. The transcript has to record which hand each question was about,
   * or reading it back next week is guesswork.
   */
  viewing?: string | null
  /**
   * That hand, said the way a person would: number, cards, result.
   *
   * Filled in by the server when the thread is read back, and by the page for
   * the message it has just sent. Without it the marker that says the hand
   * changed under the conversation could only print the id, and an id names
   * nothing — so it printed "a hand", which is worse than useless on the one
   * line whose whole job is to say WHICH hand.
   */
  viewingCard?: HandCard | null
  /** What it looked at, replayed from the stored thread. */
  actions?: CoachAction[]
  /** Present when the turn ended mid-answer: a stop, a navigation, a crash. */
  partial?: boolean
  proposal?: FocusProposal
  /** Solves the coach ran in this reply (solve_spot) — or, in older threads, offered as a card. */
  solveOffers?: SolveOffer[]
  /** A multiple-choice question this reply posed (quiz_question). */
  quiz?: QuizQuestion
  /** On his message: his pick on a question, as the app marked it. */
  quizAnswer?: QuizAnswerMark
}

/**
 * A multiple-choice question, as quiz_question in server/coach/tools.mjs
 * checked it. Everything in `spot` came from the hand (or, with no hand, the
 * coach's cards and no pot) — the page shows it and computes nothing.
 */
export interface QuizQuestion {
  id: string
  topic: string
  topicTitle: string
  idea: string
  ideaName: string
  question: string
  context: string | null
  /** The scene's figures, written by the app: the action before him, or a made-up spot's price. */
  facts?: string | null
  /** The hand and decision step it was drawn from, or null for a made-up spot. */
  hand: string | null
  step: number | null
  card: HandCard | null
  spot: {
    board: string[]
    hole: [string, string] | null
    potBB: number | null
    toCallBB: number | null
    street: string
    position: string | null
    facing: string | null
    breakEvenPct: number | null
  } | null
  answers: string[]
  correct: number
  explanation: string
  /** The app's own sum, for a price question. */
  working: string | null
  at: string
}

export interface QuizAnswerMark {
  id: string
  choice: number
  correct: boolean
  moved: number
  level: number | null
}

/**
 * A solve the coach offered, built by the engine on the server — the same
 * buildSolveSpot the replayer uses — so the card works in the popped-out coach,
 * which holds no hands of its own.
 */
export interface SolveOffer {
  handId: string
  step: number
  label: string
  /** absent on offers made before it was sent */
  game?: Game | null
  /** a fallback: the app rebuilds the spot from the hand whenever it holds the hand */
  spot: SolveSpot
  /** set when the coach ran out of time waiting: the card finishes polling this call */
  callId?: string
  /**
   * Browser only, never stored: it ran in the reply on screen right now, so the
   * card opens in full (grid and all) instead of folding to one line, as older
   * replies' solves do.
   */
  fresh?: boolean
}

/** solve_spot at work, for the live line while the coach waits on the solver. */
export interface SolveProgressEvent {
  handId: string
  step: number
  street: string
  pct: number
  done?: boolean
}

export interface FocusProposal {
  setAt: string
  note?: string
  baseline: Record<string, number>
  baselineHands: number
  items: { rule: string; metric: string; target: number | null }[]
}

/**
 * What the coach did on the way to an answer.
 *
 * Stored with the reply on the server, not just held in the page: the hands it
 * opened are the links he navigates by, and links that vanish on reload are not
 * links. `done` is live-only — a stored action has finished by definition.
 */
export interface CoachAction {
  name: string
  input: Record<string, unknown>
  done?: boolean
  /** It changed the notebook, rather than just reading. */
  write?: boolean
  /**
   * For a `hand` look-up: what that hand actually was.
   *
   * Filled in by the server, both live and when a stored thread is read back,
   * because only the server has the hands — the popped-out coach is a window
   * with no history of its own. Absent means the hand could not be resolved, and
   * the link falls back to naming nothing rather than to naming the wrong hand.
   */
  card?: HandCard
}

export interface StreamChatOptions {
  scope: string
  message: string
  /** Hand currently on screen, when the coach is following the replayer. */
  viewing?: string | null
  /**
   * A thread's own opening question: the server runs it only if nothing has
   * been said in that thread yet, and answers `already-open` otherwise.
   */
  openingOnly?: boolean
  onText: (chunk: string) => void
  onAction: (action: CoachAction) => void
  onActionDone: (name: string, write: boolean) => void
  onProposal: (proposal: FocusProposal) => void
  /** The coach ran a solve; it is shown under the reply. */
  onSolveOffer?: (offer: SolveOffer) => void
  /** The coach's solve is running: how far along it is. */
  onSolveProgress?: (p: SolveProgressEvent) => void
  /** A multiple-choice question arrived, checked by the app. Only the Quiz tab listens. */
  onQuizQuestion?: (question: QuizQuestion) => void
  onDone: (info: { model: string; steps: number }) => void
  /** The opening question was declined: this thread already has a conversation. */
  onAlreadyOpen?: () => void
  onError: (message: string) => void
  signal?: AbortSignal
}

export async function streamChat(opts: StreamChatOptions): Promise<void> {
  const { scope, message, viewing, openingOnly, onText, onAction, onActionDone, onProposal, onQuizQuestion, onSolveOffer, onSolveProgress, onDone, onAlreadyOpen, onError, signal } =
    opts

  let settled = false
  const finishOk = (info: { model: string; steps: number }) => {
    if (settled) return
    settled = true
    onDone(info)
  }
  const finishErr = (msg: string) => {
    if (settled) return
    settled = true
    onError(msg)
  }

  const handleLine = (raw: string) => {
    const line = raw.trim()
    if (!line.startsWith('data:')) return
    const json = line.slice(5).trim()
    if (!json) return
    let e: any
    try {
      e = JSON.parse(json)
    } catch {
      return // a truncated frame must not kill an otherwise good stream
    }
    switch (e?.type) {
      case 'text':
        if (typeof e.text === 'string') onText(e.text)
        break
      case 'tool':
        onAction({
          name: String(e.name),
          input: e.input ?? {},
          done: false,
          write: false,
          ...(e.card ? { card: e.card as HandCard } : {}),
        })
        break
      case 'already-open':
        // Nothing was asked and nothing will be answered. The caller has to drop
        // the question it optimistically put on screen.
        //
        // This is an OUTCOME, and it settles the stream. It used not to: the
        // server ended the response straight after it, the loop below found no
        // 'done', and told him "The coach stopped part-way through." — while the
        // answer was being written, intact, by the window that asked first (the
        // column he had just popped the coach out of).
        if (!settled) {
          settled = true
          onAlreadyOpen?.()
        }
        break
      case 'tool-done':
        onActionDone(String(e.name), !!e.write)
        break
      case 'focus-proposal':
        if (e.proposal) onProposal(e.proposal as FocusProposal)
        break
      case 'solve-progress':
        if (typeof e.pct === 'number') onSolveProgress?.(e as SolveProgressEvent)
        break
      case 'solve-offer':
        if (e.offer?.spot) onSolveOffer?.(e.offer as SolveOffer)
        break
      case 'quiz-question':
        if (e.question) onQuizQuestion?.(e.question as QuizQuestion)
        break
      case 'done':
        finishOk({ model: String(e.model ?? ''), steps: Number(e.steps ?? 0) })
        break
      case 'error':
        finishErr(typeof e.message === 'string' && e.message ? e.message : 'The coach failed.')
        break
    }
  }

  try {
    const res = await fetch('/api/coach/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, message, viewing: viewing ?? null, openingOnly: !!openingOnly }),
      signal,
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; needsKey?: boolean } | null
      if (res.status === 409 && body?.needsKey) markNeedsKey()
      finishErr(errorSaid(body, res.status) || `The coach is unavailable (HTTP ${res.status}).`)
      return
    }
    if (!res.body) {
      finishErr('The coach returned an empty response.')
      return
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    read: for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      for (;;) {
        const nl = buf.indexOf('\n')
        if (nl === -1) break
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        handleLine(line)
        if (settled) break read
      }
    }
    if (settled) {
      await reader.cancel().catch(() => {})
      return
    }
    buf += decoder.decode()
    handleLine(buf)
    finishErr('The coach stopped part-way through.')
  } catch (err) {
    if (signal?.aborted) return
    finishErr(err instanceof Error ? err.message : String(err))
  }
}

/** One conversation in the sidebar. */
export interface ThreadSummary {
  scope: string
  // 'tournament' was missing here long after the server started sending it —
  // the type said the value could not occur while it was arriving on every
  // request, which is the kind of lie a typecheck cannot catch.
  kind: 'chat' | 'hand' | 'session' | 'tournament'
  /** The hand or session it is about, for the ones that are about something. */
  ref: string | null
  title: string
  messages: number
  lastAt: string | null
}

export async function fetchThreads(): Promise<ThreadSummary[]> {
  const res = await fetch('/api/coach/threads')
  if (res.status === 409) markNeedsKey()
  if (!res.ok) throw new Error(`Could not load your conversations (HTTP ${res.status}).`)
  return ((await res.json()) as { threads?: ThreadSummary[] }).threads ?? []
}

export async function renameThread(scope: string, title: string): Promise<void> {
  await fetch('/api/coach/thread/title', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, title }),
  })
}

export async function deleteThread(scope: string): Promise<void> {
  await fetch(`/api/coach/thread?scope=${encodeURIComponent(scope)}`, { method: 'DELETE' })
}

/**
 * A new general conversation.
 *
 * Timestamped rather than counted: two windows open at once must not both
 * decide they are `chat_4` and write into each other.
 */
export function newChatScope(): string {
  return `chat_${new Date().toISOString().replace(/[^\dTZ]/g, '').slice(0, 15)}`
}

/**
 * How a thread reads in the sidebar when it is about something in the app.
 *
 * A hand thread whose id names nothing — every current one, since `wx:` ids
 * carry no file and no number — falls back to how much was said in it. It used
 * to print `shortHand`'s refusal, so the list read as a column of "a hand", and
 * before that as a column of raw ids.
 */
export function threadSubtitle(t: ThreadSummary): string {
  const said = `${t.messages} message${t.messages === 1 ? '' : 's'}`
  if (t.kind === 'hand') {
    const named = shortHand(t.ref ?? undefined)
    return named === 'a hand' ? said : `${named} · ${said}`
  }
  if (t.kind === 'session') return `session ${String(t.ref ?? '').split('_')[0]}`
  return said
}

/** How long after a question its answer may still be on the way. */
export const REPLY_WAIT_MS = 3 * 60 * 1000

/**
 * Whether a thread just read back ends on a question still being answered.
 *
 * The server finishes an answer even when the page that asked has gone (the
 * column closed because he popped the coach out, a reload), so a recent question
 * with nothing under it means "wait", not "nobody is working on it". Only a
 * message from the stored thread carries `at`; one typed on this page does not,
 * and this page knows its own state.
 */
export function awaitingReply(turns: CoachTurn[], now: number): boolean {
  const last = turns.at(-1)
  if (last?.role !== 'user' || !last.at) return false
  return now - Date.parse(last.at) < REPLY_WAIT_MS
}

export async function fetchThread(scope: string): Promise<CoachTurn[]> {
  const res = await fetch(`/api/coach/thread?scope=${encodeURIComponent(scope)}`)
  if (!res.ok) throw new Error(`Could not load the conversation (HTTP ${res.status}).`)
  const body = (await res.json()) as { messages?: CoachTurn[] }
  return (body.messages ?? []).filter(m => m.role === 'user' || m.role === 'assistant')
}

/** Confirm a proposed set of rules. Baselines are recomputed server-side. */
export async function confirmFocus(proposal: FocusProposal): Promise<void> {
  const res = await fetch('/api/coach/focus', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: proposal.items, note: proposal.note ?? '' }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(errorSaid(body, res.status) || `Could not set the focus points (HTTP ${res.status}).`)
  }
}

/**
 * How the coach's actions read in the activity line.
 *
 * Plain English rather than tool names: he should be able to see that it looked
 * at a hand without knowing what the tools are called.
 */
export function describeAction(a: CoachAction): string {
  const i = a.input as Record<string, string>
  switch (a.name) {
    case 'brief':
      return 'reading your numbers'
    case 'session':
      return i.id ? `reading the session ${i.id.split('|')[0]}` : 'reading your last session'
    case 'sessions':
      return 'listing your sessions'
    case 'tournament':
      return 'reading this tournament'
    case 'hand':
      return `looking at ${shortHand(i.id)}`
    case 'find_hands':
      return 'searching your hands'
    case 'villain':
      return i.player ? `reading ${i.player}'s raises` : "reading an opponent's raises"
    case 'metric_over_time':
      return `charting ${i.metric} over time`
    case 'recall':
      return `searching its notes for "${i.query}"`
    case 'read_link':
      return i.url ? `reading ${(() => { try { return new URL(i.url).hostname } catch { return 'the link' } })()}` : 'reading the link'
    case 'front_page':
      return 'reading its front page'
    case 'focus_history':
      return 'reading your past focus points'
    case 'note':
      return 'writing a diary entry'
    case 'establish':
      return 'updating its front page'
    case 'unestablish':
      return 'removing a front-page note'
    case 'propose_focus':
      return 'proposing new focus points'
    case 'lessons':
      return 'checking which lessons it has written'
    case 'write_lesson':
      return i.title ? `writing the lesson "${i.title}"` : 'writing a lesson'
    case 'work_on':
      return 'adding to what you are working on'
    case 'stop_working_on':
      return 'clearing something off your list'
    case 'change_verdict':
      return i.verdict ? `changing the verdict to ${i.verdict}` : 'changing a verdict'
    case 'restore_verdict':
      return "putting the app's verdict back"
    case 'solve_spot':
      return 'running the solver'
    case 'read_solve':
      return 'reading your solve'
    case 'quiz_plan':
      return 'setting out the ideas for this quiz'
    case 'quiz_record':
      return 'marking your answer'
    default:
      return a.name
  }
}

/**
 * `20260808_OUTERSPACE(1167458317)_real_holdem_no-limit.txt#5` -> `OUTERSPACE #6`.
 *
 * Winamax names a history file `<date>_<tournament or table>(<id>)_real_holdem_
 * no-limit.txt`, and the boilerplate is most of it. Stripped down to the part a
 * human would say out loud, because the label goes on a button he clicks.
 */
export function shortHand(id: string | undefined): string {
  if (!id) return 'a hand'
  // A current id — `wx:<the room's own hand number>` — carries no file name and
  // no hand number, only digits that LOOK like one: the middle segment is the
  // room's counter, which agrees with this app's number often enough to be
  // trusted and is not the same thing. A label that is right most of the time is
  // the failure this app exists to not have, so anything with a real label to
  // show reaches for a HandCard (src/lib/handCard.ts) and this says nothing.
  // Both spellings again: a thread stores its ref file-safe, so the same id
  // arrives as `wx_4931…`. Only the real form was caught, and the sidebar
  // printed the raw digits under every hand conversation in the list.
  if (/^[a-z]+[:_]\d/i.test(id)) return 'a hand'
  const name = (id.split('/').pop() ?? '')
    // Both spellings: the real id ends `.txt#4`, and the file-safe form used to
    // name a thread ends `.txt_4`. The panel works in the file-safe form, so
    // handling only the first printed "BUSTER - SPACE KO 1136000628" — the
    // tournament's internal number, with no hand number at all.
    .replace(/\.txt[#_]\d+$/, '')
    .replace(/[#_]\d+$/, '')
    .replace(/^\d{6,8}_/, '') // the date, already obvious from context
    .replace(/_real_holdem.*$/i, '')
    .replace(/\(\d+\)/g, '') // Winamax's tournament number, real form
    .replace(/_\d{6,}_*$/, '') // …and file-safe form, where the brackets are gone
    .replace(/[_\s]+/g, ' ')
    .trim()
  // The app's hand number is index + 1 — the number on the Replayer and Review
  // screens. Never the id's trailing digits, which are one lower.
  const n = /\.txt[#_](\d+)$/.exec(id) ?? /#(\d+)$/.exec(id)
  return `${name || 'hand'}${n ? ` #${Number(n[1]) + 1}` : ''}`
}

/**
 * A tournament conversation's name: `OUTERSPACE`, or `MILKY WAY (2nd entry)`
 * for the second buy-in of a file he entered twice.
 *
 * The scope is `tournament_<entry id>` flattened, so a second entry arrives as
 * `…no-limit.txt_2` (src/lib/scope.ts). This used to go through shortHand, which
 * reads a trailing `_2` as a hand's index and prints the hand number one above
 * it — so the header over his second MILKY WAY run said "MILKY WAY #3", the name
 * of a hand that had nothing to do with it. Same ordinals as the entry label in
 * tournamentEntry.ts, so the header and the picker agree.
 */
export function entryHeading(ref: string | undefined): string {
  if (!ref) return 'A tournament'
  const m = /^(.*\.txt)[#_](\d+)$/.exec(ref)
  const name = shortHand(m ? m[1] : ref)
  const life = m ? Number(m[2]) : 1
  return life > 1 ? `${name} (${ordinal(life)} entry)` : name
}

const ORDINALS = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th']
const ordinal = (n: number) => ORDINALS[n] ?? `${n}th`

/**
 * The hands the coach actually opened this turn, in order, deduplicated.
 *
 * Keyed on the resolved hand's id where there is one: the coach passes the tool
 * whatever fragment it happened to be holding, so two look-ups spelled
 * differently can be the same hand, and a duplicate chip is a link he clicks
 * twice to find out.
 */
export interface HandRef {
  id: string
  card: HandCard | null
}

export function handsTouched(actions: CoachAction[]): HandRef[] {
  const out: HandRef[] = []
  for (const a of actions) {
    if (a.name !== 'hand') continue
    const id = a.card?.id ?? (a.input as { id?: string }).id
    if (!id || out.some(h => h.id === id)) continue
    out.push({ id, card: a.card ?? null })
  }
  return out
}

/** What the app said about his pick. Right or wrong is decided on the server, from the stored answer. */
export interface QuizMarking extends Omit<QuizAnswerMark, 'id'> {
  correctIndex: number
  explanation: string
  working: string | null
  /** He had already answered this one; this is the first marking, unchanged. */
  repeat?: boolean
}

/** Send his pick on a question. Throws with the server's reason. */
export async function answerQuiz(scope: string, id: string, choice: number): Promise<QuizMarking> {
  const res = await fetch('/api/coach/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'quiz-answer', scope, id, choice }),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(errorSaid(j, res.status) || `HTTP ${res.status}`)
  return j as QuizMarking
}
