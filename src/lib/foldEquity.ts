// What betting is worth when the opponent can still fold.
//
// Until now the app only ever asked one postflop question: "do I have enough
// equity for the price I am being offered?" That question only exists when hero
// is facing a bet. When hero is the one with the initiative there is no price,
// so 155 decisions fell through to three sentences of hand-strength advice with
// no EV behind any of them — and 108 of those were checks graded without anyone
// ever asking whether betting would have been better.
//
// The missing idea is that a bet wins two different ways. It wins when everyone
// folds, and it wins at showdown when they don't, and the first of those is
// worth nothing to a hand-strength rule of thumb. Heads-up, betting `b` into a
// pot of `P`:
//
//   EV(bet) = pFold · P + (1 − pFold) · [ eqVsCallers · (P + 2b) − b ]
//
// against a baseline of EV(check) ≈ eqVsRange · P.
//
// This is an approximation and is labelled as one everywhere it surfaces: it
// carries a real EV number, but that number rests on *assumed* fold frequencies
// rather than a solve, which is why it gets its own solution source rather than
// borrowing the authority of the push/fold equilibrium.
//
// Three things it gets right that a naive version would not:
//
//   · An all-in opponent has no fold equity. They cannot fold and cannot raise;
//     their chips are already dead money inside P. Fold equity applies only to
//     opponents with chips behind — and when everyone who folds *has* folded,
//     hero still has to beat whoever was already all-in, so that branch pays
//     eqVsAllIn · P rather than P.
//   · A hand that calls a big bet is stronger than a random hand from the same
//     range, so hero's equity in the called branch is measured against the
//     continuing subset, never against the whole range.
//   · Every opponent with chips must fold independently, so fold equity decays
//     multiplicatively with the number of players. That decay is itself a real
//     signal and worth showing.
//
// KNOWN LIMITATIONS — read these before treating any output here as considered.
//
//   · The size recommendation is not a chosen size. Measured over the in-scope
//     tournaments, 93% of recommendations land on the smallest rung (31%) or the
//     largest (62%) — only 3 of 45 pick anything in between — and "largest iff
//     hero's equity against the callers exceeds 50%" predicts 84% of the choices
//     on its own. The model applies an equity threshold and then goes to an
//     endpoint. Read "bet a third of the pot" as "bet small here", not as a
//     sizing, and do not read the ladder as though it were searched.
//   · It cannot say "check anyway". Since EV(check) = showdown + r·max(0, EV(bet)
//     − showdown), the sign of the edge turns only on whether the best bet beats
//     raw showdown value. Pot control, range protection and keeping a
//     bluff-catching range intact are all outside the model, so it will never
//     recommend checking a hand that shows an immediate profit from betting.
//   · The fold frequencies are assumed, not solved, and per decision they predict
//     about as well as a constant — see the numbers on SIZE_EXPONENT. That is why
//     this source is capped at `debatable`, and why the cap must stay.
import type { VillainSpec } from './equityWorker'
import { classify, type HandClass } from './postflopRange'
import { COMBOS } from './preflopEquity'
import { debatableBandFor, type Solution, type SolutionAction } from './solution'

/**
 * How often each class of hand continues against a POT-SIZED bet.
 *
 * Any pair defends far more than theory says because at these stakes a pair is
 * a hand people simply do not release; air defends a little because some of it
 * is a busted draw with a card to come. The same reasoning, and the same
 * deliberate looseness, as the weights in postflopRange.ts.
 */
const DEFEND: Record<HandClass, number> = {
  monster: 0.98,
  twoPair: 0.95,
  flushDraw: 0.80,
  pair: 0.72,
  openEnded: 0.68,
  gutshot: 0.38,
  // Everyone holds the board's two pair, so it is a kicker contest, not a hand.
  // It sits just above boardPairOnly — a live kicker is worth something — and
  // nowhere near real two pair, which is the whole reason the class exists.
  boardTwoPair: 0.30,
  boardPairOnly: 0.22,
  air: 0.10,
}

