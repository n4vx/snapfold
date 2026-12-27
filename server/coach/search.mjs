// The search index over the notebook.
//
// Derived and disposable: every row here is rebuilt from the files in .coach/,
// so deleting index.db costs a second and loses nothing. That is the whole
// contract — the same one .analysis has — and it is what allows the notebook to
// stay plain text that the user can open, edit and grep by hand.
//
// SQLite's FTS5 comes with Node itself (node:sqlite), so full-text search over
// months of conversation costs zero dependencies. It is flagged experimental,
// hence --disable-warning=ExperimentalWarning on the npm scripts; the API used
// here is the small, stable part of it.
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'

import { PATHS, ensureLayout, listJournal, listSessionReviews, readSessionReview, listThreads, readThread, readEstablished } from './memory.mjs'

let db = null

function open() {
  if (db) return db
  ensureLayout()
  db = new DatabaseSync(PATHS.db)
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
      id UNINDEXED,
      kind UNINDEXED,
      ref UNINDEXED,
      date UNINDEXED,
      title,
      tags,
      body
    );
  `)
  return db
}

/** Close and reopen — used by reindex so a rebuild can drop the table safely. */
export function close() {
  try {
    db?.close()
  } catch {
    /* already closed */
  }
  db = null
}

/**
 * FTS5's MATCH takes a query language, and a user question is not written in
 * it — an apostrophe or a stray `-` is a syntax error, not a search. Every term
 * is stripped to word characters and quoted, which gives literal term matching
 * and can no longer throw.
 */
function terms(query) {
  return String(query ?? '')
    .split(/\s+/)
    .map(t => t.replace(/["']/g, '').replace(/[^\wÀ-ɏ-]/g, ''))
    .filter(t => t.length > 1)
    .map(t => `"${t}"`)
}

const rowOf = r => ({
  id: r.id,
  kind: r.kind,
  ref: r.ref || null,
  date: r.date || null,
  title: r.title || '',
  tags: r.tags ? r.tags.split(' ').filter(Boolean) : [],
  body: r.body || '',
})

/**
 * Search the notebook.
 *
 * AND first, because precision is what makes a recalled note worth reading; OR
 * as a fallback, because a coach that answers "nothing found" when one word of
 * the question was unusual is worse than one that answers approximately.
 */
export function search(query, { kind = null, limit = 8 } = {}) {
  const d = open()
  const t = terms(query)
  if (!t.length) return []

  const run = expr => {
    const where = kind ? `docs MATCH ? AND kind = ?` : `docs MATCH ?`
    const args = kind ? [expr, kind] : [expr]
    try {
      return d
        .prepare(
          `SELECT id, kind, ref, date, title, tags, body FROM docs
           WHERE ${where} ORDER BY bm25(docs, 0, 0, 0, 0, 4.0, 2.0, 1.0) LIMIT ?`
        )
        .all(...args, limit)
        .map(rowOf)
    } catch {
      return []
    }
  }

  const strict = run(t.join(' AND '))
  return strict.length || t.length === 1 ? strict : run(t.join(' OR '))
}

/**
 * Words too common to carry a quote. Not a general stopword list — it exists
 * only so that "you said i" is not treated as something he is quoting.
 */
const FILLER = new Set(
  ('a an and are as at be been but by can could did do does for from had has have he her him his how i if in is it its' +
    ' me my no not of on or our she should so some than that the their them then there these they this to too us was' +
    ' we were what when where which who why will with would you your u im ive dont didnt cant thats ok now here')
    .split(' ')
)

/** FTS5 tokenises on non-word characters, so `raise-or-fold` is three tokens. */
const words = s =>
  String(s ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * Find where he is quoting something you told him.
 *
 * A quote is a PHRASE, and searching it as one is the whole trick. Bag-of-words
 * fails at exactly this job: "you said i shoud either raise or fold so i raised"
 * scored eight terms equally and returned three unrelated conversations, while
 * `"raise or fold"` as a phrase returns one document — the right one. It matches
 * across the hyphen too, because the original said "decide raise-or-fold" and
 * FTS5 splits that into the same three tokens.
 *
 * Every contiguous window of his message is tried, longest first, since the
 * longer a phrase the less accidental a match is. A window has to carry two
 * real words: `"you said i"` matches half the notebook and quotes nothing.
 *
 * Returns [] rather than guessing. Nothing found has to stay nothing found —
 * a wrong snippet injected under "here is what you actually said" is worse than
 * silence, because it is evidence the model has no reason to doubt.
 */
export function findQuoted(message, { limit = 3, maxWords = 40, longest = 7, shortest = 2 } = {}) {
  const d = open()
  const w = words(message).slice(0, maxWords)
  if (w.length < shortest) return []

  const seen = new Set()
  const out = []

  for (let n = Math.min(longest, w.length); n >= shortest && out.length < limit; n--) {
    for (let i = 0; i + n <= w.length && out.length < limit; i++) {
      const window = w.slice(i, i + n)
      if (window.filter(x => !FILLER.has(x)).length < 2) continue
      const phrase = `"${window.join(' ')}"`
      let rows
      try {
        rows = d
          .prepare(
            `SELECT id, kind, ref, date, title, tags, body FROM docs
             WHERE docs MATCH ? ORDER BY bm25(docs, 0, 0, 0, 0, 4.0, 2.0, 1.0) LIMIT ?`
          )
          .all(phrase, limit)
      } catch {
        continue
      }
      for (const r of rows) {
        if (seen.has(r.id) || out.length >= limit) continue
        seen.add(r.id)
        out.push({ ...rowOf(r), phrase: window.join(' ') })
      }
    }
  }
  return out
}

/**
 * The part of a document the phrase is actually in.
 *
 * These documents are one exchange — his question and the answer it got — and
 * some run to a couple of thousand characters. Injecting whole ones to show a
 * single sentence is how a prompt fills up with things nobody asked for.
 */
export function around(body, phrase, width = 420) {
  const text = String(body ?? '')
  const w = words(phrase)
  if (!w.length) return text.slice(0, width * 2)
  /**
   * The phrase is matched the way FTS5 matched it — words separated by anything
   * that is not a word — because the whole reason it hit is that "raise or fold"
   * and "raise-or-fold" are the same three tokens. Looking for the literal
   * string finds nothing; looking for the first word alone finds the wrong
   * paragraph, which is what this did at first: a window centred on an earlier,
   * innocent "raise".
   */
  const re = new RegExp(w.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'iu')
  const m = re.exec(text)
  const at = m ? m.index + Math.floor(m[0].length / 2) : 0
  const from = Math.max(0, at - width)
  const to = Math.min(text.length, at + width)
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`
}

