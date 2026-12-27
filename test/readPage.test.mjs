// The coach's link reader must not be a way into the network it runs in.
//
// No internet here: a small server on this machine stands in for the public
// web, and `resolve` / `isPublic` say which names lead where.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import zlib from 'node:zlib'
import { htmlToText, titleOf } from '../server/coach/pageText.mjs'
import { isPublicAddress, PrivateAddressError, readPage } from '../server/coach/readPage.mjs'

let server, odd, port
const hits = []
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url)
    const to = req.url.startsWith('/to?') ? decodeURIComponent(req.url.slice(4)) : null
    if (to) return res.writeHead(302, { location: to }).end()
    if (req.url === '/loop') return res.writeHead(302, { location: '/loop' }).end()
    if (req.url === '/missing') return res.writeHead(404).end('no')
    if (req.url === '/image') return res.writeHead(200, { 'content-type': 'image/png' }).end('png')
    if (req.url === '/bomb') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
      return res.end(zlib.gzipSync(Buffer.alloc(20_000_000, 97)))
    }
    if (req.url === '/endless') {
      res.writeHead(200, { 'content-type': 'text/html' })
      const more = () => { while (!res.destroyed && res.write('x'.repeat(65536))); }
      res.on('drain', more)
      return more()
    }
    if (req.url === '/hang') return res.writeHead(200, { 'content-type': 'text/html' }).write('start')
    res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' }).end(Buffer.from('<p>r\u00e8gles</p>', 'latin1'))
  })
  // Answers the connection, but with something that is not a page.
  odd = net.createServer(s => { s.on('error', () => {}); s.once('data', () => s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n')) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  await new Promise(r => odd.listen(0, '127.0.0.1', r))
  port = server.address().port
  web.ports.push(String(port), String(odd.address().port))
})
after(() => { server.closeAllConnections(); server.close(); odd.close() })

const NAMES = {
  'page.test': ['127.0.0.1'],
  'inside.test': ['10.0.0.5'],
  'inside6.test': ['fd00::5'],
  'mixed.test': ['127.0.0.1', '192.168.1.1'],
}
const resolve = (name, opts, cb) =>
  NAMES[name] ? cb(null, NAMES[name].map(address => ({ address, family: address.includes(':') ? 6 : 4 }))) : cb(new Error('not found'))
const web = { ports: ['', '80', '443'], resolve, isPublic: ip => ip === '127.0.0.1' || isPublicAddress(ip) }
const at = (path, host = 'page.test') => `http://${host}:${port}${path}`

test('private, local and disguised addresses are not public', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'fe80::1%en0', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:a00:1', '64:ff9b::a00:1', '2002:a00:1::', '2001:0:1::', '2001:db8::1', 'nonsense', '',
  ]) assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of ['1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '2a00:1450:4007::1'])
    assert.equal(isPublicAddress(ip), true, ip)
})

test('an ordinary page is read, in its own alphabet', async () => {
  const page = await readPage(at('/'), web)
  assert.equal(page.status, 200)
  assert.equal(page.text, '<p>règles</p>')
})

test('a redirect to another public page is followed, and says where it ended', async () => {
  const page = await readPage(at(`/to?${encodeURIComponent('/rules')}`), web)
  assert.equal(page.url, at('/rules'))
})

test('a name that resolves to a private address is refused before any connection', async () => {
  for (const host of ['inside.test', 'inside6.test', 'mixed.test']) {
    const seen = hits.length
    await assert.rejects(readPage(at('/', host), web), PrivateAddressError, host)
    assert.equal(hits.length, seen, `${host} was contacted`)
  }
})

test('a private address written any way is refused', async () => {
  for (const host of ['127.0.0.1', '2130706433', '0x7f.1', '0177.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', '169.254.169.254'])
    await assert.rejects(readPage(at('/', host), { resolve, ports: web.ports }), PrivateAddressError, host)
})

test('a redirect into the private network is refused', async () => {
  for (const to of ['http://inside.test/', 'http://169.254.169.254/latest/', 'http://[fd00::1]/', 'http://[::ffff:10.0.0.1]/'])
    await assert.rejects(readPage(at(`/to?${encodeURIComponent(to)}`), web), PrivateAddressError, to)
  await assert.rejects(readPage(at(`/to?${encodeURIComponent('file:///etc/passwd')}`), web), /not a web page/)
})

test('redirects stop somewhere', async () => {
  await assert.rejects(readPage(at('/loop'), web), /too many times/)
})

test('reading stops at the limit, however long the page or its unpacked size', async () => {
  for (const path of ['/endless', '/bomb']) {
    const page = await readPage(at(path), { ...web, max: 100_000 })
    assert.equal(page.text.length, 100_000, path)
  }
})

test('a page that never finishes is given up on', async () => {
  await assert.rejects(readPage(at('/hang'), { ...web, timeout: 200 }))
})

test('an error page or a picture is reported, not read', async () => {
  assert.deepEqual(await readPage(at('/missing'), web).then(p => [p.status, p.text]), [404, null])
  const image = await readPage(at('/image'), { ...web, wants: t => /html/.test(t) })
  assert.deepEqual([image.type, image.text], ['image/png', null])
})

test('an answer that is not a page ends, rather than waiting for ever', async () => {
  await assert.rejects(readPage(`http://page.test:${odd.address().port}/`, { ...web, timeout: 5000 }), /closed without an answer/)
})

test('only the web ports of a public host are contacted', async () => {
  await assert.rejects(readPage('http://page.test:25/', { ...web, ports: undefined }), /port 25/)
})

test('a page becomes readable text', () => {
  const html = '<html><head><title>R&egrave;gles &amp; prix</title><style>p{}</style></head><body><!-- x --><h1>Escape</h1><SCRIPT>bad()</SCRIPT>' +
    '<p>5 &lt; 6 et 2 < 3<br>co&ucirc;t&nbsp;: 2&euro; &#233;t&#xe9; &bogus; &#99999999;</p></body></html>'
  assert.equal(titleOf(html), 'Règles & prix')
  assert.equal(htmlToText(html), 'Règles & prix Escape\n5 < 6 et 2 < 3\ncoût : 2€ été &bogus; &#99999999;')
})

test('a hostile page cannot stop the process while it is being read', () => {
  const started = Date.now()
  for (const bit of ['<!--', '<title>', '<script>', '<', '<a', '\r', ' \n', '&#', '<svg></', '<p'])
    { const page = bit.repeat(2_000_000 / bit.length); htmlToText(page); titleOf(page) }
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started}ms`)
})
