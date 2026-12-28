// Everything the hosted site keeps, in Postgres: the coach's memory and the
// app's payloads.
//
// A database and not file storage, because the coach's memory is read, changed
// and written back within one request. File storage could take ten seconds to
// show a function its own write, and two turns inside that window meant the
// second overwrote the first. A row written is a row readable.
//
// The shape stays a file tree, so server/coach/ never learns any of this. It
// reads and writes files under COACH_DIR exactly as it does on a laptop; only
// what fills that directory changes.
import { neon } from '@neondatabase/serverless'
import zlib from 'node:zlib'

import type { SolveSummary } from '../../src/lib/solveRecord'

export type CoachFiles = Record<string, string>

/**
 * One row per file, keyed by owner.
 *
 * `user_id` is here on the first day with exactly one user, because it is one
 * column now and a migration later. Everything else about a second user is still
 * unbuilt — this is only the part that is expensive to retrofit.
 */
const SCHEMA = `
  create table if not exists coach_files (
    user_id    text        not null default 'me',
    path       text        not null,
    content    text        not null,
    updated_at timestamptz not null default now(),
    primary key (user_id, path)
  )
`

/**
 * The app's own payloads: the parsed history, the analysis, the raw files.
 *
 * `/api/analysis/status` is polled by every open tab every twenty seconds, and
 * answering it by downloading the whole analysis to count its keys once used up
 * a free plan's data transfer.
 *
 * So `meta` exists, and it is the point of this table as much as `content` is: a
 * few facts, kept beside the payload and written with it, so a question about
 * the payload never costs the payload. `content` is base64 of gzipped JSON.
 */
const PAYLOAD_SCHEMA = `
  create table if not exists payloads (
    user_id    text        not null default 'me',
    name       text        not null,
    content    text        not null,
    meta       jsonb       not null default '{}'::jsonb,
    updated_at timestamptz not null default now(),
    primary key (user_id, name)
  )
`

/**
 * Whose rows a read or write touches: 'me' for his account, 'u<id>' for anyone
 * else — users.data_id, carried in the session cookie (online/lib/session.ts)
 * and resolved per request by online/lib/account.ts.
 *
 * There is deliberately no default. This file used to read one process-wide
 * `USER` constant, and a store with a default is a store where a forgotten
 * argument shows his hands to a friend. Every function below takes the account
 * first, typed so a plain string does not compile, and checks it again at run
 * time (`own`) for callers the type system cannot see — the JS tests, a cast.
 */
export type DataId = string & { readonly __dataId: unique symbol }

const DATA_ID = /^(?:me|u\d{1,10})$/

/** A string, checked to be a data id. Throws for anything else — never falls back to 'me'. */
export function asDataId(value: unknown): DataId {
  if (typeof value !== 'string' || !DATA_ID.test(value)) {
    throw new Error(`store: not an account data id: ${JSON.stringify(value)}`)
  }
  return value as DataId
}

/** His account. The API token, the sync and the grading script all act as it. */
export const OWNER_DATA_ID = 'me' as DataId

/** The run-time half of the check: a missing or malformed account throws here. */
const own = (dataId: DataId): DataId => asDataId(dataId)

/**
 * The connection string, whichever name it arrived under.
 *
 * The usual ones first, then anything in the environment that is recognisably a
 * Postgres URL — because the provider lets you set a custom prefix when
 * connecting a database to a project.
 */
function connectionString(): string | null {
  const named =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.DATABASE_URL_UNPOOLED
  if (named) return named
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || !/_URL$/.test(key)) continue
    if (/^postgres(ql)?:\/\//.test(value)) return value
  }
  return null
}

let ready: Promise<any> | null = null
function db() {
  if (!ready) {
    ready = (async () => {
      const url = connectionString()
      if (!url) throw new Error('DATABASE_URL is not set — the site keeps everything in Postgres')
      const sql = neon(url)
      // `.query` rather than the tagged-template form: these statements are built
      // as strings with positional parameters, which is the driver's other API and
      // the one that takes an array of values.
      await sql.query(SCHEMA)
      await sql.query(PAYLOAD_SCHEMA)
      return sql
    })()
  }
  return ready
}

/** Everything stored, as the file tree the coach expects. */
export async function loadTree(dataId: DataId): Promise<CoachFiles> {
  own(dataId)
  const sql = await db()
  const res = await sql.query('select path, content from coach_files where user_id = $1', [dataId])
  const rows: { path: string; content: string }[] = Array.isArray(res) ? res : res.rows
  const out: CoachFiles = {}
  for (const r of rows) out[r.path] = r.content
  return out
}

/**
 * One file of the coach's memory, straight from storage, or null.
 *
 * For readers that need one small file on every page load and must not pay for
 * the whole tree — hydrating writes every file to /tmp and rebuilds the search
 * index, which is far too much for a poll.
 */
export async function loadCoachFile(dataId: DataId, rel: string): Promise<string | null> {
  own(dataId)
  const sql = await db()
  const res = await sql.query('select content from coach_files where user_id = $1 and path = $2', [dataId, rel])
  const r: { content: string }[] = Array.isArray(res) ? res : res.rows
  return r[0]?.content ?? null
}

/** `count|max(updated_at)` — changes whenever any row is written or removed. */
const stampOf = (r: { n: number | string; at: string | null } | undefined) => `${Number(r?.n ?? 0)}|${r?.at ?? ''}`

/**
 * A fingerprint of the stored tree, for a few dozen bytes.
 *
 * Every save rewrites every row with that save's time and deletes what the
 * tree no longer has, so the row count and the newest time move together with
 * any change from any instance. What it answers is "has storage moved since
 * this instance last read or wrote it?" — which used to be answered by
 * reading the whole table, on every coach request, the thread list included.
 */
export async function coachTreeStamp(dataId: DataId): Promise<string> {
  own(dataId)
  const sql = await db()
  const r = rows(
    await sql.query('select count(*)::int as n, max(updated_at)::text as at from coach_files where user_id = $1', [dataId])
  )
  return stampOf(r[0])
}

/**
 * Write the tree back.
 *
 * Upserts what is there and removes what is not, in one statement each, so a
 * reader never sees the tree half-written. A conversation is appended to during a
 * turn and the whole tree is small enough that sending it entire is simpler than
 * tracking which file the coach happened to touch — and far harder to get subtly
 * wrong, which is the property that matters for the coach's memory.
 *
 * Returns the tree's stamp as this write leaves it (see coachTreeStamp), so the
 * instance that wrote it does not read it straight back on its next request.
 */
export async function saveTree(dataId: DataId, files: CoachFiles): Promise<string> {
  own(dataId)
  const sql = await db()
  const paths = Object.keys(files)
  if (paths.length) {
    const contents = paths.map(p => files[p])
    // Every row gets this statement's now(), so the stamp it leaves is the
    // count written and that one time — returned from the same statement,
    // because asking afterwards could fold in another instance's write and
    // mark it as already read here.
    const written = rows(
      await sql.query(
        `with up as (
           insert into coach_files (user_id, path, content, updated_at)
           select $1, p, c, now() from unnest($2::text[], $3::text[]) as t(p, c)
           on conflict (user_id, path)
           do update set content = excluded.content, updated_at = now()
           returning updated_at
         )
         select count(*)::int as n, max(updated_at)::text as at from up`,
        [dataId, paths, contents]
      )
    )
    await sql.query('delete from coach_files where user_id = $1 and not (path = any($2::text[]))', [
      dataId,
      paths,
    ])
    return stampOf(written[0])
  }
  await sql.query('delete from coach_files where user_id = $1', [dataId])
  return stampOf({ n: 0, at: null })
}

/**
 * Write only the coach files a request changed, and delete only the ones it
 * removed — never the whole tree. See persistCoach in ./coach for why: a whole
 * tree written from an older copy undid other requests' saves.
 */
export async function saveChanged(
  dataId: DataId,
  changed: CoachFiles,
  removed: string[]
): Promise<void> {
  own(dataId)
  const sql = await db()
  const paths = Object.keys(changed)
  if (paths.length) {
    await sql.query(
      `insert into coach_files (user_id, path, content, updated_at)
       select $1, p, c, now() from unnest($2::text[], $3::text[]) as t(p, c)
       on conflict (user_id, path)
       do update set content = excluded.content, updated_at = now()`,
      [dataId, paths, paths.map(p => changed[p])]
    )
  }
  if (removed.length) {
    await sql.query('delete from coach_files where user_id = $1 and path = any($2::text[])', [dataId, removed])
  }
}

