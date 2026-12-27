// The facts about hero's own play that the lessons quote.
//
// Computed from the hands, never written down: a lesson that says "you call 43%
// of the time" has to keep being true as he plays, or it is worse than saying
// nothing. Everything here comes from the action log and the same handStats the
// dashboard uses, so a lesson and the dashboard cannot disagree.
import type { Hand } from '../lib/types'
import type { Position } from '../lib/gto'
import { aggregate, handStats, type Aggregate } from '../lib/stats'
import { heroAliases, heroIn } from '../lib/hero'
import { positionsForHand } from '../lib/replay'
import { BENCH, type Band, type GradedFormat } from '../lib/gameFormat'

export interface PositionFact {
  pos: Position
  hands: number
  vpip: number
  pfr: number
  netBB: number
  /** bb won or lost per hand dealt in this seat */
  perHand: number
}

export interface SplitFact {
  /** hands where hero voluntarily put money in from this seat */
  played: number
  playedPerHand: number
  folded: number
  foldedPerHand: number
}

/** How hero got into the pots he played. Every hand lands in exactly one. */
export interface EntryMix {
  hands: number
  raised: number
  limped: number
  calledARaise: number
  folded: number
  /** checked the big blind option in an unraised pot — not a decision to enter */
  checked: number
}

/** A set of opening raises, summarised by their typical size. */
export interface OpenBucket {
  hands: number
  /** typical size in big blinds — median, not mean */
  medianBB: number
}

/**
 * How big hero's opening raises are.
 *
 * Open-raises only — nobody had raised in front — and all-in opens are left
 * out: a shove is a stack decision rather than a sizing one, and a single one
 * of them would drag an average clean off the scale. Median for the same
 * reason: one misparsed hand should not be able to rewrite the lesson.
 */
export interface OpenSizing {
  all: OpenBucket
  /** nobody had voluntarily put money in yet */
  firstIn: OpenBucket
  /** at least one limper already in the pot */
  overLimpers: OpenBucket
  /** mean number of limpers in front, across the hands in `overLimpers` */
  meanLimpers: number
  /** what 2bb + 1bb per limper would have made those raises */
  ruleOverLimpers: number
  fromSB: OpenBucket
  /** the early levels, before the antes start */
  noAnte: OpenBucket
  withAnte: OpenBucket
}

/** What one route into the pot has actually returned. */
export interface EntryValue {
  hands: number
  netBB: number
  perHand: number
}

/**
 * Net won and lost, split by how he got into the pot.
 *
 * Read this as a description, never as a comparison of strategies: he raises
 * his good hands and limps his bad ones, so the routes carry different cards
 * before they carry different play. It says where the money went, not what
 * would have happened had he chosen differently.
 */
export interface EntryValues {
  raised: EntryValue
  limped: EntryValue
  calledARaise: EntryValue
  /** the big blind option in an unraised pot — not a decision to enter */
  checked: EntryValue
  folded: EntryValue
}

export type EntryRoute = 'raised' | 'limped' | 'called a raise' | 'checked the BB' | 'folded'

/** A hand that moved real chips, for looking at rather than counting. */
export interface Swing {
  id: string
  label: string | null
  entry: EntryRoute
  netBB: number
}

export interface HeroFacts {
  agg: Aggregate
  byPosition: PositionFact[]
  entries: EntryMix
  /** what each route into the pot returned */
  entryValue: EntryValues
  /** the twelve biggest swings, largest absolute first */
  swings: Swing[]
  /** the size of his opening raises, sliced by what the size should respond to */
  opens: OpenSizing
  /** the hands he most often calls a raise with, worst first by frequency */
  calledWith: { label: string; count: number }[]
  /** the small blind, split by whether he played the hand */
  sb: SplitFact
  /** the big blind, for contrast — the seat he actually plays well */
  bb: SplitFact
}

/** "A6o", "TT", "76s" — the 169-class label for two cards. */
function comboLabel(cards: string[] | null): string | null {
  if (!cards || cards.length !== 2) return null
  const ORDER = '23456789TJQKA'
  const [a, b] = cards
  if (a[0] === b[0]) return a[0] + b[0]
  const hi = ORDER.indexOf(a[0]) > ORDER.indexOf(b[0]) ? a : b
  const lo = hi === a ? b : a
  return `${hi[0]}${lo[0]}${a[1] === b[1] ? 's' : 'o'}`
}

// Earliest first. Seats he has never sat in are dropped by the caller, so a
// 6-max-only history still produces six rows.
const POSITIONS: Position[] = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']

