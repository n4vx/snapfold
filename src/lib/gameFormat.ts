// Which game a hand is, and whether this app's charts describe it.
//
// Snapfold's ranges, benchmarks, leak flags and focus targets started as 6-max
// tournament poker and nothing enforced it, so cash hands, 8-max hands and 3/4-max
// expresso hands were pooled into the dashboard numbers, into the leak finder, and
// into the targets the coach scores against. Four different games averaged into one
// player. Separating them was the first fix.
//
// 8-max is no longer one of the strangers. It has its own position ladder (UTG,
// UTG+1 and LJ are real seats there, not names for the same seat), its own opening
// and push charts, and its own reg benchmarks — see gto.ts and BENCH below. What it
// must never do is share a *pool* with 6-max: full ring opens tighter, so averaging
// the two produces a player who is neither.
//
// Expressos are no longer strangers either, and the reason is the same one cash
// turned out to have: the grading was already happening. Three-handed hypers are
// shove-or-fold within a few levels, and lib/nashSpot.ts has been solving those
// spots exactly — no chart involved, no format gate — for every hand in the
// history. What was missing was never the analysis. It was a screen that showed
// it and a benchmark to read it against.
//
// ——— Two ideas live here, and they are not the same idea ———
//
// A FORMAT is a chart pool: the set of hands that share correct answers. Seat
// count decides it, because seat count is what moves the ranges.
//
// A GAME is what he sat down to play — cash, tournaments, expressos. It is the
// axis the whole app rotates on, because it is the axis he thinks on: "how am I
// running in expressos" is one question, and pooling it with his MTTs answers a
// question nobody asked.
//
// They are INDEPENDENT axes, and the first attempt at this got that wrong by
// deriving the game from the format — which is to say, from the seat count. That
// produced a straightforwardly false claim: "TRIDENT SPACE KO", a 795-player
// knockout MTT that happens to deal on 3-max tables, was filed as an expresso
// because it had three seats. Its summary says `Mode : tt`, `Registered players
// : 795`, and it has late registration. A real Expresso says `Mode : sng` and
// `Registered players : 3`.
//
// So a game can hold several formats and a format can appear in several games.
// A 3-max MTT is a tournament (game) played on a 3-handed table (format): it
// belongs in the tournament bankroll and it wants 3-handed ranges. Both are true
// at once, and only orthogonal axes can say so.
import type { Hand } from './types'

export type GameFormat = 'mtt6' | 'mtt8' | 'short' | 'cash'

export interface FormatInfo {
  key: GameFormat
  label: string
  /** Why it is its own game, in the words the app uses to explain itself. */
  note: string
}

export const FORMATS: Record<GameFormat, FormatInfo> = {
  mtt6: {
    key: 'mtt6',
    label: '6-max tournaments',
    note: 'Six seats: UTG, HJ, CO, BTN and the blinds. Charts and benchmarks below are the 6-max set.',
  },
  mtt8: {
    key: 'mtt8',
    label: '8-max tournaments',
    note: 'Full ring: two more seats to act through, so UTG and UTG+1 open tighter than any 6-max seat and the reg benchmarks sit a few points lower.',
  },
  short: {
    key: 'short',
    // Not "Expressos" — this pool is a table size, and a 3-max table turns up in
    // scheduled MTTs as well as in expressos. Naming it after one of the games
    // that uses it is what made the seat count look like it decided the game.
    label: '3 & 4-handed tables',
    note: '3-max and 4-max. Everything is wider and shallower — 6-max ranges are the wrong frame, not a rough guide. Preflop, the shove/fold spots here are solved exactly rather than read off a chart.',
  },
  cash: {
    key: 'cash',
    label: 'Cash games',
    note: 'Always 100bb, no ante, no ICM, no pay jumps — so the same opening charts apply, but regs raise and 3-bet a few points more than in a tournament. And every pot is raked, which no chart here accounts for.',
  },
}

export const FORMAT_ORDER: GameFormat[] = ['mtt6', 'mtt8', 'short', 'cash']

