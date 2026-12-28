/**
 * What an answer that was not ok says went wrong, or null when it says nothing
 * readable.
 *
 * Our routes answer `{ error: "a sentence" }`. A request stopped before it
 * reaches them is answered by the platform instead, with `{ error: { code,
 * message } }` or plain text: shown as it is, that object breaks the page.
 */
export function errorSaid(body: unknown, status: number): string | null {
  const said = (body as { error?: unknown } | null | undefined)?.error
  if (typeof said === 'string' && said) return said
  if (status === 429) return 'Too many requests from your connection. Wait ten minutes, then try again.'
  return null
}
