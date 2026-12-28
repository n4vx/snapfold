// Close calls — one tournament's close decisions, one at a time.
//
// The design suite's review screen (Snapfold-suite, screens/review.png): the
// list on the left, the spot in the middle on a small felt, the reasoning on the
// right, and a "Mark reviewed" that is saved on his account (reviewed.json in
// the coach memory, keyed by hand id and step — see markReviewed in lib/api.ts).
//
// The decisions come from the same hook the tournament report counts with, so
// the list here is exactly the report's "Close" count, his and the coach's
// grade corrections included. The selected decision is in the address
// (`#/report/close:<hand>@<step>`), so opening it in the replayer and pressing
// Back lands on the same one.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HistoryData } from '../lib/types'
import type { SolutionSource } from '../lib/solution'
import { navClick } from '../lib/nav'
import { markReviewed, refreshReviewed, useReviewed } from '../lib/api'
import { useUnits, fmtUnits } from '../lib/units'
import { resolveAmounts } from '../lib/adviceText'
import MiniTable from '../components/MiniTable'
import '../styles/reports.css'
import { byPlayOrder, useGradedRows, type Row } from './report/useGradedRows'
import { Arrow, Cards, Chevron, GradePill, Panel, cap } from './report/parts'

interface Props {
  data: HistoryData
  /** The tournament's name, for the subtitle. */
  title: string
  /** A cash session rather than a tournament — only the words change. */
  isCash?: boolean
  /** `<hand id>#<step>` of the decision on screen, or null for the first one he has not reviewed. */
  selectedKey: string | null
  onSelect: (key: string) => void
  onBack: () => void
  hrefBack?: string
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
  /** "Ask about this hand" — the coach, opened on this hand. */
  onCoachHand?: (id: string) => void
}

/**
 * How much to trust the grade, in his words.
 *
 * The same names the replayer's review panel uses — SOURCE_LABEL and SOURCE_HELP
 * in components/DecisionsPanel.tsx. Copied rather than imported because that
 * file belongs to the replayer; if one changes, change the other.
 */
const SOURCE_LABEL: Record<SolutionSource, string> = {
  solved: 'Solved',
  nash: 'Nash',
  'ev-estimate': 'EV estimate',
  heuristic: 'Guideline',
  unsolved: 'Unsolved',
}
const SOURCE_HELP: Record<SolutionSource, string> = {
  solved: 'From a real postflop solve — the strategy and its EV are computed, not assumed.',
  nash: 'Exact push/fold equilibrium for this stack and these positions.',
  'ev-estimate':
    'Real EV arithmetic, but over assumed fold frequencies rather than a solve. Treat a disagreement here as worth thinking about, not as proof.',
  heuristic:
    'Charts and rules of thumb, not a solve. Useful guidance, but no EV behind it — treat a disagreement here as a prompt to think, not proof you were wrong.',
  unsolved: 'No engine can answer this one properly yet (multiway after the flop, or a straddled pot before it). Shown for context only.',
}

/** "rioplays raises to 450" → "Raise to 450": the action without his name. */
function chose(row: Row): string {
  const name = row.hand.heroName ?? ''
  const label = name && row.d.actionLabel.startsWith(name) ? row.d.actionLabel.slice(name.length).trim() : row.d.actionLabel
  return cap(
    label
      .replace(/^raises/, 'raise')
      .replace(/^calls/, 'call')
      .replace(/^bets/, 'bet')
      .replace(/^checks/, 'check')
      .replace(/^folds/, 'fold')
  )
}

