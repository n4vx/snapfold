// The lessons page: a list on the left, the lesson on the right.
//
// Deliberately not a blog. Each lesson computes its own figures from the same
// engine that grades the hands, so what you read here and what the Odds panel
// tells you mid-hand cannot drift apart.
//
// Two kinds of lesson sit in that list, and the difference is worth knowing:
//
//   CODED    src/lessons/*.tsx. A component that recomputes every figure it
//            quotes, every time the page opens. The app's own teaching.
//   WRITTEN  .coach/lessons/*.md, written by the coach. It could explain
//            something perfectly in a conversation and the explanation scrolled
//            away; now it can leave the page behind.
//
// A written lesson is prose, so its figures cannot recompute themselves — and a
// number frozen into a sentence is exactly the failure src/lib/measurements.ts
// exists to prevent. So they are not in the sentence: the coach records each one
// with its window and its date and places it with {{m1}}, and this page fills in
// what it was *and* what it is now, over the same number of hands. A lesson
// written in August still tells the truth in October, and says when it was
// written down.
import { useMemo } from 'react'
import { LESSONS, lessonById } from '../lessons'
import { heroFacts } from '../lessons/heroFacts'
import type { HistoryData } from '../lib/types'
import { hrefFor, navClick, parseHash } from '../lib/nav'
import WorkedExample from '../components/lessons/WorkedExample'
import { fmtDate } from '../lib/format'
import { Markdown } from '../lib/mdLite'
import { focusMetrics } from '../lib/sessionStats'
import { isRecordedMeasurement, renderMeasurementInline } from '../lib/measurements'
import { useCoachNotes, type CoachLesson } from '../lib/api'
import { handCardById } from '../lib/handCard'
import HandLink from '../components/HandLink'
import '../styles/lessons.css'
import '../styles/coachchat.css'

interface Props {
  /** The whole history, not the scoped session — see LessonProps. */
  data: HistoryData
  /**
   * Genuinely all of it, across games — for the hands a written lesson links.
   *
   * `data` follows the game switch, which is right for the figures; a lesson's
   * worked examples do not, because the lesson about initiative keeps its
   * tournament hands while he is reading it from the expresso tab. The jump
   * handlers below are the "anywhere" pair from App for the same reason.
   */
  allData: HistoryData
  lessonId: string | null
  onOpen: (id: string) => void
  hrefForLesson: (id: string) => string
  /** The game-following jump into the replayer — see openHandAnywhere in App. */
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
  /**
   * "Discuss with coach" on the worked example. Optional: App passes its
   * openCoachOnHand when wired; until then the button is simply not drawn.
   */
  onCoachHand?: (id: string) => void
}

/** What a row in the index needs, whichever kind of lesson it is. */
interface Entry {
  id: string
  title: string
  blurb: string
  date: string
  /** Null for a coded lesson; the markdown for one the coach wrote. */
  written: CoachLesson | null
  topic: string
}

/**
 * A written lesson, with its figures filled in.
 *
 * `{{m1}}` becomes "18.1% (was 22.4% on 2 Sep 2026)" — both halves, always.
 * Today's value is measured over the SAME number of hands the figure was taken
 * over, because a percentage over 300 hands and one over 3000 are not the same
 * measurement and putting them side by side as if they were is its own lie.
 *
 * A placeholder with no measurement behind it is left as written rather than
 * blanked. The coach's tool refuses those, so one here means something odd
 * happened, and showing the braces says so instead of hiding it.
 */
function WrittenLesson({
  lesson,
  data,
  allData,
  onOpenHand,
  hrefForHand,
}: {
  lesson: CoachLesson
  data: HistoryData
  allData: HistoryData
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
}) {
  const body = useMemo(() => {
    const kept = lesson.measurements.filter(isRecordedMeasurement)
    return lesson.body.replace(/\{\{m(\d+)\}\}/g, (whole, n) => {
      const m = kept[Number(n) - 1]
      if (!m) return whole
      const window = data.hands.slice(-Math.max(1, m.hands))
      const now = window.length ? (focusMetrics(window, data.heroNames)[m.metric] ?? null) : null
      return renderMeasurementInline(m, now)
    })
  }, [lesson, data])

  return (
    <>
      <Markdown text={body} className="ls-written" />
      {/* The worked examples: his own hands, under the concept they turned on.
          The link is the point — a lesson that names a hand he cannot open is
          an argument he has to take on faith. */}
      {lesson.hands.length > 0 && (
        <div className="ls-hands">
          <span className="small muted">From your own play:</span>
          {lesson.hands.map(id => (
            <HandLink
              key={id}
              id={id}
              card={handCardById(allData.hands, allData.heroNames, id)}
              withTournament
              onOpen={hid => onOpenHand(hid, 0)}
              href={hrefForHand}
            />
          ))}
        </div>
      )}
    </>
  )
}

