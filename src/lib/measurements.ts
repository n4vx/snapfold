// What counts as a measurement, and why the notebook may not hold one loose.
//
// The coach's memory is supposed to hold conclusions and never numbers: a
// conclusion stays true, and a number written down goes stale silently. That
// rule existed only as a sentence in a prompt, and every one of the eight diary
// entries broke it — along with the front page, which is read into every turn.
//
// The failure is not that the numbers were wrong when written. They were right.
// It is that nothing can ever make them stop being asserted: "VPIP 43.7" from
// the sixth of August has no window recorded, no analysis version, and no way
// back to the hands it came from, so it cannot be re-derived and it cannot be
// invalidated. Meanwhile the same repository already solves exactly this for
// cached reports — version, codeKey, sourceKey, and discard on mismatch (see
// analysisCache.ts). The notebook simply never got the same treatment.
//
// So a measurement may still be recorded. It may not be recorded as prose. It
// goes in a structured field carrying what it was measured over and when, and
// it is rendered beside today's value every time it is read — which turns a
// frozen number into a comparison, and is more useful than what it replaced.
//
// This file is the single place that decides what a measurement is, because the
// gate that refuses one and the stamp that marks a legacy entry have to agree.
// Disagreement would mean writes refused for figures the reader never flags, or
// worse, the reverse.
import { FOCUS_METRICS } from './sessionStats'
import { STAT } from './statNames'

/** A figure found in prose, and why it was caught. */
export interface Measurement {
  text: string
  /**
   * `rate` — a percentage or a value beside a named stat. These are the ones
   * that go stale, because they are an average over a window nobody recorded.
   *
   * `chips` — a bb figure. Stale in a different way: the hand it came from is
   * immutable, but the verdict and EV attached to it are versioned, and a note
   * that names no hand cannot be checked against anything.
   */
  kind: 'rate' | 'chips'
}

/** Every name a stat goes by, so `VPIP 43.7` is caught however it was written. */
const STAT_WORDS = [
  ...Object.values(STAT).map(s => s.label),
  ...Object.values(FOCUS_METRICS).map(m => m.label),
  'vpip',
  'pfr',
  'wtsd',
  'af',
  'aggression',
  'ev',
  'equity',
  'roi',
  'winrate',
  'win rate',
]
  // Longest first, so `VPIP−PFR gap` is matched before `VPIP`.
  .sort((a, b) => b.length - a.length)
  .map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))

const NEAR_STAT = new RegExp(
  `(?:(?:${STAT_WORDS.join('|')})[^.\\n]{0,24}?(-?\\d+(?:\\.\\d+)?)|(-?\\d+(?:\\.\\d+)?)[^.\\n]{0,12}?(?:${STAT_WORDS.join('|')}))`,
  'gi'
)
const PERCENT = /-?\d+(?:\.\d+)?\s*(?:%|percent|pts\b)/gi
const CHIPS = /-?\d+(?:\.\d+)?\s*bb\b/gi

/**
 * Measurements stated loose in a piece of prose.
 *
 * Deliberately not clever about intent. A threshold in a rule ("under 8bb,
 * shove") and a measurement ("he folded at 7.8bb") are the same characters, and
 * a detector that tried to tell them apart would be wrong quietly. This one is
 * wrong loudly instead: it flags both, and the write is refused with a message
 * saying how to say it properly. Being told to rephrase costs a sentence; a
 * silent pass costs a number that outlives its meaning.
 */
