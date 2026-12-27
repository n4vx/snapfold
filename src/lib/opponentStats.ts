// What we actually know about the player across the table, and how much of it to
// believe.
//
// Every opponent used to be modelled identically: the same chart range for the
// same position, whoever was sitting there. That is wrong in a way the data can
// fix — in one 102-hand tournament the field ran from a 16% VPIP nit to a 39%
// calling station to a 38/33 maniac, and they were all being given the same
// hands.
//
// The reason this file is small and cautious is the size of the samples. In that
// same tournament only 8 of 29 opponents were seen 25 times or more, and 13 were
// seen fewer than 10. VPIP over ~36 hands carries roughly ±8% standard error: it
// separates loose from tight, and it does not do anything finer than that.
// Postflop stats per player are not viable at all (a 40-hand opponent faces a bet
// about six times), and no player recurs across tournaments, so there is nothing
// to persist between them. What is left — how often someone voluntarily plays,
// and how often they raise — is genuinely measurable, and it is enough to move a
// range in the right direction.
//
// So this produces ONE scalar per opponent, not a hand-crafted range, and it
// shrinks that scalar toward the field average in proportion to how much was
// actually seen. A 50-hand read moves the model most of the way; a 3-hand read
// barely moves it at all; an unseen player does not move it whatsoever, which is
// what keeps an unknown opponent behaving exactly as the app always has.
import type { Hand } from './types'
import { parseRange, rangePercent, rangeToString, scaleRangeWidth } from './ranges'

/**
 * Shrinkage strength, in hands.
 *
 * At n = SHRINK_K the observation and the field average count equally, so 25
 * puts the half-way point right where the data stops being a rumour: the eight
 * opponents seen 25+ times in a tournament are the ones whose reads are worth
 * most of their face value, and everyone below that gets pulled back toward the
 * field in proportion to how thin the sample is.
 *
 * Lower would let a 10-hand fluke swing a range; higher would flatten the real
 * spread that exists between a 33% PFR maniac and a 5% PFR rock, both of whom
 * were observed 20+ times.
 */
export const SHRINK_K = 25

/**
 * Prior on the field itself, in player-hands.
 *
 * The field average is measured from the tournament, which is usually hundreds
 * of player-hands and perfectly sound. This only matters for the degenerate case
 * — a handful of hands parsed so far — where the measured field would otherwise
 * be a single player's morning. Low-stakes MTT baselines.
 */
export const PRIOR_HANDS = 100
export const PRIOR_VPIP = 27
export const PRIOR_PFR = 16

/**
 * How far a single read may move a range, as a multiplier on its width.
 *
 * Bounded because the tails of the stat are where the samples are thinnest: the
 * 0%-PFR players in a tournament are mostly 7-hand cameos, and without a floor
 * their assumed raising range would collapse toward nothing on no evidence. The
 * shrinkage already handles most of that; this catches the rest.
 */
export const DIAL_MIN = 0.55
export const DIAL_MAX = 1.6

/**
 * Below this the read is discarded rather than applied.
 *
 * A 2% adjustment is not a read, it is noise with a decimal point — and applying
 * it would cost the guarantee that matters most here: with no read, the app
 * produces exactly the numbers it produced before any of this existed.
 */
export const READ_DEADBAND = 0.03

/** Maps the range dial onto the postflop weight tilt; see bettingRange. */
export const TILT_GAIN = 1.5

export interface OpponentRead {
  name: string
  /** hands they were dealt into, in this tournament */
  hands: number
  /** observed, as a percentage — the raw number, not the shrunk one */
  vpip: number
  pfr: number
  /** the field these were measured against, for honest labelling */
  fieldVpip: number
  fieldPfr: number
  /** n / (n + SHRINK_K): how much of the observation survived shrinkage */
  weight: number
  /**
   * Multiplier on the width of their assumed raising range. 1 = the field
   * average, which is to say the chart, unmodified.
   */
  rangeDial: number
  /** −1…+1 shift of the postflop betting-range weights. 0 = today's table. */
  bettingTilt: number
  /**
   * How sticky they are when facing a bet. >1 = calls more than the field and so
   * folds less; <1 = folds more.
   *
   * VPIP-derived, NOT PFR-derived, and that is the whole point of it being a
   * separate number. rangeDial answers "how wide do they raise", which for a
   * 39/8 calling station is *narrow* — model his folding with that and the app
   * concludes a station folds a lot, which is exactly backwards. How often
   * someone puts money in voluntarily is the stat that predicts whether they let
   * a hand go.
   */
  callDial: number
  /** "loose-passive", "tight-aggressive", … — from the shrunk estimates */
  style: string
}