/**
 * The formats this app has charts, benchmarks and focus targets for.
 *
 * Cash joined them once it was measured rather than assumed. It had been kept
 * out on the grounds that "grading a hand against a chart built for another game
 * is worse than not grading it" — sound, except the charts turned out not to be
 * built for another game: with no stack depth in them they are 100bb charts, and
 * 100bb without ICM is a cash game. Meanwhile the exclusion was not preventing
 * anything, because the grader had been reading cash hands against those same
 * charts the whole time without saying so. The rule was right and it was being
 * enforced in the one place it did no good.
 *
 * 3-max and 4-max joined last, and by a different door. No chart here describes
 * them and none was written — instead they are graded by the thing that actually
 * decides a 25bb three-handed pot, which is the exact shove/fold equilibrium in
 * lib/pushfold.ts. That solver needs no chart and knows no format; it takes the
 * stacks and the seats as they were and solves them. It had been running on
 * these hands all along with nowhere to report to. See lib/pushfoldStats.ts.
 */
export const MODELLED_FORMATS: GameFormat[] = ['mtt6', 'mtt8', 'short', 'cash']

/**
 * Table size decides the tournament bucket, never the tournament's name.
 *
 * Winamax calls the 3-max hypers "Expresso" and renames its 4-max series
 * regularly; seat counts do not change. `maxSeats` is what the hand history
 * states and what actually changes the correct ranges.
 */
export function formatOf(hand: Pick<Hand, 'gameType' | 'maxSeats'>): GameFormat {
  if (hand.gameType !== 'tournament') return 'cash'
  const seats = hand.maxSeats ?? 6
  if (seats <= 4) return 'short'
  if (seats >= 7) return 'mtt8'
  return 'mtt6'
}

/** True when this app's charts and benchmarks actually describe the hand. */
export const isModelled = (hand: Pick<Hand, 'gameType' | 'maxSeats'>): boolean =>
  MODELLED_FORMATS.includes(formatOf(hand))

/** Hands of one format, for a view that grades one pool at a time. */
export const handsInFormat = <T extends Pick<Hand, 'gameType' | 'maxSeats'>>(
  hands: T[],
  format: GameFormat
): T[] => hands.filter(h => formatOf(h) === format)

/** Count by format, so a view can say out loud what it left out. */
export function tallyFormats(hands: Pick<Hand, 'gameType' | 'maxSeats'>[]): Record<GameFormat, number> {
  const out: Record<GameFormat, number> = { mtt6: 0, mtt8: 0, short: 0, cash: 0 }
  for (const h of hands) out[formatOf(h)]++
  return out
}

/**
 * What a graded view is not showing. Nothing, now — and that is worth keeping.
 *
 * This used to read "excludes 396 expresso hands", which was the app admitting
 * it pooled a third of his sessions into a number it then declined to grade.
 * Every format has a home now: three games in the top bar, and inside each one
 * the chart pools that genuinely differ.
 *
 * The function stays because the rule it enforces is the valuable part. The day
 * a format is added without a bench or a solver behind it, this is what says so
 * on screen instead of letting it vanish into an average. Returns null while
 * every format is accounted for, so the caller drops the line rather than
 * printing "excluding 0 hands".
 */
export function excludedNote(hands: Pick<Hand, 'gameType' | 'maxSeats'>[]): string | null {
  const t = tallyFormats(hands)
  const orphans = FORMAT_ORDER.filter(f => t[f] > 0 && !MODELLED_FORMATS.includes(f))
  if (!orphans.length) return null
  const n = orphans.reduce((sum, f) => sum + t[f], 0)
  return `Excludes ${n} ${orphans.map(f => FORMATS[f].label.toLowerCase()).join(' and ')} hands — nothing here describes them yet.`
}

// ——— Games: the axis the app rotates on ———

/**
 * What he sat down to play.
 *
 * Three, because three is how many he plays. He says it himself: expressos are
 * technically tiny tournaments and they play nothing like one, so they are their
 * own game here rather than a footnote inside the tournament numbers.
 */
export type Game = 'mtt' | 'expresso' | 'cash'