/**
 * The share of each class that never folds, whatever the size.
 *
 * Without these the exponential decays every class toward zero, so a large
 * enough bet folds out literally everything — including hands that have the
 * board crushed. That is not a rounding error, it is the single biggest way this
 * model can be gamed: an unbounded fold frequency makes an enormous overbet look
 * like free money, and the estimator will happily recommend shoving seven times
 * the pot with 6% equity because it believes 93% of hands give up.
 *
 * A monster is never folding. A pair folds to a big enough bet most of the time
 * but not always. Air is gone, save for the fraction that turns into a bluff-
 * raise or a hero call, which this model does not otherwise represent at all.
 */
const NEVER_FOLDS: Record<HandClass, number> = {
  monster: 0.9,
  twoPair: 0.75,
  flushDraw: 0.08,
  pair: 0.2,
  openEnded: 0.06,
  gutshot: 0.02,
  boardTwoPair: 0.03,
  boardPairOnly: 0.01,
  air: 0.005,
}

/** The size the DEFEND table is quoted at, in pots. */
const REFERENCE_BET = 0.45

/**
 * The largest bet, as a multiple of pot, this model will price.
 *
 * Set to the edge of the observed data — the fold buckets run out at 125% of
 * pot, and everything past that rests on 31 decisions the fit deliberately
 * excludes. This constant existed to stop the model pricing sizes it has no
 * grounds for and, at 2.5, was not doing it: a 195%-pot river shove was being
 * scored on an extrapolated 50% fold frequency, which is to say the model
 * believed half the field calls a two-times-pot river shove. Nobody does. With a
 * near-nut hand on the other side, that single number was worth a fabricated
 * 55bb, the largest error anywhere in the output.
 *
 * Hero can of course still be all-in for more than this; the model simply
 * declines to have an opinion about it and prices the largest size it can
 * defend. That is the whole job of the constant, so it is now set where the
 * evidence actually stops rather than where the curve stays finite.
 */
const MAX_PRICED_POT_FRACTION = 1.25

/**
 * How sharply the continue frequency responds to bet size.
 *
 * Read the numbers below before changing anything here, and especially before
 * lifting the verdict ceiling in solution.ts. An earlier version of this comment
 * overstated the evidence badly, and the ceiling is the only thing standing
 * between that overstatement and the user being told he was wrong.
 *
 * The population: every postflop decision facing a bet, across the histories,
 * **excluding hero**. Hero was 94 of the 453 raw rows and folds 36.2% where
 * opponents fold 55.7% — he is the player this model exists to predict responses
 * *to*, so his own folds never belonged in it, and pooling him in dragged the
 * level down about 4 points.
 *
 *     bet size        ≤35%  35-60%  60-85%  85-125%   >125%
 *     n                 86     115      94       32      32
 *     observed fold  53.5%   51.3%   57.4%    59.4%   68.8%
 *     ±1 s.e.          5.4     4.7     5.1      8.7     8.2
 *     this model       50%     55%     58%      60%     63%
 *
 * What is well evidenced: **the level, ≈56%**. This field folds to a bet far
 * more often than minimum defence frequency permits, and that gap is about 4
 * standard errors — real, but nothing like the "twenty times" an earlier draft
 * of this comment claimed.
 *
 * What is NOT: **the slope**. The size effect is 52.2% at ≤60% pot against 60.1%
 * above it — 7.9 points, z = 1.49, **p ≈ 0.14**, which is no effect at all by any
 * usual standard. And per decision the fitted curve barely improves on simply
 * predicting the overall fold rate: Brier 0.2450 against 0.2467, a difference in
 * the fourth decimal. It fits the *buckets* well (RMSE 3.2 points against 6.5 for
 * the previous constants) and predicts *individual decisions* no better than a
 * constant. Both statements are true and the second is the one that matters when
 * deciding how much to trust an individual EV number.
 *
 * Nothing here is controlled for board texture, position, street or player, and
 * it cannot be at this sample size — 359 opponent decisions over 61 opponents,
 * with the busiest five supplying 35% of them. A curve resting substantially on
 * five people should be described as such.
 *
 * So: the slope is kept because its sign matches both theory and the point
 * estimate, and because the model needs *some* size response to choose between
 * sizes at all. It is not kept because the data demanded it. The data is
 * consistent with a flat 56%.
 */
const SIZE_EXPONENT = 0.325

