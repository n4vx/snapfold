// Winamax Space KO: which token each knockout paid, and how lucky that was.
//
// In a Space KO every player carries a token worth half the buy-in at the start.
// Knock one out and a multiplier is drawn: the prize is the token's value times
// the multiplier, half paid in cash and half added to your own token. The hand
// history never says what was drawn. It does print everyone's token on every
// hand ("Seat 3: name (20000, 1.20€ bounty)"), so the draw is read back from how
// much hero's own token grew between one hand and the next:
//
//     growth = victim's token × multiplier ÷ 2
//
// Checked against the cash in Winamax's own summaries over 142 knockout
// tournaments: every one added up. What cannot be read back for certain is
// counted in `unread` and never guessed at.
//
// Rules and odds: https://www.winamax.fr/les-tournois_space-ko (December 2024).
import { heroAliases, heroIn, type HeroRef } from './hero'
import { allEntries, summaryEntryFor, type TournamentEntry } from './tournamentEntry'
import type { Hand, TournamentSummary } from './types'

/** [multiplier, chances in 100,000], rarest first. Every table averages exactly ×1. */
type Odds = readonly (readonly [number, number])[]
const USUAL: Odds = [[100, 100], [10, 500], [3, 4500], [2, 12600], [1, 22300], [0.4, 60000]]
const LEGENDARY: Record<number, Odds> = {
  11: [[10, 1000], [3, 5000], [2, 11000], [1, 23000], [0.5, 60000]],
  12: [[3, 6000], [2, 12000], [1, 22000], [0.6, 60000]],
  13: [[2, 16002], [1, 30658], [0.7, 53340]],
  14: [[1.5, 18570], [1, 35005], [0.8, 46425]],
}
export const oddsFor = (level: number): Odds => LEGENDARY[level] ?? USUAL

/** Levels 1 to 10 by the token's value over the buy-in; 11 to 14 by its value in euros. */
const BY_BUY_IN = [0.5, 0.6, 0.75, 1, 1.5, 2.5, 5, 10, 20, 50]
const BY_VALUE = [10_000, 100_000, 333_333, 500_000]

/**
 * `start` is the token everyone begins with, which is level 1 by definition.
 * Measured from it rather than from the buy-in, because part of some buy-ins
 * goes to a ticket for a bigger event and the token is half of the rest.
 */
export function tokenLevel(value: number, start: number): number {
  const top = BY_VALUE.filter(v => value >= v).length
  if (top) return 10 + top
  const over = value / (start * 2)
  return Math.max(1, BY_BUY_IN.filter(x => over >= x - 1e-6).length)
}

export interface SpaceToken {
  handId: string
  handNo: number
  t: string
  /** The buy-in it was won in: an entry id. */
  scope: string
  /** The token of the player knocked out, as it stood in that hand. */
  value: number
  level: number
  multiplier: number
  /** How many players split the knockout. 1 nearly always. */
  shared: number
  /** What went to the account. As much again went onto hero's own token. */
  cash: number
  /** What the same knockout pays on average: the same sum at ×1. */
  average: number
}

export interface SpaceRun {
  scope: string
  label: string
  tokens: SpaceToken[]
  /** Knockouts that paid something this could not put a multiplier on. */
  unread: number
}

const cents = (n: number) => Math.round(n * 100) / 100
const euros = (s: string | null | undefined) => [...(s ?? '').matchAll(/([\d.]+)€/g)].map(m => +m[1])
const tokensIn = (hands: Hand[]) => hands.flatMap(h => h.seats.map(s => s.bounty)).filter((b): b is number => b != null && b > 0)

/**
 * Space KO, or an ordinary knockout (or neither)?
 *
 * The name is no help: OUTERSPACE, ROCKET and CYGNUS are Space KOs and say so
 * nowhere. The buy-in does. An ordinary knockout splits it evenly between the
 * prizes and the bounties (0.90€ + 0.90€ + 0.20€); a Space KO never does
 * (0.80€ + 1€ + 0.20€). Without a summary, the smallest token seen stands in for
 * the bounty part, which is what everyone starts with.
 */
