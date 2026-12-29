// The coach's notebook.
//
// Everything the coach knows that the app cannot compute: what has been settled
// about his game, what he is working on, what was said and when. Four kinds of
// thing, and the difference between them is the whole design:
//
//   established.md   the front page — always in front of the coach's eyes.
//                    Short on purpose. Entries are REPLACED, never piled up.
//   focus/           the rules currently in play, plus every previous set, so
//                    "am I improving" is a query rather than a paragraph.
//   journal/         one file per entry. Grows forever; it is searched, not reread.
//   threads/         every conversation, filed by what it was about.
//
// The governing rule, which decides what belongs here at all: THE APP DOES THE
// MATHS, THE COACH DOES THE THINKING. Nothing computed is ever written down. A
// VPIP of 38% is true in February and a lie in August, so the notebook holds
// conclusions ("he overcorrected into loose-aggressive") and the numbers behind
// them are fetched fresh every single time. If a value could go stale, it does
// not belong in a file here — it belongs in a tool call.
//
// Plain files are the truth. server/coach/search.mjs builds an index over them
// and that index is disposable: delete it, rebuild it, lose nothing. Same
// contract as the .analysis cache, and for the same reason — the user must
// always be able to open his own notebook in a text editor.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { DEFAULT_PERSONA } from './persona.mjs'

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
// COACH_DIR overrides the location, the way ANALYSIS_DIR and HISTORY_DIR do
// elsewhere. Read once at load, so a test points it at a temp dir by setting the
// variable before importing this module.
export const COACH = process.env.COACH_DIR || path.join(ROOT, '.coach')

export const PATHS = {
  established: path.join(COACH, 'established.md'),
  focus: path.join(COACH, 'focus', 'current.json'),
  focusArchive: path.join(COACH, 'focus', 'archive'),
  journal: path.join(COACH, 'journal'),
  sessions: path.join(COACH, 'sessions'),
  threads: path.join(COACH, 'threads'),
  lessons: path.join(COACH, 'lessons'),
  workOn: path.join(COACH, 'work-on.json'),
  verdicts: path.join(COACH, 'verdicts.json'),
  reviewed: path.join(COACH, 'reviewed'),
  quiz: path.join(COACH, 'quiz.json'),
  db: path.join(COACH, 'index.db'),
}