export interface GameInfo {
  key: Game
  label: string
  /** Singular, for "Bankroll — one expresso". */
  one: string
  /** What this game is, in a line, where the dashboard needs to say it. */
  note: string
}

export const GAMES: Record<Game, GameInfo> = {
  mtt: {
    key: 'mtt',
    label: 'Tournaments',
    one: 'tournament',
    note: 'Scheduled multi-table tournaments — a pay ladder, an ante, and a stack that has to last. Some of them deal 3 or 4 handed, which changes the ranges but not the game.',
  },
  expresso: {
    key: 'expresso',
    label: 'Expressos',
    one: 'expresso',
    note: 'Three-handed hyper sit-and-gos — three players, one table, a prize multiplier drawn before the cards. Twenty-five big blinds to start and blinds that climb every three minutes, so the game is shove-or-fold almost immediately, and that part is solved exactly rather than looked up on a chart.',
  },
  cash: {
    key: 'cash',
    label: 'Cash',
    one: 'cash session',
    note: 'Always 100bb, no ante, no ICM, no pay jumps. Every pot is raked, which no chart here accounts for.',
  },
}

/** Tournaments first: it is four fifths of what he has played. */
export const GAME_ORDER: Game[] = ['mtt', 'expresso', 'cash']

/**
 * Winamax calls its three-handed hyper sit-and-gos Expressos, and says so.
 *
 * The name is the signal here, which is the exact opposite of the rule directly
 * above `formatOf` — and both are right, because they answer different
 * questions. Seat count decides the *ranges*, because seat count is what moves
 * them. It cannot decide the *game*, because a table size is not a game:
 * "TRIDENT SPACE KO" deals three-handed and is a 795-player knockout MTT with
 * late registration, and the app called it an expresso for exactly as long as
 * seats were allowed to answer this question.
 *
 * The structural truth lives in the tournament summary — `Mode : sng` and
 * `Registered players : 3` for an Expresso, `Mode : tt` and 795 for the MTT —
 * and it is better evidence than any name. It is not used here for one practical
 * reason: a tournament still running has no summary at all, and that is exactly
 * when he is most likely to be looking at it. A hand always knows its own
 * tournament's name. If Winamax ever ships a scheduled MTT with "Expresso" in
 * its title, parse `Mode` in server/parser.mjs and prefer it where it exists.
 */
// GGPoker's name for the same thing is Spin & Gold.
const EXPRESSO = /expresso|spin ?(?:&|and) ?gold/i

/**
 * What game this hand is — what he sat down to play.
 *
 * Independent of formatOf on purpose. A 3-max MTT is `mtt` here and `short`
 * there: a tournament, dealt three-handed. Both facts are true and the app needs
 * both — one decides which bankroll it counts towards, the other which ranges it
 * is graded against.
 */
export function gameOf(hand: Pick<Hand, 'gameType' | 'tournamentName'>): Game {
  if (hand.gameType !== 'tournament') return 'cash'
  return EXPRESSO.test(hand.tournamentName ?? '') ? 'expresso' : 'mtt'
}

/** Hands of one game, for the app rotating onto it. */
export const handsInGame = <T extends Pick<Hand, 'gameType' | 'tournamentName'>>(
  hands: T[],
  game: Game
): T[] => hands.filter(h => gameOf(h) === game)

/**
 * Count by game, so the picker can say how much of each there is.
 *
 * Counted directly rather than summed out of tallyFormats, which is how it used
 * to work and could not survive the two axes coming apart — a 3-max MTT would
 * have been added to whichever game owned the `short` pool.
 */
export function tallyGames(hands: Pick<Hand, 'gameType' | 'tournamentName'>[]): Record<Game, number> {
  const out: Record<Game, number> = { mtt: 0, expresso: 0, cash: 0 }
  for (const h of hands) out[gameOf(h)]++
  return out
}

/**
 * The chart pools actually present in this set of hands, in tab order.
 *
 * Read off the hands rather than declared per game. A static list would have to
 * guess which table sizes a game can turn up in, and it would guess wrong the
 * first time he plays a 4-max MTT — which he has. If the hands are there, the
 * pool is there.
 */
