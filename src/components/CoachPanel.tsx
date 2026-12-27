// Ask-the-coach panel: the same coach as the Coach tab, scoped to one hand.
//
// It used to be a stateless explainer — every question shipped a freshly built
// context block and the conversation died with the hand. Now it is the agent
// from server/coach, on the thread `hand_<id>`, which means it fetches the hand
// itself, remembers what was asked about this hand weeks ago, can search its own
// notes, and writes down anything worth keeping. Come back to a hand and the
// argument you had about it is still here.
//
// The panel's own furniture — drag to resize, full screen, starter chips — is
// unchanged. Only the engine behind it moved.
import { afterCoachTool, afterCoachTurn } from '../lib/api'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { Hand } from '../lib/types'
import type { HandReport } from '../lib/report'
import {
  describeAction,
  fetchThread,
  handsTouched,
  streamChat,
  type CoachAction,
  type CoachTurn,
} from '../lib/coachChat'
import HandLink, { spansTournaments } from './HandLink'
import { popoutHref } from '../lib/nav'
import { Markdown } from '../lib/mdLite'
import '../styles/coach.css'
import '../styles/coachchat.css'

interface Props {
  hand: Hand
  report: HandReport
  /**
   * Jumping to another hand the coach brought up.
   *
   * It can reach the whole history now, so an answer about this hand may cite a
   * different one — and the link has to work even when the session picker is
   * filtered to a single tournament.
   */
  onOpenHand?: (id: string, step?: number) => void
  hrefForHand?: (id: string, step?: number) => string
  /** Move this conversation into the floating coach window. */
  onCoach?: (scope: string) => void
}

interface Live {
  reasoning: string
  content: string
}

const EMPTY: Live = { reasoning: '', content: '' }

const MODEL_HINT = 'remembers this hand'
const OPEN_KEY = 'felt-coach-open'
const H_KEY = 'felt-coach-h'

function starterChips(report: HandReport): string[] {
  const graded = report.decisions
  const worst =
    graded
      .filter(d => d.verdict === 'mistake')
      .sort((a, b) => (b.evLoss ?? 0) - (a.evLoss ?? 0))[0] ??
    graded.find(d => d.verdict === 'debatable')
  const chips = [
    worst
      ? `Why was my ${worst.street} ${worst.actionType} wrong?`
      : 'Was my play here right?',
    'What would a better player do?',
    'Explain the maths simply',
  ]
  if (graded.some(d => d.villainRange)) chips.push('What range should I put them on?')
  return chips
}