export function ensureLayout() {
  for (const dir of [COACH, path.dirname(PATHS.focus), PATHS.focusArchive, PATHS.journal, PATHS.sessions, PATHS.threads, PATHS.lessons]) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

const readIf = p => {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

const listFiles = (dir, ext) => {
  try {
    return fs.readdirSync(dir).filter(f => f.endsWith(ext)).sort()
  } catch {
    return []
  }
}

// ——————————————————————————————————————————————————————————— frontmatter
//
// A deliberately small subset of YAML: `key: value` and `key: [a, b, c]`. Enough
// for what journal entries carry, and hand-rolled because one dependency for
// eight lines of parsing is not a trade worth making. Anything it cannot parse
// is left as a string rather than throwing — a malformed entry should still be
// readable, just less queryable.

export function parseFrontmatter(text) {
  const src = String(text ?? '')
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(src)
  if (!m) return { meta: {}, body: src }
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (!kv) continue
    const [, key, raw] = kv
    const v = raw.trim()
    if (v.startsWith('[') && v.endsWith(']')) {
      // A list of objects — `measurements` — is written as JSON, because it is
      // the one field here whose entries have parts. Tried as JSON first and
      // falling back to the comma split, so `hands: [a, b]` keeps working and a
      // hand-edited file that is not quite JSON degrades to a list of strings
      // rather than to nothing.
      let parsed = null
      if (v.includes('{')) {
        try {
          parsed = JSON.parse(v)
        } catch {
          parsed = null
        }
      }
      meta[key] =
        parsed ??
        v
          .slice(1, -1)
          .split(',')
          .map(s => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean)
    } else {
      meta[key] = v.replace(/^["']|["']$/g, '')
    }
  }
  return { meta, body: src.slice(m[0].length) }
}

export function serializeFrontmatter(meta, body) {
  const lines = ['---']
  for (const [k, v] of Object.entries(meta)) {
    if (v == null || (Array.isArray(v) && !v.length)) continue
    // Values are quoted only when a bare value would be ambiguous, so the file
    // stays pleasant to read by hand.
    const list = Array.isArray(v)
      ? v.some(x => x && typeof x === 'object')
        ? JSON.stringify(v)
        : `[${v.join(', ')}]`
      : String(v)
    lines.push(`${k}: ${list}`)
  }
  lines.push('---', '')
  return `${lines.join('\n')}\n${String(body ?? '').trim()}\n`
}

/** Filesystem- and URL-safe, and stable enough to be an addressable handle. */
export function slugify(text, max = 60) {
  return (
    String(text ?? '')
      .toLowerCase()
      .replace(/[`*_~]/g, '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '') // strip accents rather than turn them into dashes
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, max)
      .replace(/-+$/, '') || 'entry'
  )
}

// ——————————————————————————————————————————————————————————————— persona
//
// Who the coach is. ONE definition, in persona.mjs, in git.
//
// It used to live in .coach/persona.md, which is not a small detail: .coach/ is
// gitignored because it holds his own play — the journal, the threads, the front
// page. The persona is not his play, it is what the app IS, and putting it there
// meant the coach's entire personality had no version history and no diff, in a
// directory whose whole purpose is to hold things that must never be in the repo.
//
// There was briefly a file AND a default, with the file winning. That is two
// copies of one thing and nothing keeping them in step, which is the same shape
// as several bugs this file already carries scars from. So there is no override:
// changing the coach's voice is a code change, reviewed and deployed like any
// other. If tuning it live is ever wanted, that is a feature with a screen
// attached, not a shadow file that silently outranks the repo.

export function readPersona() {
  return DEFAULT_PERSONA
}

// ——————————————————————————————————————————————————————— established.md
//
// One file, because the point of a front page is that it can be read in one go.
// Entries are markdown list items and every one of them opens with a bolded
// lead — that convention already existed, and it is what makes an entry
// addressable without littering the file with id markers. The slug is derived,
// not stored, so the file a human opens is exactly the file the coach edits.

/**
 * Split the file into sections and entries, recording the exact line span each
 * entry occupies.
 *
 * The span is the important part. Entries here routinely run to several
 * paragraphs, and an earlier version of the remover treated the first blank
 * line as the end of an entry — so deleting a multi-paragraph entry left its
 * later paragraphs orphaned under the *next* one, silently attributing a claim
 * about all-in pricing to a note about the UTG chart. Reading and removing now
 * share this one pass, so they cannot disagree about where an entry ends.
 *
 * An entry starts at a `- ` bullet and continues through every blank or
 * indented line after it, ending at the first unindented non-blank line.
 */
function parseEstablished() {
  const text = readIf(PATHS.established) ?? ''
  const lines = text.split(/\r?\n/)
  const sections = []
  const preamble = []
  let current = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const h = /^##\s+(.*)$/.exec(line)
    if (h) {
      current = { title: h[1].trim(), entries: [] }
      sections.push(current)
      continue
    }
    if (!current) {
      preamble.push(line)
      continue
    }
    if (!/^-\s+/.test(line)) continue

    let end = i + 1
    while (end < lines.length && (!lines[end].trim() || /^\s+\S/.test(lines[end]))) end++
    // Trailing blank lines separate entries; they belong to neither.
    let last = end
    while (last > i + 1 && !lines[last - 1].trim()) last--

    const raw = lines.slice(i, last)
    const body = raw.join('\n').replace(/^-\s+/, '')
    const lead = /^\*\*(.+?)\*\*/.exec(body)
    current.entries.push({
      slug: slugify(lead ? lead[1] : body.split(/\s+/).slice(0, 8).join(' ')),
      text: body.replace(/\s*\n\s*/g, ' ').trim(),
      start: i,
      end: last,
    })
    i = last - 1
  }
  return { preamble: preamble.join('\n').trim(), sections, lines, text }
}

/** Section heading -> entries, each with the derived slug used to remove it. */
export function readEstablished() {
  const { preamble, sections, text } = parseEstablished()
  return {
    preamble,
    sections: sections.map(s => ({ title: s.title, entries: s.entries.map(({ slug, text }) => ({ slug, text })) })),
    text,
  }
}

/** The front page as the model sees it: every entry tagged with its handle. */
export function renderEstablished() {
  const { preamble, sections } = readEstablished()
  const out = []
  if (preamble) out.push(preamble, '')
  for (const s of sections) {
    out.push(`## ${s.title}`)
    for (const e of s.entries) out.push(`- [${e.slug}] ${e.text}`)
    out.push('')
  }
  return out.join('\n').trim()
}

/**
 * Add an entry to the front page, or replace the one that already covers it.
 *
 * `replaces` is how a correction stays a correction rather than becoming a
 * contradiction sitting two bullets below the thing it corrects. Bulk rewriting
 * is not offered at all: this file drifts by accumulation, and the only reliable
 * guard is that every write is one entry wide.
 */
export function establish({ text, section, replaces = null }) {
  const body = String(text ?? '').trim()
  if (!body) throw new Error('establish: text is required')
  const heading = String(section ?? '').trim() || 'Notes'

  if (replaces) unestablish(replaces)

  const raw = readIf(PATHS.established) ?? '# Established\n'
  const lines = raw.split(/\r?\n/)
  const entry = wrap(body.replace(/\s*\n\s*/g, ' '))

  const at = lines.findIndex(l => new RegExp(`^##\\s+${escapeRe(heading)}\\s*$`, 'i').test(l))
  if (at === -1) {
    const next = raw.trimEnd() + `\n\n## ${heading}\n\n${entry}\n`
    fs.writeFileSync(PATHS.established, next)
    return { slug: slugOf(body), section: heading, created: true }
  }
  // Insert at the end of that section, i.e. just before the next heading.
  let end = lines.findIndex((l, i) => i > at && /^##\s+/.test(l))
  if (end === -1) end = lines.length
  // Walk back over the blank run that separates this section from the next, but
  // never past the blank line that follows the heading itself — a section whose
  // last entry was removed would otherwise get the new one glued to its title.
  while (end > at + 2 && !lines[end - 1].trim()) end--
  lines.splice(end, 0, entry)
  fs.writeFileSync(PATHS.established, lines.join('\n'))
  return { slug: slugOf(body), section: heading, created: false }
}

/**
 * Remove an entry by the slug `renderEstablished` printed beside it.
 *
 * Removes the entry's WHOLE span — every paragraph of it — because a partial
 * removal is worse than none: it leaves orphaned prose attached to whichever
 * entry happens to follow, which then reads as a claim that entry never made.
 *
 * @returns whether anything was actually removed. Callers rely on the honest
 *          `false`: a correction that silently failed to replace what it
 *          corrects is the failure this whole file exists to prevent.
 */
export function unestablish(slug) {
  const want = String(slug ?? '').trim()
  if (!want) return false

  const { sections, lines } = parseEstablished()
  const target = sections.flatMap(s => s.entries).find(e => e.slug === want)
  if (!target) return false

  const kept = [...lines.slice(0, target.start), ...lines.slice(target.end)]
  fs.writeFileSync(PATHS.established, kept.join('\n').replace(/\n{3,}/g, '\n\n'))
  return true
}

/**
 * Wrap an entry to the width the rest of the file already uses, continuation
 * lines indented two spaces. Cosmetic, but this file's whole value is being
 * short enough to reread — and a wall of unwrapped text is not reread. The
 * indent is also load-bearing: `parseEstablished` uses it to tell a
 * continuation line from the start of the next entry.
 */
function wrap(text, width = 78) {
  const out = []
  let line = '-'
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line !== '-' && line.length + 1 + word.length > width) {
      out.push(line)
      line = ' '
    }
    line += ` ${word}`
  }
  if (line.trim()) out.push(line)
  return out.join('\n')
}

const slugOf = text => {
  const lead = /^\*\*(.+?)\*\*/.exec(text)
  return slugify(lead ? lead[1] : text.split(/\s+/).slice(0, 8).join(' '))
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ————————————————————————————————————————————————————————————————— focus
//
// The rules currently in play. Archived rather than overwritten, because the
// question he actually wants answered — "am I getting better?" — is a question
// about the sequence, not the current value.
//
// Baselines are deliberately NOT accepted from the caller. The coach chooses
// which metric to work on; the app fills in what that metric currently is. A
// hallucinated baseline would look authoritative forever, and would be scored
// against for weeks before anyone noticed.

export function readFocus() {
  try {
    return JSON.parse(readIf(PATHS.focus) ?? 'null')
  } catch {
    return null
  }
}

export function readFocusHistory() {
  const out = []
  for (const f of listFiles(PATHS.focusArchive, '.json')) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(PATHS.focusArchive, f), 'utf8')))
    } catch {
      /* a corrupt archive entry must not hide the rest of the history */
    }
  }
  const current = readFocus()
  if (current) out.push(current)
  return out.sort((a, b) => String(a.setAt ?? '').localeCompare(String(b.setAt ?? '')))
}

