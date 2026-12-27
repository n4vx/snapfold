// The quiz page: topics on the left, one multiple-choice question on the right.
//
// Every lesson is a topic automatically; he can add his own on anything
// ("playing the bubble") whether or not a lesson exists. A topic's quiz is the
// coach's thread `quiz_<topic id>`, and `quiz_review` mixes whatever is due.
//
// The COACH writes each question (quiz_question in server/coach/tools.mjs),
// from his lessons and his own hands; the app checks it, draws its spot from
// the hand, and stores it on the thread. This page shows it, takes his pick
// (keys 1–4 or a click), and sends the pick to the server — which marks it
// from the stored answer and scores it through the same level rules as
// always (answerQuizQuestion → recordQuizCheck in server/coach/memory.mjs).
// Nothing here decides right or wrong, and nothing here computes a figure.
//
// A round is five questions, counted from the thread, so a reload lands on
// the same question with the same progress. While he reads an explanation the
// next question is already being written — a coach turn takes a while, and
// waiting for it after every answer made the quiz feel broken.
//
// A notebook that could not be loaded is never shown as an empty one: "could
// not load your progress" and "no progress yet" are different facts.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LESSONS } from '../lessons'
import { hrefFor, navClick, parseHash } from '../lib/nav'
import { fmtDate } from '../lib/format'
import {
  addQuizTopic,
  afterCoachTool,
  afterCoachTurn,
  removeQuizTopic,
  useCoachNotes,
  type QuizState,
  type QuizTopic,
} from '../lib/api'
import {
  answerQuiz,
  fetchThread,
  streamChat,
  type CoachTurn,
  type QuizAnswerMark,
  type QuizQuestion,
} from '../lib/coachChat'
import MiniTable from '../components/MiniTable'
import '../styles/quiz.css'

interface Props {
  /** A topic id, `review`, or null for the start page. */
  topicId: string | null
  onOpen: (id: string | null) => void
  hrefForTopic: (id: string) => string
  /** The game-following jump into the replayer — see openHandAnywhere in App. */
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
}

interface Row {
  id: string
  title: string
  /** The lesson behind it, for "Read lesson"; null for a topic he typed. */
  lessonId: string | null
  state: QuizTopic | null
}

/** What each level means, in his words. */
const LEVELS = [
  'New to you',
  'Heard of it',
  'Can follow it',
  'Can do it with help',
  'Can do it on your own',
  'Could teach it',
]

const ROUND = 5

/** Server dates are UTC days, so "due" is compared in UTC too. */
const todayUtc = () => new Date().toISOString().slice(0, 10)

const dueCount = (t: QuizTopic | null, today: string) =>
  (t?.ideas ?? []).filter(i => i.due && i.due <= today).length

/** The topic's overall level: the average of its ideas, rounded down. Null before its first quiz. */
const topicLevel = (t: QuizTopic | null): number | null =>
  t?.ideas?.length ? Math.floor(t.ideas.reduce((s, i) => s + i.level, 0) / t.ideas.length) : null

/** A lesson's page, in whichever game and scope he is on. A plain link: the app follows the address. */
const lessonHref = (lessonId: string) => hrefFor({ ...parseHash(), tab: 'lessons', item: lessonId, step: 0 })

/** Big blinds as the server sent them (already rounded there), without trailing zeros. */
const bbText = (n: number) => `${Number(n.toFixed(2))} bb`

function Bar({ level }: { level: number }) {
  return (
    <span className="qz-bar" aria-label={`Level ${level} of 5`}>
      {[1, 2, 3, 4, 5].map(n => (
        <span key={n} className={n <= level ? 'on' : ''} />
      ))}
    </span>
  )
}

