// The React hook over the account store in ./account.ts. Separate because the
// engine bundle reaches account.ts through coachChat.ts and must not see React.
import { useSyncExternalStore } from 'react'
import { accountSnapshot, loadAccount, subscribeAccount, type AccountState } from './account'

export function useAccount(): AccountState {
  const s = useSyncExternalStore(subscribeAccount, accountSnapshot)
  if (s.status === 'idle') queueMicrotask(() => accountSnapshot().status === 'idle' && void loadAccount())
  return s
}
