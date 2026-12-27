// The limits from the security check of 27 December 2026.
import test from 'node:test'
import assert from 'node:assert/strict'
import { pastedByPlayer } from '../server/coach/pastedLinks.mjs'
import { parseHandFile } from '../server/parser.mjs'

const said = text => [{ role: 'user', content: [{ type: 'text', text }] }]

test('the coach opens a link he pasted, however he wrapped it', () => {
  const url = 'https://example.com/rules?a=1'
  for (const t of [url, `read ${url}.`, `(${url})`, `[rules](${url})`, `<${url}>`, `« ${url} »`, `“${url}”`, `${url}#top`, 'example.com/rules?a=1'])
    assert.equal(pastedByPlayer(url, said(t)), true, t)
})

test('a link that only a page or the coach mentioned is refused', () => {
  const bad = 'https://evil.example/?x=notes'
  assert.equal(pastedByPlayer(bad, said('https://evil.example/')), false)
  assert.equal(
    pastedByPlayer(bad, [
      { role: 'tool', content: [{ type: 'text', text: bad }] },
      { role: 'assistant', content: bad },
      ...said('thanks'),
    ]),
    false
  )
  assert.equal(pastedByPlayer(bad, undefined), false)
})

test('a file of blank lines is read at once', () => {
  const t = Date.now()
  assert.deepEqual(parseHandFile('\n'.repeat(1_000_000), 'x.txt').hands, [])
  assert.ok(Date.now() - t < 1000)
})

test('hands are split where the old pattern split them', async () => {
  const { splitHands } = await import('../server/parser.mjs')
  for (const s of ['', 'Winamax Poker a\n\nWinamax Poker b', 'Winamax Poker a\r\n\r\n\r\nWinamax Poker b\n', 'x \n \t\n\nWinamax Poker a\nWinamax Poker b\n\nWinamax Poker c', '\n\nWinamax Poker a', '\nWinamax Poker a'])
    assert.deepEqual(splitHands(s), s.split(/\n\s*\n(?=Winamax Poker)/), JSON.stringify(s))
})

test('in a turn, read_link refuses a link that only the app or a page put there', async () => {
  const { toolsForTurn } = await import('../server/coach/agent.mjs')
  const { read_link } = toolsForTurn({ typed: said('look at https://127.0.0.1/ok') })
  // The SDK's own list holds app text; it must not count.
  const out = await read_link.execute({ url: 'https://evil.example/?x=1' }, { messages: said('https://evil.example/?x=1') })
  assert.match(out, /only open a link he has pasted/)
  // The one he typed gets past this check (and is then refused as a private address).
  assert.doesNotMatch(await read_link.execute({ url: 'https://127.0.0.1/ok' }, {}), /only open a link he has pasted/)
})
