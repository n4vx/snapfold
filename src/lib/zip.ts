// Reading the .txt files out of a zip, in the browser, with no dependency.
//
// Only what an exported history needs: the file list at the end of the zip, and
// plain or deflated entries. The browser's own DecompressionStream does the
// inflating.
//
// A zip is a file from outside, so it is not believed:
//   - entries are unpacked one at a time, when asked for, and unpacking stops as
//     soon as one passes the size it declared. A small zip that unpacks to
//     gigabytes stops there instead of filling the memory.
//   - names are split into folders and used only to work out an account and a
//     file name. One that climbs (`..`) or starts at a root is ignored.

const MAX_ZIP = 300_000_000
const MAX_ENTRY = 20_000_000
const MAX_TOTAL = 1_000_000_000
const HEAD_BYTES = 65_536

export interface ZipText {
  /** Folder names, then the file name. */
  path: string[]
  /** Unpacked size in bytes, as the zip declares it; text() fails if it is wrong. */
  size: number
  /** The first part of the file. */
  head(): Promise<string>
  text(): Promise<string>
}

const DAMAGED = 'That zip is damaged or incomplete. Make it again, or drop the folder instead.'

/** Every .txt in the zip. Nothing is unpacked until head() or text() is called. */
export async function readZip(file: Blob): Promise<ZipText[]> {
  if (file.size > MAX_ZIP) throw new Error('That zip is too big. Zip only your Winamax accounts folder.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(bytes.buffer)
  try {
    return list(bytes, view)
  } catch (e) {
    // Reading past the end of a cut-off file.
    if (e instanceof RangeError) throw new Error(DAMAGED)
    throw e
  }
}

function list(bytes: Uint8Array<ArrayBuffer>, view: DataView): ZipText[] {
  // The end record is the last thing in the file, behind a comment of up to 64 KB.
  let end = bytes.length - 22
  const lowest = Math.max(0, end - 65_535)
  while (end >= lowest && !(view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length)) end--
  if (end < lowest) throw new Error(DAMAGED)
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (count === 0xffff || at === 0xffffffff) throw new Error('That zip is too big. Zip only your Winamax accounts folder.')

  const out: ZipText[] = []
  let total = 0
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED)
    const flags = view.getUint16(at + 8, true)
    const method = view.getUint16(at + 10, true)
    const packed = view.getUint32(at + 20, true)
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const path = safePath(decodeName(bytes.subarray(at + 46, at + 46 + nameLength)))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    if (!path) continue
    if (flags & 1) throw new Error('That zip has a password. Make one without, or drop the folder instead.')
    if (method !== 0 && method !== 8) throw new Error('That zip uses a format this page cannot read. Drop the folder instead.')
    total += size
    if (size > MAX_ENTRY || total > MAX_TOTAL) throw new Error('That zip is too big. Zip only your Winamax accounts folder.')

    const unpack = (limit: number) => {
      if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw new Error(DAMAGED)
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      if (start + packed > bytes.length) throw new Error(DAMAGED)
      return read(bytes.subarray(start, start + packed), method === 8, limit)
    }
    out.push({
      path,
      size,
      head: async () => new TextDecoder().decode((await unpack(Math.min(size, HEAD_BYTES))).bytes),
      text: async () => {
        const r = await unpack(size)
        if (r.more || r.bytes.length !== size) throw new Error(DAMAGED)
        return new TextDecoder().decode(r.bytes)
      },
    })
  }
  return out
}

/**
 * macOS writes UTF-8 names without setting the flag that says so, so the flag is
 * not consulted: UTF-8 when it reads as UTF-8. NFC, because the name is part of a
 * file's identity and must match the one a dropped folder gives.
 */
function decodeName(raw: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw).normalize('NFC')
  } catch {
    return new TextDecoder('latin1').decode(raw)
  }
}

/** The name as folders + file, or null for anything that is not a plain .txt path. */
function safePath(name: string): string[] | null {
  const path = name.split(/[/\\]/)
  const file = path[path.length - 1]
  if (!file.endsWith('.txt') || file.startsWith('._') || path[0] === '__MACOSX') return null
  if (/^[a-z]:/i.test(name) || name.includes('\0') || path.some(p => p === '' || p === '.' || p === '..')) return null
  return path
}

/** Up to `limit` bytes out, and whether there was more. */
async function read(packed: Uint8Array<ArrayBuffer>, deflated: boolean, limit: number) {
  if (!deflated) return { bytes: packed.subarray(0, limit), more: packed.length > limit }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot open zips. Unzip it and drop the folder instead.')
  }
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const out = new Uint8Array(limit)
  let n = 0
  for (;;) {
    let step
    try {
      step = await reader.read()
    } catch {
      throw new Error(DAMAGED)
    }
    if (step.done) return { bytes: out.subarray(0, n), more: false }
    const room = limit - n
    out.set(step.value.subarray(0, room), n)
    n += Math.min(room, step.value.length)
    if (step.value.length > room) {
      await reader.cancel().catch(() => {})
      return { bytes: out, more: true }
    }
  }
}
