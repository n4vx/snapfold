// Who is logged in, and whether their coach has an AI key.
//
// One small store shared by the top bar, the Settings page and the coach, so a
// key connected in one place is known in all of them. The coach can also open in
// its own window, which has no App around it — so the hook loads the account
// itself the first time anyone asks.
//
// "Could not load" is its own state. It is never turned into "no key": a coach
// that told him to connect a key because the server was briefly unreachable
// would be reporting a failure as a fact.
//
// No React in here: coachChat.ts imports this and is part of the engine bundle,
// whose React stub has no hooks. The hook is in ./useAccount.ts.

import { errorSaid } from './errorSaid'
export type Provider = 'anthropic' | 'deepseek'

export interface CoachKeyState {
  connected: boolean
  provider: Provider | null
  last4: string | null
  model: string | null
  /** The app's own key is in use (the owner, until he connects one of his own). */
  serverKey: boolean
}

export interface Account {
  email: string
  owner: boolean
  coach: CoachKeyState
}

export type AccountState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; account: Account }
  | { status: 'out' }
  | { status: 'error'; message: string }

let state: AccountState = { status: 'idle' }
const listeners = new Set<() => void>()

function set(next: AccountState) {
  state = next
  listeners.forEach(l => l())
}

export async function loadAccount(): Promise<void> {
  set({ status: 'loading' })
  try {
    const res = await fetch('/api/account')
    if (res.status === 401) return set({ status: 'out' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return set({ status: 'error', message: errorSaid(body, res.status) || `Could not load your account (HTTP ${res.status}).` })
    }
    set({ status: 'ready', account: (await res.json()) as Account })
  } catch {
    set({ status: 'error', message: 'Could not reach the server to load your account.' })
  }
}

/** Back to nothing known — after logging out, so the next login asks afresh. */
export function resetAccount() {
  set({ status: 'idle' })
}

function setCoach(coach: CoachKeyState) {
  if (state.status === 'ready') set({ status: 'ready', account: { ...state.account, coach } })
}

/** A coach call answered "connect a key first": believe it over what was loaded. */
export function markNeedsKey() {
  if (state.status !== 'ready') return
  setCoach({ ...state.account.coach, connected: false, serverKey: false, provider: null, last4: null, model: null })
}

async function postAccount(body: object): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: errorSaid(json, res.status) || `That did not work (HTTP ${res.status}).` }
    if (json.coach) setCoach(json.coach as CoachKeyState)
    return { ok: true }
  } catch {
    return { ok: false, error: 'Could not reach the server. Is the connection alive?' }
  }
}

export const connectKey = (provider: Provider, key: string) => postAccount({ action: 'set-key', provider, key })
export const removeKey = () => postAccount({ action: 'remove-key' })

/** "Report a bug": the words, and what the page knows about where he was. */
export const reportBug = (r: { text: string; page: string; hand: string | null; version: string; browser: string }) =>
  postAccount({ action: 'report-bug', ...r })

/** For `useAccount` (./useAccount.ts), which lives apart so this file stays free of React. */
export function subscribeAccount(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const accountSnapshot = () => state

/** The coach cannot answer until a key is connected. Only true once known. */
export function coachNeedsKey(s: AccountState): boolean {
  return s.status === 'ready' && !s.account.coach.connected && !s.account.coach.serverKey
}

export const providerName = (p: Provider | null) => (p === 'deepseek' ? 'DeepSeek' : 'Claude')