// ————————————————————————————————————————————————————————— payloads

const rows = (res: any) => (Array.isArray(res) ? res : res.rows) as any[]

/**
 * One payload, unpacked.
 *
 * Null when there is none, which every caller treats as "nothing uploaded yet".
 */
export async function readPayload<T = any>(dataId: DataId, name: string): Promise<T | null> {
  own(dataId)
  const sql = await db()
  const r = rows(await sql.query('select content from payloads where user_id = $1 and name = $2', [dataId, name]))
  if (!r.length) return null
  const buf = Buffer.from(r[0].content, 'base64')
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as T
}

/**
 * One payload exactly as stored — gzip bytes, never unpacked — with the time
 * its upload landed.
 *
 * For the routes that hand a payload straight to the browser. Unpacking it to
 * send it is what used up the plan: /api/data went out as 16MB of JSON on every
 * page load, where the same bytes compressed are 1.1MB and were sitting here
 * already compressed. Null when nothing has been uploaded.
 */
export async function readPayloadGzip(dataId: DataId, name: string): Promise<{ gz: Buffer; at: string | null } | null> {
  own(dataId)
  const sql = await db()
  const r = rows(await sql.query('select content, meta from payloads where user_id = $1 and name = $2', [dataId, name]))
  if (!r.length) return null
  return { gz: Buffer.from(r[0].content, 'base64'), at: r[0].meta?.at ?? null }
}

/**
 * The facts kept beside a payload, for questions that must not cost a download.
 *
 * Empty when the payload predates this — callers fall
 * back to reading the thing itself, which is correct but is the expensive path
 * this exists to avoid.
 */
export async function readPayloadMeta(dataId: DataId, name: string): Promise<Record<string, any> | null> {
  own(dataId)
  const sql = await db()
  const r = rows(await sql.query('select meta from payloads where user_id = $1 and name = $2', [dataId, name]))
  return r.length ? (r[0].meta ?? {}) : null
}

/** Store a payload and the handful of facts that describe it. */
export async function savePayload(
  dataId: DataId,
  name: string,
  gzipped: Buffer,
  meta: Record<string, any> = {}
): Promise<void> {
  own(dataId)
  const sql = await db()
  await sql.query(
    `insert into payloads (user_id, name, content, meta, updated_at)
     values ($1, $2, $3, $4::jsonb, now())
     on conflict (user_id, name) do update set content = excluded.content, meta = excluded.meta, updated_at = now()`,
    [dataId, name, gzipped.toString('base64'), JSON.stringify(meta)]
  )
}

// ————————————————————————————————————————————————————— graded files

/**
 * The server's grades, one row per history file.
 *
 * One row per file rather than one payload of everything, because a file is
 * the unit grading happens in: one request grades one file, and twelve run at
 * once. A shared payload rewritten by each of them would lose all but the last
 * writer's work; rows do not.
 *
 * The freshness facts are columns — `source_key`, `code_key`, `version`, the
 * same three isFresh compares on the Mac — so asking "what is stale?" never
 * unpacks a report. `hands` is base64 of gzipped JSON, `{ handId: CachedReport }`,
 * the shape of an AnalysisFile's `hands`.
 *
 * `model` is the grading model, because a second one (v2, a range model) is
 * coming and must be able to grade beside the first without touching it. Only
 * 'v1' exists, and only 'v1' is ever published.
 *
 * Nothing reads this table to show him anything. The site reads the
 * analysis.json.gz payload, which `publish` assembles from these rows — so
 * grading can run, fail halfway and run again without the site noticing.
 */
const GRADED_SCHEMA = `
  create table if not exists graded_files (
    user_id    text        not null default 'me',
    model      text        not null,
    file       text        not null,
    source_key text        not null,
    code_key   text        not null,
    version    int         not null,
    hands      text        not null,
    failed     int         not null default 0,
    graded_at  timestamptz not null default now(),
    primary key (user_id, model, file)
  )
`

/**
 * A long tournament's grades, in parts.
 *
 * One request grades one file, and a function gets 800 seconds — which one of
 * his tournaments (OUTERSPACE, 139 hands) does not fit in. So a file can be
 * graded in parts, each its own request, each stored here as its own row:
 * rows rather than one row read, merged and written back, because the parts of
 * one file are graded at the same time and the last writer would erase the
 * others.
 *
 * A file's parts are always one split — `parts` of them, numbered from 0.
 * Saving part 2 of 4 deletes any row of that file from a different split, and
 * saving a whole file deletes all its parts; see resolve() for which rows then
 * speak for the file.
 */
const PARTS_SCHEMA = `
  create table if not exists graded_parts (
    user_id    text        not null default 'me',
    model      text        not null,
    file       text        not null,
    part       int         not null,
    parts      int         not null,
    source_key text        not null,
    code_key   text        not null,
    version    int         not null,
    hands      text        not null,
    failed     int         not null default 0,
    graded_at  timestamptz not null default now(),
    primary key (user_id, model, file, part)
  )
`

/**
 * What became of each grading request — the one place a failure is written down.
 *
 * Grading runs after the request has been answered (see online/functions/
 * grade.ts), so an error has no response left to travel back in. Without this
 * row it would be a line in a log nobody reads, and the file would read as
 * merely not graded yet — or, if it had older grades, as fine. So every
 * request writes its row before it starts (`running`), and the work writes how
 * it ended: `done`, or `failed` with the reason. A function stopped at its time
 * limit writes nothing at all, which is why `plan` reads a row still running
 * past that limit as failed too.
 *
 * One row per file, part and split — the latest attempt; `started_at` is what
 * tells two attempts apart, and the work only ever updates the row it started.
 */
const JOBS_SCHEMA = `
  create table if not exists grade_jobs (
    user_id     text        not null default 'me',
    model       text        not null,
    file        text        not null,
    part        int         not null,
    parts       int         not null,
    state       text        not null,
    started_at  timestamptz not null,
    finished_at timestamptz,
    error       text,
    hands       int,
    failed      int,
    ms          int,
    slowest     jsonb,
    primary key (user_id, model, file, part, parts)
  )
`

/**
 * The raw Winamax exports, one row per file.
 *
 * history.json.gz holds them too, as one payload — and grading read that
 * payload, all 1.5MB of it, for every file it graded and every progress check
 * the script made. Three full regrades and their polling came to several GB
 * out of Postgres in a few days, and Neon's free plan suspended the project
 * at 5GB a month, taking the site down with it. So each export also gets a row
 * of its own: a grade reads its one file (a few KB), and `plan` reads only the
 * columns beside `content` — what files exist, their sourceKey and hand count —
 * never the text.
 *
 * Written by scripts/upload-hands.mjs — which creates this table itself too,
 * with the same definition, because a first sync must work into an empty
 * database — and by /api/import. Only rows whose sourceKey moved are rewritten.
 * history.json.gz is still written beside it, for /api/import's reparse.
 */
const HISTORY_FILES_SCHEMA = `
  create table if not exists history_files (
    user_id    text        not null default 'me',
    file       text        not null,
    source_key text        not null,
    hand_count int         not null,
    bytes      int         not null,
    content    text        not null,
    updated_at timestamptz not null default now(),
    primary key (user_id, file)
  )
`

/**
 * The connection, with the graded tables in it.
 *
 * Its own step rather than a line in db(), which every route runs on a cold
 * start — only the grading route needs these tables, so only it pays to check.
 */
let gradedReady: Promise<any> | null = null
async function gradedDb() {
  const sql = await db()
  if (!gradedReady) {
    gradedReady = (async () => {
      await sql.query(GRADED_SCHEMA)
      await sql.query(PARTS_SCHEMA)
      await sql.query(JOBS_SCHEMA)
      await sql.query(HISTORY_FILES_SCHEMA)
      await sql.query(LEASES_SCHEMA)
      await sql.query(DAILY_USE_SCHEMA)
    })().catch((err: unknown) => {
      gradedReady = null
      throw err
    })
  }
  await gradedReady
  return sql
}