export function findMeasurements(text: string): Measurement[] {
  const body = String(text ?? '')
  const out: Measurement[] = []
  const seen = new Set<string>()
  const add = (t: string, kind: Measurement['kind']) => {
    const key = `${kind}:${t.trim()}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ text: t.trim(), kind })
  }
  for (const m of body.matchAll(PERCENT)) add(m[0], 'rate')
  for (const m of body.matchAll(CHIPS)) add(m[0], 'chips')
  for (const m of body.matchAll(NEAR_STAT)) add(m[0], 'rate')
  return out
}

/**
 * A measurement recorded properly: what, how much, over what, and when.
 *
 * The same shape a focus point's baseline already has, and for the same reason —
 * a snapshot with its basis attached is a fact about a moment, which stays true.
 * A bare number in a sentence is a claim about now, which does not.
 */
export interface RecordedMeasurement {
  /** A key of FOCUS_METRICS, so it can be recomputed rather than believed. */
  metric: string
  value: number
  /** How many hands it was measured over. The window is half the meaning. */
  hands: number
  /** `YYYY-MM-DD`. */
  at: string
}

export function isRecordedMeasurement(v: unknown): v is RecordedMeasurement {
  const m = v as RecordedMeasurement
  return (
    !!m &&
    typeof m.metric === 'string' &&
    !!FOCUS_METRICS[m.metric] &&
    Number.isFinite(m.value) &&
    Number.isFinite(m.hands) &&
    typeof m.at === 'string'
  )
}

const n1 = (v: number) => (Number.isFinite(v) ? (Math.round(v * 10) / 10).toFixed(1) : '—')

/**
 * How a recorded measurement reads: then, and now, always together.
 *
 * Never the stored value alone. The stored value is what it was on a date, and
 * the only safe way to show it is next to what it is today — which is also the
 * thing he actually wants to know, so the constraint and the feature are the
 * same shape.
 */
export function renderMeasurement(m: RecordedMeasurement, now: number | null): string {
  const unit = FOCUS_METRICS[m.metric]?.unit ?? ''
  const label = FOCUS_METRICS[m.metric]?.label ?? m.metric
  const then = `${label} ${n1(m.value)}${unit} over ${m.hands} hands on ${m.at}`
  return now == null ? `${then} (not re-derived)` : `${then} → ${n1(now)}${unit} now`
}

/**
 * The same figure, short enough to sit inside a sentence.
 *
 * `renderMeasurement` reads as a record — label, window, date, then today. That
 * is right in a notebook entry, which is a record. Inside a lesson it has to be
 * part of a sentence he is reading, so this drops the label (the sentence
 * already named the thing) and keeps the two halves that make it honest: what it
 * was on the day it was written, and what it is now.
 *
 * Never the stored value alone, here either. A lesson that says "you limp 22%"
 * with no date is the exact failure this file exists to prevent — it just fails
 * on a page instead of in a notebook.
 */
export function renderMeasurementInline(m: RecordedMeasurement, now: number | null): string {
  const unit = FOCUS_METRICS[m.metric]?.unit ?? ''
  // Today's value leads. It is the one that answers the sentence he is reading,
  // and it is the one that is still true; the written-down figure goes in the
  // bracket, dated, where it reads as history rather than as a claim about now.
  const then = `${n1(m.value)}${unit} on ${prose(m.at)}`
  return now == null ? then : `${n1(now)}${unit} (was ${then})`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-08-06` -> `6 Aug 2026`. An ISO date in the middle of a sentence reads as machinery. */
function prose(at: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(at ?? ''))
  if (!m) return String(at ?? '')
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`
}

/**
 * The message a refused write comes back with.
 *
 * It has to teach rather than scold: the model is about to retry, and a refusal
 * that does not say what would have been accepted just produces the same write
 * with the numbers spelled differently.
 */
export function refusalFor(found: Measurement[]): string {
  const list = found.slice(0, 6).map(f => `"${f.text}"`).join(', ')
  return [
    `Refused: the notebook holds conclusions, never loose figures, and this one contains ${list}.`,
    '',
    'A number written into prose can never be re-derived or invalidated — it just keeps being',
    'asserted long after the window it came from has moved. Write what it MEANS instead:',
    '"he keeps entering pots he has been told to fold" rather than "VPIP 43.7".',
    '',
    'If the figure itself is the point, put it in `measurements` instead of in the body:',
    '  measurements: [{ metric: "vpip", value: 43.7, hands: 300, at: "2026-08-06" }]',
    'Recorded that way it carries its window and its date, and it is shown beside the current',
    'value every time it is read — which is what you wanted it to say anyway.',
    '',
    `Metrics available: ${Object.keys(FOCUS_METRICS).join(', ')}.`,
  ].join('\n')
}

/**
 * The same refusal, for a lesson.
 *
 * A lesson is prose he reads on a page, so the figure usually belongs INSIDE a
 * sentence rather than in a list underneath it. Same gate, different escape
 * hatch: the body carries a placeholder and the page fills in both halves when
 * he opens it.
 */
export function lessonRefusalFor(found: Measurement[]): string {
  const list = found.slice(0, 6).map(f => `"${f.text}"`).join(', ')
  return [
    `Refused: a lesson may not carry a loose figure, and this one contains ${list}.`,
    '',
    'A number typed into the text is true on the day you write it and wrong a month later,',
    'with nothing to detect it — and a lesson is the one page he goes back to months later.',
    '',
    'Put the figure in `measurements` and place it in the body with {{m1}}, {{m2}}, …:',
    '  measurements: [{ metric: "limpShare", value: 22.4, hands: 300, at: "2026-09-02" }]',
    '  body: "You limp {{m1}} of the pots you enter, and every one of them…"',
    'He reads "18.1% (was 22.4% on 2 Sep 2026)" — today\'s figure, which is the one the',
    'sentence is asserting, with the one you wrote down dated beside it.',
    '',
    'Thresholds inside a rule ("under 8bb, shove") read the same to the detector, so say those',
    'in words — "under about eight big blinds" — or make them a measurement too.',
    '',
    `Metrics available: ${Object.keys(FOCUS_METRICS).join(', ')}.`,
  ].join('\n')
}