/**
 * How sharply the *composition* of the continuing range shifts with bet size.
 *
 * This is a different question from SIZE_EXPONENT and had been wrongly conflated
 * with it. The observed data constrains how MANY hands continue; it says nothing
 * about WHICH ones do. Driving both from one exponent meant that fitting the
 * flat observed level also flattened the composition, so hero's equity against
 * the callers barely moved with size — 90.2% at a third of the pot against 89.2%
 * at a 193% shove. With nothing pushing back, EV rose monotonically with size and
 * the argmax simply ran to the largest number on offer: 61% of recommendations
 * pinned to the top rung, which is the model running out of road rather than
 * choosing a size.
 *
 * Steeper than the level curve because selection is genuinely sharp even when
 * volume is not: a player calling a pot-sized bet has a much better hand than one
 * calling a third, even in a field where both get called about as often.
 */
const SELECTION_EXPONENT = 1.4

/**
 * Fraction of a bet's edge that checking keeps, per street still to come.
 *
 * The EV identity prices exactly one street, and the two branches are not
 * symmetric about that. The bet branch is complete — they fold now, or the hand
 * reaches showdown now. The check branch is not: checking a set on the turn is
 * not "win the pot at showdown", it is "bet the river instead", and the model was
 * scoring it as the former. Because showdown value is capped at the pot while the
 * bet branch wins pot plus two bets, the error grew with hero's hand strength —
 * which is why every worst case was a set, and why checking one read as an
 * eleven-big-blind blunder.
 *
 * So checking is credited with recovering part of whatever betting would have
 * gained, in proportion to how many chances remain to make that bet: two streets
 * left on the flop, one on the turn, none on the river. `n/(n+1)` is a bound
 * rather than a derivation — delaying a bet costs the times the board or the
 * action takes the opportunity away — and it is applied to the *gain*, not to the
 * output, so it cannot be mistaken for scaling the answer down to taste.
 */
const RETAINED_PER_STREET = (streetsLeft: number) => streetsLeft / (streetsLeft + 1)

/** Repeats per combo when building a weighted range for the sampler. */
const WEIGHT_SCALE = 16

/**
 * Caller counts rarer than this are not simulated.
 *
 * They still carry their probability in the sum, with equity zero — the honest
 * direction to be wrong in, since it can only make betting look worse. At half a
 * percent the branch cannot shift an EV by enough to cross a grading band.
 */
const CALLER_BRANCH_EPS = 0.005

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * Continue probability for one class of hand, at this size, against this player.
 *
 * Exponential in the pressure so the result can never leave [0, 1] and stays
 * monotone: pressure rises with bet size, every DEFEND entry is below 1, so a
 * bigger bet always folds out at least as much. `callDial` above 1 is a station
 * — it lowers the exponent, which raises the continue frequency.
 */
function curve(cls: HandClass, betFraction: number, callDial: number, exponent: number): number {
  const floor = NEVER_FOLDS[cls]
  const pressure = Math.pow(Math.max(betFraction, 0.01) / REFERENCE_BET, exponent)
  // Decay only the part of the class that is willing to fold at all, which keeps
  // DEFEND meaning exactly what it says at a pot-sized bet: at pressure 1 the
  // expression collapses to floor + (1 − floor)·(DEFEND − floor)/(1 − floor).
  const foldable = (DEFEND[cls] - floor) / (1 - floor)
  return clamp01(floor + (1 - floor) * Math.pow(foldable, pressure / Math.max(callDial, 0.2)))
}

/** How often this class continues, on the observed-fitted level curve. */
export function continueProbability(cls: HandClass, betFraction: number, callDial = 1): number {
  return curve(cls, betFraction, callDial, SIZE_EXPONENT)
}

/**
 * Per-combo continue probabilities for one board.
 *
 * The shape comes from the steep selection curve and the *level* from the curve
 * fitted to observed folds: the shape is rescaled until its mean matches. So the
 * number of hands that continue still answers to the data, while which hands
 * they are still answers to the bet size. Clamping at 1 loses mass, so the
 * rescale iterates; four passes land within a fraction of a point.
 */
