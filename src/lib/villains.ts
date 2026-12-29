// Per-opponent lifetime stats from the user's own database (PT4-style badges).
import type { Hand } from './types'
import type { Position } from './gto'
import { positionsForHand } from './replay'
import { siteOfHand } from './site'

export interface VillainStat {
  hands: number
  vpip: number // %
  pfr: number // %
}

/**
 * GGPoker replaces every opponent's name with a code, and nobody has shown that a
 * code means the same person tomorrow; CoinPoker's are new every hand. No reads there.
 */
const nameless = (h: Hand) => siteOfHand(h) !== 'winamax'

export function villainStats(hands: Hand[]): Map<string, VillainStat> {
  const raw = new Map<string, { hands: number; vpip: number; pfr: number }>()
  for (const h of hands) {
    if (nameless(h)) continue
    const vpipSet = new Set<string>()
    const pfrSet = new Set<string>()
    for (const a of h.actions) {
      if (a.street !== 'preflop') continue
      if (a.type === 'call' || a.type === 'bet' || a.type === 'raise') vpipSet.add(a.player)
      if (a.type === 'raise') pfrSet.add(a.player)
    }
    for (const s of h.seats) {
      const cur = raw.get(s.name) ?? { hands: 0, vpip: 0, pfr: 0 }
      cur.hands++
      if (vpipSet.has(s.name)) cur.vpip++
      if (pfrSet.has(s.name)) cur.pfr++
      raw.set(s.name, cur)
    }
  }
  const out = new Map<string, VillainStat>()
  for (const [name, r] of raw) {
    out.set(name, {
      hands: r.hands,
      vpip: r.hands ? (r.vpip / r.hands) * 100 : 0,
      pfr: r.hands ? (r.pfr / r.hands) * 100 : 0,
    })
  }
  return out
}

// ——— one opponent's preflop raises, hand by hand ———
//
// For the coach's `villain` tool. He reads sizing tells at the table ("4.2bb
// from this guy is QQ+") and the coach used to answer that it could not check
// them — with the 63 hands it needed sitting in his history. This lists every
// preflop raise the player made, at what size, from which seat and how deep,
// and what he turned over when cards were shown, then groups them by size so
// the coach compares sizes against shown hands instead of counting by hand.


export type RaiseKind = 'open' | 'iso' | '3bet' | '4bet+'

export interface VillainRaise {
  handId: string
  /** The app's hand number (index + 1) — what he sees, not the room's id. */
  handNo: number
  file: string
  tournamentName: string | null
  timestamp: string
  position: Position | null
  kind: RaiseKind
  /** Raised to, in big blinds. */
  toBB: number
  allIn: boolean
  /** Stack at the start of the hand, in big blinds. */
  stackBB: number
  limpers: number
  /** His hole cards if they were shown, else null. */
  shown: string[] | null
}

export interface VillainRaises {
  name: string
  /** Hands he was dealt into, in the pool given. */
  hands: number
  raises: VillainRaise[]
  /** Opens (first in, no limpers) grouped by size, smallest first. */
  openSizes: { toBB: number; count: number; shown: string[][] }[]
  /**
   * The usual open at the same tables: the median first-in raise (not all-in)
   * by everyone else, in these same hands. Most players open one size whatever
   * they hold, so a size only means something against this.
   */
  othersOpenBB: number | null
  othersOpens: number
}

/** A size label, rounded to a tenth of a big blind — 4.17bb and 4.2bb are one size. */
const roundBB = (x: number) => Math.round(x * 10) / 10

export function villainRaises(hands: Hand[], name: string): VillainRaises {
  const raises: VillainRaise[] = []
  let dealt = 0
  const others: number[] = []
  for (const h of hands) {
    if (nameless(h)) continue
    const seat = h.seats.find(s => s.name === name)
    if (!seat || !(h.bb > 0)) continue
    dealt++
    let raisesBefore = 0
    let limpers = 0
    for (const a of h.actions) {
      if (a.street !== 'preflop') continue
      if (a.player === name && (a.type === 'raise' || a.type === 'bet')) {
        const to = a.to ?? a.amount ?? 0
        const kind: RaiseKind = raisesBefore === 0 ? (limpers ? 'iso' : 'open') : raisesBefore === 1 ? '3bet' : '4bet+'
        const shown = h.showdown.find(s => s.player === name)?.cards ?? null
        raises.push({
          handId: h.id,
          handNo: h.index + 1,
          file: h.file,
          tournamentName: h.tournamentName,
          timestamp: h.timestamp,
          position: positionsForHand(h)[name] ?? null,
          kind,
          toBB: roundBB(to / h.bb),
          allIn: !!a.allIn,
          stackBB: roundBB(seat.stack / h.bb),
          limpers,
          shown: shown && shown.length ? shown : null,
        })
      }
      if (a.player !== name && (a.type === 'raise' || a.type === 'bet') && raisesBefore === 0 && !limpers && !a.allIn) {
        others.push((a.to ?? a.amount ?? 0) / h.bb)
      }
      if (a.type === 'raise' || a.type === 'bet') raisesBefore++
      else if (a.type === 'call' && raisesBefore === 0) limpers++
    }
  }
  const bySize = new Map<number, { toBB: number; count: number; shown: string[][] }>()
  for (const r of raises) {
    if (r.kind !== 'open' || r.allIn) continue
    const g = bySize.get(r.toBB) ?? { toBB: r.toBB, count: 0, shown: [] }
    g.count++
    if (r.shown) g.shown.push(r.shown)
    bySize.set(r.toBB, g)
  }
  others.sort((a, b) => a - b)
  const mid = others.length ? others[Math.floor(others.length / 2)] : null
  return {
    name,
    hands: dealt,
    raises,
    openSizes: [...bySize.values()].sort((a, b) => a.toBB - b.toBB),
    othersOpenBB: mid == null ? null : roundBB(mid),
    othersOpens: others.length,
  }
}
