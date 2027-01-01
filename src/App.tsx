import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryData } from './lib/types'
import { handsBySite, onSite, pickSite, SITE_MONEY, SITE_NAME, SITES, siteOfHand, type Site } from './lib/site'
import { savedSite, saveSite } from './components/siteChoice'
import { showMoneyIn } from './lib/format'
import { hrefFor, navClick, PANEL_HREF, panelIn, parseHash, screenKey, TABS, wantsCoachDock, type Panel, type Tab } from './lib/nav'
import { fetchHistory, lastHistory, LockedError, useAnalysisStatus, type History } from './lib/api'
import { forgetCopy } from './lib/lastCopy'
import Front from './views/Front'
import Upload from './components/Upload'
import Settings from './views/Settings'
import UploadHands from './views/UploadHands'
import Guide, { guideSeen } from './components/Guide'
import ReportBug from './components/ReportBug'
import { loadAccount, resetAccount } from './lib/account'
import { useAccount } from './lib/useAccount'
import './styles/account.css'
import './styles/coachdock.css'
import Report from './views/Report'
import Replayer from './views/Replayer'
import Ranges from './views/Ranges'
import { VERSION, buildDetail } from './buildInfo'
import Trends from './views/Trends'
import Lessons from './views/Lessons'
import Quiz from './views/Quiz'
import { OPEN_COACH_SETTINGS, OPEN_HAND_MESSAGE } from './views/Coach'
import { requestOpenSolve } from './lib/solveEvents'
import CoachDock from './components/CoachDock'
import { Drawer } from './components/Drawer'
import PageHeader, { GameMenu, RoomTag } from './components/PageHeader'
import Shortcuts from './components/Shortcuts'
import { MotionConfig } from 'framer-motion'
import { applyReduceMotion, onReduceMotion, savedHome, savedReduceMotion } from './components/appearance'
import { coachScopeForButton } from './components/coachRecent'
import { coachWindowIsOpen, coachWindowScope, DOCK_COACH_MESSAGE, openCoachWindow } from './components/coachWindow'
import type { ScopeOption } from './components/ScopePicker'
import NavRail, { PANEL_LABEL, RailIcon, TAB_LABEL } from './components/NavRail'
import { groupSessions } from './lib/session'
import { coachScopeFor, coachScopeForHandIn, filesFor, nightScope, resolveScope } from './lib/scope'
import { usePublishViewedHand } from './lib/viewedHand'
import { useAnswerHandMentions } from './lib/useHandMentions'
import { handCardById } from './lib/handCard'
import { allEntries, entriesIn, entryIdOf, summaryEntries } from './lib/tournamentEntry'
import { busiestGame, gameOf, handsInGame, tallyGames, type Game } from './lib/gameFormat'
import './styles/rail.css'