export function continueProfile(
  bc: BoardClasses,
  betFraction: number,
  callDial = 1
): { probs: number[]; mean: number } {
  const n = bc.classes.length
  if (!n) return { probs: [], mean: 0 }

  let level = 0
  const probs = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    level += curve(bc.classes[i], betFraction, callDial, SIZE_EXPONENT)
    probs[i] = curve(bc.classes[i], betFraction, callDial, SELECTION_EXPONENT)
  }
  level /= n

  const meanOf = () => probs.reduce((a, p) => a + p, 0) / n
  for (let pass = 0; pass < 4; pass++) {
    const mean = meanOf()
    if (mean <= 0) break
    const scale = level / mean
    if (Math.abs(scale - 1) < 1e-6) break
    for (let i = 0; i < n; i++) probs[i] = clamp01(probs[i] * scale)
  }
  return { probs, mean: meanOf() }
}

export interface BoardClasses {
  /** every combo still available, and what each one is on this board */
  combos: [number, number][]
  classes: HandClass[]
}

/**
 * Sort every available combo into its class, once.
 *
 * Classification depends only on the cards, not on the bet size or the read, so
 * doing it per candidate size per opponent would run the hand evaluator a
 * million times over a tournament to get the same answer each time.
 */
export function classifyBoard(board: readonly number[], dead: readonly number[]): BoardClasses {
  const blocked = new Set<number>([...dead, ...board])
  const combos: [number, number][] = []
  const classes: HandClass[] = []
  for (const [a, b] of COMBOS) {
    if (blocked.has(a) || blocked.has(b)) continue
    combos.push([a, b])
    classes.push(classify([a, b], board))
  }
  return { combos, classes }
}

export interface ContinuingRange {
  /** combos repeated in proportion to how often they continue */
  combos: [number, number][]
  /** share of their whole range that does not fold */
  continueFreq: number
}

/**
 * The subset of a range that continues against a bet of this size, weighted by
 * how often each hand continues.
 *
 * This is the piece that stops the model overrating betting. Measuring hero's
 * equity against the opponent's *whole* range in the called branch assumes the
 * hands that fold are still there to be beaten; they are not, and the ones left
 * are the strong ones. Same class of error as simulating a bettor as two random
 * cards, which is already fixed elsewhere in this codebase.
 */
export function continuingRange(
  bc: BoardClasses,
  betFraction: number,
  callDial = 1
): ContinuingRange {
  const { probs, mean } = continueProfile(bc, betFraction, callDial)
  const combos: [number, number][] = []
  for (let i = 0; i < probs.length; i++) {
    const reps = Math.round(probs[i] * WEIGHT_SCALE)
    for (let r = 0; r < reps; r++) combos.push(bc.combos[i])
  }
  return { combos, continueFreq: mean }
}

/**
 * The share of a player's range that continues, without building the combo list.
 *
 * Each folder has their own dial and fold equity is the product over players, so
 * this is needed once per player per size where the weighted range is only
 * needed once per size.
 */
export function continueAggregate(bc: BoardClasses, betFraction: number, callDial: number): number {
  return continueProfile(bc, betFraction, callDial).mean
}

/**
 * Probability that every opponent who *can* fold does.
 *
 * Zero, not one, for an empty list. An empty list means nobody left has chips
 * behind — everyone still in is already all-in — so there is no fold equity to
 * be had, and the empty product's mathematical answer of 1 would claim hero
 * takes the pot uncontested against players who cannot fold.
 */
export function probAllFold(pFolds: readonly number[]): number {
  if (pFolds.length === 0) return 0
  return pFolds.reduce((acc, p) => acc * clamp01(p), 1)
}

/**
 * P(exactly k of them call), for k = 0…n.
 *
 * Each opponent calls independently at their own rate, so the count is
 * Poisson-binomial and this is the exact distribution, built by folding one
 * player in at a time.
 *
 * It replaces a `Math.round` of the expected number of callers, which was not
 * merely imprecise — it moved the answer. Rounding snapped k from 2 to 1 between
 * two adjacent bet sizes, and hero's equity against "the callers" jumped 26% to
 * 44% purely because it was suddenly being measured against one opponent instead
 * of two. That fabricated a 1.25bb edge and with it a `mistake` verdict on a
 * hand where the exact mixture prefers checking.
 */
export function callerDistribution(continueProbs: readonly number[]): number[] {
  let dist = [1]
  for (const q of continueProbs) {
    const p = clamp01(q)
    const next = new Array<number>(dist.length + 1).fill(0)
    for (let k = 0; k < dist.length; k++) {
      next[k] += dist[k] * (1 - p)
      next[k + 1] += dist[k] * p
    }
    dist = next
  }
  return dist
}