/** Keyed by player name. A plain object so it survives postMessage and JSON. */
export type OpponentReads = Record<string, OpponentRead>

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

interface Tally {
  hands: number
  vpip: number
  pfr: number
}

function tally(hands: Hand[]): Map<string, Tally> {
  const raw = new Map<string, Tally>()
  for (const h of hands) {
    // Straight off the action log, not off showdowns. There were 53 showdowns
    // across 29 players in the tournament this was built against; every player's
    // preflop actions are in every hand.
    const voluntary = new Set<string>()
    const raised = new Set<string>()
    for (const a of h.actions) {
      if (a.street !== 'preflop') continue
      if (a.type === 'call' || a.type === 'bet' || a.type === 'raise') voluntary.add(a.player)
      if (a.type === 'raise') raised.add(a.player)
    }
    for (const s of h.seats) {
      const cur = raw.get(s.name) ?? { hands: 0, vpip: 0, pfr: 0 }
      cur.hands++
      if (voluntary.has(s.name)) cur.vpip++
      if (raised.has(s.name)) cur.pfr++
      raw.set(s.name, cur)
    }
  }
  return raw
}

/**
 * The label, from the raw numbers rather than the shrunk ones.
 *
 * This is the one place the observation is used unsmoothed, and deliberately:
 * the label sits next to those exact percentages on screen, so deriving it from
 * the shrunk estimates instead would print "39% VPIP, 8% PFR — loose" and leave
 * the user to wonder which half to believe. Shrinkage belongs on the dial, which
 * changes the analysis; a description of what was seen should describe what was
 * seen. The sample size is shown beside it either way.
 */
function styleOf(vpip: number, pfr: number, fieldVpip: number): string {
  const loose = vpip >= fieldVpip * 1.15 ? 'loose' : vpip <= fieldVpip * 0.85 ? 'tight' : null
  // aggression as a share of the hands they play, not of all hands: a 39/8
  // station and a 16/8 nit raise equally often, and only this tells them apart
  const share = vpip > 0 ? pfr / vpip : 0
  const aggr = share >= 0.55 ? 'aggressive' : share <= 0.35 ? 'passive' : null
  if (loose && aggr) return `${loose}-${aggr}`
  if (loose) return loose
  if (aggr) return aggr
  return 'middle of the field'
}

/**
 * Reads for every opponent in one tournament.
 *
 * Hero is excluded from both the output and the field average: he is a fifth of
 * the player-hands in a 6-max tournament and does not play like the field, so
 * leaving him in would drag the baseline toward his own style and then measure
 * everyone against it. He is identified from the hands rather than taken from
 * the caller, so the browser and the precompute runner cannot disagree about who
 * he is — they hold the same hands but reach for different globals, and a
 * mismatch would put hero in one field average and not the other, quietly moving
 * every dial in the tournament. `heroName` is an override, not the source.
 *
 * Scope is one tournament, deliberately. No opponent recurred across the six
 * tournaments this was built from — a cross-tournament player database would be
 * permanently empty.
 */
export function opponentReads(hands: Hand[], heroName?: string | null): OpponentReads {
  const raw = tally(hands)
  const hero = heroName ?? hands.find(h => h.heroName)?.heroName ?? null

  let n = PRIOR_HANDS
  let v = (PRIOR_VPIP / 100) * PRIOR_HANDS
  let p = (PRIOR_PFR / 100) * PRIOR_HANDS
  for (const [name, t] of raw) {
    if (name === hero) continue
    n += t.hands
    v += t.vpip
    p += t.pfr
  }
  const fieldVpip = (v / n) * 100
  const fieldPfr = (p / n) * 100

  const out: OpponentReads = {}
  for (const [name, t] of raw) {
    if (name === hero || t.hands === 0) continue
    const vpip = (t.vpip / t.hands) * 100
    const pfr = (t.pfr / t.hands) * 100
    const weight = t.hands / (t.hands + SHRINK_K)
    const pfrEst = pfr * weight + fieldPfr * (1 - weight)
    const vpipEst = vpip * weight + fieldVpip * (1 - weight)

    // PFR, not VPIP, sets the raising range — because PFR *is* the raising
    // frequency. Someone who raises 8% of hands has a narrower raising range than
    // someone who raises 25%, and it makes no difference whether the 8% player is
    // a nit or a calling station: when the station finally raises, he has it.
    // VPIP is kept for the label and for the user to read, not for the dial.
    const rangeDial = clamp(fieldPfr > 0 ? pfrEst / fieldPfr : 1, DIAL_MIN, DIAL_MAX)

    out[name] = {
      name,
      hands: t.hands,
      vpip,
      pfr,
      fieldVpip,
      fieldPfr,
      weight,
      rangeDial,
      bettingTilt: clamp((rangeDial - 1) * TILT_GAIN, -1, 1),
      callDial: clamp(fieldVpip > 0 ? vpipEst / fieldVpip : 1, DIAL_MIN, DIAL_MAX),
      style: styleOf(vpip, pfr, fieldVpip),
    }
  }
  return out
}

