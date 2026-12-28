// Whole-hand analysis computed up front: every hero decision with advice and a
// verdict, equity per street, pot type, all-in equities. This is what makes
// insights persistent instead of tied to the replay playhead.
import type { Hand } from './types'
import type { Snapshot } from './replay'
import { dealtIn, positionsForHand, tableSizeOf } from './replay'
import { cardToInt } from './cards'
import {
  preflopAdvice,
  postflopAdvice,
  assumedRaiserRange,
  pushRangeFor,
  cachedRange,
  type Advice,
  type AdviceInput,
  type Position,
} from './gto'
import { rangeToCombos } from './ranges'
import { fmtUnits } from './units'
import { evaluate7, categoryOf, CAT_NAMES } from './evaluator'
import { improvementOuts, priceDecides } from './odds'
import { computeEquity } from './equity'
import { equityVsRange, loadPreflopEquity } from './preflopEquity'
import { nashGradeFor } from './nashSpot'
import type { CoachVerdict } from './verdictOverride'
import type { SolveNote, SolverVerdict } from './solveVerdict'
import { facingRanges, facingRangeLabel, type StreetOpponent } from './postflopRange'
import {
  adjustRaiserRange,
  callDialOf,
  readOf,
  type OpponentRead,
  type OpponentReads,
} from './opponentStats'
import {
  estimateFoldEquity,
  solutionFromFoldEquity,
  type FoldEquityEstimate,
  type FoldEquitySpot,
} from './foldEquity'

export type { Verdict } from './solution'
import {
  actionKindOf,
  adviceFromSolution,
  capVerdict,
  gradeAction,
  solutionFromAdvice,
  type Solution,
  type Verdict,
} from './solution'

/**
 * Most opponents any equity sim models. Beyond this the run cost explodes for a
 * number nobody reads to the decimal. Exported because anything that *labels* an
 * equity has to state the count actually simulated, not the count at the table.
 */
export const SIM_VILLAIN_CAP = 4

export interface DecisionPoint {
  step: number // snapshot index of the hero action itself
  street: string
  actionType: string // fold | check | call | bet | raise
  actionLabel: string // the snapshot label, e.g. "novaplays calls 60,000"
  allIn: boolean
  advice: Advice
  verdict: Verdict
  toCall: number
  pot: number
  /**
   * Whether the price settles this decision — see priceDecides in odds.ts.
   *
   * Derived once here rather than per surface. It decides how the panel draws
   * the pot-odds bar, how the advice text phrases the equity it asks for, and
   * what the coach is told, so a surface working it out for itself is a surface
   * that will eventually disagree with the others about the same hand.
   */
  priceDecides: boolean
  boardLen: number
  equity: number | null // vs random hands, filled async
  equityVsRange: number | null // vs the raiser's assumed range, filled async
  /**
   * The range hero is being measured against. `baseRange` is present only when a
   * per-opponent read moved it, and holds what the chart said before the move —
   * an adjustment the user cannot inspect is worse than no adjustment at all.
   */
  villainRange: { name: string; range: string; baseRange?: string } | null
  /**
   * The opponent read applied here, or null when the model ran unadjusted.
   *
   * Which opponent it describes follows what is actually being modelled: the
   * bettor when hero faces a postflop bet (their betting range is tilted), the
   * preflop aggressor otherwise (their raising range is widened or narrowed).
   */
  read: OpponentRead | null
  /**
   * Everyone who put chips in on this street before hero acted, and how — the
   * last aggressor first. Null when hero is not facing a postflop bet. The
   * equity sims give each of them a range (see facingRanges); anyone still live
   * who has not put chips in stays two random cards, as before.
   */
  lineup: StreetOpponent[] | null
  /**
   * Everything needed to price a bet here, or null when there is nothing to
   * price (hero is facing a bet, is preflop, or nobody left has chips behind).
   *
   * Built synchronously and stored so the browser and the precompute runner feed
   * the estimator byte-identical inputs; only the equity sims differ, and only in
   * how they are dispatched. `eqVsRange` is the one field missing because it is
   * itself a simulation result — the async pass supplies it.
   */
  foldEquitySpot: Omit<FoldEquitySpot, 'eqVsRange'> | null
  /** what betting was worth, filled async. Null when there was nothing to price. */
  foldEquity: FoldEquityEstimate | null
  facing: string | null // what happened before hero acted, e.g. "BTN raises to 450"
  opponents: number // everyone still live — what the "vs N random" number uses
  /**
   * Opponents who have actually put chips in voluntarily and are still live.
   * Preflop this excludes players yet to act: the blinds usually fold, so
   * counting them as showdown-bound understates hero's equity badly and made
   * the pot-odds line contradict the chart. Postflop everyone live has already
   * paid to be here, so this equals `opponents`.
   */
  committedOpponents: number
  /** what should have happened here, and who says so */
  solution: Solution
  /**
   * Present when the coach re-graded this decision and he agreed — `verdict` is
   * then the coach's, and this holds what the app said. Never set by the
   * engine; applied on read (see verdictOverride.ts).
   */
  coachVerdict?: CoachVerdict | null
  /**
   * Present when he solved this decision: `verdict` is then the solve's, and
   * this holds what the app said and what the solve measured. Applied on read
   * (see solveVerdict.ts); it outranks a coach's change.
   */
  solverVerdict?: SolverVerdict | null
  /** He solved it, but the solve could not grade his exact hand (solveVerdict.ts) */
  solveNote?: SolveNote | null
  /** bb given up vs the best action — null until an EV-bearing source exists */
  evLoss: number | null
  /**
   * Rebuilds the postflop advice once the equity simulation lands. buildReport is
   * synchronous and runs before any equity exists, so without this the advice is
   * permanently stuck on its no-equity fallback. Null for preflop decisions.
   */
  reAdvise: ((equityVsRandom: number, fe?: FoldEquityEstimate | null) => Advice) | null
}