/**
 * Replace the live focus set, keeping the old one.
 *
 * @param next  { setAt, note, baseline, items[] } — baseline computed by the caller
 *              from the hands as they stand right now, never supplied by a model.
 */
export function setFocus(next) {
  ensureLayout()
  const prev = readFocus()
  if (prev) {
    const stamp = String(prev.setAt ?? 'undated').replace(/[^\w.-]/g, '_')
    fs.writeFileSync(path.join(PATHS.focusArchive, `${stamp}.json`), JSON.stringify(prev, null, 2) + '\n')
  }
  fs.writeFileSync(PATHS.focus, JSON.stringify(next, null, 2) + '\n')
  return next
}

// ——————————————————————————————————————————————————————————————— journal
//
// One file per entry. The old single journal.md had to be reread in full to be
// used at all, which put a ceiling on how much the coach could remember; a
// directory has no such ceiling because entries are retrieved, not recited.

/** `id` is the filename without .md, which is also what `recall` returns. */
export function listJournal() {
  return listFiles(PATHS.journal, '.md').map(f => {
    const id = f.replace(/\.md$/, '')
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(PATHS.journal, f), 'utf8'))
    return {
      id,
      date: meta.date ?? id.slice(0, 10),
      title: meta.title ?? id,
      tags: Array.isArray(meta.tags) ? meta.tags : [],
      hands: Array.isArray(meta.hands) ? meta.hands : [],
      session: meta.session ?? null,
      measurements: Array.isArray(meta.measurements) ? meta.measurements : [],
      body: body.trim(),
    }
  })
}

export function readJournalEntry(id) {
  return listJournal().find(e => e.id === id) ?? null
}

/**
 * Write a diary entry.
 *
 * Append-only by design. The diary is the record of what was actually said and
 * decided; a coach able to revise it could quietly rewrite its own history, and
 * the one thing this file has to be is trustworthy after the fact.
 */
export function writeNote({ title, body, tags = [], hands = [], session = null, date = null, measurements = [] }) {
  ensureLayout()
  const text = String(body ?? '').trim()
  if (!text) throw new Error('writeNote: body is required')
  const day = String(date ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
  const head = String(title ?? '').trim() || text.split(/\r?\n/)[0].slice(0, 60)

  let id = `${day}-${slugify(head, 48)}`
  // Two notes on the same subject on the same day are a real thing; suffix
  // rather than clobber.
  let n = 2
  while (fs.existsSync(path.join(PATHS.journal, `${id}.md`))) id = `${day}-${slugify(head, 44)}-${n++}`

  const file = path.join(PATHS.journal, `${id}.md`)
  fs.writeFileSync(
    file,
    // `measurements` carries the figures this entry rests on, each with the
    // window and the date it was taken over. They live here rather than in the
    // prose so that reading one always costs a recompute of today's value — see
    // src/lib/measurements.ts.
    serializeFrontmatter({ date: day, title: head, tags, hands, session, measurements }, text)
  )
  return { id, date: day, title: head, tags, hands, session, measurements, body: text }
}

// —————————————————————————————————————————————————————— session reviews

export function listSessionReviews() {
  return listFiles(PATHS.sessions, '.md').map(f => f.replace(/\.md$/, ''))
}

export function readSessionReview(id) {
  return readIf(path.join(PATHS.sessions, `${sessionFile(id)}.md`))
}

export function writeSessionReview(id, text) {
  ensureLayout()
  fs.writeFileSync(path.join(PATHS.sessions, `${sessionFile(id)}.md`), String(text).trim() + '\n')
  return id
}

/** Session ids carry a `|` (`2026-08-07|tournament`), which is not a filename. */
const sessionFile = id => String(id).replace(/[^\w.-]/g, '_')

// ——————————————————————————————————————————————————————————————— lessons
//
// What the coach has taught him, as pages he can go back to.
//
// The six lessons in src/lessons are React components: each one computes its own
// figures from the engine, so what a lesson says and what the app says can never
// drift. That is right for the ones worth coding, and it means the coach cannot
// write one — it can explain something perfectly in a conversation that scrolls
// away, and there was nowhere for it to put the explanation.
//
// So a lesson may also be a markdown file here. Same directory as everything
// else the coach remembers, which means it rides the same sync to Postgres and
// is backed up with the journal. Unlike a diary entry, a lesson is REVISABLE:
// the diary is the record of what was said and must not be rewritten, while a
// lesson is a page that should get better. Writing one with an existing id
// replaces it and keeps the original date.
//
// Revisable — but never removed. The page is a course in the game's concepts
// and it only grows: a concept he has since mastered is still a concept, and
// its page stays for the day he wants it again. The coach has no tool that
// deletes one; that is a design decision, not an oversight.
//
// Figures go in `measurements`, never in the prose, for the reason the whole of
// src/lib/measurements.ts exists — and the body places them with {{m1}}, {{m2}}
// so a lesson written in August still reads true in October.

const lessonFile = id => path.join(PATHS.lessons, `${slugify(id, 60)}.md`)

export function listLessons() {
  return listFiles(PATHS.lessons, '.md').map(f => {
    const id = f.replace(/\.md$/, '')
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(PATHS.lessons, f), 'utf8'))
    return {
      id,
      title: meta.title ?? id,
      blurb: meta.blurb ?? '',
      added: meta.added ?? meta.date ?? '',
      updated: meta.updated ?? meta.added ?? '',
      /**
       * When it was first written, to the second. `added` is a day, and the
       * Lessons page puts the newest on top — two written in one evening tied
       * on the day and came out in file-name order. Empty on lessons written
       * before this, which then sort by their day.
       */
      at: meta.at ?? '',
      measurements: Array.isArray(meta.measurements) ? meta.measurements : [],
      /** The hands from his own play the lesson draws on — its worked examples. */
      hands: Array.isArray(meta.hands) ? meta.hands : [],
      body: body.trim(),
    }
  })
}