/**
 * One reads map per history file, keyed by `hand.file`, since one file is one
 * tournament. Feed it every hand the app knows about — never a filtered list, or
 * a player's read would depend on which filter tab happens to be open.
 */
export function readsByTournament(
  hands: Hand[],
  heroName?: string | null
): Map<string, OpponentReads> {
  const byFile = new Map<string, Hand[]>()
  for (const h of hands) {
    const list = byFile.get(h.file)
    if (list) list.push(h)
    else byFile.set(h.file, [h])
  }
  const out = new Map<string, OpponentReads>()
  for (const [file, list] of byFile) out.set(file, opponentReads(list, heroName))
  return out
}

/**
 * The read to apply to this player, or null for none.
 *
 * Null is not a failure case, it is the common one: an unknown player, a player
 * seen twice, or a player who simply plays like everybody else. Every caller
 * treats null as "model them exactly as before", so the neutral path is the
 * untouched path.
 */
export function readOf(
  reads: OpponentReads | undefined | null,
  name: string | null | undefined
): OpponentRead | null {
  if (!reads || !name) return null
  const r = reads[name]
  if (!r) return null
  // Deliberately gates on rangeDial alone, even though callDial exists. This
  // read feeds the raising-range and betting-range models, and widening the gate
  // to callDial silently changed the equity of two facing-a-bet decisions in
  // CYGNUS — spots that have nothing to do with how sticky anyone is. Fold
  // equity asks for the calling dial through callDialOf instead.
  return Math.abs(r.rangeDial - 1) < READ_DEADBAND ? null : r
}

/**
 * How sticky this player is, for the fold model.
 *
 * Separate from readOf because it answers a different question and must not
 * disturb the paths readOf feeds. `read` reports whether the number is actually
 * a read or just the field average standing in.
 */
export function callDialOf(
  reads: OpponentReads | undefined | null,
  name: string | null | undefined
): { dial: number; read: boolean } {
  const r = reads && name ? reads[name] : null
  if (!r || Math.abs(r.callDial - 1) < READ_DEADBAND) return { dial: 1, read: false }
  return { dial: r.callDial, read: true }
}

/**
 * Widen or narrow an assumed raising range to fit the read.
 *
 * The name is left alone: it labels which chart the model started from, and the
 * adjustment is reported separately rather than smuggled into a caption. The
 * original is carried along in `baseRange` so the UI can show the move it made
 * instead of asking the user to trust it.
 */
export function adjustRaiserRange(
  base: { name: string; range: string },
  read: OpponentRead | null
): { name: string; range: string; baseRange?: string } {
  if (!read) return base
  const original = parseRange(base.range)
  const scaled = scaleRangeWidth(original, read.rangeDial)
  // scaleRangeWidth only ever adds or only ever removes and refuses to overshoot,
  // so an unchanged size means it found nothing that fit — a real outcome for a
  // small dial on a range built out of 12-combo offsuit hands. Claim nothing then.
  if (scaled.size === original.size || scaled.size === 0) return base
  // The name has to move with the range. Keeping "UTG open range" on a range
  // this function just widened is the app stating, in its own words, that the
  // chart contains hands the chart does not contain — and everything reading
  // the label downstream repeats it, including the coach, which read
  // "UTG open range assumed = …A7s…" and reported the chart as broken.
  return {
    name: `${base.name} (${scaled.size > original.size ? 'widened' : 'tightened'})`,
    range: rangeToString(scaled),
    baseRange: base.range,
  }
}

/** Width of a range as a percentage of all hands — for showing the move made. */
const pctCache = new Map<string, number>()
export function rangeWidthPct(range: string): number {
  let p = pctCache.get(range)
  if (p == null) {
    p = rangePercent(parseRange(range))
    pctCache.set(range, p)
  }
  return p
}