export interface StreetEquity {
  street: 'preflop' | 'flop' | 'turn' | 'river'
  step: number
  boardLen: number
  opponents: number
  equity: number | null // filled async
}

export interface HandReport {
  decisions: DecisionPoint[]
  streetEquity: StreetEquity[]
  potType: 'unopened' | 'limped' | 'single-raised' | '3-bet pot' | '4-bet+ pot'
  heroPosition: Position | null
  startBB: number // hero stack in bb at hand start
  mistakes: number
  debatable: number
}

export function judgeDecision(tone: Advice['tone'], actionType: string, allIn: boolean): Verdict {
  const aggressive = actionType === 'raise' || actionType === 'bet' || (actionType === 'call' && allIn)
  switch (tone) {
    case 'push':
      return aggressive ? 'good' : actionType === 'fold' ? 'mistake' : 'debatable'
    case 'raise':
      return aggressive ? 'good' : actionType === 'fold' ? 'mistake' : 'debatable'
    case 'fold':
      return actionType === 'fold' ? 'good' : actionType === 'check' ? 'good' : 'mistake'
    case 'call':
      return actionType === 'call' || actionType === 'check' ? 'good' : 'debatable'
    case 'check':
      return actionType === 'check' ? 'good' : 'debatable'
    default:
      return 'debatable'
  }
}

/** What is said before the flop in a straddled hand, instead of a chart's opinion. */
const straddledAdvice = (to: string): Advice => ({
  headline: 'Straddled pot: not graded before the flop',
  detail: [`The straddle made it ${to} to enter, and the charts are for normal blinds. It is not counted against you.`],
  tone: 'mixed',
})

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)

/**
 * `reads` scopes to one tournament and defaults to none, which is the neutral
 * model this function has always used — pass nothing and every number below is
 * the number it produced before per-opponent reads existed.
 */