export function readLesson(id) {
  return listLessons().find(l => l.id === slugify(String(id ?? ''), 60)) ?? null
}

/**
 * Write a lesson, or rewrite the one that already has this id.
 *
 * `added` survives a rewrite so the page can keep saying when it was first
 * written; `updated` moves. A lesson whose date silently jumped forward every
 * time a typo was fixed would make an old page look new.
 */
export function writeLesson({ id, title, blurb = '', body, measurements = [], hands = [], date = null }) {
  ensureLayout()
  const text = String(body ?? '').trim()
  if (!text) throw new Error('writeLesson: body is required')
  const head = String(title ?? '').trim()
  if (!head) throw new Error('writeLesson: title is required')
  const slug = slugify(String(id ?? head), 60)
  const day = String(date ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
  const prev = readLesson(slug)
  fs.writeFileSync(
    lessonFile(slug),
    serializeFrontmatter(
      {
        title: head,
        blurb: String(blurb ?? '').trim(),
        added: prev?.added || day,
        updated: day,
        // A rewrite keeps the original moment, as `added` keeps its day. A
        // lesson written before `at` existed gets none rather than today's,
        // which would carry it to the top of the list for fixing a typo.
        at: prev ? prev.at || null : new Date().toISOString(),
        measurements,
        hands,
      },
      text
    )
  )
  return { ...readLesson(slug), replaced: !!prev }
}

/**
 * Take a lesson down. NOT reachable from the coach — lessons are permanent, and
 * the tool that removed one was removed itself the day that was decided. This
 * exists for maintenance by a human with the repo open, and for the tests.
 */
export function removeLesson(id) {
  const slug = slugify(String(id ?? ''), 60)
  try {
    fs.unlinkSync(lessonFile(slug))
    return true
  } catch {
    return false
  }
}

// ————————————————————————————————————————————————————————————— work-on
//
// The things the coach wants him working on that no metric can score.
//
// Focus points are the scored kind: a rule, a metric, a baseline, and every
// night graded against it. That machinery is right and stays as it is — but it
// can only hold what a number can follow, and "stop calling river bets with
// ace-high out of position" is not that. Advice like it had nowhere to live, so
// it stayed in a conversation and was gone by the next session.
//
// These sit under the focus points on the career page, marked as the coach's
// words rather than a measurement. Deliberately a small, flat list: it is a
// short standing list of what to work on, and one that grows without bound has
// stopped being that.

export function readWorkOn() {
  try {
    const raw = JSON.parse(readIf(PATHS.workOn) ?? 'null')
    return Array.isArray(raw?.items) ? raw.items : []
  } catch {
    return []
  }
}

const writeWorkOn = items => {
  ensureLayout()
  fs.writeFileSync(PATHS.workOn, JSON.stringify({ items }, null, 2) + '\n')
  return items
}

/** Add one, or replace the one with the same handle. */
export function addWorkOn({ text, why = '', date = null }) {
  const body = String(text ?? '').trim()
  if (!body) throw new Error('addWorkOn: text is required')
  const id = slugify(body, 48)
  const at = String(date ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
  const items = readWorkOn().filter(i => i.id !== id)
  items.push({ id, text: body, why: String(why ?? '').trim(), at })
  return writeWorkOn(items)
}

export function removeWorkOn(id) {
  const want = slugify(String(id ?? ''), 48)
  const items = readWorkOn()
  const kept = items.filter(i => i.id !== want)
  if (kept.length === items.length) return false
  writeWorkOn(kept)
  return true
}

// ———————————————————————————————————————————————————————————— verdicts
//
// Decisions the coach re-graded with his agreement. See src/lib/verdictOverride.ts
// for what they do; here they are only a list, one per decision, that the app
// applies whenever it reads a report. Kept here rather than in the analysis
// because the analysis is thrown away and recomputed whenever the engine moves.

export function readVerdicts() {
  try {
    const raw = JSON.parse(readIf(PATHS.verdicts) ?? 'null')
    return Array.isArray(raw?.items) ? raw.items : []
  } catch {
    return []
  }
}

const writeVerdicts = items => {
  ensureLayout()
  fs.writeFileSync(PATHS.verdicts, JSON.stringify({ items }, null, 2) + '\n')
  return items
}

/** Set one decision's verdict, replacing any earlier change to the same decision. */
export function setVerdict({ hand, step, action, verdict, was, why, date = null }) {
  if (!hand || !Number.isInteger(step)) throw new Error('setVerdict: hand and step are required')
  const at = String(date ?? new Date().toISOString().slice(0, 10)).slice(0, 10)
  const items = readVerdicts().filter(i => !(i.hand === hand && i.step === step))
  items.push({ hand, step, action, verdict, was, why: String(why ?? '').trim(), at })
  return writeVerdicts(items)
}

/** Hand a decision back to the app's grading. */
export function clearVerdict({ hand, step }) {
  const items = readVerdicts()
  const kept = items.filter(i => !(i.hand === hand && i.step === step))
  if (kept.length === items.length) return false
  writeVerdicts(kept)
  return true
}

const VERDICT_NAMES = ['good', 'debatable', 'mistake']
const CHANGEABLE = ['heuristic', 'ev-estimate', 'unsolved'] // OVERRIDABLE_SOURCES in src/lib/verdictOverride.ts

/**
 * The "correct this grade" button in the replayer — his own change, no coach
 * involved. One function for both routes (the local one and the hosted
 * /api/coach/notes POST), so they cannot check different things.
 *
 * Same list the coach's change_verdict writes, so a correction made either way
 * shows everywhere and either can undo it. Same rule too: a solved or nash
 * verdict is maths and is refused. `verdict: null` hands the decision back to
 * the app. Returns `{ error }` for a request that cannot be applied.
 */
export function editVerdict(body) {
  // `label` is the decision's action label ("rioplays checks"); `action` in the
  // request is the route's own verb.
  const { hand, step, label: action, verdict, was, source } = body ?? {}
  if (typeof hand !== 'string' || !hand || !Number.isInteger(step)) return { error: 'hand and step are required.' }
  if (verdict == null) return { cleared: clearVerdict({ hand, step }), items: readVerdicts() }
  if (!VERDICT_NAMES.includes(verdict) || !VERDICT_NAMES.includes(was)) return { error: 'verdict must be good, debatable or mistake.' }
  if (!CHANGEABLE.includes(source)) return { error: 'This decision is graded by a solve — that is maths, and cannot be changed.' }
  if (typeof action !== 'string' || !action) return { error: 'label is required.' }
  if (verdict === was) return { cleared: clearVerdict({ hand, step }), items: readVerdicts() }
  setVerdict({ hand, step, action, verdict, was, why: 'Corrected by you.' })
  return { items: readVerdicts() }
}

// ——————————————————————————————————————————————————————————— reviewed
//
// Close calls he has gone through on the report's review page. Only a mark —
// which decision, and the day — so it survives a regrade the way a verdict
// correction does: keyed by hand id and step, never by a position in a list.
// On his account rather than in the browser, so the phone and the laptop agree.
//
// One file per mark (`reviewed/<hand>@<step>.json`), not one list. The hosted
// save writes only the files a request changed, so two marks made at the same
// moment on two server instances are two different files and both survive; a
// single list would be read by both and written back by both, and the second
// write would drop the first mark. Only the same decision marked and unmarked
// at the same instant can still race, and then the later click wins.

/** A hand id as the app makes them — `wx:<the room's hand number>`. */
const HAND_ID = /^(?:wx|gg|cp):[A-Za-z0-9._-]{1,120}$/
const reviewedFile = (hand, step) => path.join(PATHS.reviewed, `${hand.replace(/[^A-Za-z0-9._-]/g, '_')}@${step}.json`)

export function readReviewed() {
  let names
  try {
    names = fs.readdirSync(PATHS.reviewed)
  } catch {
    return []
  }
  const items = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    try {
      const it = JSON.parse(fs.readFileSync(path.join(PATHS.reviewed, name), 'utf8'))
      if (typeof it?.hand === 'string' && Number.isInteger(it?.step)) items.push({ hand: it.hand, step: it.step, at: String(it.at ?? '') })
    } catch {
      /* a damaged mark is one lost tick, not a page that cannot load */
    }
  }
  return items
}

/**
 * "Mark reviewed" on a close call, and its undo. Same shape as editVerdict: one
 * function for the local route and the hosted /api/coach/notes POST.
 * `reviewed: false` removes the mark. The date is the server's, whatever the
 * request says. Returns `{ error }` for a bad request.
 */
export function editReviewed(body) {
  const { hand, step, reviewed } = body ?? {}
  if (typeof hand !== 'string' || !HAND_ID.test(hand)) return { error: 'hand must be a hand id (wx:…, gg:… or cp:…).' }
  if (!Number.isInteger(step) || step < 0) return { error: 'step must be a whole number.' }
  if (typeof reviewed !== 'boolean') return { error: 'reviewed must be true or false.' }
  const file = reviewedFile(hand, step)
  if (!reviewed) {
    try {
      fs.unlinkSync(file)
    } catch {
      /* never marked — nothing to take off */
    }
  } else {
    fs.mkdirSync(PATHS.reviewed, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ hand, step, at: new Date().toISOString().slice(0, 10) }) + '\n')
  }
  return { items: readReviewed() }
}

