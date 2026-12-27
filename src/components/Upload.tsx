// Sending Winamax hand histories up, for an account that has none yet — or is
// adding a new session. Wraps src/lib/importer.ts and then shows grading follow.
//
// The server grades after the upload; reports fill in as that finishes. Hosted,
// the shared analysis poll reads once and stops, so this polls the status itself
// for as long as this screen is up, and "Open my hands" reloads the page so
// everything reads afresh.
import { useEffect, useState } from 'react'
import type { AnalysisStatus } from '../lib/api'
import '../styles/account.css'

type Phase = 'ready' | 'sending' | 'sent' | 'failed'

export default function Upload({ onOpen }: { onOpen: () => void }) {
  const [phase, setPhase] = useState<Phase>('ready')
  const [note, setNote] = useState<string | null>(null)
  const [hands, setHands] = useState<number | null>(null)
  const [status, setStatus] = useState<AnalysisStatus | null>(null)
  const [canPick, setCanPick] = useState(true)

  useEffect(() => {
    void import('../lib/importer').then(m => setCanPick(m.canPick))
  }, [])

  const choose = async () => {
    const { pickFolder, syncFolder } = await import('../lib/importer')
    setNote(null)
    try {
      const handle = await pickFolder()
      if (!handle) return
      setPhase('sending')
      const r = await syncFolder(handle)
      setHands(r.hands ?? null)
      if (!r.sent) {
        setPhase('failed')
        setNote(r.note === 'Already up to date.' ? 'Those hands are already uploaded.' : r.note ?? 'Nothing to upload.')
        return
      }
      setNote(`${r.sent} file${r.sent === 1 ? '' : 's'} sent.`)
      setPhase('sent')
    } catch (e) {
      setPhase('failed')
      setNote(String(e instanceof Error ? e.message : e))
    }
  }

  // Follow the grading while it happens. Stops when it reports idle after having
  // had work, or after ten minutes — never indefinitely.
  useEffect(() => {
    if (phase !== 'sent') return
    let stopped = false
    const started = Date.now()
    let timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      try {
        const res = await fetch('/api/analysis/status')
        if (res.ok) {
          const s = (await res.json()) as AnalysisStatus
          if (!stopped) setStatus(s)
          if (s.state === 'idle' && s.handsTotal > 0 && s.handsRemaining === 0) return
        }
      } catch {
        /* a missed poll is not worth saying */
      }
      if (!stopped && Date.now() - started < 600_000) timer = setTimeout(tick, 5000)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [phase])

  const grading = status && status.handsTotal > 0 ? status : null
  const finished = !!grading && grading.state === 'idle' && grading.handsRemaining === 0

  return (
    <div className="acct-page">
      <p>
        Snapfold reads the hand histories Winamax saves on your computer. Choose the folder and they are sent up
        and graded — nothing else on your computer is read.
      </p>
      <dl className="acct-where">
        <dt>Mac</dt>
        <dd>~/Library/Application Support/winamax/documents/accounts/&lt;your name&gt;/history</dd>
        <dt>Windows</dt>
        <dd>the &quot;history&quot; folder inside Winamax&apos;s documents/accounts/&lt;your name&gt; folder</dd>
      </dl>
      <p className="small muted">
        Can&apos;t find it? On a Mac, in Finder press Cmd+Shift+G and paste the path above. On Windows, press
        Windows+R, type <span className="mono">%APPDATA%\winamax</span> and look for documents, then accounts.
        Choose the folder named after you (or the whole accounts folder). On a Mac, Chrome may refuse to open
        it from there — if so, copy that folder to your Desktop and choose the copy.
      </p>
      {!canPick ? (
        <p className="login-error">Uploading needs Chrome or Edge on a computer.</p>
      ) : (
        phase !== 'sent' && (
          <div>
            <button className="btn primary" onClick={() => void choose()} disabled={phase === 'sending'}>
              {phase === 'sending' ? 'Sending your hands…' : 'Choose folder'}
            </button>
          </div>
        )
      )}
      {note && phase === 'failed' && <p className="login-error">{note}</p>}
      {phase === 'sent' && (
        <div className="acct-page">
          <p>
            {note} {hands != null && `${hands} hands in your account. `}They are being graded now. Reports fill in
            as grading finishes — you can open your hands straight away.
          </p>
          {grading && (
            <p className="small muted">
              {finished
                ? 'Grading is finished.'
                : `Grading: ${grading.handsDone} of ${grading.handsTotal} hands.`}
            </p>
          )}
          <div>
            <button className="btn primary" onClick={onOpen}>
              Open my hands
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