export function buildReport(hand: Hand, snaps: Snapshot[], reads?: OpponentReads): HandReport {
  const hero = hand.heroName
  const heroInts = hand.heroCards ? hand.heroCards.map(cardToInt) : null
  const positions = positionsForHand(hand)
  const heroPosition = hero ? positions[hero] ?? null : null
  /**
   * Which seat ladder those labels are on — the chart lookup needs it, because
   * "UTG" means five players behind at a 6-handed table and seven at an 8-handed
   * one, and those are not the same opening range.
   */
  const tableSeats = tableSizeOf(hand)
  const heroSeat = hand.seats.find(s => s.name === hero)
  const startBB = hand.bb && heroSeat ? heroSeat.stack / hand.bb : 0

  const preflopRaises = hand.actions.filter(a => a.street === 'preflop' && a.type === 'raise').length
  const preflopCalls = hand.actions.filter(a => a.street === 'preflop' && a.type === 'call').length
  const potType =
    preflopRaises === 0
      ? preflopCalls > 0 ? 'limped' : 'unopened'
      : preflopRaises === 1 ? 'single-raised'
      : preflopRaises === 2 ? '3-bet pot'
      : '4-bet+ pot'

  const fmtAmt = (n: number) => fmtUnits(n, hand.bb, hand.currency, hand.currency === 'chips' ? 'both' : 'chips')

  /**
   * Opponents who are still in the hand at this point.
   *
   * Sitting-out seats are excluded, not just folded ones — see dealtIn. Every
   * opponent count in this file goes through here so the decision count and the
   * street-equity count cannot disagree about who is at the table.
   */
  const dealt = dealtIn(hand)
  const liveOpponents = (folded: string[]) =>
    hand.seats.filter(x => x.name !== hero && dealt.has(x.name) && !folded.includes(x.name)).length

  /** "opens to" / "3-bets to" / "4-bets to" by position in the raise sequence. */
  const raiseVerb = (street: string, nthRaise: number): string => {
    if (street !== 'preflop') return 'raises to'
    if (nthRaise === 1) return 'opens to'
    if (nthRaise === 2) return '3-bets to'
    if (nthRaise === 3) return '4-bets to'
    return `${nthRaise + 1}-bets to`
  }

  /** Summarize what happened on this street before hero's action at snap i. */
  const facingSummary = (
    i: number,
    street: string
  ): {
    text: string | null
    aggressorPos: Position | null
    /** who they actually are — the position labels a seat, the read needs a player */
    aggressorName: string | null
    aggrRaiseNumber: number
    totalRaises: number
  } => {
    let lastAggr: string | null = null
    let aggressorPos: Position | null = null
    let aggressorName: string | null = null
    let aggrRaiseNumber = 0 // which raise in the sequence the villain's last raise was
    let totalRaises = 0 // all raises this street, hero's included
    let calls = 0
    let checks = 0
    let limps = 0
    for (let j = 1; j < i; j++) {
      const sn = snaps[j]
      const a = sn.action
      if (!a || sn.street !== street) continue
      if (a.type === 'raise') totalRaises++
      if (a.player === hero) continue
      const p = positions[a.player] ?? a.player
      if (a.type === 'raise') {
        lastAggr = `${p} ${raiseVerb(street, totalRaises)} ${fmtAmt(a.to!)}${a.allIn ? ' (all-in)' : ''}`
        aggressorPos = (positions[a.player] as Position) ?? null
        aggressorName = a.player
        aggrRaiseNumber = totalRaises
        calls = 0
      } else if (a.type === 'bet') {
        lastAggr = `${p} bets ${fmtAmt(a.amount!)}${a.allIn ? ' (all-in)' : ''}`
        aggressorPos = (positions[a.player] as Position) ?? null
        aggressorName = a.player
        aggrRaiseNumber = Math.max(aggrRaiseNumber, 1)
        calls = 0
      } else if (a.type === 'call') {
        if (lastAggr) calls++
        else limps++
      } else if (a.type === 'check') {
        checks++
      }
    }
    if (lastAggr) {
      return {
        text: lastAggr + (calls > 0 ? ` · ${calls} call${calls > 1 ? 's' : ''}` : ''),
        aggressorPos,
        aggressorName,
        aggrRaiseNumber,
        totalRaises,
      }
    }
    if (street === 'preflop') {
      return {
        text:
          (hand.straddle ? `straddled to ${fmtAmt(hand.straddle)}` : '') +
          (limps > 0 ? `${hand.straddle ? ' · ' : ''}${limps} limper${limps > 1 ? 's' : ''}` : hand.straddle ? '' : 'folded to you'),
        aggressorPos: null, aggressorName: null, aggrRaiseNumber: 0, totalRaises,
      }
    }
    return {
      text: checks > 0 ? 'checked to you' : 'first to act',
      aggressorPos: null, aggressorName: null, aggrRaiseNumber: 0, totalRaises,
    }
  }

  /**
   * Preflop opponents who have voluntarily committed chips (raised or called)
   * and are still live at snapshot i. Blind posts don't count — they aren't a
   * decision — and players who haven't acted yet are excluded entirely.
   */
  const committedPreflop = (i: number): number => {
    const inPot = new Set<string>()
    for (let j = 1; j < i; j++) {
      const sn = snaps[j]
      const a = sn.action
      if (!a || sn.street !== 'preflop' || a.player === hero) continue
      if (a.type === 'raise' || a.type === 'call') inPot.add(a.player)
      else if (a.type === 'fold') inPot.delete(a.player)
    }
    const folded = snaps[i - 1].folded
    return [...inPot].filter(p => !folded.includes(p)).length
  }

  const decisions: DecisionPoint[] = []
  if (hero && heroInts) {
    for (let i = 1; i < snaps.length; i++) {
      const s = snaps[i]
      if (!s.isHeroDecision || !s.action) continue
      const prev = snaps[i - 1]
      const maxBet = Math.max(0, ...Object.values(prev.bets))
      /**
       * The pot hero is playing for, which is not always the pot on the table.
       *
       * When a bigger stack has bet more than hero can match, the excess is a
       * side pot hero cannot win, and `prev.toCall` is already capped at his
       * stack (see replay.ts). Pricing that capped call against the *full* pot
       * would make the call look far too cheap — the mirror of the bug being
       * fixed, and the worse one, because it turns bad call-offs into "good".
       *
       * From each player, hero can win at most what hero puts in. Recomputed
       * only when the call was actually capped, so every other decision in the
       * history keeps the number it already had.
       */
      const fullPot = prev.pot + sum(prev.bets)
      const heroLeft = hero ? prev.stacks[hero] ?? 0 : 0
      const uncappedCall = hero && !prev.folded.includes(hero) ? Math.max(0, maxBet - (prev.bets[hero] ?? 0)) : 0
      const heroTotal = hero ? (prev.contrib[hero] ?? 0) + prev.toCall : 0
      const pot =
        hero && uncappedCall > heroLeft
          ? Object.values(prev.contrib).reduce((n, c) => n + Math.min(c, heroTotal), 0)
          : fullPot
      const opponents = liveOpponents(prev.folded)
      const boardInts = prev.board.map(cardToInt)
      const facing = facingSummary(i, s.street)
      // model the preflop aggressor's range (kept for postflop streets too)
      const preflopFacing = s.street === 'preflop' ? facing : facingSummary(i, 'preflop')
      // The last preflop all-in still in front of hero, whichever street we are
      // grading — the range that matters downstream is the one that put the
      // money in.
      const preflopJam = (() => {
        for (let k = i - 1; k >= 0; k--) {
          const sk = snaps[k]
          if (sk.street !== 'preflop') continue
          const ak = sk.action
          if (ak?.type === 'raise' && ak.allIn) {
            return { bb: hand.bb ? (ak.to ?? 0) / hand.bb : 0, pos: positions[ak.player] ?? null }
          }
        }
        return null
      })()

      // A jam is modelled by the push chart for that seat and stack, not by the
      // re-raise range: measuring hero's equity against "JJ+, AQs+, AKo" when a
      // 3.7bb stack shoved is the same error as the advice text made, one layer
      // down. With no chart for the seat there is no honest range to use, so the
      // panel falls back to equity vs random rather than a made-up one.
      const baseRange = preflopJam
        ? (() => {
            const push = preflopJam.pos ? pushRangeFor(preflopJam.pos, preflopJam.bb, tableSeats) : null
            return push
              ? { name: `${preflopJam.pos} jam ≤${push.bucket}bb`, range: push.range }
              : null
          })()
        : preflopFacing.aggrRaiseNumber > 0
          ? assumedRaiserRange(preflopFacing.aggressorPos, preflopFacing.aggrRaiseNumber, tableSeats)
          : null

      // Which opponent the read describes depends on which model is about to be
      // used. Facing a bet postflop, the range that decides the spot is the
      // bettor's betting range — the same condition fillReportEquities uses to
      // choose it — so the read must be about the bettor, who need not be the
      // player who raised preflop. Everywhere else it is the preflop aggressor,
      // whose chart range is the one being adjusted.
      const facingPostflopBet = prev.board.length >= 3 && prev.toCall > 0
      const read = facingPostflopBet
        ? readOf(reads, facing.aggressorName)
        : baseRange
          ? readOf(reads, preflopFacing.aggressorName)
          : null
      const lineup: StreetOpponent[] | null = facingPostflopBet
        ? (() => {
            const last = new Map<string, StreetOpponent['role']>()
            let aggressor: string | null = null
            for (let j = 1; j < i; j++) {
              const a = snaps[j].action
              if (!a || snaps[j].street !== s.street || a.player === hero) continue
              if (a.type === 'fold') last.delete(a.player)
              else if (a.type === 'bet' || a.type === 'raise' || a.type === 'call') {
                // a call of nothing is not a thing postflop, but a stale entry
                // for a player who later folds is — which is why fold deletes
                last.delete(a.player)
                last.set(a.player, a.type)
                if (a.type !== 'call') aggressor = a.player
              }
            }
            const out = [...last]
              .filter(([p]) => !prev.folded.includes(p))
              .map(([player, role]) => ({ player, role, tilt: readOf(reads, player)?.bettingTilt ?? 0 }))
            out.sort((x, y) => (y.player === aggressor ? 1 : 0) - (x.player === aggressor ? 1 : 0))
            return out
          })()
        : null
      // Adjusting the preflop range under a postflop bet would be adjusting a
      // range that is about to be discarded, using a dial belonging to someone
      // else entirely.
      const villainRange =
        baseRange && !facingPostflopBet ? adjustRaiserRange(baseRange, read) : baseRange
      const input: AdviceInput = {
        street: s.street,
        position: heroPosition,
        hole: [heroInts[0], heroInts[1]],
        bbSize: hand.bb,
        effectiveBB: hand.bb ? (prev.stacks[hero] ?? 0) / hand.bb : 0,
        toCall: prev.toCall,
        pot,
        facingRaise: s.street === 'preflop' ? maxBet > hand.bb : maxBet > 0,
        unopened: s.street === 'preflop' && maxBet <= hand.bb,
        isTournament: hand.gameType === 'tournament',
        allIn: !!s.action.allIn,
        // The last all-in raise still in front of hero on this street. Read off
        // the log rather than inferred from `toCall`, which measures what hero
        // must pay and so cannot see a 3.7bb jam that costs 1.7bb to call.
        facingAllIn: (() => {
          for (let k = i - 1; k >= 0; k--) {
            const sk = snaps[k]
            if (sk.street !== s.street) break
            const ak = sk.action
            // A bet as well as a raise. Preflop every all-in is a raise, which
            // is where this was written and why it only looked for one — but on
            // a flop the commonest jam of all is a bet into an unraised pot, and
            // that was landing here as "not facing an all-in".
            if ((ak?.type === 'raise' || ak?.type === 'bet') && ak.allIn) {
              // `to` is the total after a raise; a bet has only `amount`.
              const committed = ak.to ?? ak.amount ?? 0
              return { bb: hand.bb ? committed / hand.bb : 0, pos: positions[ak.player] ?? null }
            }
          }
          return null
        })(),
        equityVsRandom: null,
        numOpponents: opponents,
        tableSeats,
        aggressorPos: facing.aggressorPos ?? preflopFacing.aggressorPos,
        raisesBefore: s.street === 'preflop' ? facing.totalRaises : preflopFacing.totalRaises,
      }
      let advice: Advice
      let reAdvise: ((equityVsRandom: number) => Advice) | null = null
      if (s.street === 'preflop') {
        advice = hand.straddle ? straddledAdvice(fmtAmt(hand.straddle)) : preflopAdvice(input)
      } else {
        const made = boardInts.length >= 3
          ? CAT_NAMES[categoryOf(evaluate7([...heroInts, ...boardInts]))]
          : 'high card'
        const outs = boardInts.length >= 3 && boardInts.length < 5
          ? improvementOuts(heroInts, boardInts).reduce((n, o) => n + o.outs, 0)
          : 0
        // Equity is simulated asynchronously, so the first pass has none and the
        // advice falls back to "compare your equity to the price" — which then
        // graded as *debatable* even for an obvious fold. Keep the recipe so the
        // advice can be rebuilt the moment the number actually arrives.
        reAdvise = (equityVsRandom: number, fe?: FoldEquityEstimate | null) =>
          postflopAdvice({ ...input, equityVsRandom, foldEquity: fe ?? null }, made, outs >= 8)
        advice = postflopAdvice(input, made, outs >= 8)
      }
      // Limping the button heads-up is a normal play, and the raise-or-fold chart
      // has no opinion on it: a close call, never a mistake.
      const headsUpLimp =
        s.street === 'preflop' && input.unopened && tableSeats === 2 && heroPosition === 'SB' &&
        s.action.type === 'call' && !s.action.allIn
      // Everything grades through Solution. Heuristic sources carry no EV, so
      // gradeAction can't rank them — those keep the existing chart judgement,
      // leaving today's verdicts untouched. The moment a source produces EV
      // (push/fold Nash, a postflop solve) it grades itself on EV loss instead.
      // Pricing a bet only makes sense postflop with nothing to call: facing a
      // bet the question is already answered by the price, and preflop the chart
      // and the push/fold equilibrium own the spot.
      let foldEquitySpot: Omit<FoldEquitySpot, 'eqVsRange'> | null = null
      if (prev.board.length >= 3 && prev.toCall === 0 && hand.bb > 0) {
        const heroStack = prev.stacks[hero] ?? 0
        const oppList = hand.seats
          .filter(x => x.name !== hero && dealt.has(x.name) && !prev.folded.includes(x.name))
          .map(x => {
            const c = callDialOf(reads, x.name)
            return {
              name: x.name,
              // Zero or less marks an opponent who is already all-in, and an
              // all-in opponent is exactly the one who cannot fold.
              stack: prev.stacks[x.name] ?? 0,
              callDial: c.dial,
              read: c.read,
            }
          })
        if (heroStack > 0 && oppList.some(o => o.stack > 0)) {
          foldEquitySpot = {
            pot,
            bbSize: hand.bb,
            board: boardInts,
            hero: [heroInts[0], heroInts[1]],
            heroStack,
            opponents: oppList,
          }
        }
      }

      // No chart and no solve knows a straddle, so nothing is claimed and nothing marked down.
      const ungraded = s.street === 'preflop' && !!hand.straddle
      const solution: Solution = ungraded ? { source: 'unsolved', note: advice.detail[0], actions: [] } : solutionFromAdvice(advice)
      const taken = actionKindOf(s.action.type, !!s.action.allIn)
      const grade = gradeAction(solution, taken)
      const verdict: Verdict = ungraded
        ? 'good'
        : grade.graded
        ? grade.verdict
        : capVerdict(
            headsUpLimp ? 'debatable' : judgeDecision(advice.tone, s.action.type, !!s.action.allIn),
            solution.source
          )

      decisions.push({
        step: i,
        street: s.street,
        actionType: s.action.type,
        actionLabel: s.label,
        allIn: !!s.action.allIn,
        priceDecides: priceDecides(s.street, !!s.action.allIn),
        advice,
        solution,
        evLoss: grade.evLoss,
        verdict,
        reAdvise,
        toCall: prev.toCall,
        pot,
        boardLen: prev.board.length,
        equity: null,
        equityVsRange: null,
        villainRange,
        read,
        lineup,
        foldEquitySpot,
        foldEquity: null,
        facing: facing.text,
        opponents,
        committedOpponents: s.street === 'preflop' ? committedPreflop(i) : opponents,
      })
    }
  }

  // first snapshot of each street where hero is still live
  const streetEquity: StreetEquity[] = []
  if (hero && heroInts) {
    const seen = new Set<number>()
    for (let i = 0; i < snaps.length; i++) {
      const s = snaps[i]
      const bl = s.board.length
      if (![0, 3, 4, 5].includes(bl) || seen.has(bl)) continue
      if (s.folded.includes(hero)) break
      const opponents = liveOpponents(s.folded)
      if (opponents === 0) break
      seen.add(bl)
      streetEquity.push({
        street: bl === 0 ? 'preflop' : bl === 3 ? 'flop' : bl === 4 ? 'turn' : 'river',
        step: i,
        boardLen: bl,
        opponents,
        equity: null,
      })
    }
  }

  return {
    decisions,
    streetEquity,
    potType,
    heroPosition,
    startBB,
    mistakes: decisions.filter(d => d.verdict === 'mistake').length,
    debatable: decisions.filter(d => d.verdict === 'debatable').length,
  }
}