// ——————————————————————————————————————————————————————————————— quiz
//
// What he can actually do, as opposed to what he has been told.
//
// The coach teaches and never checked whether anything stuck. The Quiz tab asks
// him, one question at a time, and this is where the answers land: per topic, a
// short map of the ideas it is made of, each with a level from 0 (never heard of
// it) to 5 (can teach it, edge cases included), the checks that set that level,
// and when it is next due for review.
//
// The levelling rules are enforced HERE rather than asked of the model, for the
// same reason screen() gates the notebook: a rule the model is asked to follow
// is a suggestion. Asked to be strict, a tutor still promotes on one lucky
// answer and calls a nudge-assisted answer a pass. So:
//
//   right       +1, but only when the check before it on that idea was also
//               `right` and did not itself move the level — two independent
//               checks per step, never one
//   after-hint  no change: he got there, but not on his own
//   wrong       -1, never below 0
//   taught-it   the only way to 5: he explained an edge case back. Below 4 it
//               counts as an ordinary `right`
//
// Questions alone stop at 4. The next review is due 1, 1, 2, 4, 8 or 16 days
// after a check, by the level it leaves (spaced repetition, nothing cleverer).
//
// Levels and dates are structure, not prose, so they are allowed here; the
// notes and misconceptions are prose and go through the figures gate in
// tools.mjs before they reach this file.
//
// A topic's id is `lesson-<lesson id>` for a lesson — those always exist and
// cannot be removed from the tab — or the slug of a title he typed.