/** One stored row: a whole file (`part` 0 of 1) or one part of one. */
export interface GradedRow {
  file: string
  part: number
  parts: number
  sourceKey: string
  codeKey: string
  version: number
  failed: number
  gradedAt: string
}

/**
 * The rows that speak for one file, and whether they cover all of it.
 *
 * `pieces` is in part order, so their hands concatenated are the file's hands
 * in file order — the order a whole-file grade writes them in.
 */
export interface GradedSet {
  file: string
  pieces: GradedRow[]
  complete: boolean
  /**
   * The newest split's parts, whether or not they are what speaks for the
   * file yet — how a rerun knows which parts of an unfinished split are
   * already done and need not be graded again.
   */
  split: GradedRow[]
}

const gradedRow = (r: any, whole: boolean): GradedRow => ({
  file: r.file,
  part: whole ? 0 : Number(r.part),
  parts: whole ? 1 : Number(r.parts),
  sourceKey: r.source_key,
  codeKey: r.code_key,
  version: Number(r.version),
  failed: Number(r.failed),
  gradedAt: new Date(r.graded_at).toISOString(),
})

const unpackHands = (content: string): Record<string, unknown> =>
  JSON.parse(zlib.gunzipSync(Buffer.from(content, 'base64')).toString('utf8'))

/**
 * Which rows speak for a file: a complete set of parts, else the whole-file
 * row, else whatever parts exist.
 *
 * Saving a whole file deletes its parts, so any part still standing was graded
 * after the whole-file row — a complete set of them is the newer answer. An
 * incomplete set is a run that has not finished (or died): the whole-file row,
 * when there is one, keeps speaking until it does, so a half-finished regrade
 * never costs a published file half its hands. With no whole-file row the
 * parts that exist are all there is, marked incomplete.
 *
 * Exported for test/gradeOnline.test.mjs.
 */
export function resolve<R extends { row: GradedRow }>(file: string, whole: R | undefined, parts: R[]) {
  // The newest row's split. Two splits only coexist when two runs overlapped;
  // the later one is the one still being written.
  const n = [...parts].sort((a, b) => b.row.gradedAt.localeCompare(a.row.gradedAt))[0]?.row.parts
  const group = parts.filter(p => p.row.parts === n).sort((a, b) => a.row.part - b.row.part)
  const complete = group.length === n && group.every((p, i) => p.row.part === i)
  if (group.length && (complete || !whole)) return { file, chosen: group, complete, split: group }
  if (whole) return { file, chosen: [whole], complete: true, split: group }
  return null
}

const selectWhole = (cols: string) =>
  `select ${cols} from graded_files where user_id = $1 and model = $2`
const selectParts = (cols: string) =>
  `select ${cols} from graded_parts where user_id = $1 and model = $2`

/**
 * Every file's stored grades for one model, resolved, optionally with the
 * reports unpacked and merged. `file` narrows it to one.
 */
async function gradedSets(dataId: DataId, model: string, file: string | null, withHands: boolean) {
  own(dataId)
  const sql = await gradedDb()
  const cols = 'file, source_key, code_key, version, failed, graded_at' + (withHands ? ', hands' : '')
  const narrow = file === null ? '' : ' and file = $3'
  const args = file === null ? [dataId, model] : [dataId, model, file]
  const [w, p] = await Promise.all([
    sql.query(selectWhole(cols) + narrow, args),
    sql.query(selectParts(cols + ', part, parts') + narrow, args),
  ])
  type Item = { row: GradedRow; hands?: string }
  const wholeBy = new Map<string, Item>()
  for (const r of rows(w)) wholeBy.set(r.file, { row: gradedRow(r, true), hands: r.hands })
  const partsBy = new Map<string, Item[]>()
  for (const r of rows(p)) {
    const list = partsBy.get(r.file) ?? []
    list.push({ row: gradedRow(r, false), hands: r.hands })
    partsBy.set(r.file, list)
  }
  const out: (GradedSet & { hands: Record<string, unknown> })[] = []
  for (const f of [...new Set([...wholeBy.keys(), ...partsBy.keys()])].sort()) {
    const r = resolve(f, wholeBy.get(f), partsBy.get(f) ?? [])
    if (!r) continue
    const hands: Record<string, unknown> = {}
    if (withHands) for (const c of r.chosen) Object.assign(hands, unpackHands(c.hands!))
    out.push({ file: f, pieces: r.chosen.map(c => c.row), complete: r.complete, split: r.split.map(c => c.row), hands })
  }
  return out
}

/** What is graded for one model — the freshness facts only, never the reports. */
export async function listGraded(dataId: DataId, model: string): Promise<GradedSet[]> {
  return (await gradedSets(dataId, model, null, false)).map(({ hands, ...set }) => (void hands, set))
}

/** One file's grades, its parts merged in order, or null when it was never graded. */
export async function readGraded(
  dataId: DataId,
  model: string,
  file: string
): Promise<(GradedSet & { hands: Record<string, unknown> }) | null> {
  return (await gradedSets(dataId, model, file, true))[0] ?? null
}

/** Every file's grades for one model, parts merged, in file order. */
export async function readAllGraded(
  dataId: DataId,
  model: string
): Promise<(GradedSet & { hands: Record<string, unknown> })[]> {
  return gradedSets(dataId, model, null, true)
}

type Grades = { sourceKey: string; codeKey: string; version: number; hands: Record<string, unknown>; failed: number }

const pack = (hands: Record<string, unknown>) =>
  zlib.gzipSync(Buffer.from(JSON.stringify(hands)), { level: 9 }).toString('base64')

/**
 * Store one whole file's grades, replacing whatever that file had before —
 * its parts included, which are now older than this.
 */
export async function saveGraded(dataId: DataId, model: string, file: string, g: Grades): Promise<void> {
  own(dataId)
  const sql = await gradedDb()
  await sql.query(
    `insert into graded_files (user_id, model, file, source_key, code_key, version, hands, failed, graded_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now())
     on conflict (user_id, model, file) do update set
       source_key = excluded.source_key, code_key = excluded.code_key, version = excluded.version,
       hands = excluded.hands, failed = excluded.failed, graded_at = now()`,
    [dataId, model, file, g.sourceKey, g.codeKey, g.version, pack(g.hands), g.failed]
  )
  await sql.query('delete from graded_parts where user_id = $1 and model = $2 and file = $3', [dataId, model, file])
}

/**
 * Mark these files' grades as out of date: the same text now reads as more hands.
 * They keep showing until a new grading replaces them, which for a file outside
 * the newest hands may be never.
 */
export async function staleGrades(dataId: DataId, files: string[]): Promise<void> {
  own(dataId)
  if (!files.length) return
  const sql = await gradedDb()
  await sql.query("update graded_parts set source_key = '' where user_id = $1 and file = any($2::text[])", [dataId, files])
  await sql.query("update graded_files set source_key = '' where user_id = $1 and file = any($2::text[])", [dataId, files])
}

/**
 * Store one part of a file's grades.
 *
 * Rows of the same file from a different split are deleted: their edges are
 * not this split's edges, and mixing the two would cover some hands twice and
 * some not at all. The whole-file row is left alone until the parts are
 * complete — see resolve().
 */
export async function saveGradedPart(
  dataId: DataId,
  model: string,
  file: string,
  part: number,
  parts: number,
  g: Grades
): Promise<void> {
  own(dataId)
  const sql = await gradedDb()
  await sql.query(
    `insert into graded_parts (user_id, model, file, part, parts, source_key, code_key, version, hands, failed, graded_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     on conflict (user_id, model, file, part) do update set
       parts = excluded.parts, source_key = excluded.source_key, code_key = excluded.code_key,
       version = excluded.version, hands = excluded.hands, failed = excluded.failed, graded_at = now()`,
    [dataId, model, file, part, parts, g.sourceKey, g.codeKey, g.version, pack(g.hands), g.failed]
  )
  await sql.query('delete from graded_parts where user_id = $1 and model = $2 and file = $3 and parts <> $4', [
    dataId,
    model,
    file,
    parts,
  ])
}

// ——————————————————————————————————————————————————————————— grade jobs

