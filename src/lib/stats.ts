// Hero statistics computed from parsed hands.
import type { Hand } from './types'
import { heroAliases, heroIn, type HeroRef } from './hero'
import { positionsForHand } from './replay'
import type { Position } from './gto'
import { BENCH, type Band, type GradedFormat } from './gameFormat'

export interface HandStat {
  id: string
  timestamp: string
  gameType: 'tournament' | 'cashgame'
  position: Position | null
  vpip: boolean
  pfr: boolean
  threeBetOpp: boolean
  threeBet: boolean
  sawFlop: boolean
  wentToSD: boolean
  wonSD: boolean
  wonHand: boolean
  netChips: number
  netBB: number
  aggActions: number // postflop bets + raises
  passActions: number // postflop calls
}

/** The street an action's bets belong to. buildReplay (replay.ts) reads it the same way. */
const bettingStreet = (street: string) => (street === 'blinds' ? 'preflop' : street)

export function handStats(hands: Hand[], hero: HeroRef): HandStat[] {
  const aliases = heroAliases(hero)
  const out: HandStat[] = []
  for (const h of hands) {
    // The name hero used in *this* hand — his actions carry that one, whatever
    // he is called today.
    const heroName = heroIn(h, aliases)
    if (!heroName) continue
    const pos = positionsForHand(h)[heroName] ?? null

    let contributed = 0
    let vpip = false, pfr = false
    let raisesBeforeHero = 0
    let threeBetOpp = false, threeBet = false
    let sawFlop = false
    let aggActions = 0, passActions = 0
    const streetBets: Record<string, number> = {}
    let heroFoldedPreflop = false

    for (let ai = 0; ai < h.actions.length; ai++) {
      const a = h.actions[ai]
      const isHero = a.player === heroName
      if (a.street !== 'blinds' && a.street !== 'preflop' && !heroFoldedPreflop && isHero) {
        sawFlop = true
      }
      // hero facing exactly one raise preflop = 3-bet opportunity
      if (
        isHero && a.street === 'preflop' && raisesBeforeHero === 1 &&
        ['fold', 'call', 'raise'].includes(a.type)
      ) {
        threeBetOpp = true
      }
      switch (a.type) {
        case 'ante':
          if (isHero) contributed += a.amount!
          break
        case 'sb': case 'bb':
          if (isHero) { contributed += a.amount!; streetBets[a.player] = (streetBets[a.player] || 0) + a.amount! }
          else streetBets[a.player] = (streetBets[a.player] || 0) + a.amount!
          break
        case 'call':
          streetBets[a.player] = (streetBets[a.player] || 0) + a.amount!
          if (isHero) {
            contributed += a.amount!
            if (a.street === 'preflop') vpip = true
            else passActions++
          }
          break
        case 'bet':
          streetBets[a.player] = (streetBets[a.player] || 0) + a.amount!
          if (isHero) {
            contributed += a.amount!
            if (a.street === 'preflop') vpip = true
            else aggActions++
          }
          break
        case 'raise': {
          const delta = a.to! - (streetBets[a.player] || 0)
          streetBets[a.player] = a.to!
          if (a.street === 'preflop') {
            if (isHero) {
              contributed += delta
              vpip = true
              pfr = true
              if (raisesBeforeHero === 1) threeBet = true
            }
            raisesBeforeHero++
          } else if (isHero) {
            contributed += delta
            aggActions++
          }
          break
        }
        case 'fold':
          if (isHero && a.street === 'preflop') heroFoldedPreflop = true
          break
        case 'check':
          break
      }
      // raise "to" amounts only matter within a street — reset on street change.
      // The blinds are the start of preflop, not a street before it: a raise "to"
      // includes the blind already posted, and wiping it charged him twice.
      const next = h.actions[ai + 1]
      if (next && bettingStreet(next.street) !== bettingStreet(a.street)) {
        for (const k of Object.keys(streetBets)) delete streetBets[k]
      }
    }

    const won = h.winners.filter(w => w.player === heroName).reduce((s, w) => s + w.amount, 0)
    /**
     * Reached showdown *by playing postflop* — not by being all-in before the flop.
     *
     * `sawFlop` is the denominator WTSD is divided by and it means "hero acted
     * after the flop". A preflop all-in sets neither: hero takes no postflop
     * action. But the board still runs out and the cards are still shown, so it
     * used to land in this numerator with nothing matching it below the line —
     * a stat that could, and did, exceed 100%.
     *
     * It bites hardest in expressos, where jamming preflop is most of the game:
     * 42 of his 83 expresso showdowns are preflop all-ins, which read WTSD as
     * 65% against a true 32%. Tournaments and cash have the same bug at a
     * smaller scale.
     *
     * Both halves now mean the same thing, which also makes the stat mean what
     * it is for: how often hero, having chosen to play a flop, carried on to
     * the end. Getting it in preflop is a different decision, and the push/fold
     * numbers are where that one is graded.
     */
    const wentToSD = sawFlop && h.showdown.length > 0 && h.showdown.some(s => s.player === heroName)
    const mine = (list?: { player: string; amount: number }[]) =>
      (list ?? []).filter(x => x.player === heroName).reduce((s, x) => s + x.amount, 0)
    const net = won + mine(h.returned) + mine(h.cashouts) - contributed

    out.push({
      id: h.id,
      timestamp: h.timestamp,
      gameType: h.gameType,
      position: pos,
      vpip,
      pfr,
      threeBetOpp,
      threeBet,
      sawFlop,
      wentToSD,
      wonSD: wentToSD && won > 0,
      wonHand: won > 0,
      netChips: net,
      netBB: h.bb ? net / h.bb : 0,
      aggActions,
      passActions,
    })
  }
  return out
}