export default function App() {
  // #/replayer/<encoded hand id>/<step>?scope=<latest|all|file> — see lib/nav.ts
  // An address that names nowhere (the bare site) opens on his home page, set
  // per device in Settings. Anything that names a page or a hand wins.
  const initial = useMemo(() => {
    const s = parseHash()
    const bare = !window.location.hash.replace(/^#\/?/, '').split('?')[0]
    // Settings or Upload opened straight from its address has no tab under it: home.
    return bare || panelIn() ? { ...s, tab: savedHome() as Tab } : s
  }, [])
  /** Everything stored, whichever site it came from. Only the site filter below reads it. */
  const [allSites, setData] = useState<HistoryData | null>(null)
  const [wantedSite, setWantedSite] = useState(savedSite)
  const site = useMemo(() => pickSite(allSites?.hands ?? [], wantedSite), [allSites, wantedSite])
  /** One site's hands: past this line nothing knows there are others. See lib/site.ts. */
  const data = useMemo(() => (allSites ? onSite(allSites, site) : null), [allSites, site])
  showMoneyIn(SITE_MONEY[site])
  const switchSite = setWantedSite as (s: Site) => void
  const siteHands = useMemo(() => handsBySite(allSites?.hands ?? []), [allSites])
  const [error, setError] = useState<string | null>(null)
  /**
   * The API said no, which since the app itself went public is the ordinary
   * state of a browser that has not logged in yet — not a
   * failure. Everything computed in the browser still works; see Locked below.
   */
  const [locked, setLocked] = useState(false)
  const [logoutFailed, setLogoutFailed] = useState(false)
  const acct = useAccount()
  /** Settings or Upload hands, open over the current tab. */
  const [panel, setPanel] = useState<Panel | null>(() => panelIn())
  /** The new-user guide, on the screen before there are any hands. Settings opens its own. */
  const [guide, setGuide] = useState(() => !guideSeen())
  const [tab, setTab] = useState<Tab>(initial.tab)
  const [focus, setFocus] = useState<{ id: string; step: number; n: number } | null>(
    initial.tab === 'replayer' && initial.item
      ? { id: initial.item, step: initial.step, n: 1 }
      : null
  )
  // where the replayer actually is right now (for the URL)
  const [replayPos, setReplayPos] = useState<{ id: string | null; step: number }>({
    id: initial.tab === 'replayer' ? initial.item : null,
    step: initial.step,
  })
  // which lesson is open — the same second path segment, for a different tab
  const [lessonId, setLessonId] = useState<string | null>(
    initial.tab === 'lessons' ? initial.item : null
  )
  // what the report has open inside it — `#/report/close` (the close calls) or
  // `#/report/close:<hand>@<step>` (one of them). Opaque to the shell; the
  // report reads and writes it. See views/Report.tsx.
  const [reportItem, setReportItem] = useState<string | null>(
    initial.tab === 'report' ? initial.item : null
  )
  // and which quiz topic — `#/quiz/<topic id>`, or `review`
  const [quizTopic, setQuizTopic] = useState<string | null>(
    initial.tab === 'quiz' ? initial.item : null
  )
  /**
   * The coach: a window you open over wherever you are, never a page.
   *
   * It used to be both — a tab in the nav and this button — which meant two
   * Coaches on screen at once, each with its own conversation, and no way to
   * tell from the bar which one you were about to get. An old `#/coach` address
   * opens the window rather than landing nowhere.
   */
  /** The coach's column: there or not, slid away or not, and on which conversation. */
  const [dock, setDock] = useState<{ open: boolean; collapsed: boolean; scope: string | null }>(() => ({
    open: wantsCoachDock(),
    collapsed: false,
    scope: wantsCoachDock() ? initial.item : null,
  }))

  /**
   * The one control over which slice of history the app is showing.
   *
   * 'latest' | 'all' | 'night:<id>' | '<history file>'. It decides what the
   * replayer lists and, since the three report tabs became one, which report
   * you get — see lib/scope.ts.
   */
  const [scope, setScope] = useState<string>(initial.scope)

  /**
   * Which of the three games the app is. Cash, tournaments, expressos.
   *
   * He plays all three and they are three different games — his words, and the
   * numbers agree: a 25bb three-handed hyper and a 6-max tournament share a deck
   * and almost nothing else. Pooling them produced one average player who was
   * none of them, which is the same mistake lib/gameFormat.ts was written to
   * stop at the chart level. This is that fix at the app level.
   *
   * Null until the hands land, because the right default is whichever game he
   * plays most and nothing can know that yet. Once resolved it is written to the
   * URL, so a refresh, a Back press or a link to himself lands on the same game.
   */
  const [game, setGame] = useState<Game | null>(initial.game)

  /**
   * Open the coach on something.
   *
   * The column beside the page, because on one laptop screen that is where it
   * belongs. Once he has popped it out to a second screen and that window is
   * still up, it goes there instead — the same conversation twice on one desk
   * is noise.
   *
   * The scope is remembered either way, so the column opens on the right
   * conversation when the window is closed.
   */
  const openCoach = useCallback((next: string) => {
    if (coachWindowIsOpen() && openCoachWindow(next)) {
      setDock({ open: false, collapsed: false, scope: next })
      return
    }
    // Slid away counts as there: this brings it back out, on `next`.
    setDock({ open: true, collapsed: false, scope: next })
  }, [])

  const [refreshing, setRefreshing] = useState(false)
  /** Set from /api/data: only the hosted server reports it. */
  const hostedRef = useRef(false)
  /** Which upload is on screen, so an unchanged one is not drawn again. */
  const heldTag = useRef<string | null>(null)
  const show = useCallback((h: History) => {
    heldTag.current = h.tag
    hostedRef.current = !!(h.data as { hosted?: boolean }).hosted
    setData(h.data)
  }, [])
  const reload = useCallback(async () => {
    setRefreshing(true)
    try {
      const h = await fetchHistory(heldTag.current)
      if (h) show(h)
    } catch (e) {
      // Locked is its own outcome, not an error with a sad message.
      if (e instanceof LockedError) {
        setData(null)
        heldTag.current = null
        setLocked(true)
      } else setError(String(e))
    } finally {
      setRefreshing(false)
    }
  }, [show])

  // The hands this browser had last time first, then the server's: see lib/lastCopy.ts.
  useEffect(() => {
    void lastHistory().then(last => {
      if (last?.data.hands?.length) show(last)
      return reload()
    })
  }, [reload, show])
  /** The server is taking its time over whether there are new hands. Said, because until it answers these may not be the latest. */
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!refreshing) return
    const t = setTimeout(() => setSlow(true), 1000)
    return () => clearTimeout(t)
  }, [refreshing])

  /**
   * Pick up hands played while the app is open.
   *
   * /api/data was fetched once, on mount, and never again — so a page left open
   * through a tournament showed the history as it was when it opened, and the
   * session he had just played simply was not there. The server was picking the
   * files up correctly; nothing was asking it. The analysis poll already runs,
   * so it carries a fingerprint of the histories and this refetches when it
   * moves.
   */
  const status = useAnalysisStatus()
  const seenHistoryKey = useRef<string | null>(null)
  useEffect(() => {
    const key = status?.historyKey ?? null
    if (!key) return
    if (seenHistoryKey.current === null) {
      seenHistoryKey.current = key
      return
    }
    if (seenHistoryKey.current === key) return
    seenHistoryKey.current = key
    void reload()
  }, [status?.historyKey, reload])

  // Set while the browser is the one moving us, so the effect below doesn't
  // write an entry for a place the browser already went to.
  const popping = useRef(false)
  const lastUrl = useRef<string | null>(null)
  const lastPanel = useRef(panel)
  const lastNav = useRef({ tab: initial.tab, game: initial.game, scope: initial.scope, item: initial.item })

  // Keep the URL in sync so a refresh lands exactly where you are — and, unlike
  // before, so Back and Forward do too.
  //
  // Only once his hands are here. Until the server answers, this may be a
  // visitor, and the front page belongs at the bare address, not at #/report. A
  // link to a hand stays in the address meanwhile, so logging in lands on it.
  const inside = !!data && !locked
  useEffect(() => {
    if (!inside) return
    const here = {
      tab,
      game,
      scope,
      // Which night or tournament the report shows is the scope, in the query;
      // its item is what is open inside it (the close calls).
      item: tab === 'lessons' ? lessonId : tab === 'quiz' ? quizTopic : tab === 'report' ? reportItem : replayPos.id,
      step: replayPos.step,
    }
    const url = panel ? PANEL_HREF[panel] : hrefFor(here)
    const prev = lastNav.current
    // A view that arrives empty and then picks its own default — the replayer
    // landing on a hand when you click the tab — is settling in, not navigating.
    // Pushing for that leaves two entries for one click, and Back stops on the
    // half-formed one.
    // Not on the report: its item only ever moves on a click (opening the
    // close calls), which is a place Back should return from.
    const settling = here.tab !== 'report' && prev.tab === here.tab && prev.scope === here.scope && !prev.item && !!here.item
    const wasPanel = lastPanel.current
    lastPanel.current = panel
    // Opening or leaving Settings or Upload is always a step Back can undo.
    const sameScreen = panel === wasPanel && (screenKey(here) === screenKey(prev) || settling)
    lastNav.current = { tab: here.tab, game: here.game, scope: here.scope, item: here.item }
    const fromBrowser = popping.current
    popping.current = false
    if (url === lastUrl.current) return
    lastUrl.current = url
    if (fromBrowser) return
    // Stepping through a hand rewrites the entry; arriving somewhere new adds
    // one. Otherwise Back would walk you through the hand one street at a time.
    if (sameScreen) history.replaceState(null, '', url)
    else history.pushState(null, '', url)
  }, [inside, panel, tab, game, scope, replayPos, lessonId, quizTopic, reportItem])

  // Back / Forward. Without this the address bar would move and the app would
  // sit still, which is worse than not moving at all.
  useEffect(() => {
    const onPop = () => {
      popping.current = true
      // The tab underneath stays as it was, so closing the panel goes back there.
      const p = panelIn()
      setPanel(p)
      if (p) return
      const s = parseHash()
      setTab(s.tab)
      // Null only when the address carries no game, which is the pre-switch
      // shape of every old link. Keeping the current one beats resetting to a
      // default he did not ask for.
      if (s.game) setGame(s.game)
      setScope(s.scope)
      if (s.tab === 'lessons') setLessonId(s.item)
      else if (s.tab === 'quiz') setQuizTopic(s.item)
      else if (s.tab === 'report') setReportItem(s.item)
      else {
        setReplayPos({ id: s.item, step: s.step })
        // The replayer only re-seeks on a new nonce, so going back to a hand you
        // have already opened has to look like a fresh request.
        if (s.item) setFocus(f => ({ id: s.item!, step: s.step, n: (f?.n ?? 0) + 1 }))
        // An address that names no hand lets go of the last one. Kept, it
        // pointed the replayer at a tournament hand after `#/replayer?game=cash`
        // was typed in — a hand the cash view does not hold — and the screen
        // said "No hands found" with eighteen cash hands sitting there.
        else setFocus(null)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  /**
   * The hand on screen, for every coach that is watching.
   *
   * One definition, two consumers: the docked coach takes it as a prop, and a
   * popped-out one is a separate window that hears it over a channel. Null off
   * the replayer, so a coach on the other screen stops claiming to follow a
   * hand you are no longer looking at.
   */
  const viewedHand = tab === 'replayer' ? replayPos.id : null
  /**
   * And how to say its name. Built here because this is the only window that
   * holds the hands — the popped-out coach has none, so the label travels with
   * the id rather than being looked up on the other side.
   */
  const viewedCard = useMemo(
    () => (data ? handCardById(data.hands, data.heroNames, viewedHand) : null),
    [data, viewedHand]
  )
  usePublishViewedHand(viewedHand, viewedCard)
  useAnswerHandMentions(data?.hands, data?.heroNames)

  /** "Report a bug", from the rail. Settings opens its own. */
  const [bugOpen, setBugOpen] = useState(false)
  /** The keyboard shortcuts panel, from the rail. */
  const [shortcuts, setShortcuts] = useState(false)

  /**
   * Reduce motion, per device (Settings → Appearance). Fed to the one
   * MotionConfig at the top of the app; off means "follow the device".
   */
  const [stillMotion, setStillMotion] = useState(savedReduceMotion)
  useEffect(() => {
    applyReduceMotion(savedReduceMotion(), false)
    return onReduceMotion(setStillMotion)
  }, [])

  /**
   * Publish how much sits above the page as `--rp-chrome`.
   *
   * The replayer claims the rest of the viewport with `100vh - var(--rp-chrome)`
   * so it never page-scrolls. Since the navigation moved into the left rail
   * (Replayer E, Dec 2026) that is the page's title line — nothing at all on
   * the replayer, which draws its own — plus, on a phone, the slim bar the rail
   * becomes. Measured from a marker where the page content starts rather than
   * from any one bar, so whichever of them is showing, it cannot drift.
   */
  const contentTop = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = contentTop.current
    if (!el) return
    const publish = () => {
      const top = el.getBoundingClientRect().top + window.scrollY
      document.documentElement.style.setProperty('--rp-chrome', `${Math.max(0, Math.round(top))}px`)
    }
    publish()
    const ro = new ResizeObserver(publish)
    if (headRef.current) ro.observe(headRef.current)
    ro.observe(document.body)
    window.addEventListener('resize', publish)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', publish)
    }
  }, [data, tab, panel])

  /**
   * When the address names a hand, the game follows the hand.
   *
   * This outranks everything else, including a `?game=` in the same URL, and it
   * has to. A hand belongs to exactly one game, so an address naming both a hand
   * and a different game is self-contradictory — and the app used to resolve
   * that contradiction in favour of the game, which meant an expresso hand
   * opened on the tournaments tab and the replayer rendered
   * "No hands found in your history folder yet."
   *
   * That is the worst sentence this app can print. The hand was right there; the
   * filter was hiding it; and the screen reported the filter as an absence. It
   * is the same failure the project rules name outright — never report a failure
   * as a fact — and a hand link is exactly where it does the most damage,
   * because every one of them comes from the coach or a lesson naming a hand it
   * has just told him to look at.
   *
   * Keyed on `focus` rather than on the replayer's reported position. `focus`
   * only moves on a real navigation — first load, Back, or a click on a hand.
   * The position moves whenever the replayer settles on a hand of its own, so
   * keying on that would fight the game switch: choose Expressos, the replayer
   * is briefly still showing the cash hand it had, and this would drag the app
   * straight back to Cash.
   */
  const [followed, setFollowed] = useState<typeof focus>(null)
  const asked = useMemo(
    () => (allSites && focus && focus !== followed ? allSites.hands.find(x => x.id === focus.id) ?? null : null),
    [allSites, focus, followed]
  )
  const played = useMemo(() => new Set((data?.hands ?? []).map(gameOf)), [data])
  // Decided while rendering, not in an effect: an effect runs after the views have
  // already drawn the old site's game over the new site's hands, which are none.
  // React throws that first pass away and starts again with these.
  if (asked) {
    // Once per request: hands arriving later must not undo a switch made since.
    setFollowed(focus)
    setGame(gameOf(asked))
    setWantedSite(siteOfHand(asked))
  } else if (data?.hands.length && !(game && played.has(game))) {
    // Nothing was asked for, or a game this site has no hands of: the one played
    // most. Never moves him off a game that is there, so a refresh changes nothing.
    setGame(busiestGame(data.hands))
  }
  useEffect(() => {
    if (wantedSite) saveSite(wantedSite)
  }, [wantedSite])

  // Another tab switched site. The coach follows the cookie, so this page does too.
  useEffect(() => {
    const sync = () => {
      if (!document.hidden) setWantedSite(savedSite())
    }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])

  /** How much of each he has played, for the counts under the switch. */
  const gameTally = useMemo(
    () => (data ? tallyGames(data.hands) : { mtt: 0, expresso: 0, cash: 0 }),
    [data]
  )

  /**
   * Everything, narrowed to the game on screen — the input to every view below.
   *
   * This is where the rotation actually happens. Past this line nothing knows
   * there is more than one game: the session picker builds its list from these
   * hands, the replayer lists these hands, the report totals these hands. One
   * filter, applied once, rather than each view remembering to apply its own —
   * which is how you end up with a bankroll figure covering three games sitting
   * above a stat table covering one.
   *
   * `tournaments` follows the hands rather than being filtered separately: a
   * summary belongs to the history file it is named after, so the ones that
   * survive are exactly the ones whose hands did.
   */
  const gameData: HistoryData | null = useMemo(() => {
    if (!data) return null
    if (!game) return data
    const hands = handsInGame(data.hands, game)
    const files = new Set(hands.map(h => h.file))
    return {
      ...data,
      hands,
      tournaments: data.tournaments.filter(t => files.has(t.file.replace(/_summary\.txt$/, '.txt'))),
    }
  }, [data, game])

  /**
   * Whole nights, newest first.
   *
   * A night is the grain he actually thinks in — he sits down and plays three
   * tournaments in one sitting, and "how did last night go" is one question
   * about all three. Built from the same grouping the night report reads, so
   * the picker and the report can never disagree about where a night ends.
   */
  const nights: ScopeOption[] = useMemo(() => {
    if (!gameData) return []
    const summaryNet = new Map<string, number>()
    for (const t of gameData.tournaments) {
      summaryNet.set(t.file.replace(/_summary\.txt$/, '.txt'), t.net)
    }
    return groupSessions(gameData.hands)
      .reverse()
      .map(s => {
        // Null rather than 0 while none of the night's tournaments has a
        // summary: it is still running, and 0.00€ would read as break-even.
        const nets = s.files.map(f => summaryNet.get(f)).filter((n): n is number => n != null)
        return {
          value: nightScope(s.id),
          kind: 'night' as const,
          label: s.label,
          date: s.start,
          hands: s.hands.length,
          // Off Winamax a result can be missing for good, and part of a night is not its total.
          net: nets.length && (nets.length === s.files.length || (s.hands[0].site ?? 'winamax') === 'winamax') ? nets.reduce((a, b) => a + b, 0) : null,
          parts: s.files.length,
        }
      })
  }, [gameData])

  /**
   * One entry per buy-in, the most recently FINISHED first.
   *
   * By the last hand, not the first: he plays several at once, so a 22:00 start
   * that ran to 01:30 was sorting below a 22:36 re-entry he busted in seven
   * hands — and "Last tournament" (the top of this list) followed the wrong one.
   *
   * Carries the hand count and the net so the picker can tell two tournaments
   * apart: he plays the same weekly several times a night, so name and date
   * alone produced three identical-looking rows. `date` is the first hand in
   * the file — when he actually sat down — rather than the summary's start
   * time, because a tournament still running has no summary at all.
   */
  const events: ScopeOption[] = useMemo(() => {
    if (!gameData) return []
    // One option per BUY-IN. Two goes at the same tournament are two things he
    // played and wants to look at separately — see lib/tournamentEntry.ts.
    const byFile = new Map<string, ScopeOption>()
    for (const entry of allEntries(gameData.hands, gameData.heroNames)) {
      const h = entry.hands[0]
      byFile.set(entry.id, {
        value: entry.id,
        kind: h.gameType === 'tournament' ? 'tournament' : 'cash',
        label: h.gameType === 'tournament' ? entry.label : `Cash · ${h.tableName}`,
        date: entry.hands.reduce((min, x) => (x.timestamp < min ? x.timestamp : min), h.timestamp),
        ended: entry.hands.reduce((max, x) => (x.timestamp > max ? x.timestamp : max), h.timestamp),
        hands: entry.hands.length,
        net: null,
      })
    }
    // Each run has its own summary, so each option gets its own net.
    //
    // Winamax appends a whole new summary to the file every time he buys in
    // again, in the order the runs ended — which is the order he played them.
    // This used to hand the file's single summary to the last run, because the
    // parser only ever read the first block and there was nothing else to give
    // the earlier one. A run with no block yet keeps a blank net rather than
    // borrowing another run's.
    for (const t of gameData.tournaments) {
      const file = t.file.replace(/_summary\.txt$/, '.txt')
      for (const run of summaryEntries(t)) {
        const e = byFile.get(entryIdOf(file, run.life))
        if (e) e.net = run.net
      }
    }
    return [...byFile.values()].sort((a, b) => b.ended!.localeCompare(a.ended!) || b.date.localeCompare(a.date))
  }, [gameData])

  const latestTournamentEntry = useMemo(
    () => events.find(s => s.kind === 'tournament')?.value ?? null,
    [events]
  )

  /** The nights the report reads, in the same order the picker lists them. */
  const sessionList = useMemo(() => (gameData ? groupSessions(gameData.hands).reverse() : []), [gameData])

  const resolved = useMemo(
    () => resolveScope(scope, sessionList, latestTournamentEntry, gameData?.hands ?? [], gameData?.heroNames ?? null),
    [scope, sessionList, latestTournamentEntry, gameData]
  )

  /**
   * "Open in coach" on a hand in the replayer.
   *
   * Asks the coach what it has open first — its own window if there is one,
   * the column otherwise. Reviewing a tournament with the coach and pressing it on
   * one of that tournament's hands is a follow-up, and used to start a separate
   * conversation instead.
   */
  const openCoachOnHand = useCallback(
    (id: string) => {
      const current = coachWindowIsOpen() ? coachWindowScope() : dock.open ? dock.scope : null
      openCoach(
        coachScopeForHandIn(current, id, gameData?.hands ?? [], gameData?.heroNames ?? null, sessionList)
      )
    },
    [openCoach, dock, gameData, sessionList]
  )

  const scopedData: HistoryData | null = useMemo(() => {
    if (!gameData) return null
    const files = filesFor(resolved)
    if (!files) return gameData
    const inScope = new Set(files)
    // Summaries are named after the history file they belong to, so a night of
    // three tournaments keeps all three of its summaries.
    const summaries = new Set(files.map(f => f.replace(/\.txt$/, '_summary.txt')))
    // One buy-in means one run's hands, not the whole file's — otherwise the
    // stack chart falls to nothing and jumps back to a full stack in the middle,
    // and every stat is pooled across two different games.
    const ids = resolved.kind === 'tournament' ? new Set(resolved.entry.hands.map(h => h.id)) : null
    return {
      ...gameData,
      hands: gameData.hands.filter(h => (ids ? ids.has(h.id) : inScope.has(h.file))),
      tournaments: gameData.tournaments.filter(t => summaries.has(t.file)),
    }
  }, [gameData, resolved])

  // replayPos moves with the click, not a render later when the replayer reports
  // back — otherwise one click leaves two history entries and Back lands on a
  // replayer showing the hand you came from.
  const openHand = useCallback((id: string, step = 0) => {
    setFocus(f => ({ id, step, n: (f?.n ?? 0) + 1 }))
    setReplayPos({ id, step })
    setTab('replayer')
  }, [])

  /**
   * Picking a slice used to have to move you as well.
   *
   * Choosing a tournament on the dashboard threw you onto the review tab,
   * because a career view narrowed to one tournament changed almost nothing on
   * screen — a redirect papering over three tabs that answered one question at
   * three grains. The report follows the grain now, so choosing a tournament
   * simply shows that tournament and you stay where you are.
   */

  /** The address a hand row points at, so it can be a real link. */
  const hrefForHand = useCallback(
    (id: string, step = 0) => hrefFor({ tab: 'replayer', game, scope, item: id, step }),
    [game, scope]
  )

  /**
   * Open a hand from anywhere in the history, whatever the session picker says.
   *
   * Every other view links to hands inside the current scope, so the tournament
   * dropdown filtering them out could never happen. The coach is the exception:
   * it can name any hand ever played, and clicking one used to land on an empty
   * replayer reading "No hands found in your history folder yet" — which looks
   * like the app is broken rather than like the filter it actually is.
   */
  /**
   * The slice a hand belongs to: its own buy-in when it is a tournament hand.
   *
   * This used to be "all", to be sure the hand was in reach — so opening a hand
   * from the tournament review or a coach link left the replayer listing his
   * whole history beside it, "Mistakes 1251" included, when he reviews one
   * tournament at a time. The buy-in always holds the hand, so nothing is lost
   * by narrowing. Cash has no buy-in to narrow to and stays on everything.
   */
  const scopeOfHand = useCallback(
    (id: string): string => {
      const h = allSites?.hands.find(x => x.id === id)
      if (!h || !h.tournamentName) return 'all'
      const entry = entriesIn(
        allSites!.hands.filter(x => x.file === h.file),
        allSites!.heroNames
      ).find(e => e.hands.some(x => x.id === id))
      return entry?.id ?? 'all'
    },
    [allSites]
  )

  const openHandAnywhere = useCallback(
    (id: string, step = 0) => {
      // The game as well as the scope, and for a sharper version of the same
      // reason. Scope filtering could only ever hide a hand behind the wrong
      // tournament; the game switch can hide it behind the wrong *game*, and the
      // coach is exactly the thing that names an expresso hand while he is
      // reading his tournaments. Landing on an empty replayer would read as the
      // hand having been lost rather than as the filter it is.
      const h = allSites?.hands.find(x => x.id === id)
      if (h) {
        setGame(gameOf(h))
        switchSite(siteOfHand(h))
      }
      setScope(scopeOfHand(id))
      openHand(id, step)
    },
    [openHand, allSites, scopeOfHand, switchSite]
  )

  /**
   * The same jump, as an address.
   *
   * No `game` in it on purpose: this href is built for a hand that may belong to
   * any game, and the id is the only thing that says which. Naming a game here
   * would mean naming the wrong one for two hands in three. Left out, the id is
   * the only thing that decides, which is what the effect above acts on: the
   * game follows the hand whether he clicked the link or opened it in a new tab.
   */
  const hrefForHandAnywhere = useCallback(
    (id: string, step = 0) => hrefFor({ tab: 'replayer', game: null, scope: scopeOfHand(id), item: id, step }),
    [scopeOfHand]
  )

  /**
   * The popped-out coach driving this window.
   *
   * That is the whole point of two screens: the coach names a hand over there
   * and the replayer opens it over here. Origin-checked because a message
   * handler that trusts anyone is an open door into the page.
   */
  /**
   * Settings, scrolled to the coach's connection — where "Connect a key" in a
   * coach that cannot answer sends him.
   */
  /** After an upload: the hands, read afresh. A reload, not a refetch: the grading reports are read once on load. Not the upload page again, whose address a reload would keep. */
  const openHands = () => {
    forgetCopy() // it is from before the upload
    history.replaceState(null, '', '/')
    window.location.reload()
  }
  const showCoachSettings = useCallback(() => {
    setPanel('settings')
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById('st-coach')?.scrollIntoView({ block: 'start' }))
    )
  }, [])
  useEffect(() => {
    window.addEventListener(OPEN_COACH_SETTINGS, showCoachSettings)
    return () => window.removeEventListener(OPEN_COACH_SETTINGS, showCoachSettings)
  }, [showCoachSettings])

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return
      const d = e.data as { type?: string; id?: string; step?: number; scope?: string; solve?: boolean } | null
      // Coming back in: the window is closing itself, and the conversation it
      // was holding reopens here rather than being lost with it.
      // The popped-out coach has no key: open Settings → Coach connection here.
      if (d?.type === OPEN_COACH_SETTINGS) {
        showCoachSettings()
        window.focus()
        return
      }
      if (d?.type === DOCK_COACH_MESSAGE) {
        setDock({ open: true, collapsed: false, scope: typeof d.scope === 'string' ? d.scope : null })
        window.focus()
        return
      }
      if (d?.type !== OPEN_HAND_MESSAGE || typeof d.id !== 'string') return
      // From the popped-out coach's "Open in replayer": the solve opens too.
      if (d.solve && typeof d.step === 'number') requestOpenSolve({ handId: d.id, step: d.step })
      openHandAnywhere(d.id, typeof d.step === 'number' ? d.step : 0)
      window.focus()
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [openHandAnywhere])

  /**
   * Switching games, which also means letting go of where you were inside one.
   *
   * The scope goes back to "everything" rather than being carried across. A
   * scope names a specific night or a specific buy-in, and those belong to one
   * game — carrying "the SPACE KO I played on Tuesday" into Expressos names
   * nothing at all. resolveScope would fall back safely on its own, but the
   * picker would sit there reading "Pick a session", which looks like a fault
   * rather than like a fresh start.
   */
  const chooseGame = useCallback((next: Game) => {
    setGame(next)
    setScope('all')
    setReportItem(null)
  }, [])

  /**
   * A new slice of history. Whatever the report had open inside the old one —
   * a close call in that tournament — names nothing in the new one.
   */
  const pickScope = useCallback((next: string) => {
    setScope(next)
    setReportItem(null)
  }, [])

  /** The address of a slice of history — the report follows the scope. */
  const hrefForScope = useCallback(
    (next: string) => hrefFor({ tab: 'report', game, scope: next, item: null, step: 0 }),
    [game]
  )

  const hrefForLesson = useCallback(
    (id: string) => hrefFor({ tab: 'lessons', game, scope, item: id, step: 0 }),
    [game, scope]
  )

  const hrefForQuiz = useCallback(
    (id: string) => hrefFor({ tab: 'quiz', game, scope, item: id, step: 0 }),
    [game, scope]
  )

  if (locked) {
    return (
      <Front
        onIn={() => {
          setLocked(false)
          void loadAccount()
          void reload()
        }}
      />
    )
  }
  if (error) {
    /**
     * The server names the folders it looked in when it cannot find any, and
     * that is a setup problem rather than a failure. Answering it with "is the
     * server running?" sends someone to check the thing that just replied.
     */
    const looked = error.match(/looked in ([^)]+)\)/)?.[1] ?? null
    return (
      <div className="loading-screen setup">
        <div className="wordmark">SNAPFOLD</div>
        {looked ? (
          <>
            <p className="setup-lede">No hand history folder found.</p>
            <p className="small muted">Snapfold looked here:</p>
            <p className="mono small setup-path">{looked}</p>
            <p className="small muted">
              If yours lives somewhere else, start it with{' '}
              <span className="mono">HISTORY_DIR=/path/to/history npm start</span>
            </p>
          </>
        ) : (
          <>
            <p className="setup-lede">Could not load hand histories.</p>
            <p className="mono small neg">{error}</p>
            <p className="small muted">
              Is the server running? <span className="mono">npm run dev</span>
            </p>
          </>
        )}
      </div>
    )
  }
  if (!data || !gameData || !scopedData) {
    return (
      <div className="loading-screen">
        <div className="wordmark">SNAPFOLD</div>
        <div>Reading your hands…</div>
      </div>
    )
  }
  /**
   * The folder is there and it is empty.
   *
   * Every view below assumes at least one hand, and without this they each
   * render their own half-formed version of nothing — an empty chart, a table
   * of headings, a replayer saying no hands were found.
   */
  function logOut() {
    setLogoutFailed(false)
    void fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    })
      .then(res => {
        if (!res.ok) return setLogoutFailed(true)
        resetAccount()
        forgetCopy()
        setData(null)
        heldTag.current = null
        setPanel(null)
        setLocked(true)
        // Back at the front door; cleared so logging in writes the page again.
        history.replaceState(null, '', '/')
        lastUrl.current = null
      })
      .catch(() => setLogoutFailed(true))
  }

  if (data.hands.length === 0) {
    // A new account lands here, so the way to Settings (the coach's AI key)
    // and out of the account has to be here too, not only in the top bar.
    return (
      <div className="loading-screen setup">
        <div className="setup-account">
          {acct.status === 'ready' && <span className="topbar-email">{acct.account.email}</span>}
          <button className="refresh-btn" onClick={() => setPanel(v => (v === 'settings' ? null : 'settings'))}>
            <span className="refresh-label">{panel === 'settings' ? 'Back to upload' : 'Settings'}</span>
          </button>
          <button className="refresh-btn" onClick={logOut}>
            <span className="refresh-label">{logoutFailed ? 'Could not log out — try again.' : 'Log out'}</span>
          </button>
        </div>
        <div className="wordmark">SNAPFOLD</div>
        {panel === 'settings' ? (
          <Settings />
        ) : (
          <>
        {guide && <Guide last="Send my hands" onClose={() => setGuide(false)} />}
        <p className="setup-lede">Upload your first hands</p>
        <Upload onOpen={openHands} />
          </>
        )}
      </div>
    )
  }

  const heroLine = (
    <>
      {data.heroName ?? 'unknown hero'}
      {data.heroNames.length > 1 && (
        // A renamed account still shows up under its old name in the old
        // hands; say so, or the stats look like two different players.
        <span className="pg-hero-alias"> (was {data.heroNames.slice(1).join(', ')})</span>
      )}
    </>
  )

  /**
   * "Open in coach" in the title line. On a tournament or night report: that
   * report's own thread (which asks its opening question when it is new).
   * Anywhere else: the conversation he is in — the popped-out window's if
   * there is one, the panel's otherwise — or a fresh one. Always opens; if the
   * panel is slid away, this brings it back. (On a hand, the replayer's own
   * button uses openCoachOnHand.)
   */
  const openCoachHere = () => {
    const report = tab === 'report' ? coachScopeFor(resolved) : null
    const current = coachWindowIsOpen() ? coachWindowScope() : dock.open ? dock.scope : null
    openCoach(report ?? current ?? coachScopeForButton())
  }

  const roomTag =
    SITES.filter(s => siteHands[s]).length > 1 ? (
      <RoomTag
        name={SITE_NAME[site]}
        onClick={() => {
          setPanel('settings')
          window.scrollTo(0, 0) // the selector is at the top
        }}
      />
    ) : null

  /** The game crumb, on the pages that follow the game switch. */
  const gameCrumb =
    game && !panel && (tab === 'report' || tab === 'trends' || tab === 'lessons')
      ? { game, tally: gameTally, onChange: chooseGame }
      : null

  return (
    <MotionConfig reducedMotion={stillMotion ? 'always' : 'user'}>
    <div className="app-frame">
      {/* The tabs, shortcuts, Settings, the account and the build number. The
          game and the slice of history live in the page's title line; Refresh
          is on the Upload hands page. See components/NavRail.tsx. */}
      <NavRail
        tabs={TABS}
        tab={tab}
        home={savedHome()}
        panel={panel}
        game={game}
        scope={scope}
        itemFor={t => (t === 'replayer' ? replayPos.id : t === 'lessons' ? lessonId : t === 'quiz' ? quizTopic : t === 'report' ? reportItem : null)}
        step={replayPos.step}
        onTab={t => {
          setPanel(null)
          setTab(t)
        }}
        onPanel={p => setPanel(v => (v === p ? null : p))}
        onShortcuts={() => setShortcuts(true)}
        onReportBug={acct.status === 'ready' ? () => setBugOpen(true) : null}
        email={acct.status === 'ready' ? acct.account.email : null}
        accountError={acct.status === 'error' ? acct.message : null}
        onRetryAccount={() => void loadAccount()}
        heroLine={heroLine}
        onLogOut={locked ? null : logOut}
        logoutFailed={logoutFailed}
        version={VERSION}
        versionDetail={buildDetail()}
      />
      {/* The quiz fits the window instead of scrolling the page (rail.css). */}
      <div className={`app-main${!panel && tab === 'quiz' ? ' app-fit' : ''}`}>
      {/* The page's title line — on every page but the replayer, which draws
          its own header with the hand in it. */}
      {panel ? (
        <PageHeader
          headRef={headRef}
          title={PANEL_LABEL[panel]}
          action={
            <button className="pg-back" onClick={() => setPanel(null)}>
              Back to {TAB_LABEL[tab].toLowerCase()}
              <RailIcon name="arrow" size={17} />
            </button>
          }
        />
      ) : (
        tab !== 'replayer' && (
          <PageHeader
            headRef={headRef}
            title={TAB_LABEL[tab]}
            game={gameCrumb}
            scopeSwitch={
              tab === 'report'
                ? { game, scope, nights, events, latestFile: latestTournamentEntry, onScope: pickScope }
                : null
            }
            aside={
              <>
                {heroLine}
                {/* The game's own count, for the slice on screen. */}
                {tab === 'report' && <> · {scopedData.hands.length} hands</>}
                {slow && <> · checking for new hands…</>}
              </>
            }
            room={roomTag}
            action={
              <button
                className="pg-ask"
                onClick={openCoachHere}
                title={
                  tab === 'report'
                    ? 'Open this report in the coach'
                    : 'Open the coach beside the page'
                }
              >
                <RailIcon name="spark" size={17} />
                Open in coach
              </button>
            }
          />
        )
      )}
      <div className={`shell${!panel && tab === 'replayer' ? ' shell-bleed' : ''}`}>
      <div ref={contentTop} aria-hidden="true" />
      <div key={panel ?? tab} className="view-enter">
        {panel === 'settings' && (
          <Settings
            rooms={{
              site,
              hands: siteHands,
              onSite: s => {
                if (s === site) return
                switchSite(s)
                setGame(null)
                setScope('all')
                setReportItem(null)
                setReplayPos({ id: null, step: 0 })
                setFocus(null)
              },
              onUpload: () => setPanel('upload'),
            }}
          />
        )}
        {panel === 'upload' && (
          <UploadHands
            site={site}
            hands={siteHands}
            onOpenHands={openHands}
            hosted={hostedRef.current}
            refreshing={refreshing}
            onRefresh={() => void reload()}
          />
        )}
        {!panel && tab === 'report' && (
          // Both copies: the report picks per grain, and a career line cannot
          // be drawn from a filtered view while a tournament report is nothing
          // but one.
          <Report
            allData={gameData}
            game={game}
            scopedData={scopedData}
            resolved={resolved}
            sessions={sessionList}
            onOpenHand={openHandAnywhere}
            hrefForHand={hrefForHandAnywhere}
            onCoach={openCoach}
            onPickScope={pickScope}
            hrefForScope={hrefForScope}
            item={reportItem}
            onItem={setReportItem}
            hrefForItem={(item: string | null) => hrefFor({ tab: 'report', game, scope, item, step: 0 })}
            onCoachHand={openCoachOnHand}
            onOpenTrends={() => {
              setPanel(null)
              setTab('trends')
            }}
          />
        )}
        {!panel && tab === 'trends' && (
          // `gameData`, not `scopedData`: a trend needs the whole run. Narrowed
          // to one tournament there is no trend, only that tournament.
          <Trends data={gameData} game={game} onOpenHand={openHandAnywhere} hrefForHand={hrefForHandAnywhere} />
        )}
        {!panel && tab === 'replayer' && (
          <Replayer
            headerTools={
              // The game only. The All history / Night / Tournament switch is for
              // the report and trends; here the hand you open picks its own
              // tournament (scopeOfHand), and he found it useless on this page.
              game ? <GameMenu game={game} tally={gameTally} onChange={chooseGame} /> : null
            }
            headerRoom={roomTag}
            data={scopedData}
            allHands={data.hands}
            initialHandId={focus?.id ?? null}
            initialStep={focus?.step ?? 0}
            focusNonce={focus?.n ?? 0}
            onNavState={(id, step) => setReplayPos(p => (p.id === id && p.step === step ? p : { id, step }))}
            onOpenHand={openHandAnywhere}
            hrefForHand={hrefForHandAnywhere}
            onCoachHand={openCoachOnHand}
          />
        )}
        {!panel && tab === 'ranges' && <Ranges onCoach={openCoach} />}
        {!panel && tab === 'lessons' && (
          // `gameData`, not `scopedData`: a lesson quoting your play quotes all
          // of that game, or its argument changes with the tournament dropdown.
          // It does follow the game switch, because a lesson written about his
          // tournament play should not be arguing from expresso hands.
          <Lessons
            data={gameData}
            allData={data}
            lessonId={lessonId}
            onOpen={setLessonId}
            onCoachHand={openCoachOnHand}
            hrefForLesson={hrefForLesson}
            // The "anywhere" pair: a written lesson keeps its worked examples
            // whichever game tab it is read from, so its links must be able to
            // switch games the way a coach link does.
            onOpenHand={openHandAnywhere}
            hrefForHand={hrefForHandAnywhere}
          />
        )}
        {!panel && tab === 'quiz' && (
          // The coach's links in a quiz name hands from any game, so they use
          // the "anywhere" pair, like a written lesson's worked examples.
          <Quiz
            topicId={quizTopic}
            onOpen={setQuizTopic}
            hrefForTopic={hrefForQuiz}
            onOpenHand={openHandAnywhere}
            hrefForHand={hrefForHandAnywhere}
          />
        )}
      </div>

      </div>
      {dock.open && (
        <CoachDock
          scope={dock.scope}
          viewing={viewedHand}
          viewingCard={viewedCard}
          collapsed={dock.collapsed}
          onScopeChange={next => setDock(d => ({ ...d, scope: next }))}
          onCollapse={() => setDock(d => ({ ...d, collapsed: true }))}
          onExpand={() => setDock(d => ({ ...d, collapsed: false }))}
          onClose={() => setDock(d => ({ ...d, open: false, collapsed: false }))}
          hands={data.hands}
          heroNames={data.heroNames}
          onOpenHand={openHandAnywhere}
          hrefForHand={hrefForHandAnywhere}
        />
      )}
      {bugOpen && <ReportBug hand={viewedCard ? `Hand ${viewedCard.n ?? viewedCard.id}` : null} onClose={() => setBugOpen(false)} />}
      {shortcuts && (
        <Drawer title="Keyboard shortcuts" label="keyboard shortcuts" onClose={() => setShortcuts(false)}>
          <Shortcuts />
        </Drawer>
      )}
      </div>
    </div>
    </MotionConfig>
  )
}