export interface BetEVInput {
  pot: number
  bet: number
  /** P(exactly k callers), k = 0…n. Index 0 is everybody folding. */
  callerDist: readonly number[]
  /** hero's equity against exactly k callers, indexed by k. Index 0 is unused. */
  eqByCallers: readonly number[]
  /** hero's equity against the already-all-in players; null when there are none */
  eqVsAllIn: number | null
}

/**
 * Expected chips hero takes out of the middle, minus what betting costs.
 *
 * Every caller count is priced on its own terms and weighted by how likely it
 * is, rather than one representative count standing in for the lot. With a
 * single opponent the sum has exactly two terms and collapses to the plain
 * identity `pFold·P + (1−pFold)·[eq·(P+2b) − b]`.
 */
export function betEV(i: BetEVInput): number {
  // Everyone with chips folds. Hero's bet is uncalled and comes straight back,
  // but anyone already all-in is still contesting the pot and has to be beaten.
  const foldBranch = i.eqVsAllIn == null ? i.pot : i.eqVsAllIn * i.pot
  let ev = (i.callerDist[0] ?? 0) * foldBranch
  for (let k = 1; k < i.callerDist.length; k++) {
    const p = i.callerDist[k]
    if (!p) continue
    // every caller matches, so the pot grows by hero's bet plus one per caller
    ev += p * ((i.eqByCallers[k] ?? 0) * (i.pot + (k + 1) * i.bet) - i.bet)
  }
  return ev
}

/**
 * What checking is worth: showdown value now, plus the part of the bet's edge
 * that is still available on a later street.
 *
 * Checking is not "give up". The previous version priced it as showdown value
 * alone, which is only true on the river — everywhere else checking a hand worth
 * betting means betting it one street later. That omission was not a uniform
 * error either: showdown value is capped at the pot while the bet branch wins
 * pot plus two bets, so the gap widened with hero's hand strength, and every
 * worst offender was a set. Checking one on the turn scored as a 17.7bb blunder.
 *
 * `streetsLeft` is 2 on the flop, 1 on the turn, 0 on the river, and on the
 * river this reduces exactly to the old showdown-only figure — which is correct
 * there, because there is no later street to bet.
 */
export function checkEV(
  pot: number,
  eqVsRange: number,
  boardLen: number,
  bestBetEV: number
): number {
  const showdown = Math.min(pot, Math.max(0, eqVsRange) * pot)
  const streetsLeft = Math.max(0, Math.min(2, 5 - boardLen))
  const gain = Math.max(0, bestBetEV - showdown)
  return showdown + RETAINED_PER_STREET(streetsLeft) * gain
}

export interface BetCandidate {
  /** chips */
  bet: number
  label: string
  /** bet as a fraction of the pot */
  fraction: number
  /** chance every opponent with chips behind folds */
  pAllFold: number
  /** hero's equity against the hands that call, averaged over how many do */
  eqVsCallers: number
  /** expected number of callers, given at least one — fractional on purpose */
  callers: number
  /** expected chips */
  ev: number
  allIn: boolean
}

export interface FoldEquityOpponent {
  name: string
  /** chips behind — zero or less means already all-in */
  stack: number
  /** >1 calls more than the field. See OpponentRead.callDial. */
  callDial: number
  /** whether a per-player read backed the dial, for honest labelling */
  read: boolean
}

export interface FoldEquitySpot {
  pot: number
  bbSize: number
  board: number[]
  hero: [number, number]
  heroStack: number
  /** everyone still live who is not hero */
  opponents: FoldEquityOpponent[]
  /** hero equity as the hand stands, used for the check baseline */
  eqVsRange: number
}

export interface FoldEquityEstimate {
  candidates: BetCandidate[]
  best: BetCandidate
  evCheck: number
  /** bb the best bet beats checking by. Negative means checking wins. */
  edgeBB: number
  /** opponents with chips behind — the only ones fold equity applies to */
  folders: FoldEquityOpponent[]
  /** opponents already all-in, who cannot fold */
  allInCount: number
  /** hero's equity against the all-in players alone, when there are any */
  eqVsAllIn: number | null
  pot: number
  bbSize: number
}