export interface GradeJob {
  file: string
  part: number
  parts: number
  state: 'running' | 'done' | 'failed'
  startedAt: string
  finishedAt: string | null
  error: string | null
  hands: number | null
  failed: number | null
  ms: number | null
  slowest: { id: string; index: number; ms: number }[] | null
}

/** A grading request has been accepted and is about to start. Replaces the last attempt's row. */
export async function startJob(
  dataId: DataId,
  model: string,
  file: string,
  part: number,
  parts: number,
  startedAt: string
): Promise<void> {
  own(dataId)
  const sql = await gradedDb()
  await sql.query(
    `insert into grade_jobs (user_id, model, file, part, parts, state, started_at)
     values ($1, $2, $3, $4, $5, 'running', $6)
     on conflict (user_id, model, file, part, parts) do update set
       state = 'running', started_at = excluded.started_at, finished_at = null, error = null,
       hands = null, failed = null, ms = null, slowest = null`,
    [dataId, model, file, part, parts, startedAt]
  )
}

/**
 * How a grading request ended. Only the attempt that started at `startedAt` is
 * updated: a slow attempt finishing after a newer one began must not overwrite
 * the newer one's row.
 */
export async function finishJob(
  dataId: DataId,
  model: string,
  file: string,
  part: number,
  parts: number,
  startedAt: string,
  end:
    | { state: 'done'; hands: number; failed: number; ms: number; slowest: GradeJob['slowest'] }
    | { state: 'failed'; error: string; ms: number }
): Promise<void> {
  own(dataId)
  const sql = await gradedDb()
  const done = end.state === 'done' ? end : null
  await sql.query(
    `update grade_jobs set state = $7, finished_at = now(), error = $8, hands = $9, failed = $10, ms = $11, slowest = $12::jsonb
     where user_id = $1 and model = $2 and file = $3 and part = $4 and parts = $5 and started_at = $6`,
    [
      dataId,
      model,
      file,
      part,
      parts,
      startedAt,
      end.state,
      end.state === 'failed' ? end.error : null,
      done?.hands ?? null,
      done?.failed ?? null,
      end.ms,
      done ? JSON.stringify(done.slowest ?? []) : null,
    ]
  )
}

const jobFrom = (x: any): GradeJob => {
  const num = (v: any) => (v == null ? null : Number(v))
  return {
    file: x.file,
    part: Number(x.part),
    parts: Number(x.parts),
    state: x.state,
    startedAt: new Date(x.started_at).toISOString(),
    finishedAt: x.finished_at ? new Date(x.finished_at).toISOString() : null,
    error: x.error ?? null,
    hands: num(x.hands),
    failed: num(x.failed),
    ms: num(x.ms),
    slowest: x.slowest ?? null,
  }
}

/**
 * Grade requests that have not finished well — running, or failed — for one
 * model. What `plan` shows beside each file; the done ones, which are nearly
 * all of them, stay in the table.
 */
export async function listOpenJobs(dataId: DataId, model: string): Promise<GradeJob[]> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(
    await sql.query(
      `select file, part, parts, state, started_at, finished_at, error
       from grade_jobs where user_id = $1 and model = $2 and state <> 'done' order by file, parts, part`,
      [dataId, model]
    )
  )
  return r.map(jobFrom)
}

/**
 * The latest attempt of exactly these requests — what the script polls while
 * it waits. A handful of rows, so a progress check costs a few hundred bytes
 * rather than a plan.
 */
export async function jobsFor(
  dataId: DataId,
  model: string,
  wanted: { file: string; part: number; parts: number }[]
): Promise<GradeJob[]> {
  own(dataId)
  if (!wanted.length) return []
  const sql = await gradedDb()
  const r = rows(
    await sql.query(
      `select j.file, j.part, j.parts, state, started_at, finished_at, error, hands, failed, ms, slowest
       from grade_jobs j
       join unnest($3::text[], $4::int[], $5::int[]) as w(file, part, parts)
         on j.file = w.file and j.part = w.part and j.parts = w.parts
       where j.user_id = $1 and j.model = $2`,
      [dataId, model, wanted.map(w => w.file), wanted.map(w => w.part), wanted.map(w => w.parts)]
    )
  )
  return r.map(jobFrom)
}

// ——————————————————————————————————————————————————————————— history files

/** One export as the index knows it: everything but its text. */
export interface HistoryFileInfo {
  file: string
  sourceKey: string
  hands: number
  bytes: number
}

/** Every export's sourceKey, hand count and size — no text. */
export async function listHistoryFiles(dataId: DataId): Promise<HistoryFileInfo[]> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(
    await sql.query('select file, source_key, hand_count, bytes from history_files where user_id = $1 order by file', [dataId])
  )
  return r.map(x => ({ file: x.file, sourceKey: x.source_key, hands: Number(x.hand_count), bytes: Number(x.bytes) }))
}

/** One export's sourceKey, without its text — a few dozen bytes. */
export async function historyFileKey(dataId: DataId, file: string): Promise<string | null> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(await sql.query('select source_key from history_files where user_id = $1 and file = $2', [dataId, file]))
  return r[0]?.source_key ?? null
}

/** One export's text and sourceKey, or null when there is no such file. */
export async function readHistoryFile(dataId: DataId, file: string): Promise<{ text: string; sourceKey: string } | null> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(
    await sql.query('select source_key, content from history_files where user_id = $1 and file = $2', [dataId, file])
  )
  if (!r.length) return null
  return { text: zlib.gunzipSync(Buffer.from(r[0].content, 'base64')).toString('utf8'), sourceKey: r[0].source_key }
}

/**
 * Store exports, one row each, replacing a file's row when its text changed.
 * Also when only its hand count did: a GGPoker file read better than before.
 * Otherwise the same statement as scripts/upload-hands.mjs's — the two writers of this
 * table — which name each other.
 */
export async function saveHistoryFiles(
  dataId: DataId,
  files: { file: string; text: string; sourceKey: string; hands: number }[]
): Promise<void> {
  own(dataId)
  if (!files.length) return
  const sql = await gradedDb()
  await sql.query(
    `insert into history_files (user_id, file, source_key, hand_count, bytes, content, updated_at)
     select $1, f, k, h, b, c, now() from unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::text[]) as t(f, k, h, b, c)
     on conflict (user_id, file) do update set
       source_key = excluded.source_key, hand_count = excluded.hand_count, bytes = excluded.bytes,
       content = excluded.content, updated_at = now()
     where history_files.source_key <> excluded.source_key or history_files.hand_count <> excluded.hand_count`,
    [
      dataId,
      files.map(f => f.file),
      files.map(f => f.sourceKey),
      files.map(f => f.hands),
      files.map(f => Buffer.byteLength(f.text, 'utf8')),
      files.map(f => zlib.gzipSync(Buffer.from(f.text, 'utf8'), { level: 9 }).toString('base64')),
    ]
  )
}

// ——————————————————————————————————————————————————————————————— leases

/**
 * Per-account locks that hold across serverless instances, as rows.
 *
 * The neon HTTP driver runs each statement in its own transaction, so an
 * advisory lock taken in one statement is gone before the next — it cannot
 * span a read in one call and a write in the next. A row can: taking it is one
 * atomic insert-or-steal-if-expired, and it is released by deleting it — only
 * by its holder, so a slow holder whose lease expired and was taken cannot free
 * the new holder's. `until` is how long a holder that died keeps it.
 *
 * Used for: 'import' (one upload to an account at a time — online/functions/
 * import.ts), 'grade' (one grading run per account — online/lib/gradeRun.ts),
 * and 'grade-kick' (a throttle: never released, only expires).
 */
const LEASES_SCHEMA = `
  create table if not exists account_leases (
    user_id text        not null,
    name    text        not null,
    holder  text        not null,
    until   timestamptz not null,
    primary key (user_id, name)
  )
`

/** Take the lease if it is free or expired. True when this holder now has it. */
export async function acquireLease(dataId: DataId, name: string, holder: string, seconds: number): Promise<boolean> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(
    await sql.query(
      `insert into account_leases (user_id, name, holder, until)
       values ($1, $2, $3, now() + make_interval(secs => $4::double precision))
       on conflict (user_id, name) do update set holder = excluded.holder, until = excluded.until
       where account_leases.until < now()
       returning holder`,
      [dataId, name, holder, seconds]
    )
  )
  return r[0]?.holder === holder
}

