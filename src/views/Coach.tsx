// The terminal: the coach, in the app.
//
// The same coach the hand panel and the session review talk to, with the whole
// notebook behind it. Three things here are not just "a chat box":
//
//   Conversations persist and are listed. A thread you had about a hand three
//   weeks ago is still there, named, and the coach can search it — which is the
//   difference between a chat window and a coach that knows you.
//
//   It shows its working. Every look-up and every notebook write appears as it
//   happens, because a forty-second silence reads as a hang, and a coach that
//   edits its own memory invisibly is not one you can check.
//
//   It pops out. The button opens this same route in its own window for the
//   second screen, and clicking a hand there drives the REPLAYER in the main
//   window — which is the whole point of having two screens.
import { afterCoachTool, afterCoachTurn, verdictsChanged } from '../lib/api'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  confirmFocus,
  deleteThread,
  describeAction,
  awaitingReply,
  fetchThread,
  fetchThreads,
  handsTouched,
  newChatScope,
  shortHand,
  entryHeading,
  streamChat,
  threadSubtitle,
  type CoachAction,
  type CoachTurn,
  type FocusProposal,
  type SolveOffer,
  type SolveProgressEvent,
  type ThreadSummary,
} from '../lib/coachChat'
import SolveSpotCard from '../components/SolveSpotCard'
import { buildSolveSpot } from '../lib/solveSpot'
import { announceSolveSaved, requestOpenSolve } from '../lib/solveEvents'
import { gameOf } from '../lib/gameFormat'
import type { Hand } from '../lib/types'
import { handCardText, handCardTitle, type HandCard } from '../lib/handCard'
import { parseRangeScope } from '../lib/rangeSpot'
import { DOCK_COACH_MESSAGE, openCoachWindow } from '../components/coachWindow'
import { touchCoachScope } from '../components/coachRecent'
import { Markdown } from '../lib/mdLite'
import { useHandMentions } from '../lib/useHandMentions'
import type { LinkedText } from '../lib/handMentions'
import type { HeroRef } from '../lib/hero'
import HandLink, { HandNumber, spansTournaments } from '../components/HandLink'
import CoachSettings from '../components/CoachSettings'
import { coachNeedsKey, loadAccount } from '../lib/account'
import { useDictation } from '../components/useDictation'
import { useAccount } from '../lib/useAccount'
import { useCoachPrefs } from '../lib/coachPrefs'
import { stopTurnElsewhere, useLiveTurn, usePublishTurn, useTurnSource } from '../lib/liveTurn'
import '../styles/coachchat.css'

/** What the popout sends its opener when a hand is clicked. */
export const OPEN_HAND_MESSAGE = 'snapfold:open-hand'

interface Props {
  /** Which conversation to open: 'global', `chat_…`, `session_…`, `hand_…`. */
  scope?: string | null
  /** Running as its own window — no pop-out button, and hands drive the opener. */
  standalone?: boolean
  /**
   * Sitting inside another page (the session review), so: no conversation list,
   * no pop-out, and a bounded height instead of claiming the viewport.
   */
  embedded?: boolean
  /** In the floating dock: show the conversation list toggle and the popout. */
  docked?: boolean
  /**
   * The hand the replayer is showing.
   *
   * Present means hand-review mode is possible: the conversation stays where it
   * is and the hand moves under it, so he can step through hands and keep
   * talking in one thread instead of starting a new one per hand.
   */
  viewing?: string | null
  /**
   * How to say that hand's name: number, cards, result.
   *
   * Passed in rather than derived, because this component never holds the hand
   * history — in the popout there is none to hold. See src/lib/handCard.ts.
   */
  viewingCard?: HandCard | null
  /** What to offer when the conversation is empty. */
  suggestions?: string[]
  /** Told when the open conversation changes, so the address bar can follow. */
  onScopeChange?: (scope: string) => void
  /** In-app navigation to a hand. Absent in the popout, which posts to its opener. */
  onOpenHand?: (id: string, step?: number) => void
  hrefForHand?: (id: string, step?: number) => string
  /**
   * The conversation has moved into its own window, so whatever is hosting this
   * copy should get out of the way.
   *
   * Two of the same chat on one screen is just noise, and the one left behind
   * is the stale one — it does not follow what you say in the window that has
   * focus.
   */
  onPopOut?: () => void
  /**
   * His hands, where this window has them, so a solve card is rebuilt from the
   * hand by the same function the replayer uses — same key, no duplicate in the
   * library after the range model changes. The popout has none and falls back
   * to the spot the coach sent.
   */
  hands?: Hand[]
  /** His names at the table, with `hands`: what the numbers in an answer link to. */
  heroNames?: HeroRef
  /** Extra buttons at the end of the conversation's header — the side panel's hide and close. */
  headTools?: ReactNode
  /** The side panel is tucked away: dictation stops and its shortcut does nothing. */
  hidden?: boolean
}

/**
 * Why the coach cannot answer right now, said in the conversation rather than
 * in place of it. The panel used to be swapped for a bare "Could not check your
 * coach" card, which hid the conversation he was in and read as if the coach
 * had gone; the conversation is still there, the coach just cannot reach the
 * account or has no key to answer with.
 */
interface Blocked {
  reason: string
  placeholder: string
  action: { label: string; run: () => void } | null
}

/** The Settings → Coach connection card, from wherever the coach is. */
export const OPEN_COACH_SETTINGS = 'snapfold:open-coach-settings'
function openCoachSettings(standalone: boolean) {
  // The popout has no Settings of its own: ask the main window, and go there.
  if (standalone && window.opener) {
    window.opener.postMessage({ type: OPEN_COACH_SETTINGS }, window.location.origin)
    window.opener.focus()
    return
  }
  window.dispatchEvent(new CustomEvent(OPEN_COACH_SETTINGS))
}

/**
 * A solve the coach ran: open in full under the reply that ran it, folded to
 * one line in older replies (a long thread of grids is a wall).
 */
