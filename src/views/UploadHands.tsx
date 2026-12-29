// Upload hands: the page for sending hands to an account that already has some.
// A new account gets the same steps on its first screen (App.tsx).
//
// The site picked here is where the files come from. It does not change which
// site the app shows: that is Settings → Poker room, or "Open my hands" after an
// upload, which opens what was just sent.
import { useState } from 'react'
import Upload from '../components/Upload'
import { SITE_NAME, SITES, type Site } from '../lib/site'
import '../styles/account.css'

export default function UploadHands({
  site,
  hands,
  onOpenHands,
  hosted,
  refreshing,
  onRefresh,
}: {
  site: Site
  hands: Record<Site, number>
  onOpenHands: () => void
  /** Hosted, hands arrive by upload, so there is nothing for Refresh to read. */
  hosted: boolean
  refreshing: boolean
  onRefresh: () => void
}) {
  const [uploaded, setUploaded] = useState(false)
  const there = SITES.filter(s => hands[s]).map(s => `${hands[s].toLocaleString('en')} from ${SITE_NAME[s]}`)
  return (
    <div className="st up-page">
      <div className="st-heading">
        <h2>Upload hands</h2>
        {/* After an upload the old count would sit above the new one. */}
        {!uploaded && <p>Hands in your account: {there.join(', ')}.</p>}
      </div>
      <section className="st-card" aria-label="Upload hands">
        {!hosted && (
          <div className="st-actions">
            <p>New hands are picked up on their own; Refresh is for when you do not want to wait.</p>
            <button className="btn" onClick={onRefresh} disabled={refreshing}>
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        )}
        <Upload site={site} ask onOpen={onOpenHands} onSent={() => setUploaded(true)} />
      </section>
    </div>
  )
}