/** Give the lease back — only if this holder still has it. */
export async function releaseLease(dataId: DataId, name: string, holder: string): Promise<void> {
  own(dataId)
  const sql = await gradedDb()
  await sql.query('delete from account_leases where user_id = $1 and name = $2 and holder = $3', [dataId, name, holder])
}

/**
 * What each account has used today (UTC), for the daily limits in limits.ts:
 * 'grade-ms' is server time spent grading its uploads, 'uploads' is how many it
 * sent. Its own count, because grade_jobs keeps only the last attempt at a file,
 * so grading one file over and over would not add up.
 */
const DAILY_USE_SCHEMA = `
  create table if not exists daily_use (
    user_id text   not null,
    day     date   not null,
    what    text   not null,
    n       bigint not null,
    primary key (user_id, day, what)
  )
`
const TODAY = `(now() at time zone 'utc')::date`
export type DailyUse = 'grade-ms' | 'uploads'

export async function usedToday(dataId: DataId, what: DailyUse): Promise<number> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(await sql.query(`select n from daily_use where user_id = $1 and day = ${TODAY} and what = $2`, [dataId, what]))
  return Number(r[0]?.n ?? 0)
}

/** Add to it, and say what it comes to. */
export async function addUsedToday(dataId: DataId, what: DailyUse, n: number): Promise<number> {
  own(dataId)
  const sql = await gradedDb()
  const r = rows(
    await sql.query(
      `insert into daily_use (user_id, day, what, n) values ($1, ${TODAY}, $2, $3::bigint)
       on conflict (user_id, day, what) do update set n = daily_use.n + excluded.n
       returning n`,
      [dataId, what, Math.max(0, Math.round(n))]
    )
  )
  return Number(r[0]?.n ?? 0)
}

// ── Who may log in ─────────────────────────────────────────────────────────────
//
// The login is an emailed code (online/functions/login.ts), so the server needs
// three facts: which addresses belong to someone, which codes are outstanding,
// and how often each address has been sent one.
//
// And whose data each address reads. Every data table above is keyed by
// `user_id`, which holds a DATA id, not users.id: 'me' for his rows — they were
// all written under that name before a second account existed, and renaming
// them would be a migration of everything for no gain — and 'u<id>' for every
// account made since. `users.data_id` is the link; `is_owner` marks his row,
// and is true exactly where data_id is 'me'.

/**
 * The addresses that can be sent a code. An address not in here gets the same
 * "code sent" answer as one that is, and no email — so the login form cannot be
 * used to find out whose address this is.
 */
const USERS_SCHEMA = `
  create table if not exists users (
    id         serial      primary key,
    email      text        unique not null,
    created_at timestamptz not null default now()
  )
`

/**
 * Accounts, added to a users table that already had his row in it. Idempotent,
 * like the rest of the schema here: run on every cold start of the login route,
 * a no-op after the first.
 */
const USERS_ACCOUNTS = [
  // When the account last used the site, to the day: see touchUser.
  `alter table users add column if not exists last_seen_at timestamptz`,
  `alter table users add column if not exists data_id text`,
  `alter table users add column if not exists is_owner boolean not null default false`,
]
const USERS_ACCOUNTS_AFTER = [
  `create unique index if not exists users_data_id on users (data_id)`,
  `alter table users alter column data_id set not null`,
]

/**
 * Outstanding codes, one per BROWSER that asked — keyed by a random nonce the
 * asking browser holds in a short-lived cookie, not by the address.
 *
 * Keyed by address, a stranger who typed his email could replace his code with
 * a new one, or burn its five attempts guessing, and lock him out of logging in
 * for as long as they cared to keep doing it. Keyed by nonce, a stranger's sends
 * and guesses only ever touch the stranger's own code.
 *
 * Stored as an HMAC, never the code: anyone who can read this table (a leaked
 * connection string, a backup) must not be able to log in with what they read.
 * `attempts` is spent BEFORE the code is compared — see spendLoginAttempt — so
 * five wrong guesses is five, not five per concurrent request.
 */
const LOGIN_CODES_SCHEMA = `
  create table if not exists login_codes (
    nonce      text        primary key,
    email      text        not null,
    code_hash  text        not null,
    expires_at timestamptz not null,
    attempts   int         not null default 0,
    sent_at    timestamptz not null
  )
`

/**
 * Every code email sent, per address, for a day. What enforces the one-a-minute
 * gap and the daily cap — per ADDRESS, because per browser is no limit at all
 * when a new browser is a new cookie. Rows older than a day are pruned on send.
 */
const LOGIN_SENDS_SCHEMA = `
  create table if not exists login_sends (
    id      bigserial   primary key,
    email   text        not null,
    sent_at timestamptz not null default now()
  )
`
const LOGIN_SENDS_INDEX = `create index if not exists login_sends_email on login_sends (email, sent_at)`

/** Trimmed and lowercased — `Him@Example.com ` and `him@example.com` are one person. */
export const normaliseEmail = (email: unknown): string => String(email ?? '').trim().toLowerCase()

/**
 * The connection, with the login tables in it — and his address in `users`.
 *
 * Its own step, like gradedDb, so only the login route pays to check. The seed
 * is SNAPFOLD_OWNER_EMAIL, inserted every cold start and ignored when present,
 * which makes the env var the single place his address is written down.
 */
let authReady: Promise<any> | null = null
async function authDb() {
  const sql = await db()
  if (!authReady) {
    authReady = (async () => {
      await sql.query(USERS_SCHEMA)
      await sql.query(LOGIN_CODES_SCHEMA)
      await sql.query(LOGIN_SENDS_SCHEMA)
      await sql.query(LOGIN_SENDS_INDEX)
      for (const q of USERS_ACCOUNTS) await sql.query(q)
      const owner = normaliseEmail(process.env.SNAPFOLD_OWNER_EMAIL)
      if (owner) {
        // No conflict target: a clash on the email OR on data_id 'me' (his row
        // under an older address) is a no-op, never an error that breaks every
        // login on the site.
        await sql.query(`insert into users (email, data_id, is_owner) values ($1, 'me', true) on conflict do nothing`, [
          owner,
        ])
        // His row from before accounts: no data id yet. It is 'me', because
        // that is the name every one of his rows is already stored under —
        // unless a 'me' row already exists, which the unique index would refuse.
        await sql.query(
          `update users set data_id = 'me', is_owner = true
           where email = $1 and data_id is null and not exists (select 1 from users where data_id = 'me')`,
          [owner]
        )
        await sql.query(`update users set data_id = 'u' || id where data_id is null and email <> $1`, [owner])
        // Said loudly, never fixed silently: if the env names an address that is
        // not his row's, his login is the row's address, and which one is right
        // is his decision, not a cold start's.
        const me = rowsOf<{ email: string }>(await sql.query(`select email from users where data_id = 'me'`))[0]
        if (me && me.email !== owner) {
          console.warn(
            `login: SNAPFOLD_OWNER_EMAIL (${owner}) is not the owner account's address (${me.email}) — ` +
              `the owner logs in as ${me.email}; update the env or the users row`
          )
        }
      } else {
        // Said out loud: with no owner and an empty users table, every send answers
        // "ok" and no email ever arrives — which looks exactly like a working login.
        console.warn('login: SNAPFOLD_OWNER_EMAIL is empty, so no owner was seeded into users')
        // And without knowing which row is his, a row with no data id cannot be
        // given one: guessing wrong would hand his hands to someone else, or
        // show him an empty account. Refuse rather than guess.
        const unassigned = rowsOf<{ n: number }>(
          await sql.query('select count(*)::int as n from users where data_id is null')
        )[0]?.n
        if (Number(unassigned)) throw new Error('users without a data id and no SNAPFOLD_OWNER_EMAIL to tell whose is whose')
      }
      for (const q of USERS_ACCOUNTS_AFTER) await sql.query(q)
      await sql.query(INVITE_MISSES_SCHEMA)
    })().catch((err: unknown) => {
      authReady = null
      throw err
    })
  }
  await authReady
  return sql
}

const rowsOf = <T>(res: any): T[] => (Array.isArray(res) ? res : res.rows)

// ── wrong access codes ─────────────────────────────────────────────────────────