function isSpaceKo(hands: Hand[], buyInText: string | null): boolean {
  const first = hands[0]
  if (!first || first.gameType !== 'tournament' || (first.site && first.site !== 'winamax')) return false
  const seen = tokensIn(hands)
  if (!seen.length) return false
  const parts = euros(buyInText)
  if (parts.length === 3) return Math.abs(parts[0] - parts[1]) > 0.005
  const net = euros(first.buyIn)[0]
  return net != null && Math.abs(Math.min(...seen) - net / 2) > 0.005
}

type Draw = { multiplier: number; shared: number } | null

/**
 * The draws that add up to `gain`, one per victim (null: that one was somebody
 * else's knockout). Null when nothing fits, or when two different answers do.
 */
function readDraws(victims: { value: number; level: number }[], gain: number, shares: number[], slack: number): Draw[] | null {
  const fits: Draw[][] = []
  const walk = (i: number, got: Draw[], sum: number) => {
    if (i === victims.length) {
      const n = got.filter(Boolean).length
      // Winamax drops the fraction of a cent, so each draw can come up just short.
      if (n && gain - sum <= slack + 0.001 && sum - gain <= slack + 0.0101 * n) fits.push(got)
      return
    }
    for (const [multiplier] of oddsFor(victims[i].level))
      for (const shared of shares) walk(i + 1, [...got, { multiplier, shared }], sum + (victims[i].value * multiplier) / 2 / shared)
    walk(i + 1, [...got, null], sum)
  }
  walk(0, [], 0)
  // Everyone hero beat is his unless the sum says otherwise.
  const most = Math.max(0, ...fits.map(f => f.filter(Boolean).length))
  const best = fits.filter(f => f.filter(Boolean).length === most)
  const same = new Set(best.map(f => f.map(d => d?.multiplier ?? 0).sort().join()))
  return same.size === 1 ? best[0] : null
}

/** One buy-in's tokens, or null when it is not a Space KO. */
export function spaceRun(entry: TournamentEntry, summary: TournamentSummary | null, hero: HeroRef): SpaceRun | null {
  const hands = entry.hands
  const paid = summaryEntryFor(summary, entry.life)
  const buyInText = paid?.buyInText ?? summary?.buyInText ?? null
  if (!isSpaceKo(hands, buyInText)) return null
  const parts = euros(buyInText)
  const start = parts.length === 3 ? parts[1] : Math.min(...tokensIn(hands))

  const run: SpaceRun = { scope: entry.id, label: entry.label, tokens: [], unread: 0 }
  const aliases = heroAliases(hero)
  const mine = (h: Hand) => {
    const name = heroIn(h, aliases)
    return h.seats.find(s => s.name === name) ?? null
  }
  let banked = 0

  hands.forEach((h, i) => {
    const me = mine(h)
    if (me?.bounty == null) return
    const next = hands[i + 1]
    const then = next ? mine(next)?.bounty : undefined
    if (next && then == null) return

    const won = new Map<string, number>()
    for (const w of h.winners) won.set(w.player, (won.get(w.player) ?? 0) + w.amount)
    const myWin = won.get(me.name)
    const folded = new Set(h.actions.filter(a => a.type === 'fold').map(a => a.player))
    const winners = h.seats.filter(s => won.has(s.name))
    const cover = Math.max(0, ...winners.map(s => s.stack))
    const victims =
      myWin == null
        ? []
        : h.seats
            .filter(
              s =>
                s.name !== me.name && s.bounty != null && s.bounty > 0 && !won.has(s.name) && !folded.has(s.name) &&
                s.stack <= cover && !next?.seats.some(x => x.name === s.name)
            )
            .map(s => ({ value: s.bounty!, level: tokenLevel(s.bounty!, start) }))

    // The last hand has nothing after it, so what is left of the cash Winamax
    // says it paid stands in for the growth. A win pays hero his own token too,
    // which makes two draws in one sum.
    const last = !next
    const gain = cents(last ? (paid ? paid.bounty - banked : 0) : then! - me.bounty)
    const slack = last ? 0.006 * (run.tokens.length + run.unread) : 0
    if (gain <= slack + 0.004) return
    if (!victims.length && last) return
    banked += gain
    if (!victims.length || victims.length > 4 || (last && paid?.finishPlace === 1)) {
      run.unread++
      return
    }

    // Two players who collected the same amount chopped the pot, and share the
    // knockout. Different amounts are different pots, each with its own winner.
    const chopped = [...won.values()].filter(v => Math.abs(v - myWin!) <= 1).length
    const draws = readDraws(victims, gain, [chopped], slack)
    if (!draws) {
      run.unread++
      return
    }
    draws.forEach((d, j) => {
      if (!d) return
      const { value, level } = victims[j]
      const average = value / 2 / d.shared
      run.tokens.push({
        handId: h.id, handNo: h.index + 1, t: h.timestamp, scope: entry.id,
        value, level, multiplier: d.multiplier, shared: d.shared,
        cash: cents(average * d.multiplier), average,
      })
    })
  })
  return run
}