export default function Quiz({ topicId, onOpen, hrefForTopic, onOpenHand, hrefForHand }: Props) {
  const { notes, loaded, error, reload } = useCoachNotes()
  /** What the server answered to an add or remove, until the next full read. */
  const [fresh, setFresh] = useState<QuizState | null>(null)
  useEffect(() => setFresh(null), [notes])
  const quiz: QuizState | null = fresh ?? notes?.quiz ?? null

  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const today = todayUtc()

  const rows = useMemo(() => {
    const topics = quiz?.topics ?? {}
    // The coach's lessons, then the app's — the same order as the Lessons tab.
    const written = (notes?.lessons ?? [])
      .filter(l => !LESSONS.some(c => c.id === l.id))
      .sort((a, b) => (b.at || b.added || '').localeCompare(a.at || a.added || ''))
    const lessonRows: Row[] = [...written, ...LESSONS].map(l => {
      const id = `lesson-${l.id}`
      return { id, title: l.title, lessonId: l.id, state: topics[id] ?? null }
    })
    const own: Row[] = Object.entries(topics)
      .filter(([id, t]) => !t.lesson && !id.startsWith('lesson-'))
      .sort(([, a], [, b]) => (a.started || '').localeCompare(b.started || ''))
      .map(([id, t]) => ({ id, title: t.title, lessonId: null, state: t }))
    return { lessonRows, own }
  }, [quiz, notes])

  const allRows = useMemo(() => [...rows.lessonRows, ...rows.own], [rows])
  const totalDue = allRows.reduce((s, r) => s + dueCount(r.state, today), 0)
  const isReview = topicId === 'review'
  const current = isReview ? null : allRows.find(r => r.id === topicId) ?? null
  const lessonOf = useCallback(
    (topic: string) => allRows.find(r => r.id === topic)?.lessonId ?? quiz?.topics[topic]?.lesson ?? null,
    [allRows, quiz]
  )

  async function add() {
    const title = draft.trim()
    if (!title || busy) return
    setBusy(true)
    setActionError(null)
    try {
      const out = await addQuizTopic(title)
      setFresh(out.quiz)
      setDraft('')
      if (out.id) onOpen(out.id)
    } catch (e: any) {
      setActionError(`Could not add it: ${String(e?.message ?? e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function remove(row: Row) {
    if (busy) return
    if (!window.confirm(`Remove "${row.title}" and its quiz? Your levels on it go too.`)) return
    setBusy(true)
    setActionError(null)
    try {
      const out = await removeQuizTopic(row.id)
      if (!out.removed) throw new Error('the server did not remove it')
      setFresh(out.quiz)
      onOpen(null)
    } catch (e: any) {
      setActionError(`Could not remove it: ${String(e?.message ?? e)}`)
    } finally {
      setBusy(false)
    }
  }

  const item = (r: Row, n: number) => {
    const level = topicLevel(r.state)
    const due = dueCount(r.state, today)
    return (
      <a
        key={r.id}
        className={`qz-topic${r.id === topicId ? ' on' : ''}`}
        href={hrefForTopic(r.id)}
        onClick={navClick(() => onOpen(r.id))}
      >
        <span className="qz-topic-no">{String(n).padStart(2, '0')}</span>
        <span className="qz-topic-text">
          <b>{r.title}</b>
          <small>
            {level == null ? (
              'Not quizzed yet'
            ) : (
              <>
                <Bar level={level} /> {LEVELS[level]}
              </>
            )}
            {due > 0 && <span className="qz-due">review due</span>}
          </small>
        </span>
      </a>
    )
  }

  const runner = (scope: string) => (
    <QuizRunner
      key={scope}
      scope={scope}
      review={scope === 'quiz_review'}
      lessonOf={lessonOf}
      onMarked={reload}
      onOpenHand={onOpenHand}
      hrefForHand={hrefForHand}
    />
  )

  return (
    // On a phone the two columns stack, which put the whole topic list above the
    // quiz. So once a topic is open the list steps aside (CSS, under 900px) and a
    // back link takes its place.
    <div className={`qz-layout${topicId ? ' has-topic' : ''}`}>
      <nav className="qz-topics">
        <div className="qz-kicker">Practice topics</div>
        <a
          className={`qz-review${isReview ? ' on' : ''}`}
          href={hrefForTopic('review')}
          onClick={navClick(() => onOpen('review'))}
        >
          Quiz me on what's due{quiz ? ` (${totalDue})` : ''}
        </a>
        {/* Never an absence rendered as a fact. */}
        {error && (
          <p className="small muted qz-note">
            Could not load your progress ({error}). Your levels are not lost — try again in a moment.{' '}
            <button className="qz-link" onClick={reload}>
              Try again
            </button>
          </p>
        )}
        {!loaded && <p className="small muted qz-note">Loading your progress…</p>}

        <div className="qz-group">From your lessons</div>
        {rows.lessonRows.map((r, i) => item(r, i + 1))}

        <div className="qz-group">Your own topics</div>
        {rows.own.map((r, i) => item(r, rows.lessonRows.length + i + 1))}
        {quiz && !rows.own.length && (
          <p className="small muted qz-note">Anything you want tested — with or without a lesson.</p>
        )}
        <form
          className="qz-new"
          onSubmit={e => {
            e.preventDefault()
            void add()
          }}
        >
          <input
            value={draft}
            onChange={e => setDraft(e.target.value)}
            placeholder="New topic, e.g. playing the bubble"
            maxLength={90}
            disabled={busy}
          />
          <button className="btn" type="submit" disabled={busy || !draft.trim()}>
            Add
          </button>
        </form>
        {actionError && <p className="small login-error qz-note">{actionError}</p>}
      </nav>

      <article className="qz-body">
        {topicId && (
          <button className="qz-link qz-back" onClick={() => onOpen(null)}>
            ← All topics
          </button>
        )}
        {isReview ? (
          <>
            <header className="qz-head">
              <h3>Review</h3>
              <span className="small muted">
                {quiz ? `${totalDue} idea${totalDue === 1 ? '' : 's'} due across your topics` : ''}
              </span>
            </header>
            {runner('quiz_review')}
          </>
        ) : current ? (
          <>
            <header className="qz-head">
              <h3>{current.title}</h3>
              <span className="small muted">
                {current.state?.last
                  ? `Last quizzed ${fmtDate(current.state.last)}`
                  : current.lessonId
                    ? 'From your lessons'
                    : 'Your topic'}
              </span>
              {!current.lessonId && (
                <button className="qz-link" onClick={() => void remove(current)} disabled={busy}>
                  Remove
                </button>
              )}
            </header>
            {runner(`quiz_${current.id}`)}
            <SkillMap topic={current.state} error={!quiz ? error : null} today={today} />
          </>
        ) : topicId && !quiz && error ? (
          <p className="muted">Could not load your progress ({error}), so this topic cannot be opened yet.</p>
        ) : topicId && quiz ? (
          <p className="muted">There is no topic called that any more. Pick one from the list.</p>
        ) : (
          <div className="qz-intro">
            <h1>Quiz</h1>
            <p className="qz-lead">
              Pick a topic and the coach tests you on it — five questions a round, four answers each, most of them a
              real spot from your own hands, stopped just before your decision.
            </p>
            <p>
              Press 1 to 4 to answer. The app marks it and the coach explains why, with a link back to the hand. Each
              idea in a topic has a level from 0 to 5, and it only goes up when you get it right twice in a row.
              Ideas you have learned come back for review on a schedule; "Quiz me on what's due" collects them.
            </p>
          </div>
        )}
      </article>
    </div>
  )
}

function SkillMap({ topic, error, today }: { topic: QuizTopic | null; error: string | null; today: string }) {
  if (error) {
    return <p className="small muted qz-map-note">Could not load your progress on this topic ({error}). It is not lost.</p>
  }
  if (!topic?.ideas?.length) return null
  // Folded to one line: the question is the point of the page.
  const level = Math.floor(topic.ideas.reduce((s, i) => s + i.level, 0) / topic.ideas.length)
  const due = topic.ideas.filter(i => i.due && i.due <= today).length
  return (
    <details className="qz-map">
      <summary className="qz-map-sum">
        <span>Your progress</span>
        <Bar level={level} />
        <span className="small">{LEVELS[level]}</span>
        <span className="small muted">
          · {topic.ideas.length} ideas{due ? ` · ${due} due for review` : ''}
        </span>
      </summary>
      {topic.ideas.map(i => (
        <div key={i.id} className="qz-idea">
          <span className="qz-idea-name">{i.name}</span>
          <Bar level={i.level} />
          <span className="qz-idea-level small">{LEVELS[i.level] ?? ''}</span>
          <span className="qz-idea-due small muted">
            {!i.due ? 'not tested yet' : i.due <= today ? 'review due' : `next review ${fmtDate(i.due)}`}
          </span>
        </div>
      ))}
      {topic.misconceptions.length > 0 && (
        <div className="qz-mis">
          <span className="small muted">Mix-ups the coach is watching for:</span>
          <ul>
            {topic.misconceptions.map(m => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      )}
    </details>
  )
}

// ——————————————————————————————————————————————————————————— one quiz thread

type Gen =
  | { state: 'idle' }
  | { state: 'writing'; activity: string | null }
  | { state: 'failed'; error: string }
  /** The turn ended with words and no question — "nothing is due", or a refusal it could not fix. */
  | { state: 'said'; text: string }

const ACTIVITY: Record<string, string> = {
  quiz_plan: 'Setting out the ideas this topic is made of…',
  find_hands: 'Looking through your hands for a spot…',
  hand: 'Reading the hand…',
  lessons: 'Reading your lessons…',
  quiz_question: 'Checking the question…',
}

function QuizRunner({
  scope,
  review,
  lessonOf,
  onMarked,
  onOpenHand,
  hrefForHand,
}: {
  scope: string
  review: boolean
  lessonOf: (topic: string) => string | null
  onMarked: () => void
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
}) {
  const [turns, setTurns] = useState<CoachTurn[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** Questions that arrived on the stream before the thread was read back. */
  const [live, setLive] = useState<QuizQuestion[]>([])
  /** Marks from this visit, before the thread is read back. */
  const [localMarks, setLocalMarks] = useState<Record<string, QuizAnswerMark>>({})
  const [gen, setGen] = useState<Gen>({ state: 'idle' })
  /** The question he has just answered stays on screen until he presses Next. */
  const [pinned, setPinned] = useState<string | null>(null)
  const [summary, setSummary] = useState(false)
  const [answering, setAnswering] = useState<number | null>(null)
  const [answerError, setAnswerError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  const load = useCallback(() => {
    fetchThread(scope)
      .then(t => {
        setTurns(t)
        setLoadError(null)
      })
      .catch(e => setLoadError(String(e?.message ?? e)))
  }, [scope])
  useEffect(() => {
    load()
    return () => abort.current?.abort()
  }, [load])

  const questions = useMemo(() => {
    const out: QuizQuestion[] = []
    const seen = new Set<string>()
    const take = (q: QuizQuestion) => {
      if (seen.has(q.id)) return
      seen.add(q.id)
      out.push(q)
    }
    for (const t of turns ?? []) if (t.quiz) take(t.quiz)
    for (const q of live) take(q)
    return out
  }, [turns, live])
  /**
   * Questions that are on the saved thread. Only these can be answered: the
   * server marks a pick against the thread, and a question that has arrived
   * on the stream may not be saved yet — hosted, it is saved after the turn.
   */
  const saved = useMemo(() => new Set((turns ?? []).flatMap(t => (t.quiz ? [t.quiz.id] : []))), [turns])
  const unsaved = live.some(q => !saved.has(q.id))
  const [lost, setLost] = useState(false)
  const tries = useRef(0)
  useEffect(() => {
    if (!unsaved) {
      tries.current = 0
      setLost(false)
      return
    }
    if (gen.state === 'writing') return
    // The turn is over and the thread still lacks it: read again, a few times.
    if (tries.current >= 5) {
      setLost(true)
      return
    }
    const t = setTimeout(() => {
      tries.current++
      load()
    }, 1500)
    return () => clearTimeout(t)
  }, [unsaved, gen.state, turns, load])

  const marks = useMemo(() => {
    const out: Record<string, QuizAnswerMark> = {}
    for (const t of turns ?? []) if (t.quizAnswer && !out[t.quizAnswer.id]) out[t.quizAnswer.id] = t.quizAnswer
    return { ...out, ...localMarks }
  }, [turns, localMarks])

  const generate = useCallback(
    (message: string) => {
      abort.current?.abort()
      const ctl = new AbortController()
      abort.current = ctl
      let text = ''
      let asked = false
      setGen({ state: 'writing', activity: null })
      void streamChat({
        scope,
        message,
        signal: ctl.signal,
        onText: chunk => {
          text += chunk
        },
        onAction: a => {
          if (!ctl.signal.aborted) setGen({ state: 'writing', activity: ACTIVITY[a.name] ?? 'Thinking…' })
        },
        onActionDone: name => afterCoachTool(name),
        onProposal: () => {},
        onQuizQuestion: q => {
          asked = true
          setLive(l => [...l, q])
        },
        onDone: () => {
          afterCoachTurn()
          if (ctl.signal.aborted) return
          setGen(asked ? { state: 'idle' } : { state: 'said', text: text.trim() || 'The coach answered without a question.' })
          load()
        },
        onAlreadyOpen: () => {
          if (!ctl.signal.aborted) setGen({ state: 'idle' })
          load()
        },
        onError: msg => {
          afterCoachTurn()
          if (ctl.signal.aborted) return
          // A question that arrived before the failure still stands.
          setGen(asked ? { state: 'idle' } : { state: 'failed', error: msg })
          load()
        },
      })
    },
    [scope, load]
  )

  // What is on screen.
  const latest = questions.at(-1) ?? null
  const shown = pinned ? questions.find(q => q.id === pinned) ?? latest : latest
  const mark = shown ? marks[shown.id] ?? null : null
  const answerable = !!shown && saved.has(shown.id)
  const index = shown ? questions.indexOf(shown) : -1
  const inRound = index >= 0 ? index % ROUND : 0
  const roundStart = index - inRound
  const lastOfRound = inRound === ROUND - 1

  const next = useCallback(() => {
    if (!shown) return
    setAnswerError(null)
    if (lastOfRound && !summary) {
      setSummary(true)
      return
    }
    const newer = questions.slice(index + 1).find(q => !marks[q.id])
    setSummary(false)
    setPinned(null)
    if (newer) return
    if (gen.state !== 'writing') generate(lastOfRound ? 'A new round: next question.' : 'Next question.')
  }, [shown, lastOfRound, summary, questions, index, marks, gen.state, generate])

  const answer = useCallback(
    async (choice: number) => {
      if (!shown || mark || answering != null || !saved.has(shown.id)) return
      setAnswering(choice)
      setAnswerError(null)
      try {
        const out = await answerQuiz(scope, shown.id, choice)
        setLocalMarks(m => ({
          ...m,
          [shown.id]: { id: shown.id, choice: out.choice, correct: out.correct, moved: out.moved, level: out.level },
        }))
        setPinned(shown.id)
        onMarked()
        // The next question is written while he reads this one's explanation.
        if (!lastOfRound && gen.state !== 'writing') generate('Next question.')
      } catch (e: any) {
        setAnswerError(`Your answer was not saved: ${String(e?.message ?? e)}. Try again.`)
      } finally {
        setAnswering(null)
      }
    },
    [shown, mark, answering, saved, scope, onMarked, lastOfRound, gen.state, generate]
  )

  // Keys: 1–4 answer, Enter moves on. Not while he is typing a topic name.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (shown && !mark && !summary && /^[1-4]$/.test(e.key)) {
        e.preventDefault()
        void answer(Number(e.key) - 1)
      } else if (shown && mark && e.key === 'Enter') {
        e.preventDefault()
        next()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, mark, summary, answer, next])

  if (loadError && !turns) {
    return (
      <p className="muted qz-state">
        Could not load this quiz ({loadError}). Nothing is lost.{' '}
        <button className="qz-link" onClick={load}>
          Try again
        </button>
      </p>
    )
  }
  if (!turns) return <p className="muted qz-state">Loading the quiz…</p>

  const writing = gen.state === 'writing'
  const again = () => generate(questions.length ? 'Next question.' : 'Start the quiz.')
  const waiting = (
    <div className="qz-wait">
      <span className="qz-spinner" aria-hidden />
      <span>{(gen.state === 'writing' && gen.activity) || 'The coach is writing a question…'}</span>
    </div>
  )
  const trouble =
    gen.state === 'failed' ? (
      <div className="qz-said">
        <p>The coach could not write a question ({gen.error}).</p>
        <button className="btn" onClick={again}>
          Try again
        </button>
      </div>
    ) : gen.state === 'said' ? (
      <div className="qz-said">
        <p className="qz-said-text">{gen.text}</p>
        <button className="btn" onClick={again}>
          Ask for a question
        </button>
      </div>
    ) : null

  // Nothing asked yet on this thread.
  if (!shown) {
    if (writing) return waiting
    return (
      trouble ?? (
        <div className="qz-start">
          <p>
            {review
              ? 'A mixed round on whatever is due, from every topic you have started.'
              : 'Five questions, four answers each. The first round also finds out what you already know.'}
          </p>
          <button className="btn qz-primary" onClick={() => generate('Start the quiz.')}>
            Start the quiz
          </button>
        </div>
      )
    )
  }

  // He pressed Next and the next question is not here yet.
  if (!pinned && mark && !summary) {
    if (writing) return waiting
    if (trouble) return trouble
  }

  if (summary) {
    const round = questions.slice(roundStart, roundStart + ROUND)
    const right = round.filter(q => marks[q.id]?.correct).length
    return (
      <div className="qz-end">
        <div className="qz-eyebrow">Round done</div>
        <h1>
          {right} of {round.length} right
        </h1>
        <ul className="qz-end-list">
          {round.map((q, i) => {
            const m = marks[q.id]
            const lesson = lessonOf(q.topic)
            return (
              <li key={q.id} className={m?.correct ? 'yes' : 'no'}>
                <span className="qz-end-mark">{m?.correct ? '✓' : '✗'}</span>
                <span className="qz-end-q">
                  {i + 1}. {q.question}
                  {review && <small> · {q.topicTitle}</small>}
                </span>
                {!m?.correct && (
                  <span className="qz-end-links">
                    {q.hand && (
                      <a href={hrefForHand(q.hand, q.step ?? 0)} onClick={navClick(() => onOpenHand(q.hand!, q.step ?? 0))}>
                        Replay{q.card?.n ? ` hand #${q.card.n}` : ' the hand'}
                      </a>
                    )}
                    {lesson && <a href={lessonHref(lesson)}>Read lesson</a>}
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        <button className="btn qz-primary" onClick={next}>
          Another round →
        </button>
      </div>
    )
  }

  if (!answerable && !mark && lost) {
    return (
      <div className="qz-said">
        <p>This question did not save, so it cannot be answered. Nothing was recorded.</p>
        <button className="btn" onClick={again}>
          Ask for another
        </button>
      </div>
    )
  }

  return (
    <QuestionCard
      q={shown}
      saving={!answerable && !mark}
      n={inRound + 1}
      progress={Array.from({ length: ROUND }, (_, i) => {
        const q = questions[roundStart + i]
        return i === inRound ? 'now' : q && marks[q.id] ? 'past' : ''
      })}
      review={review}
      mark={mark}
      answering={answering}
      answerError={answerError}
      lesson={lessonOf(shown.topic)}
      lastOfRound={lastOfRound}
      onAnswer={c => void answer(c)}
      onNext={next}
      onOpenHand={onOpenHand}
      hrefForHand={hrefForHand}
    />
  )
}

