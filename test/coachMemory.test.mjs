// The coach's notebook is the one part of Snapfold with no second source of
// truth. A hand that parses wrongly can be reparsed from the history file; a
// note the coach lost, or a correction that silently failed to replace the
// thing it corrected, is gone — and the failure shows up weeks later as advice
// that contradicts itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Must be set before the modules are imported: COACH is resolved at load.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-coach-'))
process.env.COACH_DIR = TMP

const mem = await import('../server/coach/memory.mjs')
const idx = await import('../server/coach/search.mjs')

test.after(() => {
  idx.close()
  fs.rmSync(TMP, { recursive: true, force: true })
})

test('frontmatter survives a round trip, including lists', () => {
  const meta = { date: '2026-08-08', title: 'the overcorrection', tags: ['focus', 'limping'], hands: ['#32', '#41'] }
  const { meta: back, body } = mem.parseFrontmatter(mem.serializeFrontmatter(meta, 'body text\n\nsecond para'))
  assert.deepEqual(back, meta)
  assert.equal(body.trim(), 'body text\n\nsecond para')
})

test('a body with no frontmatter is returned whole, not swallowed', () => {
  const { meta, body } = mem.parseFrontmatter('just prose\nover two lines')
  assert.deepEqual(meta, {})
  assert.equal(body, 'just prose\nover two lines')
})

test('notes are addressable, dated, and never overwrite each other', () => {
  const a = mem.writeNote({ title: 'Same subject', body: 'first take', date: '2026-08-08', tags: ['x'] })
  const b = mem.writeNote({ title: 'Same subject', body: 'second take', date: '2026-08-08' })
  assert.notEqual(a.id, b.id, 'two notes on one subject on one day must both survive')
  assert.equal(mem.readJournalEntry(a.id).body, 'first take')
  assert.equal(mem.readJournalEntry(b.id).body, 'second take')
  assert.deepEqual(mem.readJournalEntry(a.id).tags, ['x'])
})

