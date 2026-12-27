// The 169, coloured by what he actually does with them.
//
// Deliberately a sibling of RangeMatrix rather than a reuse of it. That one is
// fed an equilibrium and answers "what should you do here"; this one is fed his
// history and answers "what did you do, over and over, for four months". Same
// grid, opposite direction, and the two must not be able to be mistaken for each
// other — so this one never uses the grading palette. Nothing on it is right or
// wrong. It is a photograph.
//
// Two views, because the grid can carry two honest questions:
//
//   played — how often he put money in with each hand. Gold, deepening with
//            frequency, exactly like the solver's frequency view, because it is
//            the same quantity measured a different way.
//   won    — net big blinds. Money colours, per the app's rule that the grading
//            palette is never used for money.
//
// The money view needs saying out loud: at this sample most squares hold a
// handful of hands, so one cooler in a big pot paints AJo dark red. It is a
// record of what happened, not a claim about which hands are profitable — and
// the panel says so rather than letting the colour imply otherwise.
import { useMemo, useState } from 'react'
import { gridLabels } from '../lib/ranges'
import type { GridCell } from '../lib/trends'
import '../styles/handgrid.css'

type Mode = 'played' | 'won'

interface Props {
  cells: Map<string, GridCell>
  /** Range the charts say to open from this seat, for the outline. Optional. */
  chart?: Set<string> | null
}

const LABELS = gridLabels()

export default function HandGrid({ cells, chart }: Props) {
  const [mode, setMode] = useState<Mode>('played')

  /**
   * What counts as "full colour" on the money view.
   *
   * Scaled to his own biggest square rather than a fixed number of blinds,
   * because the right constant differs by orders of magnitude between a cash
   * pool and a tournament one. Clamped at the 90th percentile of the absolute
   * values so a single enormous pot cannot flatten the other 168 squares into
   * grey — which is what scaling to the maximum does, every time.
   */
  const scale = useMemo(() => {
    const mags = [...cells.values()].map(c => Math.abs(c.net)).sort((a, b) => a - b)
    if (!mags.length) return 1
    return Math.max(1, mags[Math.floor(mags.length * 0.9)])
  }, [cells])

  const INK_SAFE_ACCENT = 'color-mix(in srgb, var(--gold) 62%, var(--bg))'
  const INK_SAFE_UP = 'color-mix(in srgb, var(--money-up) 62%, var(--bg))'
  const INK_SAFE_DOWN = 'color-mix(in srgb, var(--money-down) 72%, var(--bg))'
  const style = (c: GridCell | undefined) => {
    if (!c || !c.dealt) return { background: 'transparent' }
    if (mode === 'played') {
      // The accent, deepening with how often he plays it. Taken down toward the
      // ground first: the accent is a light tint now, and light ink on a full
      // light square could not be read.
      const a = 0.06 + (c.playedPct / 100) * 0.78
      return { background: `color-mix(in srgb, ${INK_SAFE_ACCENT} ${(a * 100).toFixed(0)}%, transparent)` }
    }
    const t = Math.min(1, Math.abs(c.net) / scale)
    const colour = c.net >= 0 ? INK_SAFE_UP : INK_SAFE_DOWN
    return { background: `color-mix(in srgb, ${colour} ${(t * 82 + 5).toFixed(0)}%, transparent)` }
  }

  const dealt = [...cells.values()].reduce((t, c) => t + c.dealt, 0)

  return (
    <div className="hg">
      <div className="hg-modes">
        <button className={`btn${mode === 'played' ? ' on' : ''}`} onClick={() => setMode('played')}>
          How often you played it
        </button>
        <button className={`btn${mode === 'won' ? ' on' : ''}`} onClick={() => setMode('won')}>
          What it won you
        </button>
      </div>

      <div className="hg-grid">
        {LABELS.map((row, ri) =>
          row.map((label, ci) => {
            const c = cells.get(label)
            return (
              <div
                key={`${ri}-${ci}`}
                className={`hg-cell${chart?.has(label) ? ' in-chart' : ''}${c?.dealt ? '' : ' empty'}`}
                style={style(c)}
                title={
                  c?.dealt
                    ? `${label} — dealt ${c.dealt}×, played ${c.played}× (${c.playedPct.toFixed(0)}%), ` +
                      `net ${c.net >= 0 ? '+' : '−'}${Math.abs(c.net).toFixed(1)}bb`
                    : `${label} — never dealt`
                }
              >
                {label}
              </div>
            )
          })
        )}
      </div>

      <p className="muted small hg-note">
        {mode === 'played' ? (
          <>
            Every hand you were dealt, and how often you put money in with it — darker is more
            often, across {dealt.toLocaleString()} hands. It pools every seat, so the pairs and
            big aces are dark because you play them everywhere and the bottom right is pale
            because it only ever comes in from the button and the blinds.
          </>
        ) : (
          <>
            Net big blinds per starting hand, folds included — folding the blind costs money and
            this says so. Read it as a record rather than a verdict: most squares hold a handful of
            hands, so one big pot colours a square that is neither good nor bad.
          </>
        )}
      </p>
    </div>
  )
}