function QuestionCard({
  q,
  saving,
  n,
  progress,
  review,
  mark,
  answering,
  answerError,
  lesson,
  lastOfRound,
  onAnswer,
  onNext,
  onOpenHand,
  hrefForHand,
}: {
  q: QuizQuestion
  /** Shown but not saved yet: it cannot be answered until it is. */
  saving: boolean
  n: number
  progress: string[]
  review: boolean
  mark: QuizAnswerMark | null
  answering: number | null
  answerError: string | null
  lesson: string | null
  lastOfRound: boolean
  onAnswer: (choice: number) => void
  onNext: () => void
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
}) {
  const spot = q.spot
  const where = spot
    ? [
        spot.street[0].toUpperCase() + spot.street.slice(1),
        spot.position,
        spot.toCallBB ? `${bbText(spot.toCallBB)} to call` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''
  const replay =
    q.hand != null ? (
      <a className="qz-go" href={hrefForHand(q.hand, q.step ?? 0)} onClick={navClick(() => onOpenHand(q.hand!, q.step ?? 0))}>
        Replay{q.card?.n ? ` hand #${q.card.n}` : ' the hand'} <span aria-hidden>›</span>
      </a>
    ) : null
  const lessonLink = lesson ? (
    <a className="qz-go" href={lessonHref(lesson)}>
      Read lesson <span aria-hidden>›</span>
    </a>
  ) : null

  return (
    <div className="qz-card">
      <div className="qz-top">
        <span className="qz-eyebrow">
          <span className="qz-qmark" aria-hidden>
            ?
          </span>
          Question {n} of {ROUND}
          {review && <span className="qz-eyebrow-topic"> · {q.topicTitle}</span>}
        </span>
        <span className="qz-progress" aria-hidden>
          {progress.map((p, i) => (
            <i key={i} className={p} />
          ))}
        </span>
      </div>

      <h1 className="qz-question">{q.question}</h1>
      {(q.context || q.facts) && (
        <p className="qz-context">
          {q.context}
          {q.context && q.facts ? ' ' : ''}
          {/* The scene's figures, written by the app — never by the coach. */}
          {q.facts && <span className="qz-facing">{q.facts}</span>}
        </p>
      )}

      <div className={`qz-practise${spot ? '' : ' no-spot'}`}>
        {spot && (
          <div className="qz-spot">
            <MiniTable
              board={spot.board}
              hole={spot.hole}
              pot={spot.potBB != null ? bbText(spot.potBB) : null}
              emptyText={spot.street === 'preflop' ? 'Preflop' : ''}
            />
            <div className="qz-spot-foot">
              <b>{q.card?.n ? `Hand #${q.card.n}` : q.hand ? 'Your hand' : 'Example spot'}</b>
              <span>{where}</span>
            </div>
          </div>
        )}
        <div className="qz-answers" role="group" aria-label="Answers">
          {q.answers.map((a, i) => {
            const cls = mark
              ? i === q.correct
                ? 'yes'
                : i === mark.choice
                  ? 'no'
                  : 'dim'
              : answering === i
                ? 'yes'
                : ''
            return (
              <button key={i} className={cls} disabled={!!mark || saving || answering != null} onClick={() => onAnswer(i)}>
                <span className="qz-key">{i + 1}</span>
                <span className="qz-answer-text">{a}</span>
                {mark && i === q.correct && <span className="qz-tick">✓</span>}
                {mark && i === mark.choice && i !== q.correct && <span className="qz-tick">✗</span>}
              </button>
            )
          })}
        </div>
      </div>

      {mark ? (
        <div className={`qz-feedback ${mark.correct ? 'yes' : 'no'}`}>
          <h4>{mark.correct ? 'Correct' : `Not quite — the answer is ${q.correct + 1}`}</h4>
          <p>{q.explanation}</p>
          {q.working && <p className="qz-working">{q.working}</p>}
          {mark.level != null && (
            <p className="small muted">
              {mark.moved > 0
                ? `Level up on “${q.ideaName}” — ${LEVELS[mark.level]?.toLowerCase()}.`
                : mark.moved < 0
                  ? `Level down on “${q.ideaName}” — ${LEVELS[mark.level]?.toLowerCase()}.`
                  : `“${q.ideaName}”: ${LEVELS[mark.level]?.toLowerCase()}.`}
            </p>
          )}
          <div className="qz-feedback-row">
            <span className="qz-links">
              {replay}
              {!mark.correct && lessonLink}
            </span>
            <button className="btn qz-primary" onClick={onNext}>
              {lastOfRound ? 'See how you did' : 'Next question'} <span aria-hidden>→</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="qz-bottom">
          <span className="small muted">
            <span className="qz-kbd" aria-hidden>
              ⌨
            </span>{' '}
            {saving ? 'Saving the question…' : 'Press 1–4 to answer'}
          </span>
          {answerError && <span className="small login-error">{answerError}</span>}
          {lessonLink}
        </div>
      )}
    </div>
  )
}