export const QUIZ_RESULTS = ['right', 'after-hint', 'wrong', 'taught-it']
/** Days until the next review, indexed by the level a check leaves. */
export const QUIZ_DUE_DAYS = [1, 1, 2, 4, 8, 16]
/** Questions can raise an idea this far; 5 needs `taught-it`. */
const QUIZ_QUESTION_CAP = 4
/** A first map is this many ideas; additions later may take it to QUIZ_MAX_IDEAS. */
const QUIZ_FIRST_PLAN = [4, 8]
const QUIZ_MAX_IDEAS = 10
/** Checks kept per idea: enough to see a pattern, not a transcript. */
const QUIZ_CHECKS_KEPT = 20

const today = () => new Date().toISOString().slice(0, 10)
const addDays = (day, n) => {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function readQuiz() {
  try {
    const raw = JSON.parse(readIf(PATHS.quiz) ?? 'null')
    return { topics: raw?.topics && typeof raw.topics === 'object' ? raw.topics : {} }
  } catch {
    return { topics: {} }
  }
}

const writeQuiz = quiz => {
  ensureLayout()
  fs.writeFileSync(PATHS.quiz, JSON.stringify(quiz, null, 2) + '\n')
  return quiz
}

/** A lesson topic's id, from the lesson's. */
export const quizTopicForLesson = lessonId => `lesson-${slugify(lessonId, 60)}`

/**
 * The id a typed title gets. Kept out of the two reserved shapes: `lesson-…`
 * belongs to lessons, and `review` is the scope `quiz_review`.
 */
export function quizTopicId(title) {
  const slug = slugify(title, 48)
  return slug.startsWith('lesson-') || slug === 'review' ? `topic-${slug}`.slice(0, 54) : slug
}

/** A topic he typed. Adding one that exists returns it unchanged. */
export function addQuizTopic({ title, date = null }) {
  const head = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)
  if (!head) throw new Error('addQuizTopic: title is required')
  const id = quizTopicId(head)
  const quiz = readQuiz()
  if (!quiz.topics[id]) {
    quiz.topics[id] = { title: head, lesson: null, ideas: [], misconceptions: [], started: String(date ?? today()).slice(0, 10), last: null }
    writeQuiz(quiz)
  }
  return { id, topic: quiz.topics[id] }
}

/**
 * Take a typed topic off the tab. A lesson topic is never removable: the lesson
 * is on the course for good, and so is the quiz on it. Returns the honest false.
 */
export function removeQuizTopic(id) {
  const want = String(id ?? '')
  const quiz = readQuiz()
  const topic = quiz.topics[want]
  if (!topic || topic.lesson || want.startsWith('lesson-')) return false
  delete quiz.topics[want]
  writeQuiz(quiz)
  return true
}

/**
 * Break a topic into the ideas it is made of — once.
 *
 * The map is how progress is measured, so it must not move under him: an idea
 * dropped quietly takes its level with it, and a renamed one restarts at 0.
 * Later calls may only ADD ideas; anything already on the map stays, whatever
 * the call omitted. A lesson topic is created here on first use; a typed topic
 * must have been added first.
 *
 * @returns {{ id, topic, added: string[], kept: string[] }}
 */
export function planQuiz({ topic: id, title = null, lesson = null, ideas, date = null }) {
  const want = String(id ?? '')
  const names = (Array.isArray(ideas) ? ideas : [])
    .map(i => String((i && typeof i === 'object' ? i.name : i) ?? '').replace(/\s+/g, ' ').trim().slice(0, 140))
    .filter(Boolean)
  const quiz = readQuiz()
  let topic = quiz.topics[want]
  if (!topic) {
    if (!lesson) throw new Error(`planQuiz: no topic "${want}"`)
    topic = { title: String(title ?? lesson), lesson, ideas: [], misconceptions: [], started: String(date ?? today()).slice(0, 10), last: null }
  }
  const have = new Set(topic.ideas.map(i => i.id))
  const fresh = []
  for (const name of names) {
    const ideaId = slugify(name, 40)
    if (have.has(ideaId)) continue
    have.add(ideaId)
    fresh.push({ id: ideaId, name, level: 0, due: null, checks: [] })
  }
  if (!topic.ideas.length) {
    const [lo, hi] = QUIZ_FIRST_PLAN
    if (fresh.length < lo || fresh.length > hi) {
      throw new Error(`planQuiz: a first map has ${lo} to ${hi} ideas, not ${fresh.length}`)
    }
  } else if (topic.ideas.length + fresh.length > QUIZ_MAX_IDEAS) {
    throw new Error(`planQuiz: a topic holds at most ${QUIZ_MAX_IDEAS} ideas; this one has ${topic.ideas.length}`)
  }
  topic.ideas.push(...fresh)
  quiz.topics[want] = topic
  writeQuiz(quiz)
  return { id: want, topic, added: fresh.map(i => i.id), kept: topic.ideas.filter(i => !fresh.includes(i)).map(i => i.id) }
}

