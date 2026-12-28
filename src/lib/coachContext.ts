// The model-facing view of a hand: everything the app already computed, flattened
// into plain text. Nothing here is invented — a missing number is printed as
// "unknown" or dropped, because a coach that hallucinates a solve is worse than
// one that says it doesn't know.
import { resolveAmounts } from './adviceText'
import type { Hand } from './types'
import { heroAliases, heroIn, type HeroRef } from './hero'
import type { Snapshot } from './replay'
import { buildReplay, dealtIn, positionsForHand } from './replay'
import type { DecisionPoint, HandReport } from './report'
import { buildReport, SIM_VILLAIN_CAP } from './report'
import type { Solution } from './solution'
import { hasEV } from './solution'
import type { VillainStat } from './villains'
import { aggregate, handStats } from './stats'

export interface HeroProfile {
  hands: number
  vpip: number
  pfr: number
  netBB: number
  good: number
  debatable: number
  mistakes: number
}

/** Minimum sample before a villain's stats mean anything at all. */
const READS_MIN_HANDS = 10

/**
 * Hero's overall level: headline stats plus the app's own verdict tally, so the
 * coach can pitch an answer at a beginner or a reg. buildReport is synchronous,
 * so every verdict here is chart-graded — the nash/solver regrade never runs and
 * these tallies will not match the Review screen. The context block says so out
 * loud. It is a profile, not a scoreboard.
 *
 * Deliberately built without opponent reads: this counts hero's own decisions,
 * and every verdict a read could move is one of the postflop ones that is stuck
 * on its no-equity fallback here anyway.
 */
export function buildHeroProfile(hands: Hand[], hero: HeroRef): HeroProfile {
  const aliases = heroAliases(hero)
  const agg = aggregate(handStats(hands, hero))
  let good = 0
  let debatable = 0
  let mistakes = 0
  for (const h of hands) {
    if (!heroIn(h, aliases)) continue
    for (const d of buildReport(h, buildReplay(h)).decisions) {
      if (d.verdict === 'good') good++
      else if (d.verdict === 'debatable') debatable++
      else mistakes++
    }
  }
  return { hands: agg.hands, vpip: agg.vpip, pfr: agg.pfr, netBB: agg.netBB, good, debatable, mistakes }
}