/**
 * Bet sizes worth pricing.
 *
 * Three, not a sweep: this is a review tool telling a human what to have done,
 * and "somewhere around half pot" is as precise as the underlying model earns.
 * Capped at what the deepest opponent can actually call, because chips nobody
 * can match buy no fold equity and win no showdown.
 */
const SIZE_LADDER: [number, string][] = [
  [1 / 3, 'a third of the pot'],
  [0.5, 'half pot'],
  [0.75, 'three-quarter pot'],
  [1, 'pot'],
]

export function betCandidates(pot: number, heroStack: number, maxCallable: number): { bet: number; label: string; allIn: boolean }[] {
  const shove = Math.min(heroStack, maxCallable)
  if (shove <= 0) return []
  const out: { bet: number; label: string; allIn: boolean }[] = []
  for (const [frac, label] of SIZE_LADDER) {
    // whole chips — these amounts are shown to the user as a size to have bet
    const bet = Math.round(pot * frac)
    // a size that is really a shove is not a separate option
    if (bet > 0 && bet < shove * 0.95) out.push({ bet, label, allIn: false })
  }
  // All-in is offered only when it is a size the fold curve was fitted for.
  // Beyond that the model has no grounds, and the alternative — inventing a
  // "2.5x pot" recommendation nobody would ever make — is worse than declining:
  // it pins the answer to the edge of the calibrated domain and calls it advice.
  if (shove <= pot * MAX_PRICED_POT_FRACTION) out.push({ bet: shove, label: 'all-in', allIn: true })
  return out
}

/**
 * Price checking against a few bet sizes and return the best line.
 *
 * The equity sims are injected rather than imported so that the browser and the
 * precompute runner can share this logic exactly while keeping their own
 * plumbing — one posts to a Web Worker, the other runs inline with a fixed seed.
 * A second copy of this reasoning living in server/analyze.mjs is precisely the
 * drift that has broken this codebase before.
 *
 * Returns null when there is no bet to price: no opponent with chips behind
 * means no fold equity, and the spot falls back to the equity-versus-price
 * reasoning it has always used.
 */
export async function estimateFoldEquity(
  spot: FoldEquitySpot,
  equity: (villains: VillainSpec[], tag: string) => Promise<number>
): Promise<FoldEquityEstimate | null> {
  const folders = spot.opponents.filter(o => o.stack > 0)
  const allIn = spot.opponents.filter(o => o.stack <= 0)
  if (folders.length === 0) return null
  if (spot.pot <= 0 || spot.heroStack <= 0) return null

  const maxCallable = Math.max(...folders.map(o => o.stack))
  const sizes = betCandidates(spot.pot, spot.heroStack, maxCallable)
  if (!sizes.length) return null

  // Hero must still beat anyone already all-in even in the branch where
  // everybody who can fold does.
  const eqVsAllIn =
    allIn.length > 0
      ? await equity(
          Array.from({ length: allIn.length }, () => ({ random: true as const })),
          'allin'
        )
      : null

  const bc = classifyBoard(spot.board, spot.hero)
  const candidates: BetCandidate[] = []
  for (const s of sizes) {
    const fraction = s.bet / spot.pot
    const continues = folders.map(o => continueAggregate(bc, fraction, o.callDial))
    const callerDist = callerDistribution(continues)

    // One continuing range per opponent would be more faithful, but hero's
    // equity has to be measured against all callers at once; the dials are
    // averaged so one range can stand for the field hero is up against.
    const dial = folders.reduce((a, o) => a + o.callDial, 0) / folders.length
    const cont = continuingRange(bc, fraction, dial)
    if (!cont.combos.length) continue

    // One sim per caller count that can actually happen. Branches too rare to
    // move the answer are skipped rather than simulated — with a single
    // opponent, the common case, that is one sim, exactly as before.
    const pct = Math.round(fraction * 100)
    const eqByCallers: number[] = [0]
    for (let k = 1; k < callerDist.length; k++) {
      if (callerDist[k] < CALLER_BRANCH_EPS) {
        eqByCallers[k] = 0
        continue
      }
      eqByCallers[k] = await equity(
        [
          ...Array.from({ length: k }, () => ({ combos: cont.combos })),
          ...Array.from({ length: allIn.length }, () => ({ random: true as const })),
        ],
        `c${pct}k${k}`
      )
    }

    // Reported figures are conditioned on somebody calling, which is the branch
    // a reader is picturing when they see "when called you win X%".
    const pCalled = 1 - callerDist[0]
    let eqVsCallers = 0
    let callers = 0
    if (pCalled > 0) {
      for (let k = 1; k < callerDist.length; k++) {
        eqVsCallers += (callerDist[k] / pCalled) * eqByCallers[k]
        callers += (callerDist[k] / pCalled) * k
      }
    }

    candidates.push({
      bet: s.bet,
      label: s.label,
      fraction,
      pAllFold: callerDist[0],
      eqVsCallers,
      callers,
      ev: betEV({ pot: spot.pot, bet: s.bet, callerDist, eqByCallers, eqVsAllIn }),
      allIn: s.allIn,
    })
  }
  if (!candidates.length) return null

  // The argmax over sizes is unaffected by the baseline — every candidate is
  // measured against the same check — so picking the best bet first and pricing
  // the check against it is not circular.
  const best = candidates.reduce((a, b) => (b.ev > a.ev ? b : a))
  const evCheck = checkEV(spot.pot, spot.eqVsRange, spot.board.length, best.ev)
  return {
    candidates,
    best,
    evCheck,
    edgeBB: spot.bbSize ? (best.ev - evCheck) / spot.bbSize : 0,
    folders,
    allInCount: allIn.length,
    eqVsAllIn,
    pot: spot.pot,
    bbSize: spot.bbSize,
  }
}