export default function CloseCalls({
  data,
  title,
  isCash = false,
  selectedKey,
  onSelect,
  onBack,
  hrefBack,
  onOpenHand,
  hrefForHand,
  onCoachHand,
}: Props) {
  const { rows, note } = useGradedRows(data)
  const [units] = useUnits()
  const reviewed = useReviewed()
  const [saveError, setSaveError] = useState<string | null>(null)

  const list = useMemo(() => rows.filter(r => r.d.verdict === 'debatable').sort(byPlayOrder), [rows])
  // Unknown is not "none reviewed": while the marks cannot be read, nothing is
  // shown as reviewed or as still to do, and there is a way to ask again.
  const marksUnknown = !reviewed.loaded || (reviewed.error != null && !reviewed.items.length)
  const isReviewed = useCallback(
    (r: Row) => reviewed.items.some(i => i.hand === r.hand.id && i.step === r.d.step),
    [reviewed.items]
  )
  const done = list.filter(isReviewed).length

  // The one on screen: the address's, else the first not yet reviewed, else the first.
  const at = useMemo(() => {
    const i = selectedKey ? list.findIndex(r => r.key === selectedKey) : -1
    if (i >= 0) return i
    const open = list.findIndex(r => !isReviewed(r))
    return open >= 0 ? open : 0
  }, [list, selectedKey, isReviewed])
  const row = list[at] ?? null

  const go = useCallback(
    (i: number) => {
      const r = list[Math.max(0, Math.min(list.length - 1, i))]
      if (r) onSelect(r.key)
    },
    [list, onSelect]
  )

  // ← → switch, Enter replays. Not while typing, and not with a modifier — those
  // belong to the browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      if (e.key === 'ArrowRight') go(at + 1)
      else if (e.key === 'ArrowLeft') go(at - 1)
      else if (e.key === 'Enter' && row && !(t && /^(A|BUTTON)$/.test(t.tagName))) onOpenHand(row.hand.id, row.d.step)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, at, row, onOpenHand])

  // Keep the one on screen visible in the list as ← and → move through it —
  // locally, inside the list, never by scrolling the page.
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.cc5-item.on')
    const box = el?.closest('ol')
    if (!el || !box) return
    const top = el.offsetTop // the list is position: relative, so this is inside it
    if (top < box.scrollTop) box.scrollTop = top
    else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight
  }, [at])

  const fmt = (n: number) => (row ? fmtUnits(n, row.hand.bb, row.hand.currency, units) : String(n))
  const toggleReviewed = async () => {
    if (!row) return
    setSaveError(null)
    const was = isReviewed(row)
    try {
      await markReviewed(row.hand.id, row.d.step, !was)
      // Marking one moves on to the next he has not looked at — at his pace:
      // only on marking, never on a timer.
      if (!was) {
        const next = list.findIndex((r, i) => i > at && !isReviewed(r) && r.key !== row.key)
        if (next >= 0) go(next)
      }
    } catch (err: any) {
      setSaveError(String(err?.message ?? err))
    }
  }

  return (
    <div className="rp5 cc5">
      <header className="rp5-head">
        <div className="rp5-titles">
          <h1 className="rp5-title">Close calls</h1>
          <div className="rp5-meta">
            {title}
            <span className="rp5-dot" aria-hidden> · </span>
            {/* Never "0 reviewed" for a list that could not be read. */}
            {!reviewed.loaded ? (
              'loading your reviewed marks…'
            ) : marksUnknown ? (
              <>
                your reviewed marks could not be loaded{' '}
                <button type="button" className="rp5-textlink" onClick={() => void refreshReviewed()}>
                  Try again
                </button>
              </>
            ) : (
              `${done} of ${list.length} reviewed`
            )}
            {note && (
              <>
                <span className="rp5-dot" aria-hidden> · </span>
                <span title="Grades can still move while this is running">{note}</span>
              </>
            )}
          </div>
        </div>
        <a className="btn rp5-back" href={hrefBack} onClick={navClick(onBack)}>
          ‹ {isCash ? 'Session report' : 'Tournament report'}
        </a>
      </header>

      {!row ? (
        <Panel>
          <p className="rp5-empty">
            No close calls in this {isCash ? 'session' : 'tournament'} — every graded decision was clearly right or clearly wrong.
          </p>
        </Panel>
      ) : (
        <>
          <div className="cc5-cols">
            <Panel title="Decisions" aside={<span className="rp5-count">{list.length}</span>} className="cc5-list">
              <ol>
                {list.map((r, i) => (
                  <li key={r.key}>
                    <button
                      type="button"
                      className={`cc5-item${i === at ? ' on' : ''}${!marksUnknown && isReviewed(r) ? ' done' : ''}`}
                      aria-current={i === at}
                      onClick={() => go(i)}
                    >
                      <span className="cc5-n">{!marksUnknown && isReviewed(r) ? '✓' : i + 1}</span>
                      <Cards cards={r.hand.heroCards} />
                      <span className="cc5-label">
                        <b>
                          #{r.hand.index + 1} · {cap(r.d.street)}
                        </b>
                        <small>
                          {r.pos ? `${r.pos} · ` : ''}
                          {chose(r)}
                        </small>
                      </span>
                      <Chevron />
                    </button>
                  </li>
                ))}
              </ol>
              <p className="rp5-keys small muted" aria-hidden>
                ← → switch · ↵ replay
              </p>
            </Panel>

            <Panel
              title={`Hand #${row.hand.index + 1} · ${cap(row.d.street)}`}
              aside={<GradePill verdict={row.d.verdict} changed={row.d.coachVerdict} />}
              className="cc5-spot"
            >
              <p className="cc5-facing">{row.d.facing ?? (row.d.street === 'preflop' ? 'Folded to you.' : 'Your turn to act.')}</p>
              <MiniTable
                board={row.hand.board.slice(0, row.d.boardLen)}
                hole={row.hand.heroCards?.length === 2 ? [row.hand.heroCards[0], row.hand.heroCards[1]] : null}
                pot={fmt(row.d.pot)}
              />
              <div className="cc5-foot">
                <span>
                  You chose <b className="rp5-best">{chose(row)}</b>
                </span>
                <a
                  className="btn"
                  href={hrefForHand(row.hand.id, row.d.step)}
                  onClick={navClick(() => onOpenHand(row.hand.id, row.d.step))}
                  title="Open this decision in the replayer — Back returns here"
                >
                  Open in replayer <Arrow />
                </a>
              </div>
            </Panel>

            <Panel title="What to consider" className="cc5-why">
              <p className="cc5-lead">{resolveAmounts(row.d.advice.headline, fmt)}</p>
              <div className="cc5-source">
                <h3 title={SOURCE_HELP[row.d.solution.source]}>{SOURCE_LABEL[row.d.solution.source]}</h3>
                {row.d.advice.detail.map((t, i) => (
                  <p key={i}>{resolveAmounts(t, fmt)}</p>
                ))}
                {row.d.solution.note && <p className="small muted">{row.d.solution.note}</p>}
                {row.d.coachVerdict && (
                  <p className="small muted">
                    Graded close after a change — the app said {row.d.coachVerdict.appVerdict === 'good' ? 'good' : 'a mistake'}. {row.d.coachVerdict.why}
                  </p>
                )}
              </div>
              {onCoachHand && (
                <button type="button" className="rp5-textlink" onClick={() => onCoachHand(row.hand.id)}>
                  Ask about this hand <Chevron />
                </button>
              )}
              <div className="cc5-mark">
                {saveError && <p className="small neg">{saveError}</p>}
                <button
                  type="button"
                  className={`btn ${isReviewed(row) ? '' : 'primary'} cc5-markbtn`}
                  onClick={toggleReviewed}
                  aria-pressed={isReviewed(row)}
                  title={isReviewed(row) ? 'Take the mark off' : 'Saved on your account'}
                >
                  ✓ {isReviewed(row) ? 'Reviewed' : 'Mark reviewed'}
                </button>
              </div>
            </Panel>
          </div>

          <div className="cc5-pager">
            <button type="button" className="btn" onClick={() => go(at - 1)} disabled={at === 0}>
              ‹ Previous
            </button>
            <span className="muted">
              Decision {at + 1} / {list.length}
            </span>
            <button type="button" className="btn" onClick={() => go(at + 1)} disabled={at >= list.length - 1}>
              Next decision ›
            </button>
          </div>
        </>
      )}
    </div>
  )
}
