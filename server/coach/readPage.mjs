// Fetching a page the player linked, without becoming a way into a private network.
//
// The coach runs on a server. A link is text anyone can write, so it must never
// make that server talk to itself or its neighbours: cloud machines answer
// questions on private addresses that no browser could ask. Three things have
// to hold, and checking the link's own text gives none of them:
//
//   - a public-looking name can point at a private address, so what is checked
//     is the address, and the connection goes to the address that was checked
//     (looking the name up twice lets the answer change in between);
//   - a public page can redirect to a private one, so redirects are followed by
//     hand and every step is checked again;
//   - a page can be endless, or unpack to something huge, so reading stops at a
//     limit instead of cutting after the download.
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import zlib from 'node:zlib'

const MAX_REDIRECTS = 5
const MAX_BYTES = 2_000_000
const TIMEOUT_MS = 15_000
/** Web pages only: a public host's mail or login port is not one. */
const PORTS = ['', '80', '443']

const blocked4 = new net.BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked4.addSubnet(address, prefix, 'ipv4')

// IPv6 the other way round: only the public range, less the parts of it that
// carry an IPv4 address inside (6to4, Teredo) or are not for use. Everything
// private, local or mapped from IPv4 sits outside 2000::/3.
const public6 = new net.BlockList()
public6.addSubnet('2000::', 3, 'ipv6')
const blocked6 = new net.BlockList()
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  blocked6.addSubnet(address, prefix, 'ipv6')

/** Whether an IP address is on the open internet. Anything unreadable is not. */
export function isPublicAddress(ip) {
  const family = net.isIP(ip)
  if (family === 4) return !blocked4.check(ip, 'ipv4')
  if (family === 6) return !ip.includes('%') && public6.check(ip, 'ipv6') && !blocked6.check(ip, 'ipv6')
  return false
}

export class PrivateAddressError extends Error {
  constructor() {
    super('That address is inside a private network, which is not a page.')
  }
}

/** One request. Resolves with the response still unread. */
function open(url, { signal, headers, resolve, isPublic }) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // A bare address is never looked up, so `lookup` below would not see it.
  if (net.isIP(host) && !isPublic(host)) return Promise.reject(new PrivateAddressError())

  // Node connects to exactly what this hands back. One private answer among
  // public ones refuses the lot: no honest site has one.
  const lookup = (name, opts, cb) =>
    resolve(name, { ...opts, all: true }, (err, found) => {
      if (err) return cb(err)
      if (!found.length || !found.every(a => isPublic(a.address))) return cb(new PrivateAddressError())
      return opts.all ? cb(null, found) : cb(null, found[0].address, found[0].family)
    })

  return new Promise((ok, fail) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, { signal, headers, lookup, agent: false }, ok)
    req.on('error', fail)
    // An answer that is not a page (101, say) can end the request with neither a
    // response nor an error. Nothing would ever settle, timeout included.
    req.on('close', () => fail(new Error('the connection closed without an answer')))
  })
}

/** The body as text, unpacked, stopping at `max` bytes. */
async function read(res, max) {
  const packed = String(res.headers['content-encoding'] ?? '').trim().toLowerCase()
  const unpack =
    packed === 'gzip' || packed === 'x-gzip' ? zlib.createGunzip()
    : packed === 'br' ? zlib.createBrotliDecompress()
    : packed === 'deflate' ? zlib.createInflate()
    : null
  if (unpack) res.on('error', err => unpack.destroy(err))
  const chunks = []
  let size = 0
  try {
    for await (const chunk of unpack ? res.pipe(unpack) : res) {
      chunks.push(chunk)
      size += chunk.length
      if (size >= max) break
    }
  } finally {
    res.destroy()
  }
  const bytes = Buffer.concat(chunks).subarray(0, max)
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers['content-type'] ?? '')?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

/**
 * Follow a link to its page.
 *
 * Returns { url, status, statusText, type, text }, where `text` is null unless
 * the answer was a success and `wants(type)` says it is worth reading. Throws
 * PrivateAddressError, or whatever stopped the connection.
 *
 * `resolve`, `isPublic` and `ports` are there for the tests, which have no internet.
 */
export async function readPage(
  link,
  { headers = {}, wants = () => true, max = MAX_BYTES, timeout = TIMEOUT_MS, ports = PORTS, resolve = dns.lookup, isPublic = isPublicAddress } = {}
) {
  const signal = AbortSignal.timeout(timeout)
  let url = new URL(link)
  for (let step = 0; ; step++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`it leads to ${url.protocol}, not a web page`)
    if (!ports.includes(url.port)) throw new Error(`port ${url.port} is not a web page's`)
    const res = await open(url, { signal, headers, resolve, isPublic })
    const status = res.statusCode
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.destroy()
      if (step >= MAX_REDIRECTS) throw new Error('it redirects too many times')
      url = new URL(res.headers.location, url)
      continue
    }
    const type = String(res.headers['content-type'] ?? '').toLowerCase()
    const good = status >= 200 && status < 300
    if (!good || !wants(type)) {
      res.destroy()
      return { url: url.href, status, statusText: res.statusMessage ?? '', type, text: null }
    }
    return { url: url.href, status, statusText: res.statusMessage ?? '', type, text: await read(res, max) }
  }
}