export default function Lessons({
  data,
  allData,
  lessonId,
  onOpen,
  hrefForLesson,
  onOpenHand,
  hrefForHand,
  onCoachHand,
}: Props) {
  const { notes, loaded, error } = useCoachNotes()

  /**
   * The coach's lessons first, newest on top, then the coded ones.
   *
   * A lesson the coach has just written is the one he is about to read, and
   * at the bottom of the list it was below six pages he has already read —
   * he had to go looking for what the coach had just told him was there. The
   * coded six keep their own order underneath, as one block, so the
   * foundations still read in sequence; only the coach's are ordered by date.
   * Ordered by when a lesson was first written, not last revised: revising an
   * old lesson should not shuffle the list.
   */
  const entries: Entry[] = useMemo(() => {
    const coded: Entry[] = LESSONS.map(l => ({
      id: l.id,
      title: l.title,
      blurb: l.blurb,
      date: l.added,
      written: null,
      topic: l.topic,
    }))
    const written: Entry[] = (notes?.lessons ?? [])
      // A coach lesson may not shadow a coded one: the coded one recomputes and
      // is the better page. Its id would also be the same address.
      .filter(l => !LESSONS.some(c => c.id === l.id))
      .sort((a, b) => (b.at || b.added || '').localeCompare(a.at || a.added || ''))
      .map(l => ({ id: l.id, title: l.title, blurb: l.blurb, date: l.updated || l.added, written: l, topic: 'From your coach' }))
    return [...written, ...coded]
  }, [notes])

  // No id in the URL means the top of the list — the coach's newest, when it
  // has written one — so the page is never empty.
  const index = Math.max(0, entries.findIndex(e => e.id === lessonId))
  const current = entries[index] ?? null
  const next = entries[index + 1] ?? null
  const coded = current ? lessonById(current.id) : null

  /**
   * The worked example: a written lesson's first linked hand; for a coded one,
   * the hand its `example` picks from the same facts the lesson quotes. Looked
   * up across every game (allData), like the lesson's own hand links.
   */
  const example = useMemo(() => {
    if (!current) return null
    const byId = (id: string) => allData.hands.find(h => h.id === id)
    if (current.written) {
      const hand = current.written.hands.map(byId).find(Boolean)
      return hand ? { hand, why: 'The first hand this lesson was written from.' } : null
    }
    if (!coded?.example) return null
    const id = coded.example(heroFacts(data.hands, data.heroNames), byId)
    const hand = id ? byId(id) : undefined
    return hand ? { hand, why: 'Your biggest loss in the spot this lesson is about.' } : null
  }, [current, coded, data, allData])

  if (!current) {
    return (
      <div className="panel framed ls-empty">
        <h3>Lessons</h3>
        <p className="muted">Nothing written yet.</p>
      </div>
    )
  }

  // Every lesson is a quiz topic, `lesson-<id>` — the same id the Quiz tab
  // gives it. A plain address, so App's Back/Forward handling takes it there.
  const here = parseHash()
  const quizHref = hrefFor({ ...here, tab: 'quiz', item: `lesson-${current.id}`, step: 0 })
  const no = (i: number) => String(i + 1).padStart(2, '0')

  return (
    <div className="ls-layout ls-page">
      <nav className="ls-index" aria-label="Your notebook">
        <h3 className="ls-kicker">Your notebook</h3>
        {entries.map((l, i) => (
          <a
            key={l.id}
            className={`ls-item${l.id === current.id ? ' on' : ''}`}
            href={hrefForLesson(l.id)}
            onClick={navClick(() => onOpen(l.id))}
            aria-current={l.id === current.id ? 'page' : undefined}
          >
            <span className="ls-item-no">{no(i)}</span>
            <span className="ls-item-text">
              <span className="ls-item-title">
                {l.title}
                {l.written && <span className="ls-badge">coach</span>}
              </span>
              <span className="ls-item-blurb">{l.blurb}</span>
            </span>
          </a>
        ))}
        {/* Never an absence rendered as a fact. If the notebook could not be
            read, the coach's lessons are not missing — they are unreachable,
            and saying "nothing here" would be the third time this app made
            that mistake. */}
        {error && (
          <p className="small muted ls-note">
            Your coach's own lessons could not be loaded ({error}). The ones above are the
            app's; nothing has been lost.
          </p>
        )}
      </nav>

      <article className="ls-body">
        <header className="ls-head">
          <div className="ls-crumb">
            <span aria-hidden="true">▤</span> Lesson {no(index)} <span className="sep">/</span> {current.topic}
          </div>
          <h1>{current.title}</h1>
          <span className="ls-date">
            {current.written ? 'Written by your coach · ' : ''}
            {fmtDate(current.date)}
            {current.written && current.written.updated !== current.written.added
              ? ` · first written ${fmtDate(current.written.added)}`
              : ''}
          </span>
        </header>
        {coded ? (
          <coded.Body hands={data.hands} heroNames={data.heroNames} />
        ) : current.written ? (
          <WrittenLesson
            lesson={current.written}
            data={data}
            allData={allData}
            onOpenHand={onOpenHand}
            hrefForHand={hrefForHand}
          />
        ) : (
          <p className="muted">{loaded ? 'This lesson could not be read.' : 'Loading…'}</p>
        )}

        <footer className="ls-foot">
          <a className="ls-test" href={quizHref} title="Quiz yourself on this lesson's topic">
            Test yourself <span aria-hidden="true">→</span>
          </a>
          {next && (
            <a className="ls-next" href={hrefForLesson(next.id)} onClick={navClick(() => onOpen(next.id))}>
              Next lesson <span aria-hidden="true">›</span>
            </a>
          )}
        </footer>
      </article>

      {example && (
        <WorkedExample
          key={example.hand.id}
          hand={example.hand}
          why={example.why}
          onOpenHand={onOpenHand}
          hrefForHand={hrefForHand}
          onCoachHand={onCoachHand}
        />
      )}
    </div>
  )
}