export interface Aggregate {
  hands: number
  vpip: number
  pfr: number
  threeBet: number
  wtsd: number
  wsd: number
  af: number
  netBB: number
  bb100: number
}

export function aggregate(stats: HandStat[]): Aggregate {
  const n = stats.length || 1
  const sawFlop = stats.filter(s => s.sawFlop)
  const sd = stats.filter(s => s.wentToSD)
  const threeBetOpps = stats.filter(s => s.threeBetOpp)
  const agg = stats.reduce((s, x) => s + x.aggActions, 0)
  const pass = stats.reduce((s, x) => s + x.passActions, 0)
  const netBB = stats.reduce((s, x) => s + x.netBB, 0)
  return {
    hands: stats.length,
    vpip: (stats.filter(s => s.vpip).length / n) * 100,
    pfr: (stats.filter(s => s.pfr).length / n) * 100,
    threeBet: threeBetOpps.length ? (stats.filter(s => s.threeBet).length / threeBetOpps.length) * 100 : 0,
    wtsd: sawFlop.length ? (sd.length / sawFlop.length) * 100 : 0,
    wsd: sd.length ? (sd.filter(s => s.wonSD).length / sd.length) * 100 : 0,
    af: pass ? agg / pass : agg,
    netBB,
    bb100: stats.length ? (netBB / stats.length) * 100 : 0,
  }
}

export interface Leak {
  severity: 'info' | 'warn' | 'bad'
  title: string
  detail: string
}

/**
 * `format` decides what "too loose" means, and it is not a detail: full ring
 * correctly plays about four points tighter than 6-max, so a 21% VPIP is a solid
 * 8-max reg and a slightly nitty 6-max one. Grading both against one band told
 * him to widen ranges that were already right.
 */
export function findLeaks(a: Aggregate, format: GradedFormat = 'mtt6'): Leak[] {
  const leaks: Leak[] = []
  const b = Object.fromEntries(BENCH[format].map(x => [x.key, x])) as Record<Band['key'], Band>
  const fullRing = format === 'mtt8'
  if (a.hands < 100) {
    leaks.push({
      severity: 'info',
      title: 'Small sample',
      detail: `Only ${a.hands} hands — stats below ~1,000 hands are noisy. Keep importing sessions.`,
    })
  }
  // Four points outside the band either way: inside it is correct play, and the
  // slack past it is what separates a leak from ordinary variance in the stat.
  if (a.vpip > b.vpip.hi + 4) {
    leaks.push({ severity: 'bad', title: 'Playing too many hands', detail: `VPIP ${a.vpip.toFixed(1)}% — ${b.vpip.note}. Tighten early-position opens first.` })
  } else if (a.vpip < b.vpip.lo - 4 && a.hands >= 100) {
    leaks.push({ severity: 'warn', title: 'Playing too tight', detail: `VPIP ${a.vpip.toFixed(1)}% — ${b.vpip.note}. You're folding hands that print money in position; widen BTN/CO opens.` })
  }
  /**
   * How much daylight between "played" and "raised" is normal here.
   *
   * Not one number for every game. At 25bb three-handed there is almost nothing
   * worth cold-calling with — the stack is too shallow to play a pot out of
   * position with a speculative hand — so a reg's VPIP and PFR sit within a few
   * points of each other, and the eight-point allowance written for 6-max would
   * wave through a genuinely passive expresso player.
   */
  const gapLimit = format === 'short' ? 6 : 8
  const gap = a.vpip - a.pfr
  if (gap > gapLimit) {
    leaks.push({ severity: 'bad', title: 'Too passive preflop', detail: `VPIP−PFR gap of ${gap.toFixed(1)} points — you call too much and raise too little. Most hands worth playing are worth raising${format === 'short' ? ', and at this stack depth there is very little worth calling with' : ''}.` })
  }
  if (a.threeBet < b.threeBet.lo - 2 && a.hands >= 200) {
    leaks.push({ severity: 'warn', title: 'Not 3-betting enough', detail: `3-bet ${a.threeBet.toFixed(1)}% — target ${b.threeBet.lo}–${b.threeBet.hi}%. Add A5s-A2s and KQs/AJs type hands as 3-bets, not calls.` })
  }
  // Read off the band rather than hard-coded, which they were: 34 and 22 are the
  // 6-max numbers, and they were being applied to every format that came along.
  // Harmless while every band happened to sit inside them, and wrong the moment
  // one did not — 3-max regs go to showdown up to 38% of the time, so a correct
  // expresso player was going to be told to fold more.
  const wtsdSlack = 2
  if (a.wtsd > b.wtsd.hi + wtsdSlack && a.hands >= 200) {
    leaks.push({ severity: 'warn', title: 'Going to showdown too often', detail: `WTSD ${a.wtsd.toFixed(1)}% — ${b.wtsd.note}. Calling down too light; fold more to turn/river aggression.` })
  } else if (a.wtsd < b.wtsd.lo - wtsdSlack && a.hands >= 200) {
    leaks.push({ severity: 'warn', title: 'Giving up too much', detail: `WTSD ${a.wtsd.toFixed(1)}% — ${b.wtsd.note}. You may be over-folding vs bets; look for spots with bluff-catchers vs aggressive players.` })
  }
  if (a.af < 1.2 && a.hands >= 200) {
    leaks.push({ severity: 'warn', title: 'Low aggression postflop', detail: `Aggression factor ${a.af.toFixed(2)} — bet/raise more with equity (draws + made hands), call less.` })
  }
  if (!leaks.length) {
    leaks.push({ severity: 'info', title: 'No obvious statistical leaks', detail: 'Your headline stats look reasonable. Review individual big pots in the replayer for spot-level mistakes.' })
  }
  return leaks
}
