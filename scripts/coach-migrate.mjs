// Move the old .coach layout onto the new one.
//
//   journal.md            -> journal/<date>-<slug>.md, one file per entry
//   focus.json            -> focus/current.json
//   coach-history.jsonl   -> threads/hand_<id>.jsonl
//
// Non-destructive: originals are renamed to .bak rather than deleted, and the
// script refuses to overwrite anything it has already written. Run it twice and
// the second run reports that there is nothing left to do.
//
//   node scripts/coach-migrate.mjs [--dry]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  COACH,
  PATHS,
  ensureLayout,
  serializeFrontmatter,
  slugify,
} from '../server/coach/memory.mjs'
import { reindex, stats } from '../server/coach/search.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const DRY = process.argv.includes('--dry')

const say = (...a) => console.log(...a)
const write = (p, body) => {
  if (DRY) return
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
}
const backup = p => {
  if (DRY || !fs.existsSync(p)) return
  fs.renameSync(p, `${p}.bak`)
}
const readIf = p => {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

ensureLayout()

// ————————————————————————————————————————————————————————— journal.md
//
// Entries are `## <date> — <title>` followed by prose. The date sometimes
// carries a qualifier ("2026-08-08 (pre-session)"), which belongs in the title
// rather than the filename.

function migrateJournal() {
  const src = path.join(COACH, 'journal.md')
  const raw = readIf(src)
  if (raw == null) return say('journal.md: not present, skipping')

  const chunks = raw.split(/^##\s+/m).slice(1)
  if (!chunks.length) return say('journal.md: no entries found, leaving it alone')

  let written = 0
  let skipped = 0
  for (const chunk of chunks) {
    const nl = chunk.indexOf('\n')
    const heading = (nl === -1 ? chunk : chunk.slice(0, nl)).trim()
    const body = (nl === -1 ? '' : chunk.slice(nl + 1)).trim()

    const date = (/^(\d{4}-\d{2}-\d{2})/.exec(heading) ?? [])[1] ?? 'undated'
    // Everything after the em dash is the title; without one, the whole heading is.
    const title = (heading.split(/\s+[—–-]\s+/).slice(1).join(' — ') || heading).trim()

    const id = `${date}-${slugify(title, 48)}`
    const dest = path.join(PATHS.journal, `${id}.md`)
    if (fs.existsSync(dest)) {
      skipped++
      continue
    }
    write(
      dest,
      serializeFrontmatter(
        { date, title, tags: tagsFor(heading, body), hands: handsIn(body), session: null },
        body
      )
    )
    written++
  }
  say(`journal.md: ${written} entries written${skipped ? `, ${skipped} already present` : ''}`)
  if (written) backup(src)
}

/**
 * Coarse tags off the entry's own words. Not clever, and not meant to be — the
 * body is full-text searched anyway, so these only need to be good enough to
 * filter by subject.
 */
const TAG_WORDS = {
  focus: /FOCUS CHANGED|focus point|graduated/i,
  limping: /limp/i,
  bluffing: /bluff/i,
  '3betting': /3-bet|three-bet/i,
  lesson: /shipped src\/lessons|lesson:/i,
  bug: /\bbug\b|broken|misgrade/i,
  review: /reviewed hand by hand|rated /i,
}
const tagsFor = (heading, body) => {
  const hay = `${heading}\n${body}`
  return Object.entries(TAG_WORDS).filter(([, re]) => re.test(hay)).map(([t]) => t)
}

/** Hand references as the journal writes them: "#32", "BUSTER(1111052206) #41". */
const handsIn = body => {
  const out = new Set()
  for (const m of String(body).matchAll(/([A-Z][A-Z0-9]*\(\d+\))?\s*#(\d{1,4})\b/g)) {
    out.add(m[1] ? `${m[1]}#${m[2]}` : `#${m[2]}`)
  }
  return [...out].slice(0, 12)
}

// ————————————————————————————————————————————————————————— focus.json

function migrateFocus() {
  const src = path.join(COACH, 'focus.json')
  const raw = readIf(src)
  if (raw == null) return say('focus.json: not present, skipping')
  if (fs.existsSync(PATHS.focus)) return say('focus/current.json: already present, skipping')
  try {
    const parsed = JSON.parse(raw)
    write(PATHS.focus, JSON.stringify(parsed, null, 2) + '\n')
    say(`focus.json -> focus/current.json (${parsed.items?.length ?? 0} rules, set ${parsed.setAt ?? '?'})`)
    backup(src)
  } catch (err) {
    say(`focus.json: could not parse, leaving it alone — ${err.message}`)
  }
}

// ——————————————————————————————————————————————— coach-history.jsonl
//
// Every logged exchange carried the FULL running conversation in `messages`,
// with that turn's reply in `answer`. So the last line for a hand holds the
// whole thread, and earlier lines are prefixes of it — import the longest and
// ignore the rest.

function migrateHistory() {
  const src = path.join(ROOT, 'coach-history.jsonl')
  const raw = readIf(src)
  if (raw == null) return say('coach-history.jsonl: not present, skipping')

  const best = new Map()
  let lines = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    lines++
    const key = e.handId || 'global'
    const len = (e.messages?.length ?? 0) + (e.answer ? 1 : 0)
    const prev = best.get(key)
    if (!prev || len > prev.len || (len === prev.len && String(e.at) > String(prev.e.at))) {
      best.set(key, { len, e })
    }
  }

  let threads = 0
  let messages = 0
  for (const [key, { e }] of best) {
    const scope = key === 'global' ? 'global' : `hand_${String(key).replace(/[^\w.-]/g, '_')}`
    const dest = path.join(PATHS.threads, `${scope}.jsonl`)
    if (fs.existsSync(dest)) continue

    const rows = []
    for (const m of e.messages ?? []) {
      if (m?.content) rows.push({ at: e.at, role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })
    }
    if (e.answer) rows.push({ at: e.at, role: 'assistant', content: e.answer })
    if (!rows.length) continue
    // Stamped so a thread imported from the old logger is distinguishable from
    // one this coach actually held — the prompt and the tools were different.
    rows[0] = { ...rows[0], imported: 'coach-history.jsonl' }
    write(dest, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
    threads++
    messages += rows.length
  }
  say(`coach-history.jsonl: ${lines} logged exchanges -> ${threads} threads, ${messages} messages`)
  if (threads) backup(src)
}

// ————————————————————————————————————————————————————————————— run

say(DRY ? '— dry run, nothing will be written —\n' : '')
migrateJournal()
migrateFocus()
migrateHistory()

if (!DRY) {
  const n = reindex()
  const s = stats()
  say(`\nindexed ${n} documents: ${s.byKind.map(k => `${k.n} ${k.kind}`).join(', ')}`)
  say(`\nDone. Originals kept as .bak — delete them once you are happy.`)
} else {
  say('\n(dry run: index not rebuilt)')
}