/** Every Space KO in these hands, oldest first. Empty when there has never been one. */
export function spaceRuns(hands: Hand[], tournaments: TournamentSummary[], hero: HeroRef): SpaceRun[] {
  const withTokens = hands.filter(h => h.seats.some(s => s.bounty != null))
  if (!withTokens.length) return []
  const summaries = new Map(tournaments.map(t => [t.file.replace(/_summary\.txt$/, '.txt'), t]))
  return allEntries(withTokens, hero)
    .map(e => ({ at: e.hands[0].timestamp, run: spaceRun(e, summaries.get(e.file) ?? null, hero) }))
    .filter((x): x is { at: string; run: SpaceRun } => x.run != null)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map(x => x.run)
}

/** Fewer than this and "luckier than 40 in 100" is a sentence about three coin flips. */
export const MIN_TOKENS = 20

export interface TokenLuck {
  count: number
  cash: number
  average: number
  /** Out of 100 players with these same knockouts, how many would have won less. Null under MIN_TOKENS. */
  luckierThan: number | null
}

export function tokenLuck(tokens: SpaceToken[]): TokenLuck {
  const cash = tokens.reduce((n, t) => n + t.cash, 0)
  const average = tokens.reduce((n, t) => n + t.average, 0)
  return { count: tokens.length, cash, average, luckierThan: tokens.length < MIN_TOKENS ? null : Math.round(shareBelow(tokens, cash) * 100) }
}

/**
 * The exact chance of a smaller total from the same knockouts: every draw's odds
 * folded together, one token at a time, on a grid of at most 2,000 steps. Worked
 * out rather than simulated, so the page says the same thing every time.
 */
function shareBelow(tokens: SpaceToken[], cash: number): number {
  const step = Math.max(0.01, cash / 2000)
  const at = (v: number) => Math.round(v / step)
  const mine = tokens.reduce((n, t) => n + at(t.average * t.multiplier), 0)
  let odds = new Float64Array(mine + 1)
  odds[0] = 1
  for (const t of tokens) {
    const next = new Float64Array(mine + 1)
    for (const [m, chance] of oddsFor(t.level)) {
      const add = at(t.average * m)
      for (let i = 0; i + add <= mine; i++) if (odds[i]) next[i + add] += (odds[i] * chance) / 100_000
    }
    odds = next
  }
  return odds.reduce((n, p, i) => (i < mine ? n + p : n), 0)
}

export interface MultiplierRow {
  multiplier: number
  got: number
  /** How many these knockouts give on average. */
  expected: number
  /** The chance of it on one ordinary knockout, in percent. Null where only legendary tokens draw it. */
  chance: number | null
  /** The chance of having none at all after this many knockouts, in percent. */
  noneYet: number
}

/** One row per multiplier these tokens could have drawn, biggest first. */
export function multiplierTable(tokens: SpaceToken[]): MultiplierRow[] {
  const rows = new Map<number, MultiplierRow>()
  for (const t of tokens)
    for (const [m, chance] of oddsFor(t.level)) {
      const r = rows.get(m) ?? { multiplier: m, got: 0, expected: 0, chance: null, noneYet: 100 }
      r.expected += chance / 100_000
      r.noneYet *= 1 - chance / 100_000
      if (t.multiplier === m) r.got++
      rows.set(m, r)
    }
  for (const [m, chance] of USUAL) if (rows.has(m)) rows.get(m)!.chance = chance / 1000
  return [...rows.values()].sort((a, b) => b.multiplier - a.multiplier)
}
