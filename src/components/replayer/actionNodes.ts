// The hand as a list of clickable steps — shared by the action map and the
// decision cards, so a card's "Bet 6.5bb" and the map's row cannot disagree.
//
// Every node keeps the ORIGINAL snapshot index it came from: the keyboard moves
// one snapshot at a time, and the map only regroups what it shows (a run of
// folds becomes one row) without renumbering anything.
import { fmtAmount } from '../../lib/format'
import type { Hand } from '../../lib/types'
import type { Snapshot } from '../../lib/replay'
import { positionsForHand } from '../../lib/replay'
import type { HandReport, Verdict } from '../../lib/report'

export interface ActionNode {
  step: number
  kind: 'action' | 'street' | 'info'
  who: string
  act: string
  cards?: string[]
  hero: boolean
  verdict?: Verdict
  /** 0 preflop, 1 flop, 2 turn, 3 river — by the board as it stood. */
  col: number
  fold: boolean
}

export const STREET_NAMES = ['Preflop', 'Flop', 'Turn', 'River'] as const

export function columnOf(boardLen: number): number {
  return boardLen >= 5 ? 3 : boardLen === 4 ? 2 : boardLen >= 3 ? 1 : 0
}

export function buildActionNodes(hand: Hand, snaps: Snapshot[], report: HandReport): ActionNode[] {
  const positions = positionsForHand(hand)
  const hero = hand.heroName
  const verdicts = new Map(report.decisions.map(d => [d.step, d.verdict]))

  const abbr = (name: string) => (name === hero ? 'you' : positions[name] ?? name.slice(0, 5))

  const bb = hand.bb || 0
  const money = (n: number) => {
    if (hand.currency !== 'chips') return fmtAmount(n, hand.currency)
    if (!bb) return Math.round(n).toLocaleString('en-US')
    const inBB = n / bb
    return (inBB >= 10 ? inBB.toFixed(0) : inBB.toFixed(1)) + 'bb'
  }

  const out: ActionNode[] = []
  for (let i = 1; i < snaps.length; i++) {
    const s = snaps[i]
    const prev = snaps[i - 1]
    const col = columnOf(s.board.length)

    if (s.action && s.actor) {
      const a = s.action
      let act: string
      if (a.type === 'fold') act = 'fold'
      else if (a.type === 'check') act = 'check'
      else if (a.type === 'call') act = a.allIn ? 'call all-in' : 'call'
      else if (a.type === 'raise') {
        const to = a.to ?? 0
        act = a.allIn
          ? 'shove ' + money(to)
          : s.street === 'preflop' && bb
            ? (to / bb).toFixed(1).replace(/\.0$/, '') + 'x'
            : 'raise ' + money(to)
      } else {
        act = (a.allIn ? 'shove ' : 'bet ') + money(a.amount ?? 0)
      }
      out.push({
        step: i,
        kind: 'action',
        who: abbr(s.actor),
        act,
        hero: s.actor === hero,
        verdict: verdicts.get(i),
        col,
        fold: a.type === 'fold',
      })
      continue
    }

    if (s.board.length > prev.board.length) {
      // An all-in runs the board out in one step: 3 → 5 is the turn AND the
      // river. Each street still gets its own heading, all pointing at the
      // one snapshot that dealt them.
      const cuts = [3, 4, 5].filter(n => n > prev.board.length && n <= s.board.length)
      let from = prev.board.length
      for (const to of cuts) {
        out.push({
          step: i,
          kind: 'street',
          who: to === 3 ? 'flop' : to === 4 ? 'turn' : 'river',
          act: '',
          cards: s.board.slice(from, to),
          hero: false,
          col: columnOf(to),
          fold: false,
        })
        from = to
      }
      continue
    }

    if (s.winner) {
      out.push({ step: i, kind: 'info', who: abbr(s.winner), act: 'wins', hero: s.winner === hero, col, fold: false })
      continue
    }

    const shown = Object.keys(s.revealed).find(k => !(k in prev.revealed))
    if (shown) {
      out.push({ step: i, kind: 'info', who: abbr(shown), act: 'shows', hero: shown === hero, col, fold: false })
    }
  }
  return out
}

/** One row of the action map: a node, or a run of folds standing for several steps. */
export interface MapRow {
  key: number
  /** first and last original step this row covers */
  from: number
  to: number
  who: string
  act: string
  hero: boolean
  verdict?: Verdict
  kind: ActionNode['kind']
}

/**
 * Four columns of rows. Consecutive non-hero folds on one street collapse into
 * "UTG–CO fold ×3"; the row still answers for every step inside it, so the
 * keyboard walking through them keeps it lit.
 */
export function mapColumns(nodes: ActionNode[]): { street?: ActionNode; rows: MapRow[] }[] {
  const cols: { street?: ActionNode; rows: MapRow[] }[] = [0, 1, 2, 3].map(() => ({ rows: [] }))
  for (const n of nodes) {
    const c = cols[n.col]
    if (n.kind === 'street') {
      c.street = n
      continue
    }
    const last = c.rows[c.rows.length - 1]
    const lastNode = last && last.kind === 'action' && !last.hero && /^fold/.test(last.act) ? last : null
    if (n.fold && !n.hero && lastNode && lastNode.to === n.step - 1) {
      const count = (lastNode.act.match(/×(\d+)/)?.[1] ? Number(lastNode.act.match(/×(\d+)/)![1]) : 1) + 1
      const firstWho = lastNode.who.split('–')[0]
      lastNode.who = `${firstWho}–${n.who}`
      lastNode.act = `fold ×${count}`
      lastNode.to = n.step
      continue
    }
    c.rows.push({ key: n.step, from: n.step, to: n.step, who: n.who, act: n.act, hero: n.hero, verdict: n.verdict, kind: n.kind })
  }
  return cols
}
