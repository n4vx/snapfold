// Sending Winamax hand histories up, for an account that has none yet — or is
// adding a new session. Wraps src/lib/importer.ts and then shows grading follow.
//
// The server grades after the upload; reports fill in as that finishes. Hosted,
// the shared analysis poll reads once and stops, so this asks for the progress
// itself while this screen is up (/api/grade, `progress`: only the hands the
// server will grade, so it reaches the end), and "Open my hands" reloads the page so
// everything reads afresh.
import { useEffect, useRef, useState } from 'react'
import { NEWEST_HANDS } from '../lib/historyFiles'
import type { Found, ImportResult } from '../lib/importer'
import { SITE_NAME, SITES, type Site } from '../lib/site'
import { saveSite } from './siteChoice'
import { MAC_APP } from '../lib/sourceUrl'
import '../styles/account.css'

type Phase = 'ready' | 'sending' | 'sent' | 'failed'
type Computer = 'mac' | 'windows'
interface Progress {
  handsTotal: number
  handsDone: number
  handsFailed: number
  handsRemaining: number
  /** The account has had its grading for today: the rest waits, so stop asking. */
  limited?: boolean
}

/** A new account's grading takes about twenty minutes. Asked slowly: each answer reads the account's file list. */
const ASK_EVERY_MS = 20_000
const ASK_FOR_MS = 40 * 60_000

const PATHS: Record<Computer, string> = {
  mac: '~/Library/Application Support/winamax/documents/accounts',
  windows: '%APPDATA%\\winamax\\documents\\accounts',
}

const thisComputer = (): Computer => (/Win/.test(navigator.userAgent) ? 'windows' : 'mac')

/** Winamax's files are not on a phone or tablet. An iPad calls itself a Mac, but has a touch screen. */
const onPhone = () =>
  /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

/** A browser refusing to read a folder says so in its own words, which help nobody. */
const readable = (e: unknown) =>
  e instanceof DOMException
    ? 'Your browser could not read that. Copy the folder to your Desktop and drop the copy, or right-click it, compress it, and drop the zip.'
    : String(e instanceof Error ? e.message : e)

const n = (x: number) => x.toLocaleString('en')
const some = (x: number, what: string) => `${n(x)} ${what}${x === 1 ? '' : 's'}`

/** What was in this upload, and nothing about the rest of the account: that is what he just did and wants confirmed. */
function saidOf(r: ImportResult): { title: string; text: string } {
  const c = r.counts ?? { total: 0, added: 0, already: 0, unread: 0, unreadSent: 0, results: 0 }
  const lostResults = (r.unread ?? 0) - c.unreadSent
  const parts = [`${n(c.added)} new`, c.already && `${n(c.already)} already there`, c.unread && `${n(c.unread)} left out`].filter(Boolean)
  const text = [
    // With files left out for space the total would be wrong; the limit has its own sentence.
    c.total && (r.capNote ? `${parts.join(', ')}.` : `Your upload has ${some(c.total, 'hand')}: ${parts.join(', ')}.`),
    c.results && c.added && `${some(c.results, 'tournament result')} added.`,
    lostResults > 0 && `${some(lostResults, 'tournament result')} could not be read.`,
    c.unread &&
      (r.site === 'ggpoker'
        ? "Hands are left out when they are not normal Hold'em in dollars (Omaha or Short Deck, for example). If yours were, please report a bug."
        : r.site === 'coinpoker'
        ? "Hands are left out when they are not normal Hold'em (Omaha or bomb pots, for example). If yours were, please report a bug."
        : "Hands are left out when they are not normal Hold'em (Omaha or Short Deck, for example)."),
  ]
  return {
    title: c.added ? `${some(c.added, 'new hand')} added` : c.results ? `${some(c.results, 'tournament result')} added` : 'No new hands',
    text: text.filter(Boolean).join(' '),
  }
}