function CoachSolveCard({ offer, hands }: { offer: SolveOffer; hands?: Hand[] }) {
  const hand = useMemo(() => hands?.find(h => h.id === offer.handId) ?? null, [hands, offer.handId])
  const spot = useMemo(() => (hand ? buildSolveSpot(hand, offer.step) : offer.spot), [hand, offer])
  return (
    <SolveSpotCard
      spot={spot}
      handId={offer.handId}
      step={offer.step}
      game={hand ? gameOf(hand) : (offer.game ?? null)}
      resumeCall={offer.callId}
      lazy={!offer.fresh}
    />
  )
}

const DEFAULT_SUGGESTIONS = [
  'What should I work on tonight?',
  'How did my last session actually go?',
  'Am I really getting better at folding preflop?',
  'What have you told me before about 3-betting?',
]

/**
 * What a tournament thread opens with.
 *
 * Written as the question he would have typed, because it is appended to the
 * thread and he will read it back — an instruction phrased at the model reads
 * like machinery leaking onto the page.
 *
 * It asks for the comparison rather than a recap: the stats, the verdicts and
 * the hand list are already on the screen behind this window, and reading them
 * back is the one thing the coach must not spend a turn on. The agent already
 * knows which tournament this is — see contextFor in server/coach/agent.mjs.
 */
/**
 * Threads this page has already opened for itself.
 *
 * Module scope on purpose: the dock and a popout are separate React trees in the
 * same window, and remounting either one must not re-ask a question that is
 * still being answered. It is deliberately not persisted — the durable version
 * of this check is `openingOnly`, which the server makes against the thread.
 */
const asked = new Set<string>()

const OPENING_TOURNAMENT =
  'Give me a short read on this tournament. How did I play it against my recent baseline, ' +
  'what actually cost me, and does any of it connect to what we have worked on before? ' +
  'Do not read back the numbers on my screen.'

/**
 * The same, for a night.
 *
 * A night is several tournaments and the question a night raises is different:
 * not "what happened here" but "was this the same me as usual". Phrased so the
 * answer has to be about the pattern rather than a tour of each tournament,
 * which is what a session summary decays into.
 */
const OPENING_SESSION =
  'Give me a short read on this session. Was this how I have been playing lately, or did something change? ' +
  'What actually cost me across the night, and does any of it connect to what we have worked on before? ' +
  'Do not read back the numbers on my screen.'

/**
 * And a spot on the Ranges page.
 *
 * Asks about the edges rather than the range, because the range is the thing he
 * is already looking at — 169 squares with an EV on each. What a grid cannot
 * show is which of those numbers are close enough to move.
 */
const OPENING_RANGE =
  'Walk me through this spot. Which hands are close enough that the answer would flip, ' +
  'what moves them, and how does this compare to the way I have actually been playing these? ' +
  'Do not read the grid back to me.'

/**
 * And a quiz. Short, because it is his voice asking to be tested: the rules of
 * how — diagnose first, one question at a time — are the coach's, in its
 * instructions for this scope (server/coach/agent.mjs).
 */
const OPENING_QUIZ = 'Quiz me on this. Find out what I already know first.'
const OPENING_REVIEW = 'Quiz me on what\u2019s due.'

/** What a thread asks itself on first opening, or null if it asks nothing. */
function openingFor(scope: string): string | null {
  if (scope === 'quiz_review') return OPENING_REVIEW
  if (scope.startsWith('quiz_')) return OPENING_QUIZ
  if (scope.startsWith('tournament_')) return OPENING_TOURNAMENT
  if (scope.startsWith('session_')) return OPENING_SESSION
  if (scope.startsWith('range_')) return OPENING_RANGE
  return null
}

/**
 * The coach, or — until the account has an AI key of its own — the way to connect
 * one. Held out here so the chat below keeps its hooks untouched.
 */
export default function Coach(props: Props) {
  const acct = useAccount()
  // A popout with no main window to send him to cannot open Settings.
  const canOpenSettings = !props.standalone || !!window.opener
  const blocked: Blocked | null =
    acct.status === 'error'
      ? {
          reason: acct.message,
          placeholder: 'The coach can\u2019t answer until it reconnects',
          action: { label: 'Try again', run: () => void loadAccount() },
        }
      : coachNeedsKey(acct)
        ? {
            reason: canOpenSettings
              ? 'No AI key connected. The coach runs on your own Claude or DeepSeek key.'
              : 'No AI key connected. Connect one in Settings \u2192 Coach connection.',
            placeholder: 'Connect an AI key to ask the coach',
            action: canOpenSettings
              ? { label: 'Connect a key', run: () => openCoachSettings(!!props.standalone) }
              : null,
          }
        : null
  return <CoachChat {...props} blocked={blocked} />
}