/**
 * One answer, marked. The level moves by the rules at the top of this section
 * and nothing else — the caller says what happened, never what the level is.
 *
 * @returns {{ topic, idea, moved: -1|0|1, from: number }}
 */
export function recordQuizCheck({ topic: id, idea: ideaId, result, note = '', misconception = null, clearMisconception = null, date = null }) {
  if (!QUIZ_RESULTS.includes(result)) throw new Error(`recordQuizCheck: result must be one of ${QUIZ_RESULTS.join(', ')}`)
  const quiz = readQuiz()
  const topic = quiz.topics[String(id ?? '')]
  if (!topic) throw new Error(`recordQuizCheck: no topic "${id}"`)
  const idea = topic.ideas.find(i => i.id === ideaId) ?? topic.ideas.find(i => i.id === slugify(String(ideaId ?? ''), 40))
  if (!idea) throw new Error(`recordQuizCheck: topic "${id}" has no idea "${ideaId}"`)
  const day = String(date ?? today()).slice(0, 10)
  const from = idea.level
  const prev = idea.checks.at(-1)
  const confirms = prev && (prev.result === 'right' || prev.result === 'taught-it') && !prev.moved

  let moved = 0
  if (result === 'wrong') moved = from > 0 ? -1 : 0
  else if (result === 'taught-it' && from >= QUIZ_QUESTION_CAP) moved = from < 5 ? 1 : 0
  else if ((result === 'right' || result === 'taught-it') && confirms && from < QUIZ_QUESTION_CAP) moved = 1

  idea.level = from + moved
  idea.due = addDays(day, QUIZ_DUE_DAYS[idea.level])
  idea.checks.push({ date: day, result, moved, note: String(note ?? '').trim().slice(0, 300) })
  idea.checks = idea.checks.slice(-QUIZ_CHECKS_KEPT)

  const text = String(misconception ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (text && !topic.misconceptions.some(m => slugify(m) === slugify(text))) topic.misconceptions.push(text)
  const clear = String(clearMisconception ?? '').trim()
  if (clear) topic.misconceptions = topic.misconceptions.filter(m => slugify(m) !== slugify(clear))

  topic.last = day
  writeQuiz(quiz)
  return { topic, idea, moved, from }
}

/** Every idea due on or before `day`, across topics, most overdue first. Never-tested ideas are not due: they are next. */
export function quizDue(day = today()) {
  const out = []
  for (const [id, topic] of Object.entries(readQuiz().topics)) {
    for (const idea of topic.ideas ?? []) {
      if (idea.due && idea.due <= day) out.push({ topic: id, title: topic.title, idea: idea.id, name: idea.name, level: idea.level, due: idea.due })
    }
  }
  return out.sort((a, b) => a.due.localeCompare(b.due))
}

/**
 * His answer to a multiple-choice question, marked by the app.
 *
 * The question was stored on the coach's reply (`quiz`, from quiz_question in
 * tools.mjs) with the index of the right answer. The page sends which answer
 * he picked; right or wrong is decided HERE from that stored index — the model
 * is not asked, so it cannot be generous — and scored through recordQuizCheck
 * like any other answer. There is no `after-hint` in multiple choice: he
 * picked one of four, on his own, or he did not.
 *
 * His pick goes on the thread as his message, in words, so the coach reads
 * what he chose and how it was marked before it writes the next question.
 * Answering twice returns the first marking unchanged: a double click is not a
 * second check on the map.
 *
 * @returns {{ correct: boolean, choice: number, correctIndex: number, explanation: string, working: string|null,
 *             moved: number, level: number, repeat?: true } | { error: string }}
 */
export function answerQuizQuestion({ scope, id, choice, date = null }) {
  const want = String(scope ?? '')
  if (!want.startsWith('quiz_')) return { error: 'scope must be a quiz thread.' }
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) return { error: 'choice must be 0, 1, 2 or 3.' }
  const thread = readThread(want)
  const q = thread.find(m => m.role === 'assistant' && m.quiz?.id === id)?.quiz
  if (!q) return { error: 'There is no such question in this quiz.' }
  const base = { correctIndex: q.correct, explanation: q.explanation, working: q.working ?? null }
  const done = thread.find(m => m.role === 'user' && m.quizAnswer?.id === id)?.quizAnswer
  if (done) return { ...base, correct: done.correct, choice: done.choice, moved: done.moved ?? 0, level: done.level ?? null, repeat: true }

  const correct = choice === q.correct
  let out = null
  try {
    out = recordQuizCheck({
      topic: q.topic,
      idea: q.idea,
      result: correct ? 'right' : 'wrong',
      note: correct ? 'multiple choice: picked the right answer' : 'multiple choice: picked a wrong answer',
      date,
    })
  } catch (err) {
    const why = String(err?.message ?? err)
    // Only one failure is a fact about his quiz: the topic was removed under an
    // open question. Still his answer; still marked, and said to be unrecorded.
    // Anything else is a failure, and is reported as one — nothing goes on the
    // thread, so he can answer again.
    if (!/^recordQuizCheck: no topic /.test(why)) return { error: `Your answer could not be recorded: ${why.replace(/^recordQuizCheck:\s*/, '')}.` }
    out = null
  }
  const answer = {
    id,
    choice,
    correct,
    moved: out?.moved ?? 0,
    level: out?.idea.level ?? null,
  }
  appendThread(want, {
    role: 'user',
    content:
      `I picked ${choice + 1}: "${q.answers[choice]}". The app marked it ${correct ? 'right' : `wrong — the answer was ${q.correct + 1}: "${q.answers[q.correct]}"`}` +
      (out ? ` and recorded it on the map (${out.moved > 0 ? 'level up' : out.moved < 0 ? 'level down' : 'level unchanged'}).` : ', but the topic is gone, so nothing was recorded.'),
    quizAnswer: answer,
  })
  return { ...base, correct, choice, moved: answer.moved, level: answer.level }
}

