// What the admin page reads and writes: who asked for access, what each account
// uses, and what the coach's answers cost him.
//
// Apart from store.ts because it is the one place that reads ACROSS accounts.
// Everything in store.ts takes a data id and answers for that account only;
// these queries have no account to be scoped to, so nothing here may be called
// for anyone but the owner — online/lib/admin.ts is the only caller of the
// reads, and it checks. It reads counts and sizes, never a hand, a note or a
// conversation.
import { adminDb, asDataId, normaliseEmail, type DataId } from './store'

const rowsOf = <T>(res: any): T[] => (Array.isArray(res) ? res : res.rows)
const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string).toISOString())
const num = (v: unknown): number => Number(v ?? 0)

/** One row per address that asked to be let in. `note` is a stranger's words: shown as text, never as markup. */
const REQUESTS_SCHEMA = `
  create table if not exists access_requests (
    id         bigserial   primary key,
    email      text        unique not null,
    note       text,
    status     text        not null default 'pending' check (status in ('pending', 'approved', 'declined')),
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    invited_at timestamptz
  )`

/**
 * One row per coach answer, with what it used. Tokens are the provider's own
 * count. `cost_usd` is worked out when the answer is given, at that day's price
 * (online/lib/aiCost.ts), so a later price change does not rewrite the past;
 * null means the model has no price here, and the page says so. `own_key` is an
 * answer the account paid for itself: counted, never added to his bill.
 */
const COACH_USAGE_SCHEMA = `
  create table if not exists coach_usage (
    id          bigserial   primary key,
    data_id     text        not null,
    at          timestamptz not null default now(),
    model       text        not null,
    own_key     boolean     not null,
    steps       int         not null,
    input       bigint      not null,
    cache_read  bigint      not null,
    cache_write bigint      not null,
    output      bigint      not null,
    cost_usd    double precision
  )`
const COACH_USAGE_INDEX = `create index if not exists coach_usage_at on coach_usage (at)`

/** One row per "Report a bug". Every word in it but `data_id` and `email` came from a browser: text, never markup. */
const BUG_SCHEMA = `
  create table if not exists bug_reports (
    id         bigserial   primary key,
    data_id    text        not null,
    email      text,
    text       text        not null,
    page       text,
    hand       text,
    version    text,
    browser    text,
    created_at timestamptz not null default now(),
    done_at    timestamptz
  )`

let ready: Promise<any> | null = null
async function db() {
  const sql = await adminDb()
  if (!ready) {
    ready = (async () => {
      await sql.query(REQUESTS_SCHEMA)
      await sql.query(COACH_USAGE_SCHEMA)
      await sql.query(COACH_USAGE_INDEX)
      await sql.query(BUG_SCHEMA)
    })().catch((err: unknown) => {
      ready = null
      throw err
    })
  }
  await ready
  return sql
}

// ── access requests ───────────────────────────────────────────────────────────

export interface AccessRequest {
  id: string
  email: string
  note: string | null
  status: 'pending' | 'approved' | 'declined'
  createdAt: string
  decidedAt: string | null
  /** When the "you're in" email went out. Null on an approved row means it did not. */
  invitedAt: string | null
}

const requestFrom = (r: any): AccessRequest => ({
  id: String(r.id),
  email: r.email,
  note: r.note ?? null,
  status: r.status,
  createdAt: iso(r.created_at)!,
  decidedAt: iso(r.decided_at),
  invitedAt: iso(r.invited_at),
})

/**
 * Keep a request, unless `perDay` were already kept in the last 24 hours: then
 * `full`, whoever is asking, so the answer does not say whether an address is
 * known. `known` when the address already has an account or already asked, and
 * nothing is written; otherwise `new`, with how many arrived in the last day,
 * this one included (what caps the emails to him). Counted behind a lock, so a
 * burst cannot all pass on the same count.
 */
export async function saveAccessRequest(
  email: string,
  note: string | null,
  perDay: number
): Promise<{ state: 'new'; today: number } | { state: 'known' } | { state: 'full' }> {
  const sql = await db()
  const count = `(select count(*)::int from
         (select 1 from access_requests where created_at > now() - interval '1 day' limit $1::int) t)`
  const [, before, res] = await sql.transaction([
    sql.query(`select pg_advisory_xact_lock(hashtext('access-requests'))`),
    sql.query(`select ${count} as n`, [perDay]),
    sql.query(
      `insert into access_requests (email, note)
       select $2::text, $3::text
        where ${count} < $1::int and not exists (select 1 from users where email = $2::text)
       on conflict (email) do nothing returning id`,
      [perDay, normaliseEmail(email), note]
    ),
  ])
  const n = num(rowsOf<any>(before)[0]?.n)
  if (n >= perDay) return { state: 'full' }
  return rowsOf<any>(res)[0] ? { state: 'new', today: n + 1 } : { state: 'known' }
}