/**
 * Every wrong access code typed, from anyone, for an hour. Per address would be
 * no limit — a guesser types a new address each time — so the cap is global:
 * past it, signups are off for everyone until the hour has rolled on.
 */
const INVITE_MISSES_SCHEMA = `
  create table if not exists invite_misses (
    id bigserial   primary key,
    at timestamptz not null default now()
  )
`

/** Record a wrong access code. Rows older than an hour are pruned on the way. */
export async function recordInviteMiss(): Promise<void> {
  const sql = await authDb()
  await sql.query(`delete from invite_misses where at < now() - interval '1 hour'`)
  await sql.query('insert into invite_misses default values')
}

/** True when `limit` wrong access codes have been typed in the last hour. */
export async function invitesLocked(limit: number): Promise<boolean> {
  const sql = await authDb()
  const r = rowsOf<{ n: number }>(
    await sql.query(`select count(*)::int as n from invite_misses where at > now() - interval '1 hour'`)
  )
  return Number(r[0]?.n ?? 0) >= limit
}

/** A user, as everything outside this file sees one. */
export interface UserRow {
  id: number
  email: string
  dataId: DataId
  /** His account. True exactly when dataId is 'me'. */
  owner: boolean
}

const userFrom = (r: { id: number | string; email: string; data_id: string }): UserRow => {
  const dataId = asDataId(r.data_id)
  return { id: Number(r.id), email: r.email, dataId, owner: dataId === OWNER_DATA_ID }
}

/** The user with this address, or null. */
export async function findUser(email: string): Promise<UserRow | null> {
  const sql = await authDb()
  const r = rowsOf<any>(await sql.query('select id, email, data_id from users where email = $1', [normaliseEmail(email)]))
  return r[0] ? userFrom(r[0]) : null
}

/**
 * The user with this id, or null. For a session cookie from before accounts,
 * which names its user but not its data — see online/lib/account.ts — and for
 * /api/account, which shows the address.
 */
export async function findUserById(id: number): Promise<UserRow | null> {
  if (!Number.isInteger(id) || id < 1) return null
  const sql = await authDb()
  const r = rowsOf<any>(await sql.query('select id, email, data_id from users where id = $1', [id]))
  return r[0] ? userFrom(r[0]) : null
}

/**
 * This account used the site just now. Written at login and when a friend's
 * session is renewed (once a day, online/lib/account.ts), so it is right to the
 * day and costs one small write per friend per day. For the admin page only.
 */
export async function touchUser(id: number): Promise<void> {
  const sql = await authDb()
  await sql.query('update users set last_seen_at = now() where id = $1', [id])
}

/**
 * The connection, for online/lib/adminStore.ts: the users tables only, or
 * (`everything`) every table the admin page counts, made if missing.
 */
export async function adminDb(everything = false): Promise<any> {
  const sql = await authDb()
  if (everything) {
    await gradedDb()
    await solvesDb()
    await keysDb()
  }
  return sql
}

/**
 * A new account for this address — unless `perDay` accounts were already made
 * in the last 24 hours, in which case nothing is written and the answer is null.
 * Never his: `is_owner` is false and the data id is 'u' + the row's own id, so a
 * new account starts on rows nobody has written.
 *
 * One statement, checked and written together, like reserveLoginSend: two
 * signups in the same instant could both pass, which costs one account over the
 * cap, not worth a lock. An address that already exists answers its existing
 * row instead (two sends racing for one new address).
 */
export async function createUser(email: string, perDay: number): Promise<UserRow | null> {
  const sql = await authDb()
  const e = normaliseEmail(email)
  if (!e) return null
  const r = rowsOf<any>(
    await sql.query(
      `with n as (
         select nextval(pg_get_serial_sequence('users', 'id')) as id
         where (select count(*) from users where not is_owner and created_at > now() - interval '1 day') < $2::int
       )
       insert into users (id, email, data_id, is_owner)
       select id, $1, 'u' || id, false from n
       on conflict (email) do nothing
       returning id, email, data_id`,
      [e, perDay]
    )
  )
  if (r[0]) return userFrom(r[0])
  return findUser(e)
}

/**
 * Record a send to this address — unless one went out less than `gapSeconds` ago
 * or `perDay` already went out in the last 24 hours, in which case nothing is
 * recorded and the answer is null. Otherwise the answer is the new row's id,
 * which releaseLoginSend takes to undo it if the email then fails.
 *
 * Behind a lock per address: a burst of requests at once would otherwise all
 * count the same rows and all pass, each with its own code to guess at.
 */
export async function reserveLoginSend(email: string, gapSeconds: number, perDay: number): Promise<string | null> {
  const sql = await authDb()
  const e = normaliseEmail(email)
  await sql.query(`delete from login_sends where sent_at < now() - interval '1 day'`)
  const [, res] = await sql.transaction([
    sql.query('select pg_advisory_xact_lock(hashtext($1))', [`login:${e}`]),
    sql.query(
      `insert into login_sends (email, sent_at)
       select $1, clock_timestamp()
       where (select count(*) from login_sends where email = $1 and sent_at > now() - interval '1 day') < $3::int
         and not exists (
           select 1 from login_sends where email = $1 and sent_at > now() - make_interval(secs => $2::double precision)
         )
       returning id`,
      [e, gapSeconds, perDay]
    ),
  ])
  const r = rowsOf<{ id: string | number }>(res)
  return r[0] ? String(r[0].id) : null
}

/** Undo reserveLoginSend: the email never went out, so it must not count. */
export async function releaseLoginSend(id: string): Promise<void> {
  const sql = await authDb()
  await sql.query('delete from login_sends where id = $1::bigint', [id])
}

/** Store a new code for the browser holding `nonce`. Expired codes are pruned on the way. */
export async function saveLoginCode(nonce: string, email: string, codeHash: string, ttlSeconds: number): Promise<void> {
  const sql = await authDb()
  await sql.query('delete from login_codes where expires_at < now()')
  await sql.query(
    `insert into login_codes (nonce, email, code_hash, expires_at, attempts, sent_at)
     values ($1, $2, $3, now() + make_interval(secs => $4::double precision), 0, now())
     on conflict (nonce) do update set
       email = excluded.email, code_hash = excluded.code_hash, expires_at = excluded.expires_at,
       attempts = 0, sent_at = excluded.sent_at`,
    [nonce, normaliseEmail(email), codeHash, ttlSeconds]
  )
}

/**
 * Use up one attempt at the code this browser was sent for this address, and
 * hand back what to compare against — or null when there is no live code (none
 * sent, expired, out of attempts, or sent for a different address). `attempts`
 * is the count INCLUDING this one.
 */
export async function spendLoginAttempt(
  nonce: string,
  email: string,
  maxAttempts: number
): Promise<{ codeHash: string; attempts: number } | null> {
  const sql = await authDb()
  const r = rowsOf<{ code_hash: string; attempts: number }>(
    await sql.query(
      `update login_codes set attempts = attempts + 1
       where nonce = $1 and email = $2 and attempts < $3::int and expires_at > now()
       returning code_hash, attempts`,
      [nonce, normaliseEmail(email), maxAttempts]
    )
  )
  return r[0] ? { codeHash: r[0].code_hash, attempts: Number(r[0].attempts) } : null
}

/** Forget this browser's code: used, or never delivered. */
export async function dropLoginCode(nonce: string): Promise<void> {
  const sql = await authDb()
  await sql.query('delete from login_codes where nonce = $1', [nonce])
}

// ── AI keys ────────────────────────────────────────────────────────────────────

/**
 * An account's own AI key, for its coach. One per account.
 *
 * `key_ciphertext` is the key sealed by online/lib/aiKey.ts (AES-256-GCM under
 * KEY_ENCRYPTION_SECRET, bound to the data id): a leaked connection string or a
 * backup holds nothing a model provider would accept. `last4` is all that is
 * ever shown back, so it is stored apart rather than decrypted to be displayed.
 */
const AI_KEYS_SCHEMA = `
  create table if not exists ai_keys (
    data_id        text        primary key,
    provider       text        not null check (provider in ('anthropic', 'deepseek')),
    key_ciphertext text        not null,
    last4          text        not null,
    model          text,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz
  )
`