/**
 * Should this estimate actually change the advice?
 *
 * Read from the grader rather than declared next to it. Two constants that
 * happen to be equal drift the moment somebody edits one, and the failure is
 * silent and one-sided: raise only this one and a spot below it prints no "you
 * missed a bet" while the grader still marks the verdict down, leaving a
 * downgrade on screen with nothing to explain it. Below the band the headline
 * says check and the grade says good; above it both say bet.
 */
export const BET_EDGE_BB = debatableBandFor('ev-estimate')

export function recommendsBet(est: FoldEquityEstimate): boolean {
  return est.edgeBB >= BET_EDGE_BB
}

/**
 * The bet is ahead, but by less than this model can tell from its own error.
 *
 * Not the same as "checking is better", and the difference is the whole point:
 * between zero and the band the arithmetic favours betting and the model simply
 * cannot back it. Saying "betting does not pay here" in that range contradicts
 * the EV printed beside it — a number this app computed and then denied. So the
 * band gets its own answer: debatable, with the edge quoted and its weakness
 * stated, rather than a recommendation in either direction.
 */
export function isMarginalBet(est: FoldEquityEstimate): boolean {
  return est.edgeBB > 0 && est.edgeBB < BET_EDGE_BB
}

/**
 * Above this many big blinds the edge is described, not quoted.
 *
 * A large edge is almost entirely a statement about the assumed fold frequency,
 * and that frequency is the part of this model with the least behind it: per
 * decision it predicts about as well as a constant, and on the river — where the
 * biggest numbers appear, because there is no later street to recover value —
 * it rests on 54 observations whose difference from flop and turn does not reach
 * significance (p ≈ 0.24). Re-pricing the worst case at the observed river fold
 * rate rather than the pooled one roughly halves it.
 *
 * There is not enough data to fit a river-specific level, and fitting one to 54
 * rows would be inventing precision rather than measuring it. So the honest move
 * is to stop claiming the decimal: past this point the model can support "clearly
 * better" and cannot support "34.62bb better". Printing the latter to a competent
 * player who knows it is wrong costs more trust than the whole feature earns.
 */
export const EDGE_PRECISION_BB = 5

/** Whether the edge is small enough for the figure itself to mean something. */
export function edgeIsPrecise(est: FoldEquityEstimate): boolean {
  return Math.abs(est.edgeBB) < EDGE_PRECISION_BB
}

/**
 * The estimate as a Solution, so it grades and renders through the same path as
 * everything else. Checking is the baseline at 0 and the bet carries the edge.
 */
