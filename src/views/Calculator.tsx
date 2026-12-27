// A scratchpad for a spot that is not in his history: cards, board, opponents,
// and the same equity engine the reports use.
import { useEffect, useMemo, useRef, useState } from 'react'
import { cardToInt, RANK_CHARS, SUIT_CHARS, SUIT_SYMBOL, SUIT_COLOR } from '../lib/cards'
import { computeEquity } from '../lib/equity'
import type { VillainSpec } from '../lib/equityWorker'
import { parseRange, rangeToCombos, rangePercent } from '../lib/ranges'
import { OPEN_RANGES, BB_DEFEND_VS_BTN } from '../lib/gto'
import { improvementOuts, preflopFacts, potOdds } from '../lib/odds'
import CardGlyph from '../components/CardGlyph'

type SlotRef = { group: 'hero' | 'board'; idx: number }

/**
 * The seat names here are chart keys, and two of them only exist at a full ring.
 *
 * "UTG" is the trap: at 6-max it means five players behind and at 8-max seven,
 * which are different ranges. The labels say which table each option is for so the
 * picker cannot quietly hand a 6-max player a full-ring chart.
 */
const VILLAIN_OPTIONS: { value: string; label: string }[] = [
  { value: 'r1', label: 'Random hand' },
  { value: 'r2', label: 'Two random hands' },
  { value: 'r3', label: 'Three random hands' },
  { value: 'UTG', label: 'Range: UTG open (8-max)' },
  { value: 'UTG+1', label: 'Range: UTG+1 open (8-max)' },
  { value: 'LJ', label: 'Range: UTG open (6-max) / LJ (8-max)' },
  { value: 'HJ', label: 'Range: HJ open' },
  { value: 'CO', label: 'Range: CO open' },
  { value: 'BTN', label: 'Range: BTN open' },
  { value: 'SB', label: 'Range: SB open' },
  { value: 'BBdef', label: 'Range: BB defend vs BTN' },
  { value: 'custom', label: 'Custom range…' },
]

function villainCaption(mode: string): string {
  switch (mode) {
    case 'r1': return 'vs a random hand'
    case 'r2': return 'vs 2 random hands'
    case 'r3': return 'vs 3 random hands'
    case 'custom': return 'vs custom range'
    case 'BBdef': return 'vs BB defend range'
    case 'UTG': return 'vs a full-ring UTG open range'
    case 'UTG+1': return 'vs a full-ring UTG+1 open range'
    case 'LJ': return 'vs a 6-max UTG (8-max LJ) open range'
    default: return `vs ${mode} open range`
  }
}

function findNextEmpty(hero: (string | null)[], board: (string | null)[]): SlotRef | null {
  for (let i = 0; i < hero.length; i++) if (!hero[i]) return { group: 'hero', idx: i }
  for (let i = 0; i < board.length; i++) if (!board[i]) return { group: 'board', idx: i }
  return null
}