/**
 * Every key check an account asked for, for an hour. What caps them: a check is
 * one call to the provider, and an uncapped form that says "accepted" or
 * "refused" is a free way to test stolen keys.
 */
const AI_KEY_CHECKS_SCHEMA = `
  create table if not exists ai_key_checks (
    id         bigserial   primary key,
    data_id    text        not null,
    checked_at timestamptz not null default now()
  )
`
const AI_KEY_CHECKS_INDEX = `create index if not exists ai_key_checks_data on ai_key_checks (data_id, checked_at)`

let keysReady: Promise<any> | null = null
async function keysDb() {
  const sql = await db()
  if (!keysReady) {
    keysReady = (async () => {
      await sql.query(AI_KEYS_SCHEMA)
      await sql.query(AI_KEY_CHECKS_SCHEMA)
      await sql.query(AI_KEY_CHECKS_INDEX)
    })().catch((err: unknown) => {
      keysReady = null
      throw err
    })
  }
  await keysReady
  return sql
}

export type AiProvider = 'anthropic' | 'deepseek'

/** A stored key, still sealed. */
export interface AiKeyRow {
  provider: AiProvider
  keyCiphertext: string
  last4: string
  model: string | null
}

/** This account's key, sealed, or null when it has none. */
export async function readAiKey(dataId: DataId): Promise<AiKeyRow | null> {
  const sql = await keysDb()
  const r = rowsOf<any>(
    await sql.query('select provider, key_ciphertext, last4, model from ai_keys where data_id = $1', [own(dataId)])
  )[0]
  return r ? { provider: r.provider, keyCiphertext: r.key_ciphertext, last4: r.last4, model: r.model ?? null } : null
}

/** Store this account's key, replacing any it had. */
export async function saveAiKey(dataId: DataId, row: AiKeyRow): Promise<void> {
  const sql = await keysDb()
  await sql.query(
    `insert into ai_keys (data_id, provider, key_ciphertext, last4, model, created_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (data_id) do update set
       provider = excluded.provider, key_ciphertext = excluded.key_ciphertext,
       last4 = excluded.last4, model = excluded.model, updated_at = now()`,
    [own(dataId), row.provider, row.keyCiphertext, row.last4, row.model]
  )
}

/** Forget this account's key. */
export async function deleteAiKey(dataId: DataId): Promise<void> {
  const sql = await keysDb()
  await sql.query('delete from ai_keys where data_id = $1', [own(dataId)])
}

/**
 * Record one key check for this account — unless `perHour` were already made in
 * the last hour, in which case nothing is recorded and the answer is false.
 * One statement, like reserveLoginSend; a race costs one extra check.
 */
export async function reserveKeyCheck(dataId: DataId, perHour: number): Promise<boolean> {
  const sql = await keysDb()
  const id = own(dataId)
  await sql.query(`delete from ai_key_checks where checked_at < now() - interval '1 hour'`)
  const r = rowsOf<{ id: string }>(
    await sql.query(
      `insert into ai_key_checks (data_id)
       select $1
       where (select count(*) from ai_key_checks where data_id = $1 and checked_at > now() - interval '1 hour') < $2::int
       returning id`,
      [id, perHour]
    )
  )
  return r.length > 0
}

// ── Solves ─────────────────────────────────────────────────────────────────────

/**
 * Postflop solves he ran, one row per spot, building into a library.
 *
 * The solve runs in his browser (src/lib/postflopSolver.ts); this only keeps
 * what came back, so a decision solved once is never solved again. `key` is
 * SolveSpot.key — same hand, decision and inputs, same key — so a re-solve
 * replaces its row rather than adding one. Scoped by data id like every other
 * table: a friend's solves are a friend's.
 *
 * The listing facts are columns beside the result, so the library lists by
 * reading those and never the result — the result is ~70KB (src/lib/
 * solveRecord.ts), the summary a couple of hundred bytes, and Neon bills the
 * transfer. One full result is read by key, when he opens it.
 */
const SOLVES_SCHEMA = `
  create table if not exists solves (
    user_id        text        not null,
    key            text        not null,
    hand_id        text        not null,
    step           int         not null,
    street         text        not null,
    game           text,
    hero_action    text        not null,
    best_action    text,
    ev_loss_bb     double precision,
    hero_freq      double precision,
    chip_ev_only   boolean     not null default true,
    exploitability double precision,
    created_at     timestamptz not null default now(),
    spot           jsonb       not null,
    result         jsonb       not null,
    primary key (user_id, key)
  )
`
const SOLVES_INDEX = `create index if not exists solves_hand on solves (user_id, hand_id)`

let solvesReady: Promise<any> | null = null
async function solvesDb() {
  const sql = await db()
  if (!solvesReady) {
    solvesReady = (async () => {
      await sql.query(SOLVES_SCHEMA)
      await sql.query(SOLVES_INDEX)
      // Where the tree started when it was not the flop (estimated ranges): kept
      // on the row so the label and the grade can say so without the full solve.
      await sql.query('alter table solves add column if not exists start_street text')
    })().catch((err: unknown) => {
      solvesReady = null
      throw err
    })
  }
  await solvesReady
  return sql
}

/** The listing columns — never `spot` or `result`. */
const SOLVE_SUMMARY_COLUMNS =
  'key, hand_id, step, street, game, hero_action, best_action, ev_loss_bb, hero_freq, chip_ev_only, exploitability, created_at, start_street'

const solveSummaryRow = (r: any): SolveSummary => ({
  key: r.key,
  handId: r.hand_id,
  step: Number(r.step),
  street: r.street,
  game: r.game ?? null,
  heroAction: r.hero_action,
  bestAction: r.best_action ?? null,
  evLossBb: r.ev_loss_bb == null ? null : Number(r.ev_loss_bb),
  heroFreq: r.hero_freq == null ? null : Number(r.hero_freq),
  chipEvOnly: !!r.chip_ev_only,
  exploitability: Number(r.exploitability),
  createdAt: new Date(r.created_at).toISOString(),
  ...(r.start_street === 'turn' || r.start_street === 'river' ? { startStreet: r.start_street } : {}),
})

/** What a friend's solves may take in storage, together: hundreds of the largest. */
export const FRIEND_SOLVE_BYTES = 30 * 1024 * 1024
/** And how many: as many as the library lists. */
export const FRIEND_SOLVES = 1000

/** The account's library is full: not a failure of ours, and said as it is. */
export class SolvesFull extends Error {}

/**
 * Store one solve (already checked and compacted), replacing any with its key.
 * Throws SolvesFull when a friend's library is full. Its own row is not counted,
 * so a saved one can be saved again. Behind a lock per account, so a burst of
 * uploads cannot all pass on the same count.
 */
export async function saveSolve(dataId: DataId, s: SolveSummary, spot: unknown, result: unknown): Promise<void> {
  const sql = await solvesDb()
  const [, res] = await sql.transaction([
    sql.query('select pg_advisory_xact_lock(hashtext($1))', [`solves:${own(dataId)}`]),
    sql.query(
    `insert into solves (user_id, key, hand_id, step, street, game, hero_action, best_action, ev_loss_bb,
                         hero_freq, chip_ev_only, exploitability, created_at, spot, result, start_street)
     select $1::text, $2::text, $3::text, $4::int, $5::text, $6::text, $7::text, $8::text, $9::double precision,
            $10::double precision, $11::boolean, $12::double precision, now(), $13::jsonb, $14::jsonb, $15::text
     where $16::bigint is null
        or (select coalesce(sum(pg_column_size(spot) + pg_column_size(result)), 0) < $16::bigint and count(*) < $17::int
              from solves where user_id = $1 and key <> $2)
     on conflict (user_id, key) do update set
       hand_id = excluded.hand_id, step = excluded.step, street = excluded.street, game = excluded.game,
       hero_action = excluded.hero_action, best_action = excluded.best_action, ev_loss_bb = excluded.ev_loss_bb,
       hero_freq = excluded.hero_freq,
       chip_ev_only = excluded.chip_ev_only, exploitability = excluded.exploitability,
       created_at = now(), spot = excluded.spot, result = excluded.result, start_street = excluded.start_street
     returning key`,
    [
      own(dataId), s.key, s.handId, s.step, s.street, s.game, s.heroAction, s.bestAction, s.evLossBb,
      s.heroFreq ?? null, s.chipEvOnly, s.exploitability, JSON.stringify(spot), JSON.stringify(result),
      s.startStreet ?? null, dataId === OWNER_DATA_ID ? null : FRIEND_SOLVE_BYTES, FRIEND_SOLVES,
    ]
    ),
  ])
  if (!rowsOf(res).length) throw new SolvesFull('Your solve library is full. Delete some solves first.')
}