export async function findAccessRequest(id: string): Promise<AccessRequest | null> {
  if (!/^\d{1,18}$/.test(id)) return null
  const sql = await db()
  const r = rowsOf<any>(await sql.query('select * from access_requests where id = $1::bigint', [id]))
  return r[0] ? requestFrom(r[0]) : null
}

export async function decideAccessRequest(id: string, status: 'approved' | 'declined'): Promise<void> {
  const sql = await db()
  await sql.query('update access_requests set status = $2, decided_at = now() where id = $1::bigint', [id, status])
}

export async function markInvited(id: string): Promise<void> {
  const sql = await db()
  await sql.query('update access_requests set invited_at = now() where id = $1::bigint', [id])
}

/** Everyone still waiting, including those past the end of the list below. */
export async function countWaiting(): Promise<number> {
  const sql = await db()
  return num(rowsOf<any>(await sql.query(`select count(*)::int as n from access_requests where status = 'pending'`))[0]?.n)
}

export async function listAccessRequests(): Promise<AccessRequest[]> {
  const sql = await db()
  const r = rowsOf<any>(
    await sql.query(`select * from access_requests order by (status = 'pending') desc, created_at desc limit 1000`)
  )
  return r.map(requestFrom)
}

// ── bug reports ───────────────────────────────────────────────────────────────

export interface BugReport {
  id: string
  email: string | null
  text: string
  page: string | null
  hand: string | null
  version: string | null
  browser: string | null
  createdAt: string
  doneAt: string | null
}

/**
 * Keep a report, unless this account sent `perDay` in the last 24 hours (null
 * for no limit): then nothing is written. Counted behind a lock per account.
 * `today` counts everyone's in the last day, this one included, up to `countTo`.
 */
export async function saveBugReport(
  r: { dataId: string } & Omit<BugReport, 'id' | 'createdAt' | 'doneAt'>,
  perDay: number | null,
  countTo: number
): Promise<{ saved: false } | { saved: true; today: number }> {
  const sql = await db()
  const id = asDataId(r.dataId)
  const [, res] = await sql.transaction([
    sql.query('select pg_advisory_xact_lock(hashtext($1))', [`bugs:${id}`]),
    sql.query(
      `insert into bug_reports (data_id, email, text, page, hand, version, browser)
       select $1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text
        where $8::int is null
           or (select count(*) from bug_reports where data_id = $1::text and created_at > now() - interval '1 day') < $8::int
       returning id`,
      [id, r.email, r.text, r.page, r.hand, r.version, r.browser, perDay]
    ),
  ])
  if (!rowsOf<any>(res)[0]) return { saved: false }
  const today = rowsOf<any>(
    await sql.query(
      `select count(*)::int as n from
         (select 1 from bug_reports where created_at > now() - interval '1 day' limit $1::int) t`,
      [countTo]
    )
  )
  return { saved: true, today: num(today[0]?.n) }
}

/** Open ones first, newest first. */
export async function listBugReports(): Promise<BugReport[]> {
  const sql = await db()
  const rows = rowsOf<any>(
    await sql.query(`select * from bug_reports order by (done_at is null) desc, created_at desc limit 500`)
  )
  return rows.map(r => ({
    id: String(r.id),
    email: r.email ?? null,
    text: r.text,
    page: r.page ?? null,
    hand: r.hand ?? null,
    version: r.version ?? null,
    browser: r.browser ?? null,
    createdAt: iso(r.created_at)!,
    doneAt: iso(r.done_at),
  }))
}

/** False when there is no such report. */
export async function setBugDone(id: string, done: boolean): Promise<boolean> {
  if (!/^\d{1,18}$/.test(id)) return false
  const sql = await db()
  const r = await sql.query(
    `update bug_reports set done_at = case when $2::boolean then now() else null end where id = $1::bigint returning id`,
    [id, done]
  )
  return rowsOf<any>(r).length > 0
}

// ── what the coach used ───────────────────────────────────────────────────────

export interface CoachUsage {
  model: string
  ownKey: boolean
  steps: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  costUsd: number | null
}