/** `site` preselects one. A new account has none, and picks it first: the way in differs. */
export default function Upload({ onOpen, onSent, site: from, ask }: { onOpen: () => void; onSent?: () => void; site?: Site; /** Say what the site buttons are for. */ ask?: boolean }) {
  const [site, setSite] = useState<Site | null>(from ?? null)
  /** Where the last upload came from: what "Open my hands" shows. Saved only then, or the coach would change site before the screen does. */
  const [sent, setSent] = useState<Site | null>(null)
  const [phase, setPhase] = useState<Phase>('ready')
  const [note, setNote] = useState<string | null>(null)
  const [capNote, setCapNote] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  /** New hands in the last upload. */
  const [added, setAdded] = useState(0)
  const [graded, setGraded] = useState(false) // whether the server grades them by itself
  const [status, setStatus] = useState<Progress | null>(null)
  const [computer, setComputer] = useState<Computer>(thisComputer)
  const [over, setOver] = useState(false)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const phone = onPhone()
  const offerApp = (site === 'winamax' || site === 'coinpoker') && computer === 'mac' && window.location.hostname === MAC_APP.site

  // A drop that misses the box would make the browser leave the page and open the file.
  useEffect(() => {
    const stay = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', stay)
    window.addEventListener('drop', stay)
    return () => {
      window.removeEventListener('dragover', stay)
      window.removeEventListener('drop', stay)
    }
  }, [])

  // The importer is loaded with the screen, not on the drop: a drop is emptied as
  // soon as its handler returns, so there is no time to load anything then.
  const importer = useRef<typeof import('../lib/importer') | null>(null)
  useEffect(() => {
    void import('../lib/importer').then(m => (importer.current = m))
  }, [])

  const send = async (read: (m: typeof import('../lib/importer')) => Promise<Found[]>) => {
    const m = importer.current
    if (phase === 'sending') return
    if (!m) {
      setPhase('failed')
      setNote('This page is still loading. Try again in a moment, or reload it.')
      return
    }
    setNote(null)
    setCapNote(null)
    setStatus(null)
    setPhase('sending')
    try {
      const r = await m.sendFiles(await read(m))
      const said = saidOf(r)
      setCapNote(r.capNote ?? null)
      if (!r.sent) {
        setPhase('failed')
        setNote(r.note === 'Already up to date.' ? `Nothing new to add. ${said.text}`.trim() : r.note ?? null)
        return
      }
      setTitle(said.title)
      setNote(said.text)
      setAdded(r.counts?.added ?? 0)
      setGraded(!!r.grading)
      setSent(r.site ?? null)
      setPhase('sent')
      onSent?.()
    } catch (e) {
      setPhase('failed')
      setNote(readable(e))
    }
  }

  const picked = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])]
    input.value = '' // so choosing the same folder again still counts as a choice
    if (files.length) void send(m => m.readPicked(files))
  }

  const copyPath = () =>
    navigator.clipboard.writeText(PATHS[computer]).then(
      () => setCopied('yes'),
      () => setCopied('no')
    )

  // Follow the grading while it happens. Stops when nothing is left, or after
  // forty minutes — never indefinitely. Not while the tab is out of sight.
  useEffect(() => {
    if (phase !== 'sent') return
    let stopped = false
    const started = Date.now()
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const res = document.hidden
          ? null
          : await fetch('/api/grade', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'progress', model: 'v2' }),
            })
        if (res?.ok) {
          const s = (await res.json()) as Progress
          if (!stopped) setStatus(s)
          if (s.handsRemaining === 0 || s.limited) return
        }
      } catch {
        /* a missed poll is not worth saying */
      }
      if (!stopped && Date.now() - started < ASK_FOR_MS) timer = setTimeout(tick, ASK_EVERY_MS)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [phase])

  const grading = status && status.handsTotal > 0 ? status : null
  const finished = !!grading && grading.handsRemaining === 0

  if (phone) {
    return (
      <div className="acct-page">
        <p>
          Uploading needs a computer. On the Mac or PC you play on, open{' '}
          <b>{window.location.host}</b> and log in with the same email. Once they are uploaded, you can read
          them here.
        </p>
      </div>
    )
  }

  return (
    <div className="acct-page">
      {ask && phase !== 'sent' && <p className="up-title">Where did you play?</p>}
      {phase !== 'sent' && (
        <div className={`up-sites${site ? '' : ' first'}`} role="group" aria-label="The site you play on">
          {SITES.map(s => (
            <button key={s} type="button" className={site === s ? 'on' : ''} aria-pressed={site === s} disabled={phase === 'sending'} onClick={() => setSite(s)}>
              {SITE_NAME[s]}
            </button>
          ))}
        </div>
      )}
      {phase !== 'sent' && site && (
        <>
          {offerApp && (
            <>
              <section className="up-app" aria-labelledby="up-app-title">
                <p className="up-title" id="up-app-title">Get the Mac app</p>
                <p>
                  {site === 'coinpoker'
                    ? 'It finds the hands you play in CoinPoker’s Mac app, and where you finished in tournaments. No email to wait for.'
                    : 'It finds your Winamax hands by itself. No folders to look for.'}
                </p>
                {site === 'coinpoker' && (
                  <p>
                    <b>Played in your browser?</b> The app can’t see those hands. Upload the file CoinPoker emails you
                    instead: the steps are below.
                  </p>
                )}
                <a className="btn primary" href={MAC_APP.download}>
                  Download for Mac
                </a>
                <ol>
                  <li>Open the download and drag Snapfold Sync into Applications.</li>
                  <li>
                    Open Snapfold Sync. The first time, macOS blocks it: go to System Settings, then Privacy &amp; Security,
                    and click <b>Open Anyway</b>.
                  </li>
                  <li>
                    Log in with the same email, click the spade at the top of your screen, then <b>Sync now</b>. Reload
                    this page to see your hands.
                  </li>
                </ol>
                <p className="small muted">
                  macOS blocks it because we do not pay for an Apple developer account. The app is open source:{' '}
                  <a href={MAC_APP.source} target="_blank" rel="noreferrer">
                    check its code here
                  </a>
                  .
                </p>
              </section>
              <p className="up-or">Or upload without the app</p>
            </>
          )}
          <div
            className={`up-box${over ? ' over' : ''}`}
            onDragOver={e => {
              e.preventDefault()
              setOver(true)
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
            }}
            onDrop={e => {
              e.preventDefault()
              setOver(false)
              const drop = e.dataTransfer
              void send(m => m.readDrop(drop))
            }}
          >
            <p className="up-title">
              {phase === 'sending' ? 'Sending your hands…' : site === 'ggpoker' ? 'Drop your PokerCraft zip here' : site === 'coinpoker' ? 'Drop your CoinPoker file here' : 'Drop your Winamax folder or a zip here'}
            </p>
            <div className="up-buttons">
              <button className="btn" onClick={() => folderInput.current?.click()} disabled={phase === 'sending'}>
                Choose folder
              </button>
              <button className="btn" onClick={() => fileInput.current?.click()} disabled={phase === 'sending'}>
                Choose zip or .txt files
              </button>
            </div>
            <input
              ref={folderInput}
              {...{ webkitdirectory: '' /* a folder button; not in React's types */ }}
              type="file"
              hidden
              onChange={e => picked(e.currentTarget)}
            />
            <input ref={fileInput} type="file" accept=".zip,.txt" multiple hidden onChange={e => picked(e.currentTarget)} />
          </div>

          {site === 'ggpoker' ? (
            <div className="up-steps">
              <b>Where to find it</b>
              <ol>
                <li>Open GGPoker and click <b>PokerCraft</b>. Cash games are under <b>Hold'em</b>, tournaments under <b>My Tournaments</b>.</li>
                <li>Choose the dates, click <b>Show</b> and scroll down to your games. Tick them, click the download icon and choose <b>Game Histories</b>.</li>
                <li>For tournaments, choose <b>Game Summaries</b> too: they hold your results. Wait until the tournament no longer says <b>Running</b>.</li>
                <li>Drag the zips into the box above.</li>
              </ol>
              <p className="small muted">GGPoker only keeps hands for a few months, so download them now and then.</p>
            </div>
          ) : site === 'coinpoker' ? (
            <div className="up-steps">
              <b>Where to find it</b>
              <ol>
                <li>In CoinPoker, open <b>PokerIntel</b>, then <b>Game History</b>, and choose <b>Cash Games</b> or <b>Tournaments</b>. Each is its own download.</li>
                <li>Click <b>Download Hands</b>, choose <b>Lifetime</b> and click <b>Download</b>.</li>
                <li>CoinPoker emails you a link. It can take a while, so check your spam too.</li>
                <li>Download the file from that email and drag it into the box above.</li>
              </ol>
              <p className="small muted">CoinPoker’s file has your tournament hands but not where you finished. You can choose Lifetime every time: hands you already sent are not added twice.</p>
            </div>
          ) : (
          <div className="up-steps">
            <div className="up-steps-head">
              <b>Where to find it</b>
              <div className="st-seg" role="group" aria-label="Your computer">
                {(['mac', 'windows'] as const).map(c => (
                  <button
                    key={c}
                    className={computer === c ? 'on' : ''}
                    aria-pressed={computer === c}
                    onClick={() => {
                      setComputer(c)
                      setCopied(null)
                    }}
                  >
                    {c === 'mac' ? 'Mac' : 'Windows'}
                  </button>
                ))}
              </div>
            </div>
            <ol>
              <li>
                Copy this path:
                <span className="up-path">
                  <code>{PATHS[computer]}</code>
                  <button className="btn" onClick={() => void copyPath()}>
                    {copied === 'yes' ? 'Copied' : 'Copy path'}
                  </button>
                </span>
                {copied === 'no' && <span className="small muted">Could not copy. Select the path and copy it yourself.</span>}
              </li>
              <li>
                {computer === 'mac'
                  ? 'In Finder, press Cmd+Shift+G, paste it and press Return.'
                  : 'Press Windows+R, paste it and press Enter.'}
              </li>
              <li>You will see a folder with your Winamax name. Drag it into the box above.</li>
            </ol>
            <p className="small muted">
              {computer === 'mac'
                ? 'If your browser refuses the folder, copy it to your Desktop and drop the copy, or right-click it, choose Compress, and drop the zip.'
                : 'Not there? It can be somewhere else on your PC. Press Windows+R, type %APPDATA%\\winamax and look for documents, then accounts.'}
            </p>
            <p className="small muted">Only Winamax hand histories are sent. Nothing else on your computer is read.</p>
          </div>
          )}
        </>
      )}
      {note && phase === 'failed' && <p className="login-error" role="alert">{note}</p>}
      {capNote && <p className="up-cap" role="status">{capNote}</p>}
      {phase === 'sent' && (
        <div className="acct-page">
          <p className="up-title" role="status">{title}</p>
          {note && <p>{note}</p>}
          {added > 0 && (
            <p>
              {!graded
                ? 'They are saved. Each one is graded when you open it.'
                : grading?.limited
                ? 'They are saved. You can open them straight away.'
                : finished
                  ? 'Open them to see how you played. Any hand not graded yet is graded when you open it.'
                  : `${added > NEWEST_HANDS ? `The newest ${n(NEWEST_HANDS)} are being graded now; older ones are graded when you open them.` : 'They are being graded now.'} You can close this page, or open them straight away: grades fill in as they finish.`}
            </p>
          )}
          {grading && (
            <p className="small muted">
              {finished
                ? `Grading finished.${
                    grading.handsFailed
                      ? ` ${some(grading.handsFailed, 'hand')} could not be graded here.`
                      : ''
                  }`
                : grading.limited
                  ? `${some(grading.handsRemaining, 'hand')} not graded yet. That is the limit for today: they are graded when you open them, or with your next upload tomorrow.`
                  : `Grading: ${some(grading.handsRemaining, 'hand')} left.`}
            </p>
          )}
          <div>
            <button className="btn primary" onClick={() => {
                if (sent) saveSite(sent)
                onOpen()
              }}>
              Open my {sent ? `${SITE_NAME[sent]} ` : ''}hands
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