/** The account's solves, newest first, summaries only — optionally one hand's. */
export async function listSolves(dataId: DataId, handId?: string | null): Promise<SolveSummary[]> {
  const sql = await solvesDb()
  const res = handId
    ? await sql.query(
        `select ${SOLVE_SUMMARY_COLUMNS} from solves where user_id = $1 and hand_id = $2 order by created_at desc`,
        [own(dataId), handId]
      )
    : await sql.query(
        `select ${SOLVE_SUMMARY_COLUMNS} from solves where user_id = $1 order by created_at desc limit 1000`,
        [own(dataId)]
      )
  return rowsOf<any>(res).map(solveSummaryRow)
}

/**
 * "Have his solves changed?" for a few bytes: how many, and the newest. The
 * coach reads every summary only when this moves (online/lib/coach.ts).
 */
export async function solvesStamp(dataId: DataId): Promise<string> {
  const sql = await solvesDb()
  const r = rowsOf<{ n: string; at: string | null }>(
    await sql.query('select count(*) as n, max(created_at) as at from solves where user_id = $1', [own(dataId)])
  )
  return `${r[0]?.n ?? 0}@${r[0]?.at ?? ''}`
}

/** One solve in full, or null when this account has none under that key. */
export async function readSolve(
  dataId: DataId,
  key: string
): Promise<{ summary: SolveSummary; spot: any; result: any } | null> {
  const sql = await solvesDb()
  const r = rowsOf<any>(
    await sql.query(`select ${SOLVE_SUMMARY_COLUMNS}, spot, result from solves where user_id = $1 and key = $2`, [
      own(dataId),
      key,
    ])
  )[0]
  return r ? { summary: solveSummaryRow(r), spot: r.spot, result: r.result } : null
}

/** Remove one solve. True when there was one to remove. */
export async function deleteSolve(dataId: DataId, key: string): Promise<boolean> {
  const sql = await solvesDb()
  const r = rowsOf<any>(await sql.query('delete from solves where user_id = $1 and key = $2 returning key', [own(dataId), key]))
  return r.length > 0
}

// ── Solve runs (the rate limit on the solver service) ─────────────────────────

/**
 * One row per solve started on the solver service (modal/solver_app.py), so an
 * account cannot run more than a couple at once or start an unbounded number:
 * every start is paid compute. Rows older than a day are dropped on the next
 * start. Cost: one conditional insert per start, one update when it gets its
 * call id, one when it ends — a few hundred bytes each.
 *
 * "Running" is "not marked finished and started within SOLVE_RUN_STALE" — a
 * solve the browser stopped polling is never marked, and the service kills
 * any solve at 15 minutes anyway.
 */
const SOLVE_RUNS_SCHEMA = `
  create table if not exists solve_runs (
    id          bigserial   primary key,
    data_id     text        not null,
    call_id     text,
    started_at  timestamptz not null default now(),
    finished    boolean     not null default false
  )`
const SOLVE_RUNS_INDEX = `create index if not exists solve_runs_data on solve_runs (data_id, started_at)`
const SOLVE_RUN_STALE = `interval '16 minutes'`

let runsReady: Promise<any> | null = null
async function runsDb() {
  const sql = await db()
  if (!runsReady) {
    runsReady = (async () => {
      await sql.query(SOLVE_RUNS_SCHEMA)
      await sql.query(SOLVE_RUNS_INDEX)
      // Which spot a run is solving, so a second start of the same spot joins it.
      await sql.query('alter table solve_runs add column if not exists spot_key text')
    })().catch((err: unknown) => {
      runsReady = null
      throw err
    })
  }
  await runsReady
  return sql
}

/**
 * Reserve a solve start: the row id, or why not. Behind one lock for the whole
 * site, so a burst of starts at once cannot all slip under a limit. `perDay` is
 * this account's (null for none); `siteDay` is every account's together.
 */
export async function reserveSolveRun(
  dataId: DataId,
  limits: { running: number; perHour: number; perDay: number | null; siteDay: number | null }
): Promise<{ id: string } | { refused: 'running' | 'hourly' | 'daily' | 'site' }> {
  const sql = await runsDb()
  const id = own(dataId)
  await sql.query(`delete from solve_runs where started_at < now() - interval '1 day'`)
  const [, res] = await sql.transaction([
    sql.query('select pg_advisory_xact_lock(hashtext($1))', ['solve-runs']),
    sql.query(
      `with c as (
         select count(*) filter (where not finished and started_at > now() - ${SOLVE_RUN_STALE}) as running,
                count(*) filter (where started_at > now() - interval '1 hour') as hourly,
                count(*) as daily, (select count(*) from solve_runs) as site
         from solve_runs where data_id = $1
       ), ins as (
         insert into solve_runs (data_id)
         select $1 from c where c.running < $2::int and c.hourly < $3::int
           and ($4::int is null or c.daily < $4::int) and ($5::int is null or c.site < $5::int)
         returning id
       )
       select (select id from ins) as id, c.running, c.hourly, c.daily from c`,
      [id, limits.running, limits.perHour, limits.perDay, limits.siteDay]
    ),
  ])
  const r = rowsOf<{ id: string; running: string; hourly: string; daily: string }>(res)
  const row = r[0]
  if (row?.id != null) return { id: String(row.id) }
  if (Number(row?.running ?? 0) >= limits.running) return { refused: 'running' }
  if (Number(row?.hourly ?? 0) >= limits.perHour) return { refused: 'hourly' }
  return { refused: limits.perDay != null && Number(row?.daily ?? 0) >= limits.perDay ? 'daily' : 'site' }
}

/** The service accepted the run: remember its call id (to mark it finished later). */
export async function setSolveRunCall(dataId: DataId, runId: string, callId: string, spotKey?: string): Promise<void> {
  const sql = await runsDb()
  await sql.query('update solve_runs set call_id = $3, spot_key = $4 where data_id = $1 and id = $2', [
    own(dataId),
    runId,
    callId,
    spotKey ?? null,
  ])
}

/**
 * The call already solving this spot for him, if one is running: a second
 * click (the card hidden and reopened, or the coach's solve still going) joins
 * it rather than paying for the same solve twice.
 */
export async function runningCallFor(dataId: DataId, spotKey: string): Promise<string | null> {
  const sql = await runsDb()
  const r = rowsOf<{ call_id: string }>(
    await sql.query(
      `select call_id from solve_runs
        where data_id = $1 and spot_key = $2 and not finished and call_id is not null
          and started_at > now() - ${SOLVE_RUN_STALE}
        order by started_at desc limit 1`,
      [own(dataId), spotKey]
    )
  )
  return r[0]?.call_id ?? null
}

/**
 * Started solves nobody marked finished, newest first — the ones a closed card
 * or a stopped coach reply stopped watching. collectSolves (online/lib/solveRun.ts)
 * looks each one up, so a solve he asked for is saved even if no screen was
 * open when it landed.
 */
export async function openSolveCalls(dataId: DataId, max = 4): Promise<string[]> {
  const sql = await runsDb()
  const r = rowsOf<{ call_id: string }>(
    await sql.query(
      `select call_id from solve_runs
        where data_id = $1 and not finished and call_id is not null and started_at > now() - interval '1 day'
        order by started_at desc limit $2`,
      [own(dataId), max]
    )
  )
  return r.map(x => x.call_id)
}

/** The run ended (done, failed, cancelled) or never started: it no longer counts as running. */
export async function finishSolveRun(dataId: DataId, ref: { runId?: string; callId?: string }): Promise<void> {
  const sql = await runsDb()
  if (ref.runId) await sql.query('update solve_runs set finished = true where data_id = $1 and id = $2', [own(dataId), ref.runId])
  else if (ref.callId)
    await sql.query('update solve_runs set finished = true where data_id = $1 and call_id = $2 and not finished', [own(dataId), ref.callId])
}
