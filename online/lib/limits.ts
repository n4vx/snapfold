// What an account other than the owner's may hold. Read by the upload route,
// which enforces it, and by the admin page, which shows how full each one is.
// The owner's account has none of these limits.

/** The whole raw history may not pass this. Env-overridable; the owner's has no cap. */
export const FRIEND_MAX_BYTES_DEFAULT = 5 * 1024 * 1024
export const friendMaxBytes = (): number => {
  const n = Number(process.env.SNAPFOLD_FRIEND_MAX_BYTES)
  return Number.isFinite(n) && n > 0 ? n : FRIEND_MAX_BYTES_DEFAULT
}

/** Files in one account, empty ones included: they cost storage and reading too. A real one averages 30 KB. */
export const FRIEND_MAX_FILES = 4_000

/**
 * Uploads (batches of new or changed files) from one account per UTC day: each
 * one rebuilds its whole history. A first upload is two or three, a sync one.
 */
export const FRIEND_UPLOADS_PER_DAY = 200

/**
 * Server time spent grading one account's hands per UTC day. A first upload
 * takes about twenty minutes and at most fifty (gradeRun.ts, MAX_CONTINUATIONS);
 * the rest is for sessions sent again while they are being played.
 */
export const FRIEND_GRADE_MS_PER_DAY = 90 * 60_000