test('established entries are addressable by a slug derived from their bold lead', () => {
  mem.establish({ section: 'Corrections', text: '**Depth decides the 3-bet.** Under 25bb it is a jam.' })
  mem.establish({ section: 'Corrections', text: '**Winamax does not ban HUDs.** Explicitly permitted.' })
  mem.establish({ section: 'How he works', text: '**He reviews on a second screen.** Do not reprint the dashboard.' })

  const rendered = mem.renderEstablished()
  assert.match(rendered, /\[depth-decides-the-3-bet\]/)
  assert.match(rendered, /\[winamax-does-not-ban-huds\]/)
  assert.match(rendered, /## Corrections/)
  assert.match(rendered, /## How he works/)

  const { sections } = mem.readEstablished()
  assert.equal(sections.find(s => s.title === 'Corrections').entries.length, 2)
})

test('a correction replaces the entry it corrects instead of sitting beside it', () => {
  mem.establish({
    section: 'Corrections',
    text: '**Depth decides the 3-bet.** Over 40bb a 4-bet is 2.2x and NEVER all-in.',
    replaces: 'depth-decides-the-3-bet',
  })
  const entries = mem.readEstablished().sections.find(s => s.title === 'Corrections').entries
  const matching = entries.filter(e => e.slug === 'depth-decides-the-3-bet')
  assert.equal(matching.length, 1, 'the old entry must be gone, not duplicated')
  assert.match(matching[0].text, /NEVER all-in/)
  // The unrelated entry in the same section must be untouched.
  assert.ok(entries.some(e => e.slug === 'winamax-does-not-ban-huds'))
})

test('unestablish removes only its own entry and reports whether it did', () => {
  assert.equal(mem.unestablish('winamax-does-not-ban-huds'), true)
  assert.equal(mem.unestablish('winamax-does-not-ban-huds'), false, 'removing twice is not a silent success')
  const slugs = mem.readEstablished().sections.flatMap(s => s.entries.map(e => e.slug))
  assert.ok(!slugs.includes('winamax-does-not-ban-huds'))
  assert.ok(slugs.includes('depth-decides-the-3-bet'))
  assert.ok(slugs.includes('he-reviews-on-a-second-screen'))
})

test('removing a multi-paragraph entry takes all of it, not just the first line', () => {
  // Caught in real use: the first version stopped at the blank line inside an
  // entry, so deleting a three-paragraph note about all-in pricing left two of
  // its paragraphs sitting under the NEXT entry — which then read as claims
  // that entry had never made. Silent, and permanent until someone reread the
  // whole file.
  fs.writeFileSync(
    mem.PATHS.established,
    [
      '# Established',
      '',
      '## Open bugs',
      '',
      '- **All-in calls are priced without the side pot.** Hero had 16.5bb and',
      '  called all-in, but the app printed "to call 79.9bb".',
      '',
      '  The distortion scales with how far the jam exceeds his stack.',
      '',
      '  The range modelling is good; the pot arithmetic is what is broken.',
      '',
      '- **The UTG open chart contradicts itself.** It grades his A7s open a',
      '  mistake while the villain range it assumes contains A7s.',
      '',
    ].join('\n')
  )

  assert.equal(mem.unestablish('all-in-calls-are-priced-without-the-side-pot'), true)

  const after = fs.readFileSync(mem.PATHS.established, 'utf8')
  assert.ok(!/distortion scales/.test(after), 'a continuation paragraph was orphaned')
  assert.ok(!/pot arithmetic/.test(after), 'a continuation paragraph was orphaned')
  assert.match(after, /UTG open chart/, 'the following entry must survive untouched')

  const entries = mem.readEstablished().sections.find(s => s.title === 'Open bugs').entries
  assert.equal(entries.length, 1)
  assert.ok(!/distortion/.test(entries[0].text), 'the survivor must not have absorbed the deleted prose')
})

test('an entry spanning several paragraphs reads back as one entry', () => {
  const entries = mem.readEstablished().sections.find(s => s.title === 'Open bugs').entries
  assert.equal(entries[0].slug, 'the-utg-open-chart-contradicts-itself')
  assert.match(entries[0].text, /grades his A7s open a mistake while the villain range/)
})

test('focus archives the set it replaces, so progression is a sequence', () => {
  mem.setFocus({ setAt: '2026-08-07', baseline: { vpip: 43.7 }, items: [{ rule: 'stop limping', metric: 'limpShare' }] })
  mem.setFocus({ setAt: '2026-08-08', baseline: { vpip: 38.0 }, items: [{ rule: 'fold more', metric: 'vpip' }] })

  assert.equal(mem.readFocus().setAt, '2026-08-08')
  const history = mem.readFocusHistory()
  assert.deepEqual(history.map(f => f.setAt), ['2026-08-07', '2026-08-08'])
  assert.equal(history[0].baseline.vpip, 43.7, 'the superseded baseline must survive intact')
})

test('threads are scoped, appended, and readable back in order', () => {
  const scope = mem.SCOPES.hand('BUSTER.txt#32')
  mem.appendThread(scope, [
    { role: 'user', content: 'why was the 4-bet jam bad?' },
    { role: 'assistant', content: 'it turns a repeatable edge into one 63/37 shot' },
  ])
  mem.appendThread(scope, { role: 'user', content: 'even against a maniac?' })

  const thread = mem.readThread(scope)
  assert.equal(thread.length, 3)
  assert.deepEqual(thread.map(m => m.role), ['user', 'assistant', 'user'])
  assert.ok(thread.every(m => m.at), 'every message is stamped')
  assert.equal(mem.readThread(mem.SCOPES.global).length, 0, 'scopes do not leak into each other')
})

test('a truncated final line does not destroy the conversation above it', () => {
  const scope = mem.SCOPES.session('2026-08-07|tournament')
  mem.appendThread(scope, { role: 'user', content: 'how did the night go?' })
  fs.appendFileSync(path.join(mem.PATHS.threads, `${scope}.jsonl`), '{"role":"assistant","cont')
  assert.equal(mem.readThread(scope).length, 1)
})

test('search finds a note by its words and can be filtered by kind', () => {
  mem.writeNote({
    title: 'the overcorrection',
    body: 'He swapped loose-passive for loose-aggressive — same weak holdings, much bigger pots.',
    date: '2026-08-08',
    tags: ['focus'],
  })
  idx.reindex()

  const hits = idx.search('loose aggressive')
  assert.ok(hits.length, 'a phrase from a note must find that note')
  assert.ok(hits.some(h => h.kind === 'journal' && /overcorrection/.test(h.title)))

  assert.ok(idx.search('loose aggressive', { kind: 'journal' }).every(h => h.kind === 'journal'))
})

test('search survives punctuation a user would actually type', () => {
  // FTS5's MATCH is a query language; an unescaped quote or dash is a syntax
  // error there, and a coach whose recall throws on "don't" is worse than one
  // with no recall at all.
  for (const q of ["don't 3-bet", 'what about "loose"?', '---', 'AKo vs. QQ+']) {
    assert.doesNotThrow(() => idx.search(q), `threw on: ${q}`)
  }
})

test('the index is disposable: deleting it and rebuilding loses nothing', () => {
  const before = idx.search('loose aggressive').map(h => h.id).sort()
  idx.close()
  fs.rmSync(mem.PATHS.db, { force: true })
  idx.reindex()
  assert.deepEqual(idx.search('loose aggressive').map(h => h.id).sort(), before)
})

test('conversations are indexed per exchange, not per thread', () => {
  const scope = mem.SCOPES.hand('CYGNUS.txt#14')
  mem.appendThread(scope, [
    { role: 'user', content: 'why was my preflop call wrong on this one?' },
    { role: 'assistant', content: 'it is marked debatable, which is chart opinion rather than a solver mistake' },
    { role: 'user', content: 'and the flush draw?' },
    { role: 'assistant', content: 'you were dominated on the flop, the draw was not the problem' },
  ])
  idx.reindex()

  const hits = idx.search('dominated flop draw', { kind: 'thread' })
  assert.ok(hits.length, 'a question asked weeks ago must be findable')
  assert.ok(
    hits.every(h => h.body.length < 500),
    'an exchange, not the whole conversation — otherwise recall returns forty messages for one relevant line'
  )
  assert.ok(hits[0].ref === scope, 'a hit knows which hand it was about')
})
