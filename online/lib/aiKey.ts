// An account's own AI key: sealed at rest, checked once, used by its coach.
//
// The coach costs money per turn, and the server's key is his and paid by him.
// So every other account brings its own key (Claude or DeepSeek), and his own
// account may too. The rules, all enforced here or by the routes calling this:
//
//   - an account with a key of its own → its coach runs on that key (his too)
//   - his account without one          → the server's env key, as before
//   - anyone else without one          → 409 "Connect an AI key first." — never
//                                        the env key
//
// The key is stored sealed: AES-256-GCM, a fresh 12-byte IV per write, under a
// key derived from KEY_ENCRYPTION_SECRET, and bound to the account's data id as
// associated data — so a sealed row copied onto another account does not open.
// No secret configured → nothing is stored at all (503), never plaintext.
//
// Once opened, the key exists only in the memory of the request using it. It is
// never logged, never in a response (only `last4` is), never written to the
// coach's notebook or a thread, and scrubbed from any error text that could
// echo it (`redactKey`).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

import { readAiKey, type AiKeyRow, type AiProvider, type DataId } from './store'
import type { Account } from './account'

export type { AiProvider }

export const PROVIDERS: readonly AiProvider[] = ['anthropic', 'deepseek']

/**
 * The model each provider's key runs. Claude: the coach's own default in
 * server/coach/agent.mjs (DEFAULT_MODEL). DeepSeek: its general chat model,
 * which is also what agent.mjs falls back to for that provider.
 */
export const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: 'claude-sonnet-5-6',
  deepseek: 'deepseek-chat',
}

/** Key checks an account may ask for in any hour. */
export const KEY_CHECKS_PER_HOUR = 10

export const isProvider = (v: unknown): v is AiProvider => PROVIDERS.includes(v as AiProvider)

const VERSION = 'v1'

/** The AES key, from the secret. HKDF so any length of secret gives 32 good bytes. */
function aesKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'snapfold-ai-keys', VERSION, 32))
}

const secretOf = (env: Record<string, string | undefined>): string | null => {
  const s = (env.KEY_ENCRYPTION_SECRET ?? '').trim()
  return s || null
}

/** Whether keys can be stored on this deployment. */
export const canSeal = (env: Record<string, string | undefined> = process.env) => secretOf(env) !== null

/** `v1.<iv>.<ciphertext>.<tag>`, base64url — for this account only. */
export function sealKey(plain: string, dataId: string, secret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', aesKey(secret), iv)
  cipher.setAAD(Buffer.from(`ai-key:${dataId}`))
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv.toString('base64url'), ct.toString('base64url'), tag.toString('base64url')].join('.')
}

/** The key, or a thrown error when the blob is altered, another account's, or under another secret. */
export function openKey(sealed: string, dataId: string, secret: string): string {
  const [v, iv, ct, tag] = String(sealed).split('.')
  if (v !== VERSION || !iv || !ct || !tag) throw new Error('stored AI key is not in a known format')
  const decipher = createDecipheriv('aes-256-gcm', aesKey(secret), Buffer.from(iv, 'base64url'))
  decipher.setAAD(Buffer.from(`ai-key:${dataId}`))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  // A failed tag check throws from final(); its message carries nothing secret.
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
}

/** Every occurrence of the key, and anything shaped like a provider key, replaced. */
export function redactKey(text: string, key?: string | null): string {
  let out = String(text ?? '')
  if (key) out = out.split(key).join('[key]')
  return out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[key]')
}

/** What /api/account says about the coach. Never the key. */
export interface CoachKeyState {
  connected: boolean
  provider: AiProvider | null
  last4: string | null
  model: string | null
  serverKey: boolean
}

export function coachState(account: Account, row: AiKeyRow | null): CoachKeyState {
  if (!row) return { connected: false, provider: null, last4: null, model: null, serverKey: account.owner }
  return {
    connected: true,
    provider: row.provider,
    last4: row.last4,
    model: row.model ?? DEFAULT_MODELS[row.provider],
    serverKey: false,
  }
}

/** What a coach turn runs on. */
export type CoachModel =
  | { kind: 'own'; provider: AiProvider; model: string; apiKey: string }
  | { kind: 'server' }
  | { kind: 'none' }

/**
 * Which key this account's coach may use right now. `none` is the 409. A key
 * that is stored but cannot be opened (the secret changed, the row was altered)
 * throws: that is a fault to state, not a reason to fall back to his key.
 */
export async function coachModelFor(
  account: Account,
  env: Record<string, string | undefined> = process.env
): Promise<CoachModel> {
  const row = await readAiKey(account.dataId)
  if (row) {
    const secret = secretOf(env)
    if (!secret) throw new Error('AI keys cannot be opened on this deployment (no KEY_ENCRYPTION_SECRET).')
    let apiKey: string
    try {
      apiKey = openKey(row.keyCiphertext, account.dataId, secret)
    } catch {
      throw new Error('Your stored AI key could not be read. Remove it and connect it again.')
    }
    return { kind: 'own', provider: row.provider, model: row.model ?? DEFAULT_MODELS[row.provider], apiKey }
  }
  return account.owner ? { kind: 'server' } : { kind: 'none' }
}

/** The 409 every model-calling coach route answers an account with no key. */
export const NEEDS_KEY = { error: 'Connect an AI key first.', needsKey: true } as const

export const last4Of = (key: string) => key.slice(-4)

/** Stored form of a key — or null when no secret is configured. */
export function sealedRow(
  dataId: DataId,
  provider: AiProvider,
  key: string,
  env: Record<string, string | undefined> = process.env
): AiKeyRow | null {
  const secret = secretOf(env)
  if (!secret) return null
  return { provider, keyCiphertext: sealKey(key, dataId, secret), last4: last4Of(key), model: DEFAULT_MODELS[provider] }
}

/**
 * One call, as small as a call can be — one output token — to ask the provider
 * whether it takes this key, on the model the coach will run. `ok` or the
 * provider's reason, with the key scrubbed out of it.
 *
 * Built with server/coach/agent.mjs's resolveModel, so the check goes through
 * exactly the provider code the coach will.
 */
export async function checkKey(
  provider: AiProvider,
  key: string,
  model: string = DEFAULT_MODELS[provider]
): Promise<{ ok: true } | { ok: false; refused: boolean; reason: string }> {
  const [{ generateText }, { resolveModel }] = await Promise.all([
    import('ai'),
    import('../../server/coach/agent.mjs'),
  ])
  try {
    await generateText({
      model: resolveModel(`${provider}:${model}`, key) as any,
      prompt: 'Hi',
      maxOutputTokens: 1,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(15_000),
    })
    return { ok: true }
  } catch (err: any) {
    const status = Number(err?.statusCode ?? err?.lastError?.statusCode ?? 0)
    const refused = status === 401 || status === 403
    const raw = err?.data?.error?.message ?? err?.lastError?.message ?? err?.message ?? 'no reason given'
    const reason = redactKey(String(raw), key).replace(/\s+/g, ' ').trim().slice(0, 160)
    return { ok: false, refused, reason: status ? `${reason} (HTTP ${status})` : reason }
  }
}