/** Replace one document in the index. Called on every write, so recall is live. */
export function indexDoc(doc) {
  const d = open()
  d.prepare('DELETE FROM docs WHERE id = ?').run(doc.id)
  d.prepare('INSERT INTO docs (id, kind, ref, date, title, tags, body) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    doc.id,
    doc.kind,
    doc.ref ?? '',
    doc.date ?? '',
    doc.title ?? '',
    Array.isArray(doc.tags) ? doc.tags.join(' ') : String(doc.tags ?? ''),
    doc.body ?? ''
  )
}

/**
 * Every indexable document on disk.
 *
 * Conversations are indexed one EXCHANGE at a time — a question with the answer
 * it got — rather than one thread at a time. A whole thread as a single row
 * returns forty messages when one of them was relevant, which is the same
 * failure as pasting the entire journal into the prompt.
 */
function* documents() {
  for (const e of listJournal()) {
    yield {
      id: `journal:${e.id}`,
      kind: 'journal',
      ref: e.session ?? '',
      date: e.date,
      title: e.title,
      tags: [...e.tags, ...e.hands],
      body: e.body,
    }
  }

  for (const id of listSessionReviews()) {
    const body = readSessionReview(id)
    if (body) yield { id: `session:${id}`, kind: 'session', ref: id, date: id.slice(0, 10), title: `Session review ${id}`, tags: [], body }
  }

  for (const { scope } of listThreads()) {
    const msgs = readThread(scope)
    let pending = null
    let n = 0
    for (const m of msgs) {
      if (m.role === 'user') {
        if (pending) yield exchange(scope, n++, pending, null)
        pending = m
      } else if (m.role === 'assistant' && pending) {
        yield exchange(scope, n++, pending, m)
        pending = null
      }
    }
    if (pending) yield exchange(scope, n++, pending, null)
  }

  // The front page is indexed too: it is small enough to be always in context,
  // but "have we settled this before?" should still be answerable by search.
  for (const s of readEstablished().sections) {
    for (const e of s.entries) {
      yield { id: `established:${e.slug}`, kind: 'established', ref: '', date: '', title: s.title, tags: [e.slug], body: e.text }
    }
  }
}

const exchange = (scope, n, q, a) => ({
  id: `thread:${scope}:${n}`,
  kind: 'thread',
  ref: scope,
  date: String(q.at ?? '').slice(0, 10),
  title: String(q.content ?? '').slice(0, 80),
  tags: [scope],
  body: [q.content, a?.content].filter(Boolean).join('\n\n'),
})

/** Full rebuild. Cheap enough at this scale to be the answer to any doubt. */
export function reindex() {
  close()
  try {
    fs.rmSync(PATHS.db, { force: true })
  } catch {
    /* first run, or held open elsewhere — the CREATE below still lands */
  }
  const d = open()
  let n = 0
  // One transaction: a half-built index that a reader could observe is worse
  // than a missing one, and this keeps the rebuild atomic.
  d.exec('BEGIN')
  try {
    for (const doc of documents()) {
      indexDoc(doc)
      n++
    }
    d.exec('COMMIT')
  } catch (err) {
    d.exec('ROLLBACK')
    throw err
  }
  return n
}

/** Row count, for the reindex script and for telling an empty index from a broken one. */
export function stats() {
  const d = open()
  const total = d.prepare('SELECT count(*) AS n FROM docs').get().n
  const byKind = d.prepare('SELECT kind, count(*) AS n FROM docs GROUP BY kind ORDER BY n DESC').all()
  return { total, byKind }
}
