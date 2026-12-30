import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/schibsted-grotesk'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/600.css'
import '@fontsource/ibm-plex-mono/700.css'
import './theme.css'
import App from './App'
import CoachPopout from './views/CoachPopout'
import { isPopout } from './lib/nav'
import { applyHue, savedHue } from './components/appearance'

// His colour, before the first paint — see components/appearance.ts.
applyHue(savedHue(), false)

// The owner's admin page, at /admin or on a subdomain starting with "admin.",
// and loaded only there. The address is not the lock — /api/admin answers the
// owner and no one else (online/lib/admin.ts).
const Admin = React.lazy(() => import('./views/Admin'))
const isAdmin =
  window.location.hostname.startsWith('admin.') || window.location.pathname.replace(/\/+$/, '') === '/admin'

// The public page of poker rooms (views/Join.tsx). It needs neither the app nor the server.
const Join = React.lazy(() => import('./views/Join'))
const isJoin = window.location.pathname.replace(/\/+$/, '') === '/join'

// The popped-out coach is decided here rather than inside App, so its window
// never loads the hand history, never mounts the top bar, and never runs the
// URL-syncing effects that would fight with the main window's address bar. It
// needs the server, not the app.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {/* The popout opens on whichever conversation was showing when it was
        popped, so the button hands over the view rather than resetting it. */}
    {isAdmin ? (
      <React.Suspense fallback={null}>
        <Admin />
      </React.Suspense>
    ) : isJoin ? (
      <React.Suspense fallback={null}>
        <Join />
      </React.Suspense>
    ) : isPopout() ? (
      <CoachPopout />
    ) : (
      <App />
    )}
  </React.StrictMode>
)