export function solutionFromFoldEquity(est: FoldEquityEstimate): Solution {
  const bet = recommendsBet(est)
  // Inside the band nothing is preferred. Marking the check as the line while
  // the EV beside it favours the bet is how the coach ended up telling him to
  // check a spot it had just priced as +0.59bb for betting. Frequencies here are
  // read as "the line this model would take", and in the band it has none.
  const marginal = isMarginalBet(est)
  const prefer = (chosen: boolean) => (marginal ? 0 : chosen ? 1 : 0)
  const edgeOf = (ev: number) => (est.bbSize ? (ev - est.evCheck) / est.bbSize : 0)

  // Both aggressive rungs are listed, not just the winning one. gradeAction
  // matches on the action hero actually took, so a solution naming only `shove`
  // finds no entry for a hero who bet — it then reports `graded: false` and the
  // caller silently falls back to grading on the chart's tone. Same arithmetic,
  // opposite verdict, decided by which rung happened to win.
  const bestRaise = est.candidates.filter(c => !c.allIn).reduce<BetCandidate | null>(
    (a, c) => (!a || c.ev > a.ev ? c : a),
    null
  )
  const shove = est.candidates.find(c => c.allIn) ?? null

  const actions: SolutionAction[] = []
  if (bestRaise) {
    actions.push({ action: 'bet', frequency: prefer(bet && !est.best.allIn), ev: edgeOf(bestRaise.ev) })
  }
  if (shove) {
    actions.push({ action: 'shove', frequency: prefer(bet && est.best.allIn), ev: edgeOf(shove.ev) })
  }
  actions.push({ action: 'check', frequency: prefer(!bet), ev: 0 })

  return {
    source: 'ev-estimate',
    note:
      'EV arithmetic over assumed fold frequencies — a real number resting on a ' +
      'model of how often they fold, not a solve. Never grades worse than debatable.',
    actions,
  }
}

/** Human-readable reasons this bet is or is not worth making. */
export function explainFoldEquity(est: FoldEquityEstimate): string[] {
  const out: string[] = []
  const b = est.best
  const pct = (v: number) => `${Math.round(v * 100)}%`
  const names = est.folders.map(f => f.name).join(' and ')

  // `callers` is an expectation over the calling subsets, so it is fractional by
  // design — and with a single opponent who can call it lands on
  // 1.0000000000000002 rather than 1. Round it for display, and only mention it
  // at all when it is genuinely more than one caller: "(1.0 of them)" is noise,
  // and the raw float was reaching the user.
  const multiway = b.callers > 1.05
  out.push(
    `Betting ${b.label} (${(b.fraction * 100).toFixed(0)}% pot): ${names} ` +
      `${est.folders.length > 1 ? 'all fold' : 'folds'} ${pct(b.pAllFold)} of the time, and when ` +
      `called you win ${pct(b.eqVsCallers)} against the hands that continue` +
      `${multiway ? ` (on average ${b.callers.toFixed(1)} of them at this size)` : ''}.`
  )
  if (est.allInCount > 0) {
    out.push(
      `${est.allInCount} opponent${est.allInCount > 1 ? 's are' : ' is'} already all-in and cannot ` +
        `fold — no fold equity against ${est.allInCount > 1 ? 'them' : 'them'}, and you still have to ` +
        `beat ${est.allInCount > 1 ? 'them' : 'them'}${
          est.eqVsAllIn != null ? ` (${pct(est.eqVsAllIn)} to do so)` : ''
        }. Folding the rest out isolates the pot.`
    )
  }
  if (est.folders.length > 1) {
    out.push(
      `Fold equity compounds: each of the ${est.folders.length} players with chips has to fold ` +
        `independently, which is why it drops off so fast multiway.`
    )
  }
  const read = est.folders.filter(f => f.read)
  if (read.length) {
    // A dial sitting on 1 is a player who was measured and came out ordinary.
    // That is a real read and worth saying, but calling it "folds more than the
    // field" would be a claim the measurement does not make.
    const how = (f: FoldEquityOpponent) =>
      Math.abs(f.callDial - 1) < 0.02
        ? 'plays about like the field'
        : f.callDial > 1
          ? 'calls more than the field'
          : 'folds more than the field'
    // Naming them in a prefix and again in each clause produced
    // "Adjusted for SLOW_RED_FOX — SLOW_RED_FOX folds more than the field".
    out.push(
      read.length === 1
        ? `Adjusted for the read: ${read[0].name} ${how(read[0])}.`
        : `Adjusted for reads: ${read.map(f => `${f.name} ${how(f)}`).join('; ')}.`
    )
  }
  return out
}