function CoachChat({
  scope: initialScope,
  standalone = false,
  embedded = false,
  docked = false,
  viewing = null,
  viewingCard = null,
  suggestions = DEFAULT_SUGGESTIONS,
  onScopeChange,
  onOpenHand,
  hrefForHand,
  onPopOut,
  headTools = null,
  hidden = false,
  blocked = null,
  hands,
  heroNames,
}: Props & { blocked?: Blocked | null }) {
  const [scope, setScope] = useState(initialScope || 'global')
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  /**
   * Whether the list is empty because there is nothing, or because the request
   * failed.
   *
   * These were the same state, and they are not the same fact. A server that was
   * briefly down rendered as "No conversations yet." — an error reported as the
   * loss of the one thing in this app that cannot be recomputed. He read it as
   * exactly that, and it was not true.
   */
  const [threadsFailed, setThreadsFailed] = useState(false)
  /**
   * And whether it has been asked at all. Before the first answer the list is
   * unknown, not empty — the column used to show "No conversations yet." for
   * the whole time it was open, because it never asked.
   */
  const [threadsLoaded, setThreadsLoaded] = useState(false)
  const [entries, setEntries] = useState<CoachTurn[]>([])
  /** The hands each answer names by number, as links. */
  const mentions = useHandMentions(scope, entries, hands, heroNames)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [actions, setActions] = useState<CoachAction[]>([])
  /** The coach's solve, while it runs: "Solving the turn… 60%". */
  const [solving, setSolving] = useState<SolveProgressEvent | null>(null)
  const [streaming, setStreaming] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [proposal, setProposal] = useState<FocusProposal | null>(null)
  const [proposalState, setProposalState] = useState<'open' | 'saving' | 'set'>('open')
  const [loaded, setLoaded] = useState(false)
  const [showList, setShowList] = useState(!standalone && !embedded)
  /**
   * Follow the replayer.
   *
   * On by default wherever a hand is on screen: the reason to have the coach
   * open while stepping through hands is that it keeps up. Off is for when he
   * wants to talk about something other than what is in front of him.
   */
  const [follow, setFollow] = useState(true)
  /**
   * Is the conversation showing its own end?
   *
   * Only for the "back to the bottom" button. The scrolling rule below is the
   * real logic and does not read this — it decides per event, from the element,
   * because state is one render behind a stream arriving forty times a second.
   */
  const [atBottom, setAtBottom] = useState(true)

  // Size and palette for this surface only — see lib/coachPrefs.ts.
  const [prefs, setPrefs] = useCoachPrefs()

  /**
   * In its own window, the window is the coach.
   *
   * The panel covers the viewport, but the page behind it still paints its own
   * background and the dark-room noise overlay — so a light coach sat in a
   * black frame with grain over it. Only when standalone: in the dock or the
   * night report the palette must stay inside the panel.
   */
  useEffect(() => {
    if (!standalone) return
    const root = document.documentElement
    root.setAttribute('data-cx-theme', prefs.theme)
    return () => root.removeAttribute('data-cx-theme')
  }, [standalone, prefs.theme])
  const following = !!viewing && follow

  const abort = useRef<AbortController | null>(null)

  /**
   * Read the thread back until the question at the end of it has an answer.
   *
   * For a question another request is already answering — the server said
   * `already-open`. That happens when he pops the coach out while the column
   * is asking a tournament's opening question: the new window finds the thread
   * empty, asks too, and is refused. Reading once showed his question with
   * nothing under it, because the answer was still being written; and the
   * live relay from the other window cannot be relied on, since that window's
   * column may already be gone. So: every few seconds, for as long as a long
   * turn takes, and stop the moment the answer is there or he moves on.
   */
  const waitTimer = useRef<number | null>(null)
  const scopeNow = useRef(scope)
  scopeNow.current = scope
  const followAnswer = useCallback((s: string) => {
    if (waitTimer.current != null) window.clearTimeout(waitTimer.current)
    let tries = 0
    const check = () => {
      waitTimer.current = null
      fetchThread(s)
        .then(msgs => {
          if (scopeNow.current !== s) return
          setEntries(msgs)
          if (msgs[msgs.length - 1]?.role === 'user') {
            if (++tries < 60) waitTimer.current = window.setTimeout(check, 3000)
          } else {
            // The answer this was waiting for has landed. Its tools ran out of
            // sight, so whether it changed a grade is unknown: re-read them.
            verdictsChanged()
          }
        })
        .catch(() => {})
    }
    check()
  }, [])
  useEffect(
    () => () => {
      if (waitTimer.current != null) window.clearTimeout(waitTimer.current)
      waitTimer.current = null
    },
    [scope]
  )

  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  // The conversation on screen is the current one, for the Coach button — in
  // the column and the popout, where he chose it. Not in a coach embedded in a
  // report, which shows its own thread whether or not he is talking to it.
  useEffect(() => {
    if (!embedded || docked) touchCoachScope(scope)
  }, [scope, embedded, docked])

  // A scope handed down from the address bar wins over whatever is open.
  useEffect(() => {
    if (initialScope && initialScope !== scope) setScope(initialScope)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialScope])

  const refreshThreads = useCallback(() => {
    fetchThreads()
      .then(t => {
        setThreads(t)
        setThreadsFailed(false)
        setThreadsLoaded(true)
      })
      // The list already on screen is kept. It was true a moment ago, and a
      // stale list is a better answer than an empty one.
      .catch(() => setThreadsFailed(true))
  }, [])

  useEffect(() => {
    // Embedded in a page there is no list to fill, and the request would be
    // pure waste on a page that already fetches plenty. The column beside the
    // page is embedded too, but it HAS a list — skipping it there left that
    // list permanently empty.
    if (!embedded || docked) refreshThreads()
  }, [refreshThreads, embedded, docked])

  /**
   * An answer to this conversation being written in ANOTHER window.
   *
   * The coach on his second screen holds the stream; a dock opened on the same
   * conversation shows what it has so far, and reads the thread back once it
   * settles. See lib/liveTurn.ts for why the stream is not simply moved.
   */
  const turnSource = useTurnSource()
  /** The other window said its turn ended: a question left unanswered was stopped, not pending. */
  const over = useRef(false)
  const elsewhere = useLiveTurn(
    turnSource,
    scope,
    useCallback(() => {
      over.current = true
      void fetchThread(scope).then(setEntries).catch(() => {})
      refreshThreads()
    }, [scope, refreshThreads])
  )
  // The question was put to the server before the first word came back, so the
  // moment another window is seen writing, the thread already has it.
  const liveElsewhere = !!elsewhere
  useEffect(() => {
    if (liveElsewhere) void fetchThread(scope).then(setEntries).catch(() => {})
  }, [liveElsewhere, scope])

  /**
   * An answer nobody on this machine is streaming any more, still being written
   * on the server: he popped the coach out, or reloaded, just after asking. The
   * thread is read every few seconds until it is there.
   */
  const waiting =
    loaded && !busy && !streaming && !elsewhere && !error && !over.current && awaitingReply(entries, Date.now())
  useEffect(() => {
    if (!waiting) return
    let alive = true
    let timer = 0
    const look = async () => {
      const turns = await fetchThread(scope).catch(() => null)
      if (!alive) return
      if (turns && turns.at(-1)?.role === 'assistant') {
        setEntries(turns)
        refreshThreads()
        afterCoachTurn()
        return
      }
      if (turns && !awaitingReply(turns, Date.now())) {
        setError('That answer never arrived. Ask it again.')
        return
      }
      timer = window.setTimeout(look, 4000)
    }
    timer = window.setTimeout(look, 3000)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [waiting, scope, refreshThreads])


  useEffect(() => {
    let alive = true
    over.current = false
    setLoaded(false)
    setError(null)
    setProposal(null)
    fetchThread(scope)
      .then(msgs => {
        if (!alive) return
        setEntries(msgs)
        setLoaded(true)
        // A tournament thread opened for the first time asks its own opening
        // question, so the box is not blank and he is not made to invent one.
        // Only when empty: coming back to this tournament next week should be
        // coming back to what was said, not to the same opening again.
        //
        // Both guards are load-bearing and neither is enough alone. `msgs` is a
        // fetch that has already finished, and a turn takes the better part of a
        // minute to answer — so a second open during the first one still sees an
        // empty thread. `asked` closes that within this page; `openingOnly` lets
        // the server, which is holding the thread, refuse outright.
        const opener = openingFor(scope)
        // Not while the coach cannot answer: the question would fail, and
        // `asked` would then stop it ever being asked once it can.
        if (!msgs.length && opener && !asked.has(scope) && !blockedRef.current) {
          asked.add(scope)
          void send(opener, true)
        }
      })
      .catch(e => {
        if (!alive) return
        setError(String(e.message ?? e))
        setLoaded(true)
      })
    return () => {
      alive = false
    }
  }, [scope])

  /**
   * Where the conversation opens, and whether it follows.
   *
   * Opening lands at the BOTTOM: a conversation that opens on its oldest
   * message is one he has to scroll through every time to reach what he just
   * said. After that it only follows when he is already near the end — yanking
   * the view down while he reads something further up is worse than not
   * following at all.
   */
  const landed = useRef(false)
  useEffect(() => {
    landed.current = false
  }, [scope])
  useEffect(() => {
    const el = log.current
    if (!el) return
    if (!landed.current && loaded) {
      landed.current = true
      el.scrollTop = el.scrollHeight
      setAtBottom(true)
      return
    }
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
      el.scrollTop = el.scrollHeight
      setAtBottom(true)
    }
  }, [entries, streaming, actions, loaded])

  const onLogScroll = useCallback(() => {
    const el = log.current
    if (!el) return
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 120)
  }, [])

  // Smooth here and nowhere else: this is the one scroll he asked for, so it
  // can afford to show him the distance. See the note in coachchat.css.
  const toEnd = () => log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' })

  /**
   * The box is as tall as what is in it.
   *
   * Two fixed rows meant a long question scrolled up out of its own field as he
   * typed it, so the thing he was about to send was the one thing he could not
   * read. Layout effect rather than effect: the height is measured and set
   * before the frame paints, or the box visibly jumps a line behind the caret.
   *
   * The CSS max-height is what stops it eating the conversation, and it is read
   * back here rather than duplicated: the box only becomes scrollable once it
   * is actually at that height. Left permanently scrollable, a sub-pixel
   * rounding on the fitted height was enough to park a scrollbar down the side
   * of an empty one-line field.
   */
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    const max = parseFloat(getComputedStyle(el).maxHeight)
    const want = el.scrollHeight
    const capped = Number.isFinite(max) && want > max
    el.style.height = `${capped ? max : want}px`
    el.style.overflowY = capped ? 'auto' : 'hidden'
  }, [draft, prefs.zoom])

  /**
   * Put the caret where the next question goes — without moving the page.
   *
   * `focus()` scrolls the focused element into view, and embedded in the
   * Sessions page this box sits below a screenful of stats: opening the tab
   * jumped straight past the results to the chat, which looked like the page
   * had loaded halfway down. Never autofocus when embedded, since the coach is
   * not what he came to that page for, and use preventScroll everywhere else so
   * finishing an answer cannot yank the view either.
   */
  useEffect(() => {
    if (embedded || busy) return
    input.current?.focus({ preventScroll: true })
  }, [busy, scope, embedded])

  /**
   * In its own window the list is a drawer over the conversation, so picking
   * one has to put it away — otherwise the thread he just chose is behind the
   * panel he chose it from. Before the early return: tapping the conversation
   * you are already in is still an answer to "which one", and it should close.
   */
  useEffect(() => {
    if (!standalone || !showList) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowList(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [standalone, showList])

  const open = useCallback(
    (next: string) => {
      if (standalone) setShowList(false)
      if (next === scope) return
      abort.current?.abort()
      abort.current = null
      setBusy(false)
      setStreaming('')
      setActions([])
      setScope(next)
      onScopeChange?.(next)
    },
    [scope, onScopeChange, standalone]
  )

  const openHand = useCallback(
    (id: string) => {
      if (standalone) {
        // The popout has no replayer of its own; the main window does.
        window.opener?.postMessage({ type: OPEN_HAND_MESSAGE, id, step: 0 }, window.location.origin)
        return
      }
      onOpenHand?.(id, 0)
    },
    [standalone, onOpenHand]
  )

  /** The solve in the replayer: that hand, at that decision, with its solve open. */
  const openSolve = useCallback(
    (o: SolveOffer) => {
      if (standalone) {
        window.opener?.postMessage({ type: OPEN_HAND_MESSAGE, id: o.handId, step: o.step, solve: true }, window.location.origin)
        return
      }
      requestOpenSolve({ handId: o.handId, step: o.step })
      onOpenHand?.(o.handId, o.step)
    },
    [standalone, onOpenHand]
  )

  const send = useCallback(
    async (message: string, openingOnly = false) => {
      const text = message.trim()
      // Another window writing on this thread blocks it just like our own turn:
      // the server holds no lock, and two answers to one thread interleave.
      if (!text || busy || elsewhere || blockedRef.current) return
      touchCoachScope(scope)
      setDraft('')
      setError(null)
      setProposal(null)
      setProposalState('open')
      setEntries(e => [
        ...e,
        {
          role: 'user',
          content: text,
          viewing: following ? viewing : null,
          // Named immediately rather than waiting for the thread to be read back:
          // the marker appears the moment he asks, and "a hand" for the length of
          // an answer is the whole complaint.
          viewingCard: following ? viewingCard : null,
        },
      ])
      setBusy(true)
      setActions([])
      setStreaming('')

      const ac = new AbortController()
      abort.current = ac
      let reply = ''
      const used: CoachAction[] = []
      const offers: SolveOffer[] = []

      await streamChat({
        scope,
        message: text,
        // Only when following: otherwise a question about last week's session
        // would arrive tagged with whatever hand happens to be behind the dock.
        viewing: following ? viewing : null,
        openingOnly,
        signal: ac.signal,
        onText: chunk => {
          reply += chunk
          setStreaming(reply)
        },
        onAction: a => {
          used.push(a)
          setActions([...used])
        },
        onActionDone: (name, write) => {
          const hit = [...used].reverse().find(a => a.name === name && !a.done)
          if (hit) {
            hit.done = true
            hit.write = write
          }
          afterCoachTool(name)
          setActions([...used])
        },
        onProposal: p => setProposal(p),
        onSolveProgress: p => setSolving(p.done ? null : p),
        onSolveOffer: o => {
          offers.push({ ...o, fresh: true })
          // Saved on the server already (unless it is still running — then the
          // card under the reply saves it and says so): grades and the replayer
          // follow now, not on the next reload.
          if (!o.callId) announceSolveSaved({ handId: o.handId, step: o.step })
        },
        // The server holds the thread and we do not: it declined because
        // something has already been said here. Take the question back off the
        // screen — leaving it would show him a message nobody will answer.
        onAlreadyOpen: () => {
          setEntries(e => e.filter(m => !(m.role === 'user' && m.content === text)))
          followAnswer(scope)
        },
        onDone: () => {
          afterCoachTurn()
          setEntries(e => [
            ...e,
            { role: 'assistant', content: reply, actions: [...used], ...(offers.length ? { solveOffers: [...offers] } : {}) },
          ])
          setStreaming('')
          setActions([])
          setSolving(null)
          // A brand-new conversation only exists in the sidebar once it has been
          // used — and it takes its name from what he just asked.
          refreshThreads()
        },
        onError: msg => {
          afterCoachTurn()
          setError(msg)
          if (reply.trim()) {
            setEntries(e => [...e, { role: 'assistant', content: reply, partial: true, actions: [...used] }])
          }
          setStreaming('')
          setActions([])
          setSolving(null)
          refreshThreads()
        },
      })

      abort.current = null
      setBusy(false)
    },
    [busy, elsewhere, scope, refreshThreads, following, viewing, viewingCard]
  )

  /**
   * Dictation: the mic in the text box. Speech in only — nothing is read out.
   * See components/useDictation.ts.
   */
  const dict = useDictation(draft, setDraft)
  const stopDictation = dict.stop
  // A boolean, not the object: `blocked` is rebuilt on every render upstream.
  const isBlocked = !!blocked
  // Never listening into a hidden panel, another thread, or a box that is off.
  useEffect(() => {
    stopDictation()
  }, [scope, hidden, isBlocked, stopDictation])
  /** Send, ending dictation first: what is in the box is what goes. */
  const sendDraft = () => {
    if (dict.listening) dict.stop()
    void send(draft)
  }
  // ⌘⇧Space (Ctrl+Shift+Space elsewhere): start or stop listening. Not a
  // replayer key, and not a character anyone types. Only in the panel or the
  // popout, so an embedded coach elsewhere on the page does not answer it too.
  const dictToggle = dict.toggle
  useEffect(() => {
    if (!dict.supported || (!docked && !standalone) || hidden || isBlocked) return
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !e.shiftKey || !(e.metaKey || e.ctrlKey)) return
      e.preventDefault()
      input.current?.focus({ preventScroll: true })
      dictToggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dict.supported, docked, standalone, hidden, isBlocked, dictToggle])

  const stop = () => {
    abort.current?.abort()
    abort.current = null
    setBusy(false)
    if (streaming.trim()) {
      setEntries(e => [...e, { role: 'assistant', content: streaming, partial: true, actions }])
    }
    setStreaming('')
    setActions([])
    setSolving(null)
  }

  // What this window is writing, for a coach on the same thread in another one.
  usePublishTurn(turnSource, scope, { busy, text: streaming, actions }, stop)

  /** Stop, whichever window is holding the stream. */
  const stopAnywhere = () => {
    if (busy) stop()
    else if (elsewhere) stopTurnElsewhere(scope)
  }

  const remove = async (t: ThreadSummary) => {
    await deleteThread(t.scope)
    refreshThreads()
    if (t.scope === scope) open(newChatScope())
  }

  const acceptProposal = async () => {
    if (!proposal) return
    setProposalState('saving')
    try {
      await confirmFocus(proposal)
      setProposalState('set')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setProposalState('open')
    }
  }

  const popOut = () => {
    // Only once the window is really there. A blocked popup returns null, and
    // closing this copy on the strength of a window that never opened would
    // take the coach away and leave nothing to explain where it went.
    if (!openCoachWindow(scope)) return
    onPopOut?.()
  }

  /**
   * Back into the page it came from.
   *
   * The window cannot dock itself — the dock belongs to the other document — so
   * it hands the conversation over and closes. Read once: `window.opener` goes
   * null when the opener navigates away, and a button that disappears while he
   * is reading is worse than one that reports it cannot do it.
   */
  const [hasOpener] = useState(() => !!window.opener)
  /**
   * Pressed mid-answer: the conversation has moved, this window has not yet.
   *
   * The stream is a fetch owned by this page, and closing the page would kill
   * it — the server stops the model, and the dock that just opened reads the
   * thread before the cut-off text is written down: his question with nothing
   * under it. So the window stays, behind the main one, until the answer is
   * finished, publishing it the whole way (lib/liveTurn.ts), and closes itself
   * on the last word.
   */
  const [closing, setClosing] = useState(false)
  const popIn = () => {
    try {
      window.opener?.postMessage({ type: DOCK_COACH_MESSAGE, scope }, window.location.origin)
    } catch {
      // The opener is gone or is another origin now; closing anyway would take
      // the conversation off both screens.
      return
    }
    if (busy) setClosing(true)
    else window.close()
  }
  // After usePublishTurn above, so the final "settled" goes out before the
  // window that would have sent it is gone.
  useEffect(() => {
    if (closing && !busy) window.close()
  }, [closing, busy])

  const fresh = loaded && !entries.length && !streaming && !elsewhere
  // Whichever window is writing, the bubble is the same bubble.
  const liveText = busy || streaming ? streaming : (elsewhere?.text ?? '')
  const liveActions = busy || streaming ? actions : (elsewhere?.actions ?? [])

  /**
   * The ☰, rendered into whichever header is on the left.
   *
   * One button, two possible homes — never two buttons. The list's header and
   * the conversation's are the same height with the same left padding, so the
   * control lands in the same place on the screen either way, which is the
   * entire point: it used to be inside the conversation's header only, and
   * opening the list pushed it 236px to the right, out from under the cursor
   * that had just pressed it.
   */
  const canToggleList = !embedded || docked
  const listToggle = canToggleList ? (
    <button
      className="cx-list-toggle"
      onClick={() => setShowList(s => !s)}
      title={showList ? 'Hide conversations' : 'Show conversations'}
      aria-label={showList ? 'Hide conversations' : 'Show conversations'}
      aria-expanded={showList}
    >
      <SidebarIcon />
    </button>
  ) : null

  // A free chat is named by what he asked; everything else is named by what it
  // is about. The stored title of a tournament thread is its opening question,
  // which is the same canned sentence in every one of them.
  const heading = scope.startsWith('chat_')
    ? threads.find(t => t.scope === scope)?.title || 'New conversation'
    : headingFor(scope)

  return (
    <div
      className={`cx${standalone ? ' cx-standalone' : ''}${embedded ? ' cx-embedded' : ''}${showList ? ' cx-with-list' : ''}`}
      data-cx-theme={prefs.theme}
      /* zoom scales type, padding and bubbles together; --cx-zoom lets the
         three height rules divide it back out so the panel still fits. */
      style={{ zoom: prefs.zoom, ['--cx-zoom' as string]: prefs.zoom }}
    >
      {showList && (
        <aside className="cx-list">
          <div className="cx-list-head">
            {listToggle}
            <span className="cx-list-heading">Conversations</span>
          </div>
          <button className="cx-new" onClick={() => open(newChatScope())}>
            <PlusIcon /> New conversation
          </button>
          <div className="cx-list-scroll">
            {threads.map(t => (
              <div key={t.scope} className={`cx-thread${t.scope === scope ? ' on' : ''}`}>
                <button className="cx-thread-open" onClick={() => open(t.scope)} title={t.title}>
                  {/* A tournament thread is named by its tournament, not by its
                      first message — that message is the opener this page asks
                      on his behalf, so every one of them read "Give me a short
                      read on this tourname…" and the list distinguished none of
                      them. Same rule as the header above. */}
                  <span className="cx-thread-title">
                    {t.scope.startsWith('tournament_') || t.scope.startsWith('quiz_') ? headingFor(t.scope) : t.title || 'Untitled'}
                  </span>
                  <span className="cx-thread-sub">{threadSubtitle(t)}</span>
                </button>
                <button
                  className="cx-thread-del"
                  onClick={() => remove(t)}
                  title="Delete this conversation"
                  aria-label="Delete this conversation"
                >
                  ×
                </button>
              </div>
            ))}
            {!threads.length &&
              (threadsFailed ? (
                <p className="cx-list-empty small">
                  Could not reach the server, so this list is unknown — <b>not</b> empty. Nothing has been lost.{' '}
                  <button className="cx-retry" onClick={refreshThreads}>
                    Try again
                  </button>
                </p>
              ) : threadsLoaded ? (
                <p className="cx-list-empty small">No conversations yet.</p>
              ) : (
                <p className="cx-list-empty small">Loading your conversations…</p>
              ))}
          </div>
        </aside>
      )}
      {/* Only ever visible where the list overlays the conversation — see the
          media query. Somewhere to click that means "put that away". */}
      {showList && (
        <button className="cx-scrim" onClick={() => setShowList(false)} tabIndex={-1} aria-hidden="true" />
      )}

      <div className="cx-main">
        <header className="cx-head">
          {!showList && listToggle}
          <div className="cx-titles">
            <span className="cx-title" title={heading}>
              {heading}
            </span>
            {following && (
              <span className="cx-sub" title={viewingCard ? handCardTitle(viewingCard) : undefined}>
                {viewingCard ? handCardText(viewingCard, true) : shortHand(viewing)}
              </span>
            )}
          </div>
          <div className="cx-head-tools">
            {!!viewing && (
              <button
                className={`cx-follow${following ? ' on' : ''}`}
                onClick={() => setFollow(f => !f)}
                title={
                  following
                    ? 'Following the replayer — the coach answers about whichever hand you are on'
                    : 'Not following — the coach talks about this conversation, not the hand on screen'
                }
              >
                {following ? '◉ following' : '○ follow'}
              </button>
            )}
            <CoachSettings prefs={prefs} onChange={setPrefs} />
            {!standalone && (!embedded || docked) && (
              <button className="cx-pop" onClick={popOut} title="Open in its own window for a second screen">
                Pop out ↗
              </button>
            )}
            {/* Only when there is a page to go back to. Opened from a bookmark
                or reloaded after the opener closed, this window has no home and
                a button offering to send it to one would do nothing. */}
            {standalone && hasOpener && (
              <button className="cx-pop" onClick={popIn} title="Put the conversation back beside the page in the main window">
                ↙ Pop in
              </button>
            )}
            {headTools}
          </div>
        </header>

        <div className="cx-log" ref={log} onScroll={onLogScroll}>
         <div className="cx-stream">
          {blocked && (
            <div className="cx-blocked" role="status">
              <div className="cx-blocked-title">Your coach isn&rsquo;t connected</div>
              <p>{blocked.reason}</p>
              {blocked.action && (
                <button className="cx-blocked-act" onClick={blocked.action.run}>
                  {blocked.action.label}
                </button>
              )}
            </div>
          )}
          {fresh && !blocked && (
            <div className="cx-empty">
              <div className="cx-empty-lede">
                {embedded ? 'What the numbers mean' : 'What do you want to look at?'}
              </div>
              <p>
                {embedded
                  ? 'The numbers above are the app\u2019s. This is where the coach says what they mean \u2014 and you can argue with it.'
                  : 'It can see every hand you have played and everything it has written about your game.'}
              </p>
              {/* No suggested questions: he types his own, and found ready-made
                  prompts in the way. The `suggestions` prop is kept so callers
                  compile, and shows nothing. */}
            </div>
          )}

          {entries.map((e, i) => {
            // A hand-review conversation moves between hands. Without a marker
            // the transcript reads as one long argument about a single hand,
            // and next week there is no way to tell which is which.
            const prev = entries.slice(0, i).reverse().find(m => m.viewing)
            const switched = e.viewing && e.viewing !== prev?.viewing
            return (
              <div key={i} className="cx-turn">
                {switched && (
                  <div className="cx-switch">
                    <span title={e.viewingCard ? handCardTitle(e.viewingCard) : undefined}>
                      {e.viewingCard ? handCardText(e.viewingCard, true) : shortHand(e.viewing ?? undefined)}
                    </span>
                  </div>
                )}
                <Message entry={e} linked={mentions[i] ?? null} onOpenHand={openHand} hrefForHand={standalone ? undefined : hrefForHand} />
                {/* A solve the coach offered and he said yes to: it runs here,
                    in this browser, when he taps it — never on its own. */}
                {e.solveOffers?.map(o => (
                  <div key={`${o.handId}@${o.step}`} className="cx-solve">
                    <div className="cx-solve-label">
                      <span>
                        {o.label} · {o.spot.heroAction.label}
                      </span>
                      <button type="button" className="cx-solve-open" onClick={() => openSolve(o)}>
                        Open in replayer →
                      </button>
                    </div>
                    <CoachSolveCard offer={o} hands={hands} />
                  </div>
                ))}
              </div>
            )
          })}

          {(busy || streaming || elsewhere || waiting) && (
            <div className={`cx-msg cx-coach${liveText ? ' cx-live' : ''}`}>
              {elsewhere && !busy && (
                <div className="cx-elsewhere">
                  {standalone ? 'Being written in the main window' : 'Being written in the coach’s own window'}
                </div>
              )}
              {!!liveActions.length && (
                <ul className="cx-actions">
                  {liveActions.map((a, i) => (
                    <li key={i} className={`${a.done ? 'done' : 'live'}${a.write ? ' write' : ''}`}>
                      {describeAction(a)}
                    </li>
                  ))}
                </ul>
              )}
              {busy && solving && (
                <div className="cx-solving">
                  <span>
                    Solving the {solving.street}… {solving.pct}%
                  </span>
                  <div className="sv-bar">
                    <div className="sv-bar-fill" style={{ width: `${Math.max(3, solving.pct)}%` }} />
                  </div>
                </div>
              )}
              {liveText ? (
                <Markdown text={liveText} className="cx-body" />
              ) : (
                !liveActions.length && (
                  <div className="cx-thinking">
                    <i /> <i /> <i />
                  </div>
                )
              )}
            </div>
          )}

          {proposal && (
            <div className="cx-proposal">
              <h4>{proposalState === 'set' ? 'Focus points set' : 'Proposed focus points'}</h4>
              <ul>
                {proposal.items.map((it, i) => (
                  <li key={i}>
                    <span className="cx-rule">{it.rule}</span>
                    <span className="small">
                      {it.metric}
                      {it.target != null && ` → target ${it.target}`} · now <b>{proposal.baseline[it.metric]}</b>
                    </span>
                  </li>
                ))}
              </ul>
              {proposalState === 'set' ? (
                <p className="small">
                  Scored from your last {proposal.baselineHands} hands. The Sessions tab grades every night against
                  these from now on.
                </p>
              ) : (
                <>
                  <p className="small">
                    Nothing is set until you say so. Baselines are computed from your last {proposal.baselineHands}{' '}
                    hands, not from the coach.
                  </p>
                  <div className="cx-proposal-buttons">
                    <button className="cx-accept" onClick={acceptProposal} disabled={proposalState === 'saving'}>
                      {proposalState === 'saving' ? 'Setting…' : 'Set these'}
                    </button>
                    <button onClick={() => setProposal(null)}>Not now</button>
                  </div>
                </>
              )}
            </div>
          )}

          {error && <div className="cx-error">{error}</div>}
         </div>
        </div>

        <div className="cx-compose">
          {!atBottom && (
            <button className="cx-jump" onClick={toEnd} title="Back to the end of the conversation">
              <DownIcon /> Latest
            </button>
          )}
          <div className="cx-field">
            <textarea
              ref={input}
              rows={1}
              value={draft}
              // Typing is never blocked, even mid-answer: a question that
              // occurs to him while the coach is still writing is exactly the
              // one he loses if the box is dead for the forty seconds it takes.
              placeholder={
                blocked ? blocked.placeholder : busy || elsewhere ? 'The coach is working — type your next one…' : 'Ask the coach…'
              }
              disabled={!!blocked}
              onChange={e => {
                // Typing takes over from the mic: the two writing at once would
                // overwrite each other.
                if (dict.listening) dict.stop()
                setDraft(e.target.value)
              }}
              onKeyDown={e => {
                // Enter sends, shift-enter breaks the line — the convention every
                // chat box he has ever used follows.
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  sendDraft()
                }
              }}
            />
            {dict.note && (
              <div className="cx-dict-note" role="status">
                {dict.note}
                <button onClick={dict.clearNote} aria-label="Dismiss">
                  ×
                </button>
              </div>
            )}
            <div className="cx-field-foot">
              <span className="cx-hint">
                {blocked ? (
                  'Not connected'
                ) : dict.listening ? (
                  <span className="cx-listening">Listening — tap the mic to stop, or send</span>
                ) : closing ? (
                  'Finishing this answer, then closing'
                ) : busy || elsewhere ? (
                  'Answering — stop it to ask something else'
                ) : (
                  <>
                    <kbd>↩</kbd> send · <kbd>⇧↩</kbd> new line
                  </>
                )}
              </span>
              {dict.supported && !blocked && (
                <button
                  className={`cx-mic${dict.listening ? ' on' : ''}`}
                  onClick={() => {
                    dict.toggle()
                    input.current?.focus({ preventScroll: true })
                  }}
                  aria-pressed={dict.listening}
                  aria-label={dict.listening ? 'Stop dictation' : 'Dictate'}
                  title={dict.listening ? 'Stop listening (⌘⇧Space)' : 'Dictate — speak your question (⌘⇧Space)'}
                >
                  <MicIcon />
                </button>
              )}
              {busy || elsewhere ? (
                <button className="cx-stop" onClick={stopAnywhere} title="Stop the answer" aria-label="Stop the answer">
                  <StopIcon />
                </button>
              ) : (
                <button
                  className="cx-send"
                  onClick={sendDraft}
                  disabled={!draft.trim() || !!blocked}
                  title="Send"
                  aria-label="Send"
                >
                  <SendIcon />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ——— the glyphs ———
   Drawn rather than typed. The header used to be a ☰ and the composer a button
   that said "Send", and at 115% on a second screen the character was a different
   weight from everything around it in every font the app might fall back to. */
function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  )
}

function SidebarIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="3.5" />
      <line x1="9.5" y1="4.5" x2="9.5" y2="19.5" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" />
    </svg>
  )
}

function DownIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
    </svg>
  )
}

function Message({
  entry,
  linked,
  onOpenHand,
  hrefForHand,
}: {
  entry: CoachTurn
  linked: LinkedText | null
  onOpenHand: (id: string) => void
  hrefForHand?: (id: string, step?: number) => string
}) {
  // The hands it opened, then the ones it only named: both get a chip.
  const opened = entry.actions ? handsTouched(entry.actions) : []
  const hands = [...opened, ...(linked?.hands ?? []).filter(m => !opened.some(o => (o.card?.id ?? o.id) === m.id))]
  const named = spansTournaments(hands.map(h => h.card?.tournament))
  const wrote = entry.actions?.filter(a => a.write) ?? []
  return (
    <div className={`cx-msg ${entry.role === 'user' ? 'cx-you' : 'cx-coach'}`}>
      {/* His own words go through unrendered: he types plainly, and a stray
          asterisk in a question should stay an asterisk. */}
      {entry.role === 'user' ? (
        <div className="cx-body">{entry.content}</div>
      ) : (
        <Markdown
          text={linked?.text ?? entry.content}
          className="cx-body"
          hand={(id, label) => (
            <HandNumber
              id={id}
              label={label}
              card={linked?.hands.find(h => h.id === id)?.card ?? null}
              onOpen={onOpenHand}
              href={hrefForHand}
            />
          )}
        />
      )}
      {entry.partial && <div className="cx-partial small">cut off</div>}
      {!!hands.length && (
        <div className="cx-hands">
          {hands.map(h => (
            <HandLink
              key={h.id}
              id={h.id}
              card={h.card}
              withTournament={named}
              onOpen={onOpenHand}
              href={hrefForHand}
            />
          ))}
        </div>
      )}
      {!!wrote.length && <div className="cx-wrote small">{wrote.map(a => describeAction(a)).join(' · ')}</div>}
    </div>
  )
}