const n1 = (v: number) => v.toFixed(1)
const pct = (frac: number) => `${(frac * 100).toFixed(1)}%` // equities are 0..1
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`

/** How much the reader should trust a verdict. This is the whole point of the block. */
const SOURCE_TRUST: Record<Solution['source'], string> = {
  solved: 'SOLVED (CFR) — real strategy and real EV, trust these numbers',
  nash: 'SOLVED (Nash push/fold) — exact equilibrium, trust these numbers',
  'ev-estimate':
    'EV ESTIMATE — real arithmetic over ASSUMED fold frequencies. Better than a chart, ' +
    'not a solve. Say so if you lean on it, and do not quote it as settled',
  heuristic: 'GUIDELINE — chart/rule of thumb, NO EV behind it, treat as an opinion',
  unsolved: 'UNSOLVED — the app has no answer for this spot',
}

export function buildCoachContext(input: {
  hand: Hand
  snaps: Snapshot[]
  report: HandReport
  profile: HeroProfile | null
  villainStats?: Map<string, VillainStat> | null
  currentStep?: number
}): string {
  const { hand, snaps, report, profile, villainStats, currentStep } = input
  const hero = hand.heroName
  const bbSize = hand.bb
  const positions = positionsForHand(hand)
  const L: string[] = []

  /** Chips → bb. Without a bb size (shouldn't happen) fall back to raw chips. */
  const bb = (chips: number) => (bbSize ? `${n1(chips / bbSize)}bb` : `${Math.round(chips)} chips`)
  const posOf = (name: string) => positions[name] ?? '?'
  const who = (name: string) => `${name === hero ? 'HERO' : name}(${posOf(name)})`

  // ——— format ———
  const fmtBits: string[] = [hand.gameType === 'tournament' ? 'tournament' : 'cash game']
  if (hand.tournamentName) fmtBits.push(`"${hand.tournamentName}"`)
  if (hand.buyIn) fmtBits.push(`buy-in ${hand.buyIn}`)
  if (hand.level != null) fmtBits.push(`level ${hand.level}`)
  fmtBits.push(`blinds ${hand.sb}/${hand.bb}${hand.currency === 'chips' ? '' : hand.currency}`)
  if (hand.ante > 0) fmtBits.push(`ante ${hand.ante}`)
  fmtBits.push(`${hand.seats.length}/${hand.maxSeats} seated`)
  L.push('=== HAND ===')
  L.push(`Format: ${fmtBits.join(' · ')} (1bb = ${hand.bb}${hand.currency === 'chips' ? ' chips' : hand.currency})`)

  const heroSeat = hero ? hand.seats.find(s => s.name === hero) ?? null : null
  // Sitting-out seats are not opponents: counting their stack can make the
  // effective stack the model is told about larger than any it could play for.
  const dealt = dealtIn(hand)
  const oppStacks = hand.seats.filter(s => s.name !== hero && dealt.has(s.name)).map(s => s.stack)
  const effChips = heroSeat && oppStacks.length ? Math.min(heroSeat.stack, Math.max(...oppStacks)) : null
  L.push(
    `Hero: ${hero ?? 'unknown'} · position ${report.heroPosition ?? 'unknown'} · ` +
      `stack ${heroSeat ? bb(heroSeat.stack) : 'unknown'} · ` +
      `effective ${effChips != null ? bb(effChips) : 'unknown'}`
  )
  L.push(`Hole cards: ${hand.heroCards?.join(' ') ?? 'unknown'}`)
  L.push(`Board: ${hand.board.length ? hand.board.join(' ') : 'none (no flop)'}`)
  L.push(`Pot type: ${report.potType}`)

  // ——— seats ———
  L.push('')
  L.push('SEATS (name · position · starting stack · reads)')
  for (const s of [...hand.seats].sort((a, b) => a.seat - b.seat)) {
    const v = villainStats?.get(s.name)
    const reads =
      s.name === hero
        ? 'HERO'
        : !dealt.has(s.name)
          ? 'SITTING OUT — not dealt in, ignore this seat'
          : v && v.hands >= READS_MIN_HANDS
            ? `VPIP ${n1(v.vpip)}% / PFR ${n1(v.pfr)}% over ${v.hands} hands`
            : `no reads${v ? ` (only ${v.hands} hands)` : ''}`
    L.push(`- ${s.name} · ${posOf(s.name)} · ${bb(s.stack)} · ${reads}`)
  }

  // ——— action ———
  const STREETS = ['preflop', 'flop', 'turn', 'river']
  const BOARD_LEN: Record<string, number> = { preflop: 0, flop: 3, turn: 4, river: 5 }
  const byStreet = new Map<string, string[]>()
  const raiseCount: Record<string, number> = {}
  for (const s of snaps) {
    const a = s.action
    if (!a || !s.actor) continue // markers, reveals and pot awards carry no action
    let txt: string
    switch (a.type) {
      case 'fold':
        txt = `${who(a.player)} folds`
        break
      case 'check':
        txt = `${who(a.player)} checks`
        break
      case 'call':
        txt = `${who(a.player)} calls ${bb(a.amount ?? 0)}`
        break
      case 'bet':
        txt = `${who(a.player)} bets ${bb(a.amount ?? 0)}`
        break
      case 'raise': {
        const nth = (raiseCount[s.street] = (raiseCount[s.street] ?? 0) + 1)
        const verb =
          s.street !== 'preflop'
            ? 'raises to'
            : nth === 1 ? 'opens to' : nth === 2 ? '3-bets to' : nth === 3 ? '4-bets to' : `${nth + 1}-bets to`
        txt = `${who(a.player)} ${verb} ${bb(a.to ?? 0)}`
        break
      }
      default:
        continue
    }
    if (a.allIn) txt += ' ALL-IN'
    const list = byStreet.get(s.street) ?? []
    list.push(txt)
    byStreet.set(s.street, list)
  }
  L.push('')
  L.push('ACTION (amounts are total street commitment for raises)')
  for (const st of STREETS) {
    const list = byStreet.get(st)
    if (!list?.length) continue
    const cards = hand.board.slice(0, BOARD_LEN[st] ?? 0)
    const head = cards.length ? `${st} [${cards.join(' ')}]` : st
    L.push(`${head}: ${list.join(' · ')}`)
  }
  if (hand.showdown.length) {
    L.push(
      `showdown: ${hand.showdown
        .map(s => `${s.player} shows ${s.cards.join(' ')}${s.desc ? ` (${s.desc})` : ''}`)
        .join(' · ')}`
    )
  }
  if (hand.winners.length) {
    L.push(`result: ${hand.winners.map(w => `${w.player} wins ${bb(w.amount)}`).join(' · ')}`)
  }
  if (hand.otherBoards?.length) {
    L.push(`run more than once: the board above is the first; then ${hand.otherBoards.map(b => b.join(' ')).join(' | ')}. The pot was shared between the runs.`)
  }
  for (const c of hand.cashouts ?? []) {
    L.push(c.amount >= 0 ? `${c.player} took the all-in cashout: received ${bb(c.amount)}` : `${c.player} had taken the all-in cashout: paid a ${bb(-c.amount)} fee out of the win`)
  }
  const heroHand = hero ? handStats([hand], hero)[0] : undefined
  if (heroHand) L.push(`hero net this hand: ${signed(heroHand.netBB)}bb`)

  // ——— decisions: the part that decides whether the coach lies ———
  L.push('')
  L.push('HERO DECISIONS — graded by the app')
  L.push(
    'TRUST RULE: only "SOLVED" sources carry EV. A "GUIDELINE" verdict is a chart ' +
      'opinion — say so rather than presenting it as solver output.'
  )
  // report.ts renders `facing` in the app's own display units; everything else here is bb
  L.push(`(amounts inside "faced:" are chips/${hand.currency === '$' ? '$' : '€'} as the app shows them — every other amount is bb)`)
  if (!report.decisions.length) {
    L.push('(none — hero never acted, or hero is unknown)')
  }
  const seenNotes = new Set<string>()
  const seenRanges = new Set<string>()
  report.decisions.forEach((d: DecisionPoint, i: number) => {
    const act = snaps[d.step]?.action
    const amt = act ? (act.type === 'raise' ? act.to : act.amount) : undefined
    const did = `${d.actionType}${amt != null ? ` ${bb(amt)}` : ''}${d.allIn ? ' ALL-IN' : ''}`
    L.push('')
    L.push(
      `[D${i + 1}] ${d.street} (step ${d.step}) · faced: ${d.facing ?? 'unknown'} · ` +
        `hero: ${did} · verdict: ${d.verdict}`
    )
    if (d.coachVerdict) {
      L.push(
        `  CHANGED BY THE COACH on ${d.coachVerdict.at}, with his agreement — the app graded this ` +
          `${d.coachVerdict.appVerdict}. Reason: ${d.coachVerdict.why}`
      )
    }
    if (d.solverVerdict) {
      // The verdict above is the solve's. Everything below is the app's own
      // estimate, kept for what it reasoned — not the grade.
      const sv = d.solverVerdict
      L.push(
        `  GRADED BY HIS SOLVE (${sv.at}): solver's best ${sv.bestAction ?? 'unknown'}` +
          (sv.heroFreq != null ? `; it plays his action ${Math.round(sv.heroFreq * 100)}% with his hand` : '') +
          (sv.evLossBb != null ? `; his action gives up ${sv.evLossBb.toFixed(2)}bb` : '') +
          `. The app had graded this ${sv.appVerdict}; the solve outranks it. read_solve has the full solve. ` +
          (sv.estimatedFrom
            ? `This solve STARTED AT THE ${sv.estimatedFrom.toUpperCase()} from the app's ESTIMATED ranges (the flop was multiway): a strong guide, not exact — say so when it matters. `
            : '') +
          'The source and figures below are the app\'s superseded estimate.'
      )
    }
    if (d.solveNote) {
      L.push(
        `  HE SOLVED THIS (${d.solveNote.at}), but the solve cannot grade his exact hand: it never reaches this spot in the ` +
          "solver's strategy (the solver plays it differently on an earlier street). The verdict below is still the app's. " +
          'Call read_solve before saying anything about the solve; never say no solve was run.'
      )
    }
    L.push(`  source: ${d.solution.source} — ${SOURCE_TRUST[d.solution.source]}`)
    if (d.evLoss != null) L.push(`  EV loss vs best line${d.solverVerdict ? ' (the solve\'s)' : ''}: ${d.evLoss.toFixed(2)}bb`)
    if (d.solution.actions.length) {
      // A chart has no frequency: solutionFromAdvice writes 1 to fill the field.
      // Printing that as "100%" gives an opinion the exact shape of a pure
      // equilibrium strategy, so only a solved equilibrium gets frequencies.
      //
      // That includes ev-estimate, which carries EV but writes its frequencies
      // as 1/0 flags for "this is the line I prefer" — rendering them as
      // "shove 100%, check 0%" is the same false precision one branch down.
      const mixed = d.solution.source === 'nash' || d.solution.source === 'solved'
      L.push(
        `  solution: ${d.solution.actions
          .map(a => {
            const ev = a.ev != null ? ` (EV ${signed(a.ev)}bb)` : ''
            if (mixed) return `${a.action} ${(a.frequency * 100).toFixed(0)}%${ev}`
            if (hasEV(d.solution)) {
              return `${a.action}${ev}${a.frequency > 0 ? ' — preferred' : ''}`
            }
            return `${a.action} (the line the chart recommends — no frequency behind this)`
          })
          .join(', ')}`
      )
    }
    if (d.solution.note && !seenNotes.has(d.solution.note)) {
      seenNotes.add(d.solution.note)
      L.push(`  note: ${d.solution.note}`)
    }
    const odds =
      d.toCall > 0
        ? `pot ${bb(d.pot)} · to call ${bb(d.toCall)} · ${pct(d.toCall / (d.pot + d.toCall))} equity ` +
          (d.priceDecides
            ? 'breaks even, and nothing follows this call — the price settles it'
            : 'is the FLOOR, not the bar: betting still to come, so clearing it does not make the call correct')
        : `pot ${bb(d.pot)} · nothing to call`
    L.push(`  ${odds}`)
    const eq: string[] = []
    // Both numbers come from a capped simulation. Label the villains actually
    // dealt, never the count sitting at the table — the coach quotes these verbatim.
    if (d.equity != null) {
      const simmed = Math.min(d.opponents, SIM_VILLAIN_CAP)
      eq.push(
        `vs ${simmed} random: ${pct(d.equity)}` +
          (simmed < d.opponents
            ? ` (capped at ${simmed} — ${d.opponents} were live, so this OVERSTATES hero equity)`
            : '')
      )
    }
    if (d.equityVsRange != null && d.villainRange) {
      // Facing a postflop bet, everyone in the lineup is on a range and only the
      // rest are random — the same counts report.ts and analyze.mjs simulate.
      // The old "+ N random" would tell the coach a shover was two random cards.
      const ranged = d.lineup?.length ? Math.min(d.lineup.length, SIM_VILLAIN_CAP) : 1
      const extra = d.lineup
        ? Math.min(Math.max(d.opponents - ranged, 0), SIM_VILLAIN_CAP - ranged)
        : Math.min(Math.max(d.committedOpponents - 1, 0), SIM_VILLAIN_CAP - 1)
      const also = ranged > 1 ? ` + ${ranged - 1} more on a range` : ''
      eq.push(
        `vs ${d.villainRange.name}${also}${extra ? ` + ${extra} random` : ''}: ${pct(d.equityVsRange)}`
      )
    }
    if (eq.length) L.push(`  equity: ${eq.join(' · ')}`)
    if (d.opponents !== d.committedOpponents) {
      L.push(`  opponents live: ${d.opponents} (${d.committedOpponents} have voluntarily put chips in)`)
    }
    if (d.villainRange && !seenRanges.has(d.villainRange.range)) {
      seenRanges.add(d.villainRange.range)
      L.push(`  ${d.villainRange.name} assumed = ${d.villainRange.range}`)
      // Both, when a read moved it. Without the chart beside it the widened
      // range is indistinguishable from what the app thinks a standard open is,
      // and a hand the read added reads as a hand the chart contains.
      if (d.villainRange.baseRange) {
        L.push(
          `  ↑ that is THIS opponent, modelled from their own play. The unadjusted ` +
            `chart is = ${d.villainRange.baseRange} — hands in the line above but not ` +
            `in this one were added by the read, and are NOT what the app calls a standard open.`
        )
      }
    }
    // Where a solve graded the decision the headline restates the solve, so it
    // agrees with the verdict above. Where nothing solved it, this is chart
    // prose and the model must not repeat it as though it were authoritative.
    const adviceTag =
      d.solution.source === 'heuristic'
        ? ' (chart headline, not a solve)'
        : d.solution.source === 'ev-estimate'
          ? ' (from the EV estimate — assumed fold frequencies)'
          : ' (from the solve)'
    // tokens must never reach the model — a literal {amt:175} would be quoted
    // back. The headline needs this as much as the detail: a bet recommendation
    // names its size, and that size is a token.
    L.push(`  app advice${adviceTag}: ${resolveAmounts(d.advice.headline, bb)}`)
    const detail = resolveAmounts(d.advice.detail.slice(0, 2).join(' '), bb)
    if (detail) L.push(`  reasoning: ${detail}`)
  })

  // ——— hero profile ———
  L.push('')
  L.push('HERO PROFILE (all hands reviewed in this app)')
  if (profile) {
    L.push(
      `hands ${profile.hands} · VPIP ${n1(profile.vpip)}% · PFR ${n1(profile.pfr)}% · ` +
        `net ${signed(profile.netBB)}bb`
    )
    L.push(
      `decisions graded: ${profile.good} good · ${profile.debatable} debatable · ${profile.mistakes} mistakes`
    )
    L.push(
      '(chart-graded only — the solver regrade the Review screen applies is NOT in these ' +
        'tallies, so they can differ from what the app shows. Quote them as a rough shape, not a count.)'
    )
  } else {
    L.push('unknown — no profile available')
  }

  // ——— where the user is looking ———
  if (currentStep != null && snaps[currentStep]) {
    const s = snaps[currentStep]
    L.push('')
    const di = report.decisions.findIndex(d => d.step === currentStep)
    L.push(
      `USER IS VIEWING step ${currentStep}/${snaps.length - 1}: "${s.label}" ` +
        `(${s.street}${s.board.length ? `, board ${s.board.join(' ')}` : ''})` +
        (di >= 0 ? ` — this is decision [D${di + 1}]` : '')
    )
  }

  return L.join('\n')
}
