// What an account other than the owner's may hold. Read by the upload route,
// which enforces it, and by the admin page, which shows how full each one is.

/** The whole raw history may not pass this. Env-overridable; the owner's has no cap. */
export const FRIEND_MAX_BYTES_DEFAULT = 5 * 1024 * 1024
export const friendMaxBytes = (): number => {
  const n = Number(process.env.SNAPFOLD_FRIEND_MAX_BYTES)
  return Number.isFinite(n) && n > 0 ? n : FRIEND_MAX_BYTES_DEFAULT
}