/**
 * What this conversation is about, as a name rather than a sentence.
 *
 * It is the header's title line and the popout window's own title, so it has to
 * read as a label in a window switcher, not as prose: "OUTERSPACE", not "about
 * OUTERSPACE".
 */
export function headingFor(scope: string): string {
  if (scope.startsWith('hand_')) return shortHand(scope.slice(5))
  if (scope.startsWith('session_')) return `Session ${scope.slice(8).split('_')[0]}`
  // Tournament threads arrived after this function did, so they fell through to
  // "everything you have played" — a conversation about one tournament labelled
  // as a conversation about his whole career.
  if (scope.startsWith('tournament_')) return entryHeading(scope.slice(11))
  if (scope.startsWith('chat_')) return 'New conversation'
  // Named by its topic: every quiz thread opens with the same sentence, so the
  // stored title would make them indistinguishable in the list.
  if (scope === 'quiz_review') return 'Quiz · review'
  if (scope.startsWith('quiz_')) return `Quiz · ${quizTopicLabel(scope.slice(5))}`
  // The one scope that is its own parameters rather than an identity, so it can
  // be read back into the sentence it came from.
  if (scope.startsWith('range_')) {
    const p = parseRangeScope(scope)
    return p ? `${p.seats}-handed ${p.seat} at ${p.bb}bb` : 'A preflop spot'
  }
  return 'Everything you have played'
}

/** A topic id read back as words: `lesson-raise-or-fold` → `Raise or fold`. */
export function quizTopicLabel(id: string): string {
  const words = id.replace(/^lesson-/, '').replace(/^topic-/, '').replace(/-+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : 'A topic'
}