export default function Calculator() {
  const [hero, setHero] = useState<(string | null)[]>([null, null])
  const [board, setBoard] = useState<(string | null)[]>([null, null, null, null, null])
  const [activeSlot, setActiveSlot] = useState<SlotRef | null>({ group: 'hero', idx: 0 })

  const [villainMode, setVillainMode] = useState('r1')
  const [customRange, setCustomRange] = useState('')

  const [pot, setPot] = useState(0)
  const [toCall, setToCall] = useState(0)

  const [equity, setEquity] = useState<number | null>(null)
  const [equityLoading, setEquityLoading] = useState(false)
  const reqRef = useRef(0)

  const usedSet = useMemo(() => new Set([...hero, ...board].filter((c): c is string => !!c)), [hero, board])

  function handleSlotClick(group: 'hero' | 'board', idx: number) {
    const arr = group === 'hero' ? hero : board
    if (arr[idx]) {
      if (group === 'hero') setHero(h => { const n = [...h]; n[idx] = null; return n })
      else setBoard(b => { const n = [...b]; n[idx] = null; return n })
    }
    setActiveSlot({ group, idx })
  }

  function handleCardClick(card: string) {
    if (!activeSlot || usedSet.has(card)) return
    const newHero = activeSlot.group === 'hero' ? [...hero] : hero
    const newBoard = activeSlot.group === 'board' ? [...board] : board
    if (activeSlot.group === 'hero') newHero[activeSlot.idx] = card
    else newBoard[activeSlot.idx] = card
    setHero(newHero)
    setBoard(newBoard)
    setActiveSlot(findNextEmpty(newHero, newBoard))
  }

  const customSet = useMemo(() => parseRange(customRange), [customRange])
  const customCombos = useMemo(() => rangeToCombos(customSet), [customSet])
  const customPct = useMemo(() => rangePercent(customSet), [customSet])

  const villains = useMemo<VillainSpec[] | null>(() => {
    if (villainMode === 'r1') return [{ random: true }]
    if (villainMode === 'r2') return [{ random: true }, { random: true }]
    if (villainMode === 'r3') return [{ random: true }, { random: true }, { random: true }]
    if (villainMode === 'custom') return customCombos.length ? [{ combos: customCombos }] : null
    const rangeStr = villainMode === 'BBdef' ? BB_DEFEND_VS_BTN : OPEN_RANGES[villainMode as keyof typeof OPEN_RANGES]
    if (!rangeStr) return null
    const combos = rangeToCombos(parseRange(rangeStr))
    return combos.length ? [{ combos }] : null
  }, [villainMode, customCombos])

  const heroComplete = !!hero[0] && !!hero[1]

  useEffect(() => {
    if (!heroComplete || !villains) {
      setEquity(null)
      setEquityLoading(false)
      return
    }
    const heroInts = [cardToInt(hero[0]!), cardToInt(hero[1]!)]
    const boardInts = board.filter((c): c is string => !!c).map(cardToInt)
    const id = ++reqRef.current
    setEquityLoading(true)
    computeEquity(heroInts, boardInts, villains, 50000).then(r => {
      if (reqRef.current === id) {
        setEquity(r.equity)
        setEquityLoading(false)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hero[0], hero[1], board[0], board[1], board[2], board[3], board[4], villains])

  const boardFilled = board.filter((c): c is string => !!c)

  let oddsContent = null
  if (heroComplete && (boardFilled.length === 3 || boardFilled.length === 4)) {
    const heroInts = [cardToInt(hero[0]!), cardToInt(hero[1]!)]
    const boardInts = boardFilled.map(cardToInt)
    const groups = improvementOuts(heroInts, boardInts)
    oddsContent = (
      <table className="data">
        <thead>
          <tr>
            <th>Improves to</th>
            <th className="num">Outs</th>
            <th className="num">Next card %</th>
            <th className="num">By river %</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g, i) => (
            <tr key={i}>
              <td>
                {g.toCategory}
                <div className="small mono muted">{g.cards.join(' ')}</div>
              </td>
              <td className="num">{g.outs}</td>
              <td className="num">{g.pctNext.toFixed(1)}%</td>
              <td className="num">{g.pctByRiver != null ? g.pctByRiver.toFixed(1) + '%' : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  } else if (heroComplete && boardFilled.length === 0) {
    const heroInts = [cardToInt(hero[0]!), cardToInt(hero[1]!)]
    const facts = preflopFacts(heroInts)
    oddsContent = (
      <table className="data">
        <tbody>
          {facts.map((f, i) => (
            <tr key={i}>
              <td>{f.label}</td>
              <td className="num">{f.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  let potOddsContent = null
  if (toCall > 0) {
    const { pct, ratio } = potOdds(toCall, pot)
    potOddsContent = (
      <div>
        <div>
          Required equity: <span className="mono">{pct.toFixed(1)}%</span>{' '}
          <span className="muted small">({ratio})</span>
        </div>
        {equity != null && !equityLoading && (
          <div className={equity * 100 >= pct ? 'pos' : 'neg'}>
            {equity * 100 >= pct ? 'Profitable call' : 'Fold'}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="grid side-340">
      <div className="panel framed">
        <h3>Hero</h3>
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          {hero.map((c, idx) => (
            <span
              key={idx}
              className={`slot${activeSlot?.group === 'hero' && activeSlot.idx === idx ? ' active' : ''}${c ? ' filled' : ''}`}
              onClick={() => handleSlotClick('hero', idx)}
            >
              {c ? <CardGlyph card={c} size="lg" /> : null}
            </span>
          ))}
        </div>

        <h3>Board</h3>
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          {board.map((c, idx) => (
            <span
              key={idx}
              className={`slot${activeSlot?.group === 'board' && activeSlot.idx === idx ? ' active' : ''}${c ? ' filled' : ''}`}
              onClick={() => handleSlotClick('board', idx)}
            >
              {c ? <CardGlyph card={c} size="md" /> : null}
            </span>
          ))}
        </div>

        <div className="card-picker" style={{ marginBottom: 16 }}>
          {SUIT_CHARS.split('').map(suit =>
            RANK_CHARS.split('').map(rank => {
              const card = rank + suit
              return (
                <button
                  key={card}
                  type="button"
                  className={usedSet.has(card) ? 'used' : ''}
                  disabled={usedSet.has(card)}
                  style={{ color: SUIT_COLOR[suit] }}
                  onClick={() => handleCardClick(card)}
                >
                  {rank}{SUIT_SYMBOL[suit]}
                </button>
              )
            })
          )}
        </div>

        <h3>Villain</h3>
        <select value={villainMode} onChange={e => setVillainMode(e.target.value)}>
          {VILLAIN_OPTIONS.map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        {villainMode === 'custom' && (
          <div style={{ marginTop: 10 }}>
            <input
              type="text"
              value={customRange}
              onChange={e => setCustomRange(e.target.value)}
              placeholder="e.g. 22+, ATs+, KQs"
              style={{ width: '100%' }}
            />
            <div className="small muted" style={{ marginTop: 4 }}>
              {customCombos.length ? `${customPct.toFixed(1)}% of hands` : 'no valid hands'}
            </div>
          </div>
        )}

        <div style={{ marginTop: 20 }}>
          <div className="eq-big">{equityLoading ? '…' : equity != null ? `${(equity * 100).toFixed(1)}%` : '—'}</div>
          <div className="small muted">{villainCaption(villainMode)}</div>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: '1fr', gap: 16 }}>
        <div className="panel framed">
          <h3>Pot odds</h3>
          <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
            <div>
              <div className="small muted">Pot</div>
              <input type="number" value={pot} onChange={e => setPot(Number(e.target.value))} style={{ width: '100%' }} />
            </div>
            <div>
              <div className="small muted">To call</div>
              <input type="number" value={toCall} onChange={e => setToCall(Number(e.target.value))} style={{ width: '100%' }} />
            </div>
          </div>
          {potOddsContent}
        </div>

        <div className="panel framed">
          <h3>Odds</h3>
          {oddsContent}
        </div>
      </div>
    </div>
  )
}