/**
 * Hero's first preflop action and how many raises were already in front of it.
 *
 * Null means he never acted at all, which is not the same as folding: a player
 * already all-in for less than the ante is dealt cards and never appears in the
 * log. Folding and checking are returned like any other action, because "how
 * often does he fold" is exactly what these lessons are counting.
 */
function firstPreflopChoice(hand: Hand, hero: string) {
  let raisesInFront = 0
  let limpersInFront = 0
  for (const a of hand.actions) {
    if (a.street !== 'preflop') continue
    if (a.player === hero) return { type: a.type, raisesInFront, limpersInFront, action: a }
    if (a.type === 'raise') raisesInFront++
    // With no raise yet, everyone calling is calling the big blind.
    else if (a.type === 'call') limpersInFront++
  }
  return null
}

function median(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const bucket = (sizes: number[]): OpenBucket => ({
  hands: sizes.length,
  medianBB: median(sizes),
})

/** Did hero voluntarily put chips in preflop? Blinds and antes are not choices. */
const enteredPot = (choice: { type: string } | null) =>
  choice?.type === 'call' || choice?.type === 'raise'

function split(rows: { played: boolean; netBB: number }[]): SplitFact {
  const played = rows.filter(r => r.played)
  const folded = rows.filter(r => !r.played)
  const per = (xs: typeof rows) =>
    xs.length ? xs.reduce((s, r) => s + r.netBB, 0) / xs.length : 0
  return {
    played: played.length,
    playedPerHand: per(played),
    folded: folded.length,
    foldedPerHand: per(folded),
  }
}

export function heroFacts(hands: Hand[], heroNames: string[]): HeroFacts {
  const aliases = heroAliases(heroNames)
  const stats = handStats(hands, heroNames)
  const netById = new Map(stats.map(s => [s.id, s.netBB]))

  const perPosition = new Map<Position, { netBB: number; ids: string[] }>()
  const seatRows = new Map<Position, { played: boolean; netBB: number }[]>()
  const entries: EntryMix = { hands: 0, raised: 0, limped: 0, calledARaise: 0, folded: 0, checked: 0 }
  const called = new Map<string, number>()
  const opens = { all: [] as number[], firstIn: [] as number[], overLimpers: [] as number[],
                  fromSB: [] as number[], noAnte: [] as number[], withAnte: [] as number[] }
  const limpersFaced: number[] = []
  const routeNet: Record<'raised' | 'limped' | 'calledARaise' | 'checked' | 'folded', number[]> = {
    raised: [], limped: [], calledARaise: [], checked: [], folded: [],
  }
  const swings: Swing[] = []

  for (const hand of hands) {
    const hero = heroIn(hand, aliases)
    if (!hero) continue
    entries.hands++
    const netBB = netById.get(hand.id) ?? 0
    const pos = positionsForHand(hand)[hero]
    const choice = firstPreflopChoice(hand, hero)

    if (choice?.type === 'call') {
      if (choice.raisesInFront > 0) {
        entries.calledARaise++
        const label = comboLabel(hand.heroCards)
        if (label) called.set(label, (called.get(label) ?? 0) + 1)
      } else entries.limped++
    } else if (choice?.type === 'raise') {
      entries.raised++
      // An opening raise with a readable size. A shove is a stack decision, not
      // a sizing one, so it is not evidence about how big he opens.
      if (choice.raisesInFront === 0 && !choice.action.allIn && choice.action.to && hand.bb > 0) {
        const sizeBB = choice.action.to / hand.bb
        opens.all.push(sizeBB)
        if (choice.limpersInFront > 0) {
          opens.overLimpers.push(sizeBB)
          limpersFaced.push(choice.limpersInFront)
        } else opens.firstIn.push(sizeBB)
        if (pos === 'SB') opens.fromSB.push(sizeBB)
        if (hand.ante > 0) opens.withAnte.push(sizeBB)
        else opens.noAnte.push(sizeBB)
      }
    }
    else if (choice?.type === 'check') entries.checked++
    else if (choice?.type === 'fold') entries.folded++

    const route: EntryRoute | null =
      choice?.type === 'call' ? (choice.raisesInFront > 0 ? 'called a raise' : 'limped')
      : choice?.type === 'raise' ? 'raised'
      : choice?.type === 'check' ? 'checked the BB'
      : choice?.type === 'fold' ? 'folded'
      : null
    if (route) {
      swings.push({ id: hand.id, label: comboLabel(hand.heroCards), entry: route, netBB })
      if (route === 'raised') routeNet.raised.push(netBB)
      else if (route === 'limped') routeNet.limped.push(netBB)
      else if (route === 'called a raise') routeNet.calledARaise.push(netBB)
      else if (route === 'checked the BB') routeNet.checked.push(netBB)
      else if (route === 'folded') routeNet.folded.push(netBB)
    }

    if (pos) {
      const p = perPosition.get(pos) ?? { netBB: 0, ids: [] }
      p.netBB += netBB
      p.ids.push(hand.id)
      perPosition.set(pos, p)

      const rows = seatRows.get(pos) ?? []
      rows.push({ played: enteredPot(choice), netBB })
      seatRows.set(pos, rows)
    }
  }

  const byPosition: PositionFact[] = []
  for (const pos of POSITIONS) {
    const p = perPosition.get(pos)
    if (!p) continue
    const a = aggregate(stats.filter(s => s.position === pos))
    byPosition.push({
      pos,
      hands: a.hands,
      vpip: a.vpip,
      pfr: a.pfr,
      netBB: p.netBB,
      perHand: a.hands ? p.netBB / a.hands : 0,
    })
  }

  const empty: SplitFact = { played: 0, playedPerHand: 0, folded: 0, foldedPerHand: 0 }
  const meanLimpers = limpersFaced.length
    ? limpersFaced.reduce((s, n) => s + n, 0) / limpersFaced.length
    : 0

  const value = (xs: number[]): EntryValue => {
    const netBB = xs.reduce((s, n) => s + n, 0)
    return { hands: xs.length, netBB, perHand: xs.length ? netBB / xs.length : 0 }
  }

  return {
    agg: aggregate(stats),
    byPosition,
    entries,
    entryValue: {
      raised: value(routeNet.raised),
      limped: value(routeNet.limped),
      calledARaise: value(routeNet.calledARaise),
      checked: value(routeNet.checked),
      folded: value(routeNet.folded),
    },
    swings: swings.sort((a, b) => Math.abs(b.netBB) - Math.abs(a.netBB)).slice(0, 12),
    opens: {
      all: bucket(opens.all),
      firstIn: bucket(opens.firstIn),
      overLimpers: bucket(opens.overLimpers),
      meanLimpers,
      ruleOverLimpers: 2 + meanLimpers,
      fromSB: bucket(opens.fromSB),
      noAnte: bucket(opens.noAnte),
      withAnte: bucket(opens.withAnte),
    },
    calledWith: [...called]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    sb: seatRows.has('SB') ? split(seatRows.get('SB')!) : empty,
    bb: seatRows.has('BB') ? split(seatRows.get('BB')!) : empty,
  }
}

/**
 * What a solid small-stakes regular looks like, for comparison.
 *
 * Read off BENCH rather than restated, because it had already drifted: the coach
 * was quoting "VPIP 22-28" at him while the dashboard drew the band at 22-26, and
 * two numbers for one thing is how a tool loses its authority. One table now, in
 * gameFormat.ts, and this is its prose form.
 */
function regBands(format: GradedFormat) {
  const b = Object.fromEntries(BENCH[format].map(x => [x.key, x])) as Record<Band['key'], Band>
  const pct = (k: Band['key']) => `${b[k].lo}–${b[k].hi}%`
  return {
    vpip: pct('vpip'),
    pfr: pct('pfr'),
    gap: 'about 5 points',
    wtsd: pct('wtsd'),
    threeBet: pct('threeBet'),
    /** postflop bets and raises per call — below 1 is a caller, above 4 is a spewer */
    af: `${b.af.lo}–${b.af.hi}`,
    /** share of showdowns won — low means you are arriving with hands that cannot win */
    wsd: pct('wsd'),
  }
}

/**
 * The lessons are written as 6-max prose and quote this inline, so it stays the
 * 6-max set. Anything grading a full-ring pool wants REG_BY_FORMAT.mtt8.
 */
export const REG = regBands('mtt6')

export const REG_BY_FORMAT: Record<GradedFormat, ReturnType<typeof regBands>> = {
  mtt6: REG,
  mtt8: regBands('mtt8'),
  // Three-handed hypers. The `gap` line above is 6-max prose and is wrong here —
  // there is nothing to cold-call with at 25bb three-handed, so a reg's VPIP and
  // PFR sit within a few points of each other rather than five. Read the bands,
  // not the gap, for this one.
  short: regBands('short'),
  cash: regBands('cash'),
}
