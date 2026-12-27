// The lessons, in the order they are worth reading.
//
// Adding one is two lines here plus a component. Keep `id` stable once it ships:
// it is the address (#/lessons/<id>), so changing it breaks a bookmark.
import type { ComponentType } from 'react'
import type { Hand } from '../lib/types'
import { positionsForHand } from '../lib/replay'
import type { HeroFacts, Swing } from './heroFacts'
import CountingOuts from './CountingOuts'
import RaiseOrFold from './RaiseOrFold'
import HowMuchToRaise from './HowMuchToRaise'
import Bluffing from './Bluffing'
import CallingARaise from './CallingARaise'
import WhereYouSit from './WhereYouSit'

/**
 * Lessons get the whole history, not the scoped session.
 *
 * A lesson that quotes your own play has to quote all of it — otherwise the
 * numbers move when you change the tournament dropdown, and a lesson whose
 * argument depends on which tab you had open is not teaching anything.
 */
export interface LessonProps {
  hands: Hand[]
  heroNames: string[]
}

export interface Lesson {
  id: string
  title: string
  /** One line, shown in the list — say what you will be able to do afterwards. */
  blurb: string
  /** When it was written, so a stale one is visible as stale. */
  added: string
  /** The breadcrumb's second half — what the lesson is about, in two words. */
  topic: string
  /**
   * Which of his own hands to show as the worked example, if any.
   *
   * A coded lesson carries no hand ids of its own — it recomputes from the
   * whole history — so the example is picked from the same facts the lesson
   * quotes: the biggest swing that is an instance of the thing being taught.
   * Null when none qualifies; the page then shows no example rather than a
   * hand that is about something else.
   */
  example?: (facts: HeroFacts, handById: (id: string) => Hand | undefined) => string | null
  Body: ComponentType<LessonProps>
}

/** The biggest loss among his swings that entered the pot by `route` — the case the lesson is about. */
const worstSwing = (route: Swing['entry'], keep: (s: Swing) => boolean = () => true) => (facts: HeroFacts) =>
  facts.swings.filter(s => s.entry === route && s.netBB < 0 && keep(s)).sort((a, b) => a.netBB - b.netBB)[0]?.id ?? null

export const LESSONS: Lesson[] = [
  {
    id: 'raise-or-fold',
    title: 'Raise or fold',
    // Blurbs carry no figures. The lesson bodies compute theirs and move with
    // the play; a number frozen in a one-liner would be wrong within a week.
    blurb: 'Limping is the most expensive habit in your preflop game, and the rule that replaces it is one line.',
    added: '2026-08-05',
    topic: 'Preflop',
    example: worstSwing('limped'),
    Body: RaiseOrFold,
  },
  {
    id: 'how-much-to-raise',
    title: 'How much to raise',
    blurb: 'Once you have decided to raise, the size is a rule about the pot — not a judgement about your hand.',
    added: '2026-08-06',
    topic: 'Bet sizing',
    Body: HowMuchToRaise,
  },
  {
    id: 'bluffing',
    title: 'When a bluff works',
    blurb: 'Two questions decide whether a bluff can work at all, and neither one is about your cards.',
    added: '2026-08-07',
    topic: 'Bluffing',
    Body: Bluffing,
  },
  {
    id: 'calling-a-raise',
    title: 'Calling a raise',
    blurb: 'Why A6o costs money against someone who raised, and what to do with it instead.',
    added: '2026-08-05',
    topic: 'Preflop',
    example: worstSwing('called a raise'),
    Body: CallingARaise,
  },
  {
    id: 'where-you-sit',
    title: 'Where you sit',
    blurb: 'Your small blind loses far more than folding it would. The seat is part of the hand.',
    added: '2026-08-05',
    topic: 'Position',
    // The seat the lesson is about: the small blind, played rather than folded.
    example: (facts, handById) =>
      facts.swings
        .filter(s => {
          const h = handById(s.id)
          return s.netBB < 0 && s.entry !== 'folded' && !!h?.heroName && positionsForHand(h)[h.heroName] === 'SB'
        })
        .sort((a, b) => a.netBB - b.netBB)[0]?.id ?? null,
    Body: WhereYouSit,
  },
  {
    id: 'counting-outs',
    title: 'Counting outs',
    blurb: 'Turn "how often does my draw come in" into a number, at the table, in a second.',
    added: '2026-08-04',
    topic: 'Outs and odds',
    Body: CountingOuts,
  },
]

export const lessonById = (id: string | null): Lesson | null =>
  (id && LESSONS.find(l => l.id === id)) || null