/** The map as text, for the coach: one bar per idea. */
export function renderQuizMap(topic) {
  if (!topic?.ideas?.length) return '(no map yet — the ideas are set at the first quiz)'
  return topic.ideas
    .map(i => {
      const last = i.checks?.at(-1)
      return (
        `- [${i.id}] ${'█'.repeat(i.level)}${'░'.repeat(5 - i.level)} level ${i.level} — ${i.name}` +
        (i.due ? ` (review due ${i.due})` : ' (not tested yet)') +
        (last ? `\n  last check ${last.date}: ${last.result}${last.note ? ` — ${last.note}` : ''}` : '')
      )
    })
    .join('\n')
}

// ——————————————————————————————————————————————————————————————— threads
//
// Every conversation, filed by what it was about:
//
//   global              the terminal
//   session_<id>        a night
//   hand_<id>           one hand, on the replayer page
//
// Scoped rather than pooled because "what did I ask about this hand" is the
// question the current per-hand panel cannot answer, and it is the whole reason
// the panel is worth rebuilding.

export const SCOPES = {
  global: 'global',
  session: id => `session_${sessionFile(id)}`,
  /** One tournament, named by its history file. See coachScopeFor in src/lib/scope.ts. */
  tournament: file => `tournament_${sessionFile(file)}`,
  hand: id => `hand_${sessionFile(id)}`,
  /**
   * One preflop spot. Unlike the others this scope IS its parameters rather than
   * an identity — see rangeScope in src/lib/rangeSpot.ts, which builds it and
   * reads it back so the coach re-solves rather than being handed numbers.
   */
  range: spot => `range_${sessionFile(spot)}`,
  /** A fresh general conversation. Many of these; the sidebar lists them. */
  chat: (at = new Date().toISOString()) => `chat_${String(at).replace(/[^\dTZ]/g, '').slice(0, 15)}`,
}

const threadFile = scope => path.join(PATHS.threads, `${String(scope).replace(/[^\w.-]/g, '_')}.jsonl`)

/**
 * The conversation, without its bookkeeping.
 *
 * A thread file also carries `kind: 'meta'` records — the title, so far — which
 * are filtered out here. Keeping them in the same file rather than in a sidecar
 * index means a renamed thread cannot come apart from its messages, and the
 * "plain files are the truth" rule survives: everything about a conversation is
 * in the one file named after it.
 *
 * @returns {{role:string, content:string, at:string, actions?:object[]}[]}
 */
export function readThread(scope) {
  return readThreadRaw(scope).filter(r => r.role === 'user' || r.role === 'assistant')
}

function readThreadRaw(scope) {
  const raw = readIf(threadFile(scope))
  if (!raw) return []
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      /* a truncated final line must not destroy the conversation above it */
    }
  }
  return out
}

/** Name a conversation, so it can be found again in a list of forty. */
export function setThreadTitle(scope, title) {
  ensureLayout()
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 90)
  if (!clean) return null
  // Appended, not rewritten: the newest meta record wins, so renaming never
  // rewrites a file that also holds the conversation.
  fs.appendFileSync(threadFile(scope), JSON.stringify({ kind: 'meta', title: clean, at: new Date().toISOString() }) + '\n')
  return clean
}

export function deleteThread(scope) {
  try {
    fs.rmSync(threadFile(scope))
    return true
  } catch {
    return false
  }
}

export function appendThread(scope, messages) {
  ensureLayout()
  const rows = (Array.isArray(messages) ? messages : [messages]).map(m => ({
    at: new Date().toISOString(),
    ...m,
  }))
  fs.appendFileSync(threadFile(scope), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  return rows
}

/**
 * Every conversation, newest first, named well enough to come back to.
 *
 * A title is used when one was set; otherwise the opening question, which is
 * what makes a thread recognisable in a list of forty. Empty threads are left
 * out — a chat started and never used is not something to scroll past.
 */
export function listThreads() {
  const out = []
  for (const f of listFiles(PATHS.threads, '.jsonl')) {
    const scope = f.replace(/\.jsonl$/, '')
    const rows = readThreadRaw(scope)
    const msgs = rows.filter(r => r.role === 'user' || r.role === 'assistant')
    if (!msgs.length) continue
    const meta = rows.filter(r => r.kind === 'meta').at(-1)
    const opener = msgs.find(m => m.role === 'user')?.content ?? ''
    out.push({
      scope,
      kind: scope.startsWith('hand_')
        ? 'hand'
        : scope.startsWith('session_')
          ? 'session'
          : scope.startsWith('tournament_')
            ? 'tournament'
            : 'chat',
      /** The hand or session it is about, for the ones that are about something. */
      ref: scope.startsWith('hand_')
        ? scope.slice(5)
        : scope.startsWith('session_')
          ? scope.slice(8)
          : scope.startsWith('tournament_')
            ? scope.slice(11)
            : null,
      title: meta?.title || opener.replace(/\s+/g, ' ').trim().slice(0, 90),
      messages: msgs.length,
      lastAt: msgs.at(-1)?.at ?? null,
    })
  }
  return out.sort((a, b) => String(b.lastAt ?? '').localeCompare(String(a.lastAt ?? '')))
}
