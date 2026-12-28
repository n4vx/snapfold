// Remembering which poker site is on screen. A cookie, so the coach's requests
// say it too: see src/lib/site.ts.
import { isSite, SITE_COOKIE, type Site } from '../lib/site'

export function savedSite(): Site | null {
  const v = document.cookie.split('; ').find(c => c.startsWith(`${SITE_COOKIE}=`))?.split('=')[1]
  return isSite(v) ? v : null
}

export function saveSite(site: Site) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${SITE_COOKIE}=${site}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
}