export const poolsIn = (hands: Pick<Hand, 'gameType' | 'maxSeats'>[]): GradedFormat[] => {
  const t = tallyFormats(hands)
  return FORMAT_ORDER.filter(f => t[f] > 0 && isGraded(f)) as GradedFormat[]
}

/**
 * The game to open on: whichever he has played most.
 *
 * A fixed default would open the app on an empty screen for anyone whose main
 * game is not the one hard-coded, and an empty screen reads as "no data" rather
 * than as "wrong tab". Ties go to GAME_ORDER.
 */
export function busiestGame(hands: Pick<Hand, 'gameType' | 'tournamentName'>[]): Game {
  const t = tallyGames(hands)
  return GAME_ORDER.reduce((best, g) => (t[g] > t[best] ? g : best), GAME_ORDER[0])
}

/** True for a string that names a game — for reading one back out of a URL. */
export const isGame = (s: string | null | undefined): s is Game =>
  s === 'mtt' || s === 'expresso' || s === 'cash'

// ——— Reg benchmarks, per format ———

export interface Band {
  key: 'vpip' | 'pfr' | 'threeBet' | 'wtsd' | 'wsd' | 'af'
  lo: number
  hi: number
  axis: [number, number]
  note: string
  over: string
  under: string
}

/**
 * Where a winning reg sits in each format, and how wide a plausible axis is.
 *
 * `over` and `under` name the direction in the language he would use, so the row
 * reads as a sentence rather than as a number next to another number.
 *
 * Full ring is not 6-max with a smaller number. Two extra seats to act through
 * means fewer hands are playable at all, so VPIP and PFR drop together and the
 * gap between them stays about the same; postflop, once money is in, the same
 * showdown numbers describe a reg in either game, so WTSD/WSD/AF do not move.
 */