/**
 * Fill decision + street equities asynchronously (Monte Carlo in the worker).
 * Returns a cancel function; onUpdate fires with a new report object each time
 * a value lands so React state updates are cheap.
 */
export function fillReportEquities(
  hand: Hand,
  snaps: Snapshot[],
  report: HandReport,
  onUpdate: (r: HandReport) => void
): () => void {
  let cancelled = false
  const heroInts = hand.heroCards ? hand.heroCards.map(cardToInt) : null
  if (!heroInts) return () => {}
  let current = report

  const push = (mut: (r: HandReport) => HandReport) => {
    if (cancelled) return
    current = mut(current)
    onUpdate(current)
  }

  /** verdicts can change once a real solve lands, so the tallies must follow */
  const retally = (r: HandReport): HandReport => ({
    ...r,
    mistakes: r.decisions.filter(d => d.verdict === 'mistake').length,
    debatable: r.decisions.filter(d => d.verdict === 'debatable').length,
  })

  ;(async () => {
    // Solved spots first: they replace guidance with EV, which matters more
    // than any of the equity numbers streaming in behind them.
    for (let di = 0; di < report.decisions.length; di++) {
      if (cancelled) return
      let g = null
      try {
        g = await nashGradeFor(hand, snaps, report.decisions[di])
      } catch {
        g = null // no table, no solve — keep the chart guidance
      }
      if (cancelled) return
      if (g) {
        push(cur =>
          retally({
            ...cur,
            decisions: cur.decisions.map((x, i) =>
              i === di
                ? {
                    ...x,
                    solution: g!.solution,
                    verdict: g!.verdict,
                    evLoss: g!.evLoss,
                    // The verdict now comes from the solve, so the headline must
                    // too — server/analyze.mjs does the same at the same point.
                    advice: adviceFromSolution(g!.solution, x.advice),
                  }
                : x
            ),
          })
        )
      }
    }

    for (let di = 0; di < report.decisions.length; di++) {
      if (cancelled) return
      const d = report.decisions[di]
      const prev = snaps[d.step - 1]
      const board = prev.board.map(cardToInt)
      const villains = Array.from({ length: Math.min(d.opponents, SIM_VILLAIN_CAP) }, () => ({ random: true as const }))
      if (!villains.length) continue
      const r = await computeEquity(heroInts, board, villains, 8000)
      if (cancelled) return

      // Grade on the realistic number, not the flattering one. Facing a bet, the
      // opponent is a bettor, not two random cards — advising off "vs random"
      // is what let an obvious fold read as a judgement call.
      let facingBet: number | null = null
      let facingLabel: { name: string; range: string } | null = null
      if (d.boardLen >= 3 && d.toCall > 0) {
        // Everyone who put chips in this street gets a range — a raiser a raising
        // range, a bettor or caller a betting range. server/analyze.mjs builds
        // the same list from the same stored field, which is what keeps the two
        // paths from drifting. An old report with no lineup falls back to the
        // one bettor this used to model, on the stored read.
        const lineup: StreetOpponent[] = d.lineup?.length
          ? d.lineup
          : [{ player: d.read?.name ?? '', role: 'bet', tilt: d.read?.bettingTilt ?? 0 }]
        const { ranges, lead } = facingRanges(board, heroInts, lineup.slice(0, SIM_VILLAIN_CAP))
        const rb = await computeEquity(
          heroInts,
          board,
          [
            ...ranges.map(combos => ({ combos })),
            ...Array.from(
              { length: Math.min(Math.max(d.opponents - ranges.length, 0), SIM_VILLAIN_CAP - ranges.length) },
              () => ({ random: true as const })
            ),
          ],
          8000
        )
        if (cancelled) return
        facingBet = rb.equity
        facingLabel = lead ? facingRangeLabel(lead, lineup.slice(1, ranges.length).map(o => o.role)) : null
      }
      const forAdvice = facingBet ?? r.equity

      // What betting is worth, for the spots where nobody has bet yet. The
      // estimator is shared with server/analyze.mjs; only the equity closure
      // differs, so the two cannot reach different conclusions.
      let fe: FoldEquityEstimate | null = null
      if (d.foldEquitySpot && d.solution.source === 'heuristic') {
        fe = await estimateFoldEquity(
          { ...d.foldEquitySpot, eqVsRange: r.equity },
          async villains => (await computeEquity(heroInts, board, villains, 8000)).equity
        )
        if (cancelled) return
      }

      push(cur =>
        retally({
          ...cur,
          decisions: cur.decisions.map((x, i) => {
            if (i !== di) return x
            const withEq = {
              ...x,
              equity: r.equity,
              ...(facingBet != null
                ? {
                    equityVsRange: facingBet,
                    // Prose, not notation — deliberately. A betting range is
                    // combos weighted by how the board hits them, and there is
                    // no "22+, A9s+" that says that; writing one would be a
                    // lie with a comma in it. This used to be the empty string,
                    // so the coach was handed "betting range assumed = " and
                    // reasonably read it as equity computed against nothing.
                    //
                    // Safe to put prose here because the only code that parses
                    // `range` (rangeToCombos, below) is guarded by
                    // `facingBet == null`, which is false whenever this branch
                    // runs. Keep that guard if you touch either.
                    villainRange: facingLabel,
                  }
                : {}),
            }
            // the advice was computed blind; now that there's a number, ask again
            if (!x.reAdvise || x.solution.source !== 'heuristic') return withEq
            const advice = x.reAdvise(forAdvice, fe)
            // A priced bet carries EV, so it grades on EV loss rather than on
            // whether the chart's tone happened to match what hero did.
            const solution = fe ? solutionFromFoldEquity(fe) : solutionFromAdvice(advice)
            const grade = gradeAction(solution, actionKindOf(x.actionType, x.allIn))
            return {
              ...withEq,
              foldEquity: fe,
              advice,
              solution,
              evLoss: grade.evLoss,
              // capVerdict on the fallback too: judgeDecision knows nothing
              // about sources and would hand an ev-estimate a `mistake`.
              verdict: grade.graded
                ? grade.verdict
                : capVerdict(judgeDecision(advice.tone, x.actionType, x.allIn), solution.source),
            }
          }),
        })
      )
      // Second sim: the raiser on their assumed range, plus any OTHER player who
      // has already committed chips. Players still to act are left out — this is
      // the number the pot-odds test compares against, so including folders-to-be
      // is what made it disagree with the chart.
      // facingBet != null means equityVsRange already holds the betting-range
      // number, which is the better one — the preflop opening range is far too
      // wide by the turn and would overwrite it with a flattering figure.
      if (d.villainRange && facingBet == null) {
        if (cancelled) return
        const combos = rangeToCombos(cachedRange(d.villainRange.range))

        // Preflop heads-up against a range is a table lookup, not a simulation:
        // exact to the last digit, instant, and no sampling noise on the number
        // the pot-odds line is compared against.
        if (d.boardLen === 0 && d.committedOpponents === 1) {
          let exact: number | null = null
          try {
            await loadPreflopEquity()
            exact =
              equityVsRange([heroInts[0], heroInts[1]], combos as [number, number][])?.equity ?? null
          } catch {
            exact = null // table unavailable — fall through to the simulation
          }
          if (cancelled) return
          if (exact != null) {
            push(cur => ({
              ...cur,
              decisions: cur.decisions.map((x, i) =>
                i === di ? { ...x, equityVsRange: exact! / 100 } : x
              ),
            }))
            continue
          }
        }

        const rangeVillains: ({ combos: [number, number][] } | { random: true })[] = [
          { combos },
          ...Array.from({ length: Math.min(Math.max(d.committedOpponents - 1, 0), SIM_VILLAIN_CAP - 1) }, () => ({ random: true as const })),
        ]
        const r2 = await computeEquity(heroInts, board, rangeVillains, 8000)
        push(cur => ({
          ...cur,
          decisions: cur.decisions.map((x, i) => (i === di ? { ...x, equityVsRange: r2.equity } : x)),
        }))
      }
    }
    for (let si = 0; si < report.streetEquity.length; si++) {
      if (cancelled) return
      const se = report.streetEquity[si]
      const board = snaps[se.step].board.map(cardToInt)
      const villains = Array.from({ length: Math.min(se.opponents, SIM_VILLAIN_CAP) }, () => ({ random: true as const }))
      if (!villains.length) continue
      const r = await computeEquity(heroInts, board, villains, 8000)
      push(cur => ({
        ...cur,
        streetEquity: cur.streetEquity.map((x, i) => (i === si ? { ...x, equity: r.equity } : x)),
      }))
    }
  })()

  return () => { cancelled = true }
}

/**
 * All-in equity overlay for the current snapshot: when 2+ live players have
 * revealed cards and someone is all-in, return each revealed player's equity
 * on the current board. Null when not applicable.
 */
export async function computeAllInEquities(
  hand: Hand,
  snap: Snapshot
): Promise<Record<string, number> | null> {
  if (!snap.allIn.length || snap.board.length >= 5 && snap.winner) return null
  // The revealed-cards test already excludes a sitting-out player, who never
  // shows a hand. dealtIn is here so the rule is stated rather than relied upon.
  const dealt = dealtIn(hand)
  const live = hand.seats
    .map(s => s.name)
    .filter(n => dealt.has(n) && !snap.folded.includes(n) && snap.revealed[n]?.length === 2)
  if (live.length < 2) return null
  const board = snap.board.map(cardToInt)
  const out: Record<string, number> = {}
  for (const player of live) {
    const heroCards = snap.revealed[player].map(cardToInt)
    const villains = live
      .filter(n => n !== player)
      .map(n => ({ hand: snap.revealed[n].map(cardToInt) as [number, number] }))
    const r = await computeEquity(heroCards, board, villains, 10000)
    out[player] = r.equity
  }
  return out
}
