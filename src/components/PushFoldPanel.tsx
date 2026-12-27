// All-in or fold: the spot that decides an expresso, and how he plays it.
//
// This panel exists because the grading did. `nashSpot.ts` sends every
// qualifying preflop decision to an exact chip-EV equilibrium and has done for
// as long as there have been analyses on disk — it was never gated on format,
// so his expressos were being solved correctly the whole time with no screen
// pointing at the result. Adding expressos to the app was mostly adding this.
//
// Three things it is careful about, all of them the same care:
//
// It reports coverage before it reports accuracy. "94% correct" over a fifth of
// his hands is not a fact about his play, and the line that says how many hands
// were read comes first for that reason.
//
// It separates the two mistakes. Folding a profitable jam and jamming an
// unprofitable one both cost big blinds and they have opposite fixes, so a
// single "EV lost" figure would be the one number he cannot act on.
//
// It states what the model does not know. No ICM — an expresso's prize is a
// multiplier drawn before the cards, and nothing in a hand history carries a
// payout ladder. That genuinely matters here: ICM tightens calling ranges, so
// where this panel says he folded a marginally +EV call, the truth may be that
// he was right. Saying so is not hedging; it is the difference between a tool
// and a tool that can be trusted.
import type { HandCard } from '../lib/handCard'
import { pushFoldLean, SPOT_FLOOR, type PushFoldSummary } from '../lib/pushfoldStats'
import { navClick } from '../lib/nav'
import '../styles/pushfold.css'

interface Props {
  summary: PushFoldSummary
  /** How to name a hand in the worst-spots list. Null when it is not in view. */
  cardFor: (id: string) => HandCard | null
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
  /** Whether an analysis run is still filling in — see api.ts analysisNote. */
  analysing: string | null
}

const bb = (n: number) => `${n.toFixed(1)}bb`

export default function PushFoldPanel({
  summary: s,
  cardFor,
  onOpenHand,
  hrefForHand,
  analysing,
}: Props) {
  /**
   * Nothing was read at all.
   *
   * Said as a missing analysis, never as "no mistakes found" — an empty result
   * from an unread file and an empty result from clean play look identical here
   * and mean opposite things. This is the failure-reported-as-fact case the
   * project rules name outright, and the shove/fold panel is where it would be
   * most convincing and most wrong.
   */
  if (!s.handsAnalysed) {
    return (
      <section className="panel">
        <h3>All-in or fold</h3>
        <p className="muted">
          {analysing
            ? `${analysing} — the shove/fold record will appear here once these hands have been solved.`
            : `None of these ${s.handsTotal} hands has been analysed yet, so there is nothing to grade — not that there was nothing wrong with them.`}
        </p>
      </section>
    )
  }

  const coverage = (s.handsAnalysed / s.handsTotal) * 100
  const partial = s.handsAnalysed < s.handsTotal
  const lean = pushFoldLean(s)

  return (
    <section className="panel">
      <h3>All-in or fold</h3>
      <p className="db-lede">
        The one part of preflop that is solved outright rather than looked up. When the only
        live options are jam and fold, the game is small enough to find the exact answer for
        these stacks and these seats — so these are the most reliable verdicts in the app.
        {' '}
        <b>{s.spots}</b> such {s.spots === 1 ? 'spot' : 'spots'} across{' '}
        <b>{s.handsAnalysed}</b> analysed {s.handsAnalysed === 1 ? 'hand' : 'hands'}
        {partial && (
          <>
            {' '}of <b>{s.handsTotal}</b>
            <span className="muted"> — {coverage.toFixed(0)}% read</span>
          </>
        )}
        .
        {/* Its own sentence. Spliced into the one above it read "— 97% read, and
            analysing 1652 hands…." — a clause about a different subject glued
            mid-sentence and closing on two full stops. */}
        {partial && (
          <span className="muted">
            {' '}
            {analysing
              ? 'An analysis is still running, so these figures will grow.'
              : 'The rest have not been solved yet, so they are absent here rather than counted as clean.'}
          </span>
        )}
      </p>

      {s.accuracy == null ? (
        <p className="muted small">
          Under {SPOT_FLOOR} solved spots the accuracy figure moves too much to mean anything, so
          it is not shown. The individual verdicts below are exact regardless — it is the
          percentage over them that needs the volume, not the hands themselves.
        </p>
      ) : (
        <div className="pf-figs">
          <div className="pf-fig">
            <div className="pf-n">{s.accuracy.toFixed(0)}%</div>
            <div className="pf-k">played correctly</div>
            <div className="pf-sub muted small">
              {s.correct} of {s.spots}
            </div>
          </div>
          <div className="pf-fig">
            <div className={`pf-n ${s.evLost > 0 ? 'neg' : 'pos'}`}>
              {s.evLost > 0 ? '−' : ''}
              {bb(s.evLost)}
            </div>
            <div className="pf-k">given up in total</div>
            <div className="pf-sub muted small">
              {s.evLostPer100 != null && `${s.evLostPer100.toFixed(1)}bb per 100 spots`}
            </div>
          </div>
          {/* The two halves, side by side, because the comparison IS the finding. */}
          <div className="pf-fig">
            <div className="pf-split">
              <span className="pf-half">
                <b className={s.evLostFolding > 0 ? 'neg' : ''}>{bb(s.evLostFolding)}</b>
                <em>folding</em>
              </span>
              <span className="pf-half">
                <b className={s.evLostGettingIn > 0 ? 'neg' : ''}>{bb(s.evLostGettingIn)}</b>
                <em>getting in</em>
              </span>
            </div>
            <div className="pf-k">where it went</div>
          </div>
        </div>
      )}

      {lean && <p className="pf-lean">{lean}</p>}

      <p className="muted small pf-caveat">
        Chip EV, with no ICM in it. An expresso's prize is a multiplier drawn before the cards
        and no hand history carries a payout ladder, so none of this knows what finishing second
        is worth. Real ICM would tighten the calls: where this says you folded a marginally
        profitable one, you may well have been right.
      </p>

      {s.worst.some(w => w.evLoss > 0) && (
        <>
          <h4 className="pf-h4">The costliest of them</h4>
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Hand</th>
                  <th>Spot</th>
                  <th>You</th>
                  <th>Solve</th>
                  <th className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {s.worst
                  .filter(w => w.evLoss > 0)
                  .map(w => {
                    const card = cardFor(w.handId)
                    return (
                      <tr key={`${w.handId}#${w.step}`}>
                        <td>
                          <a
                            className="pf-link"
                            href={hrefForHand(w.handId, w.step)}
                            onClick={navClick(() => onOpenHand(w.handId, w.step))}
                          >
                            {/* Built from a HandCard, never scraped out of the id —
                                the digits in an id are the room's counter, not this
                                app's hand number. See lib/handCard.ts. */}
                            {card?.cards ?? 'hand'}
                            {card?.n != null && <span className="muted small"> #{card.n}</span>}
                          </a>
                        </td>
                        <td className="small muted">
                          {w.kind === 'jam' ? 'your jam' : 'facing a jam'}
                        </td>
                        <td className="small">{w.took === 'in' ? 'got in' : 'folded'}</td>
                        <td className="small">{w.best === 'in' ? 'get in' : 'fold'}</td>
                        <td className="num neg">−{bb(w.evLoss)}</td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