export const BENCH: Record<'mtt6' | 'mtt8' | 'short' | 'cash', Band[]> = {
  mtt6: [
    { key: 'vpip', lo: 22, hi: 26, axis: [0, 60], note: 'regs 22–26%', over: 'loose', under: 'tight' },
    { key: 'pfr', lo: 17, hi: 21, axis: [0, 50], note: 'regs 17–21%', over: 'aggressive', under: 'passive' },
    { key: 'threeBet', lo: 6, hi: 9, axis: [0, 22], note: 'regs 6–9%', over: 'aggressive', under: 'passive' },
    { key: 'wtsd', lo: 27, hi: 32, axis: [0, 60], note: 'regs 27–32%', over: 'sticky', under: 'folds too much' },
    { key: 'wsd', lo: 48, hi: 56, axis: [0, 80], note: 'regs ~52%', over: 'strong', under: 'weak holdings' },
    { key: 'af', lo: 2, hi: 3, axis: [0, 10], note: 'regs 2–3', over: 'aggressive', under: 'passive' },
  ],
  mtt8: [
    { key: 'vpip', lo: 19, hi: 23, axis: [0, 60], note: 'full-ring regs 19–23%', over: 'loose', under: 'tight' },
    { key: 'pfr', lo: 15, hi: 19, axis: [0, 50], note: 'full-ring regs 15–19%', over: 'aggressive', under: 'passive' },
    { key: 'threeBet', lo: 5, hi: 8, axis: [0, 22], note: 'full-ring regs 5–8%', over: 'aggressive', under: 'passive' },
    { key: 'wtsd', lo: 27, hi: 32, axis: [0, 60], note: 'regs 27–32%', over: 'sticky', under: 'folds too much' },
    { key: 'wsd', lo: 48, hi: 56, axis: [0, 80], note: 'regs ~52%', over: 'strong', under: 'weak holdings' },
    { key: 'af', lo: 2, hi: 3, axis: [0, 10], note: 'regs 2–3', over: 'aggressive', under: 'passive' },
  ],
  /**
   * Three-handed hyper sit-and-gos, 25bb to start.
   *
   * The numbers move more here than between any other two formats in this file,
   * and they move for a structural reason rather than a stylistic one: three
   * seats means hero is in a blind two hands in three, and 25bb dropping fast
   * means folding to a raise costs a real slice of the stack. Playing 24% of
   * hands three-handed is not tight, it is unplayable.
   *
   * So VPIP and PFR roughly double, and they stay close together — there is
   * almost nothing to limp or cold-call with when the stack is this shallow, so
   * nearly every hand he plays he raises or jams. A wide VPIP−PFR gap, which in
   * a tournament means "you call too much", is a much louder signal here.
   *
   * Three-bet is measured on opportunities, not hands, and a "3-bet" at 18bb is
   * usually a jam — which is why the band sits so far above the tournament one
   * and why it is the weakest of these six. The push/fold panel grades those
   * spots exactly, by EV, and that is the number to trust when the two disagree.
   *
   * WTSD and WSD are postflop stats and stay in the ordinary range, because the
   * hands that reach a flop three-handed are the ones nobody jammed — a smaller,
   * more normal pool than the format's reputation suggests. Note that WTSD only
   * counts hands hero actually played after the flop; a preflop all-in that runs
   * out is not "going to showdown" in the sense this stat is asking about. See
   * lib/stats.ts.
   *
   * Stated plainly: these bands are read off published 3-max hyper population
   * data and are the least precise in this file. They are wide on purpose. The
   * exact grading for this game is the solver, not this table.
   */
  short: [
    { key: 'vpip', lo: 38, hi: 46, axis: [0, 80], note: '3-max regs 38–46%', over: 'loose', under: 'tight' },
    { key: 'pfr', lo: 33, hi: 40, axis: [0, 70], note: '3-max regs 33–40%', over: 'aggressive', under: 'passive' },
    { key: 'threeBet', lo: 11, hi: 16, axis: [0, 35], note: '3-max regs 11–16%', over: 'aggressive', under: 'passive' },
    { key: 'wtsd', lo: 30, hi: 38, axis: [0, 60], note: '3-max regs 30–38%', over: 'sticky', under: 'folds too much' },
    { key: 'wsd', lo: 48, hi: 56, axis: [0, 80], note: 'regs ~52%', over: 'strong', under: 'weak holdings' },
    { key: 'af', lo: 2, hi: 3, axis: [0, 10], note: 'regs 2–3', over: 'aggressive', under: 'passive' },
  ],
  /**
   * 6-max online cash, 100bb.
   *
   * The surprise here is how little VPIP moves. A tournament chart with no stack
   * depth in it IS a 100bb chart, and 100bb without ICM is a cash game — measured
   * against published 6-max cash charts, the opening ranges this app already uses
   * land within two points at every seat. So the number of hands a reg plays is
   * about the same in both games.
   *
   * What moves is aggression. Cash regs raise more of what they play and 3-bet
   * more, because there is no bustout risk and no pay ladder to protect: a
   * marginal spot you decline in a tournament for survival is one you take here.
   * Hence PFR and 3-bet a few points above the 6-max tournament bands and WTSD a
   * touch below, with the same showdown numbers once money is in.
   */
  cash: [
    { key: 'vpip', lo: 23, hi: 27, axis: [0, 60], note: 'cash regs 23–27%', over: 'loose', under: 'tight' },
    { key: 'pfr', lo: 18, hi: 22, axis: [0, 50], note: 'cash regs 18–22%', over: 'aggressive', under: 'passive' },
    { key: 'threeBet', lo: 7, hi: 10, axis: [0, 22], note: 'cash regs 7–10%', over: 'aggressive', under: 'passive' },
    { key: 'wtsd', lo: 26, hi: 30, axis: [0, 60], note: 'cash regs 26–30%', over: 'sticky', under: 'folds too much' },
    { key: 'wsd', lo: 48, hi: 56, axis: [0, 80], note: 'regs ~52%', over: 'strong', under: 'weak holdings' },
    { key: 'af', lo: 2, hi: 3, axis: [0, 10], note: 'regs 2–3', over: 'aggressive', under: 'passive' },
  ],
}

/** The graded formats, and the only ones BENCH and the leak finder cover. */
export type GradedFormat = keyof typeof BENCH

export const isGraded = (f: GameFormat): f is GradedFormat => f in BENCH
