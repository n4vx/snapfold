// A quiz question's spot, and the one answer the app can check for itself.
//
// The coach writes multiple-choice questions (quiz_question in
// server/coach/tools.mjs). When it names a hand and a decision, everything the
// question SHOWS — the board, his cards, the pot, the price — is read from that
// hand here, never from the model. A model that writes "the pot is 17.75 bb"
// is quoting a figure it made up, and the one place that is unacceptable is a
// question that marks him right or wrong.
//
// It can also be wrong about the answer. Most answers are judgement and stay
// the coach's call, but one kind is arithmetic: "what equity do you need to
// call?" has exactly one right answer, call / (pot + call). So a question that
// asks for the price is checked against that, and refused when the answer it
// marked correct is not the one the app works out. Kept to that one case on
// purpose: a rule that tries to recognise every computable question will
// misfire on the ones it does not understand.
import { potOdds } from './odds'
import type { HandReport } from './report'
import type { Hand } from './types'

export interface QuizSpot {
  board: string[]
  hole: [string, string] | null
  /** The pot in big blinds before he acts, bets in front of him included. Null when not from a hand. */
  potBB: number | null
  /** What he had to call, in big blinds; 0 when nothing. Null when not from a hand. */
  toCallBB: number | null
  street: string
  position: string | null
  /** What happened before he acted, as the report words it. */
  facing: string | null
  /** call / (pot + call), as a percentage. Null when there was nothing to call. */
  breakEvenPct: number | null
}

const STREET_OF_BOARD: Record<number, string> = { 0: 'preflop', 3: 'flop', 4: 'turn', 5: 'river' }

const round2 = (n: number) => Math.round(n * 100) / 100

/** The spot at one of his decisions, or null when the hand has no decision at that step. */
export function quizSpotAt(hand: Hand, report: HandReport, step: number): QuizSpot | null {
  const d = report.decisions.find(x => x.step === step)
  if (!d) return null
  const bb = hand.bb || 0
  const cards = hand.heroCards
  return {
    board: hand.board.slice(0, d.boardLen),
    hole: cards && cards.length === 2 ? [cards[0], cards[1]] : null,
    potBB: bb ? round2(d.pot / bb) : null,
    toCallBB: bb ? round2(d.toCall / bb) : null,
    street: d.street,
    position: report.heroPosition ?? null,
    facing: d.facing ?? null,
    breakEvenPct: d.toCall > 0 ? potOdds(d.toCall, d.pot).pct : null,
  }
}

/** The spot the coach described, when it named no hand: cards only, no pot. */
export function quizSpotFromCards(board: string[], hole: [string, string] | null): QuizSpot {
  return {
    board,
    hole,
    potBB: null,
    toCallBB: null,
    street: STREET_OF_BOARD[board.length] ?? 'preflop',
    position: null,
    facing: null,
    breakEvenPct: null,
  }
}

/** Break-even equity for a made-up price, in big blinds. */
export function breakEvenPct(call: number, pot: number): number | null {
  if (!(call > 0) || !(pot >= 0)) return null
  return potOdds(call, pot).pct
}

/** A percentage, written either way. */
const PCT = /-?\d+(?:[.,]\d+)?\s*(?:%|per\s?cent\b)/gi

/** "28.3%", "28 percent", "about 28.3%" → 28.3. Null for anything that is not one percentage. */
export function percentOf(text: string): number | null {
  const all = String(text).match(PCT)
  if (!all || all.length !== 1) return null
  return Number(all[0].replace(/%|per\s?cent/i, '').replace(',', '.').trim())
}

/** Any percentage at all, numeric or the word: "28%", "28 percent", "thirty percent". */
export const hasPercent = (text: string): boolean => /%|\bper\s?cent\b/i.test(String(text))

/**
 * Is this the one computable kind: what a call NEEDS — the break-even — with
 * the answers in percentages? The wording has to say need, break-even or "to
 * call": "how much equity do you have against his range?" is a simulation's
 * answer, not a price, and the app cannot check it from the pot.
 */
export function asksForPrice(question: string, answers: string[]): boolean {
  const pcts = answers.filter(a => percentOf(a) != null).length
  return pcts >= 3 && /\bneeds?\b|\bneeded\b|break[\s-]?even|\bto call\b/i.test(question)
}

const NUMBER_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)'
const UNIT = '(?:%|per\\s?cent\\b|bb\\b|big\\s+blinds?\\b|blinds\\b|€|euros?\\b|eur\\b|chips?\\b|outs?\\b)'

/**
 * Figures the coach may not write into a question's prose: amounts and odds it
 * would have had to work out, in any spelling. Each catches a way a figure got
 * past the first version of this check.
 */
const FIGURES: RegExp[] = [
  new RegExp(`\\d[\\d.,]*\\s*${UNIT}`, 'i'), //            7 bb, 28%, 33 percent, 10 big blinds, 500 chips, 9 outs
  new RegExp(`\\b${NUMBER_WORD}(?:[\\s-]+${NUMBER_WORD})*\\s+${UNIT}`, 'i'), // ten big blinds, thirty percent
  /€\s*\d/, //                                                €5
  /\bper\s?cent\b/i, //                                         percent, however the number was spelled
  /\b\d+(?:\.\d+)?\s*(?:to|:)\s*\d+\b/i, //                         2 to 1, 3:1
  /\b(?:half|third|thirds|quarter|quarters)\b[\s-]+(?:of\s+)?(?:the\s+)?pot\b/i, // a third of the pot, half pot, two thirds pot
]

/** The first figure in a piece of prose, or null when there is none. */
export function figureIn(text: string): string | null {
  for (const re of FIGURES) {
    const m = String(text ?? '').match(re)
    if (m) return m[0]
  }
  return null
}

/** A made-up spot's price, as the page shows it — written by the app from `price`, not by the coach. */
export function priceFacts(callBB: number, potBB: number): string {
  return `${round2(callBB)} bb to call into a pot of ${round2(potBB)} bb.`
}

/** How far a marked answer may sit from the app's figure: rounding, not a different answer. */
export const PRICE_TOLERANCE = 0.5

/**
 * Null when the marked answer is the app's break-even figure and no other answer
 * is; otherwise why not, in a sentence the coach can act on.
 */
export function priceProblem(answers: string[], correct: number, pct: number): string | null {
  const shown = `${pct.toFixed(1)}%`
  const marked = percentOf(answers[correct] ?? '')
  if (marked == null || Math.abs(marked - pct) > PRICE_TOLERANCE) {
    return `the app works the break-even equity out as ${shown}, and the answer you marked correct says "${answers[correct]}"`
  }
  const twin = answers.findIndex((a, i) => i !== correct && percentOf(a) != null && Math.abs(percentOf(a)! - pct) <= PRICE_TOLERANCE)
  if (twin >= 0) return `answer ${twin + 1} ("${answers[twin]}") is also the app's figure of ${shown}, so two answers would be right`
  return null
}

/** The working shown under a price question's explanation: the app's sum, in words he can follow. */
export function priceWorking(callBB: number, potBB: number): string {
  const after = round2(potBB + callBB)
  return `The app's working: ${round2(callBB)} bb to call into a pot of ${round2(potBB)} bb. The call is ${round2(callBB)} of the ${after} bb pot after it — ${potOdds(callBB, potBB).pct.toFixed(1)}% equity to break even.`
}