export async function recordCoachUsage(dataId: DataId, u: CoachUsage): Promise<void> {
  const sql = await db()
  await sql.query(
    `insert into coach_usage (data_id, model, own_key, steps, input, cache_read, cache_write, output, cost_usd)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [asDataId(dataId), u.model, u.ownKey, u.steps, u.input, u.cacheRead, u.cacheWrite, u.output, u.costUsd]
  )
}

// ── the overview ──────────────────────────────────────────────────────────────

/** Counts for one account in one calendar month (UTC, like the bills). */
export interface MonthUse {
  coachAnswers: number
  /** Answers on his key whose model has no price here. */
  coachUnpriced: number
  coachUsd: number
  solves: number
  solveMs: number
  gradedHands: number
  gradeMs: number
}

export interface AccountRow {
  email: string
  owner: boolean
  joinedAt: string
  lastActiveAt: string | null
  hands: number
  storedBytes: number
  /** Whether they have ever logged in. The account exists from the moment they are approved. */
  loggedIn: boolean
  /** The last upload that added something. `via` is null for the owner's sync script and for uploads before it was recorded. */
  lastUpload: { at: string; via: 'app' | 'site' | null } | null
  /** Hands in the grades the site shows. */
  gradedHands: number
  /** How storage and grades are kept apart. Not sent to the page. */
  dataId: string
  ownKey: boolean
  thisMonth: MonthUse
  lastMonth: MonthUse
}

export interface Overview {
  accounts: AccountRow[]
  databaseBytes: number
  /** When the first coach answer was recorded, or null when none has been. */
  coachSince: string | null
}

/** `m` is 0 for this month, 1 for last month; anything older is dropped. */
const MONTH = (col: string) =>
  `case when ${col} >= date_trunc('month', now() at time zone 'utc') at time zone 'utc' then 0 else 1 end`
const SINCE = `(date_trunc('month', now() at time zone 'utc') - interval '1 month') at time zone 'utc'`

export async function readOverview(): Promise<Overview> {
  await db()
  const sql = await adminDb(true)
  const q = async (text: string) => rowsOf<any>(await sql.query(text))
  const [users, hands, files, active, coach, solves, grades, size, since] = await Promise.all([
    q(`select u.email, u.data_id, u.is_owner, u.created_at, u.last_seen_at, k.data_id is not null as own_key
       from users u left join ai_keys k on k.data_id = u.data_id order by u.is_owner desc, u.created_at desc`),
    q(`select user_id, max((meta->>'hands')::int) filter (where name = 'data.json.gz') as hands,
              max((meta->>'hands')::int) filter (where name = 'analysis.json.gz') as graded,
              max(updated_at) filter (where name = 'history.json.gz') as uploaded_at,
              max(meta->>'via') filter (where name = 'history.json.gz') as via
       from payloads where name in ('data.json.gz', 'analysis.json.gz', 'history.json.gz') group by 1`),
    q(`select user_id, sum(bytes) as bytes from history_files group by 1`),
    // His own session is not re-checked daily, so "last active" is also read
    // from what an account leaves behind: an upload, a coach note, a solve.
    q(`select user_id, max(at) as at from (
         select user_id, max(updated_at) as at from payloads where name = 'data.json.gz' group by 1
         union all select user_id, max(updated_at) from coach_files group by 1
         union all select user_id, max(created_at) from solves group by 1
         union all select data_id, max(at) from coach_usage group by 1
       ) x group by 1`),
    q(`select data_id as user_id, ${MONTH('at')} as m, count(*) as n,
              coalesce(sum(cost_usd) filter (where not own_key), 0) as usd,
              count(*) filter (where not own_key and cost_usd is null) as unpriced
       from coach_usage where at >= ${SINCE} group by 1, 2`),
    q(`select user_id, ${MONTH('created_at')} as m, count(*) as n, coalesce(sum(case when jsonb_typeof(result->'ms') = 'number' then (result->>'ms')::double precision end), 0) as ms
       from solves where created_at >= ${SINCE} group by 1, 2`),
    q(`select user_id, ${MONTH('started_at')} as m, coalesce(sum(hands), 0) as n, coalesce(sum(ms), 0) as ms
       from grade_jobs where started_at >= ${SINCE} group by 1, 2`),
    q(`select pg_database_size(current_database()) as b`),
    q(`select min(at) as at from coach_usage`),
  ])
  const by = (rows: any[], id: string, m?: number) => rows.find(r => r.user_id === id && (m === undefined || num(r.m) === m))
  const month = (id: string, m: number): MonthUse => {
    const c = by(coach, id, m)
    const s = by(solves, id, m)
    const g = by(grades, id, m)
    return {
      coachAnswers: num(c?.n),
      coachUnpriced: num(c?.unpriced),
      coachUsd: num(c?.usd),
      solves: num(s?.n),
      solveMs: num(s?.ms),
      gradedHands: num(g?.n),
      gradeMs: num(g?.ms),
    }
  }
  return {
    accounts: users.map(u => {
      const h = by(hands, u.data_id)
      const seen = [iso(u.last_seen_at), iso(by(active, u.data_id)?.at)].filter((x): x is string => !!x).sort()
      return {
        email: u.email,
        owner: !!u.is_owner,
        joinedAt: iso(u.created_at)!,
        lastActiveAt: seen.at(-1) ?? null,
        hands: num(h?.hands),
        storedBytes: num(by(files, u.data_id)?.bytes),
        loggedIn: !!u.last_seen_at,
        lastUpload: h?.uploaded_at ? { at: iso(h.uploaded_at)!, via: h.via === 'app' || h.via === 'site' ? h.via : null } : null,
        gradedHands: num(h?.graded),
        dataId: u.data_id,
        ownKey: !!u.own_key,
        thisMonth: month(u.data_id, 0),
        lastMonth: month(u.data_id, 1),
      }
    }),
    databaseBytes: num(size[0]?.b),
    coachSince: iso(since[0]?.at),
  }
}