export default function CoachPanel({ hand, report, onOpenHand, hrefForHand, onCoach }: Props) {
  // Shut by default: nothing here should feel like it's running while you read a
  // hand. Sticky across hands, because opening it means you're in coaching mode.
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === '1'
    } catch {
      return false
    }
  })
  const [full, setFull] = useState(false)
  // null = use the stylesheet's height; a number means the user dragged it
  const [logH, setLogH] = useState<number | null>(() => {
    try {
      const n = Number(localStorage.getItem(H_KEY))
      return Number.isFinite(n) && n > 0 ? n : null
    } catch {
      return null
    }
  })
  const [messages, setMessages] = useState<CoachTurn[]>([])
  const [actions, setActions] = useState<CoachAction[]>([])
  const [live, setLive] = useState<Live>(EMPTY)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const logRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const ctrlRef = useRef<AbortController | null>(null)
  // bumped whenever a stream is superseded (new hand, stop) so late callbacks no-op
  const runRef = useRef(0)
  const stickRef = useRef(true)
  // mirrors live.content so Stop can salvage the partial answer without reading state
  const answerRef = useRef('')

  /** One thread per hand. Sanitised the same way the server names the file. */
  const scope = useMemo(() => `hand_${hand.id.replace(/[^\w.-]/g, '_')}`, [hand.id])
  const chips = useMemo(() => starterChips(report), [report])

  /**
   * A new hand is a different conversation — but not a blank one.
   *
   * The panel used to wipe the transcript here, so every visit to a hand
   * started from nothing and whatever was worked out about it last time was
   * gone. The thread is keyed on the hand and loaded back instead.
   */
  useEffect(() => {
    runRef.current++
    const run = runRef.current
    ctrlRef.current?.abort()
    ctrlRef.current = null
    answerRef.current = ''
    setMessages([])
    setActions([])
    setLive(EMPTY)
    setInput('')
    setErr(null)
    setBusy(false)
    fetchThread(scope)
      .then(msgs => {
        if (runRef.current === run) setMessages(msgs)
      })
      .catch(() => {
        /* no history for this hand yet, or the server is down — the composer
           still works, and a failed read must not block asking */
      })
  }, [hand.id, scope])

  useEffect(() => () => ctrlRef.current?.abort(), [])

  // ——— drag-to-resize ———
  // Pointer capture rather than window listeners: the drag keeps tracking even
  // when the cursor leaves the handle, and releases cleanly if the pointer dies.
  const dragRef = useRef<{ y: number; h: number } | null>(null)
  const latestH = useRef<number | null>(logH)

  const onGripDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = logRef.current
    if (!el) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { y: e.clientY, h: el.getBoundingClientRect().height }
  }

  const onGripMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d) return
    // floor keeps a readable log; ceiling leaves room for the composer and head
    const next = Math.max(120, Math.min(window.innerHeight - 230, d.h + (e.clientY - d.y)))
    latestH.current = next
    setLogH(next)
  }

  const onGripUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    e.currentTarget.releasePointerCapture(e.pointerId)
    try {
      if (latestH.current != null) localStorage.setItem(H_KEY, String(Math.round(latestH.current)))
    } catch {
      /* private mode — the size just won't persist */
    }
  }

  // full screen is a mode you must be able to leave without aiming at a button
  useEffect(() => {
    if (!full) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setFull(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [full])

  /** Collapsing kills any stream in flight — never leave a paid request running unseen. */
  const toggleOpen = useCallback(() => {
    setOpen(prev => {
      const next = !prev
      if (!next) {
        runRef.current++
        ctrlRef.current?.abort()
        ctrlRef.current = null
        setBusy(false)
        setLive(EMPTY)
      }
      try {
        localStorage.setItem(OPEN_KEY, next ? '1' : '0')
      } catch {
        /* private mode — the panel just won't remember */
      }
      return next
    })
  }, [])

  // follow the newest text, but only while the reader is already at the bottom
  useEffect(() => {
    const el = logRef.current
    if (!el || !stickRef.current) return
    el.scrollTop = el.scrollHeight
  }, [messages, live, busy, err])

  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    /**
     * Only while it is actually on screen.
     *
     * The replayer keeps this panel mounted behind a tab, and a textarea in a
     * `display: none` subtree reports `scrollHeight` 0 — which this would write
     * back as an inline `height: 0`, shutting the box permanently: the only
     * thing that re-runs the measurement is typing into the box it just closed.
     * `getClientRects` rather than `offsetParent`, which is also null for the
     * popped-out coach because that one is positioned fixed.
     */
    if (ta.getClientRects().length === 0) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`
  }, [input])

  const onLogScroll = () => {
    const el = logRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  const send = useCallback(
    async (text: string) => {
      const q = text.trim()
      if (!q || busy) return

      const run = ++runRef.current
      const next: CoachTurn[] = [...messages, { role: 'user', content: q }]
      const alive = () => runRef.current === run

      setMessages(next)
      setInput('')
      setErr(null)
      setLive(EMPTY)
      setBusy(true)
      stickRef.current = true
      answerRef.current = ''

      const ctrl = new AbortController()
      ctrlRef.current = ctrl

      let answer = ''
      // a clean end with nothing to show is a failure, not a completed turn
      let ok = false
      const used: CoachAction[] = []
      try {
        // No context block: the coach calls `hand` for itself, so what it reads
        // is whatever the app computes right now rather than a snapshot taken
        // when the message was typed.
        await streamChat({
          scope,
          message: q,
          onText: chunk => {
            answer += chunk
            if (!alive()) return
            answerRef.current = answer
            setLive(l => ({ ...l, content: l.content + chunk }))
          },
          onAction: a => {
            used.push(a)
            if (alive()) setActions([...used])
          },
          onActionDone: (name, write) => {
            const hit = [...used].reverse().find(a => a.name === name && !a.done)
            if (hit) {
              hit.done = true
              hit.write = write
            }
            afterCoachTool(name)
            if (alive()) setActions([...used])
          },
          onProposal: () => {
            /* Focus points are set from the Coach tab, where the confirm step
               lives. Proposing one from a hand panel would need a decision made
               in a 300px column about a fortnight of training. */
          },
          onDone: () => {
            ok = true
          },
          onError: message => {
            if (alive()) setErr(message)
          },
          signal: ctrl.signal,
        })
      } catch {
        // abort and transport failures land here; onError already covers the
        // cases the server could describe
        if (alive() && !answer) setErr('The coach could not be reached. Is the server running?')
      } finally {
        afterCoachTurn()
        if (alive()) {
          ctrlRef.current = null
          setBusy(false)
          setLive(EMPTY)
          setActions([])
          // keep a stopped answer — a partial read is still worth having
          if (answer.trim()) setMessages(m => [...m, { role: 'assistant', content: answer, actions: [...used] }])
          // setLive(EMPTY) just wiped the reasoning; without this the user is left
          // staring at their own question above nothing at all.
          else if (ok)
            setErr('The coach thought it through but did not produce an answer. Try asking again, or narrow the question.')
          // put the caret back where the next question goes; the browser brings it
          // into view, so a follow-up never starts with a scroll hunt
          taRef.current?.focus({ preventScroll: false })
        }
      }
    },
    [busy, messages, scope],
  )

  const stop = () => {
    const partial = answerRef.current
    runRef.current++
    ctrlRef.current?.abort()
    ctrlRef.current = null
    answerRef.current = ''
    setBusy(false)
    setLive(EMPTY)
    setActions([])
    // salvage whatever had already arrived
    if (partial.trim()) setMessages(m => [...m, { role: 'assistant', content: partial, partial: true }])
  }

  /**
   * Send this hand's conversation to the coach window.
   *
   * The same thread, the same coach — this panel and the Coach tab have always
   * been the same conversation, and the window name is reused so a second click
   * takes over the window already on his other screen rather than opening a
   * third one.
   */
  const popOut = () => {
    const win = window.open(
      `${window.location.pathname}${popoutHref(scope)}`,
      'snapfold-coach',
      'width=560,height=920,menubar=no,toolbar=no,location=no,status=no'
    )
    // A blocked popup returns null, and collapsing on the strength of a window
    // that never opened hides the conversation with nothing to show for it.
    if (!win) return
    win.focus()
    // Collapse: the conversation has moved to the other screen, and leaving it
    // open here means the same chat twice, one of them stale.
    if (open) toggleOpen()
  }

  /** Same, into the floating window — for one screen rather than two. */
  const dockIt = () => {
    onCoach?.(scope)
    if (open) toggleOpen()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send(input)
    }
  }

  const setupErr = !!err && /API_KEY/i.test(err)
  // an error still needs somewhere to appear, even with nothing else said yet
  const hasLog = messages.length > 0 || busy || !!err
  const thinking = busy && !live.content
  const status = busy ? (live.content ? 'answering…' : 'thinking…') : MODEL_HINT

  if (!open) {
    return (
      <section className="panel framed coach shut" aria-label="AI coach">
        <button type="button" className="coach-open" onClick={toggleOpen}>
          <span className="coach-open-mark" aria-hidden="true">
            ?
          </span>
          <span className="coach-open-text">
            <span className="coach-open-title">Ask about this hand</span>
            <span className="coach-open-sub">
              {messages.length > 0 ? `${messages.length} messages` : 'nothing runs until you ask'}
            </span>
          </span>
        </button>
      </section>
    )
  }

  const panel = (
    <section className={`panel framed coach${full ? ' full' : ''}`} aria-label="AI coach">
      <div className="coach-head">
        <h3>Coach</h3>
        <span className={`coach-status${busy ? ' live' : ''}`}>
          <span className="coach-dot" aria-hidden="true" />
          {status}
        </span>
        <button
          type="button"
          className="coach-icon"
          onClick={dockIt}
          title="Move this conversation into the coach column"
          aria-label="Move into the coach column"
        >
          ⧉
        </button>
        <button
          type="button"
          className="coach-icon"
          onClick={popOut}
          title="Open this hand's conversation in the coach window (for a second screen)"
          aria-label="Open in the coach window"
        >
          ↗
        </button>
        <button
          type="button"
          className="coach-icon"
          onClick={toggleOpen}
          title="Hide the coach (stops any answer in progress)"
          aria-label="Hide the coach"
        >
          ×
        </button>
      </div>

      {/* No conversation, no log. An empty transcript is just wasted column —
          the starter chips already say "you can ask things here". */}
      {hasLog && (
        <div
          className="coach-log filled"
          ref={logRef}
          onScroll={onLogScroll}
          aria-live="polite"
          // minHeight too: the stylesheet sets one, and min-height beats height,
          // so without this the grip refuses to drag below it
          style={logH != null && !full ? { height: logH, minHeight: logH } : undefined}
        >
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="coach-msg user">
                <div className="coach-bubble">{m.content}</div>
              </div>
            ) : (
              <div key={i} className="coach-msg bot">
                <Markdown text={m.content} className="coach-answer cx-body" />
                {/* Other hands it pulled up to answer about this one. The hand
                    in front of him is not one of them — linking to where he
                    already is would be noise. */}
                {(() => {
                  const others = handsTouched(m.actions ?? []).filter(h => h.id !== hand.id)
                  if (!others.length) return null
                  // Counting the hand on screen too: it is the one they are all
                  // being compared to, so a chip from elsewhere has to say so.
                  const named = spansTournaments([hand.tournamentName, ...others.map(h => h.card?.tournament)])
                  return (
                    <div className="cx-hands">
                      {others.map(h => (
                        <HandLink
                          key={h.id}
                          id={h.id}
                          card={h.card}
                          withTournament={named}
                          onOpen={id => onOpenHand?.(id, 0)}
                          href={hrefForHand}
                        />
                      ))}
                    </div>
                  )
                })()}
                {(m.actions ?? []).some(a => a.write) && (
                  <div className="cx-wrote small">
                    {(m.actions ?? []).filter(a => a.write).map(a => describeAction(a)).join(' · ')}
                  </div>
                )}
              </div>
            ),
          )}

          {busy && !!actions.length && (
            <ul className="cx-actions">
              {actions.map((a, i) => (
                <li key={i} className={`${a.done ? 'done' : 'live'}${a.write ? ' write' : ''}`}>
                  {describeAction(a)}
                </li>
              ))}
            </ul>
          )}

          {thinking && !actions.length && (
            <div className="coach-think">
              <div className="coach-think-head">thinking…</div>
            </div>
          )}

          {busy && live.content && (
            <div className="coach-msg bot">
              <Markdown text={live.content} className="coach-answer cx-body" />
              <span className="coach-caret" aria-hidden="true" />
            </div>
          )}

          {err && (
            <div className={`coach-err${setupErr ? ' setup' : ''}`} role="status">
              {setupErr ? (
                <>
                  <b>Coach not configured.</b> {err}
                </>
              ) : (
                err
              )}
            </div>
          )}
        </div>
      )}

      {messages.length === 0 && !busy && (
        <div className="coach-chips">
          {chips.map(c => (
            <button key={c} type="button" className="coach-chip" onClick={() => void send(c)}>
              {c}
            </button>
          ))}
        </div>
      )}

      <form
        className="coach-form"
        onSubmit={e => {
          e.preventDefault()
          void send(input)
        }}
      >
        <label className="coach-sr" htmlFor="coach-input">
          Ask the coach about this hand
        </label>
        <textarea
          id="coach-input"
          ref={taRef}
          className="coach-input"
          rows={1}
          value={input}
          placeholder={busy ? 'Waiting for the coach…' : 'Ask about this hand…'}
          disabled={busy}
          onChange={e => setInput(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button type="button" className="coach-btn stop" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="coach-btn send" disabled={!input.trim()}>
            Send
          </button>
        )}
      </form>

      {/* No grip in full screen — there's nothing left to drag it into. */}
      {!full && (
        <div
          className="coach-grip"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
          onDoubleClick={() => {
            setLogH(null)
            latestH.current = null
            try { localStorage.removeItem(H_KEY) } catch { /* nothing to undo */ }
          }}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the coach (double-click to reset)"
          title="Drag to resize · double-click to reset"
        />
      )}
    </section>
  )

  // Fixed positioning resolves against the nearest transformed ancestor, and the
  // view wrapper animates a transform — so inset:20px was sizing to the layout,
  // not the screen. Portalling to the body makes full screen mean the screen.
  return full ? createPortal(panel, document.body) : panel
}
