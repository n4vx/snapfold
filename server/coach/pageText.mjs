// A web page's HTML, as text the coach can read.
//
// One pass with indexOf rather than a chain of patterns: a page is written by a
// stranger, and patterns like /<!--[\s\S]*?-->/ take minutes on a couple of
// megabytes of unclosed "<!--", with the whole process stopped meanwhile and no
// timeout able to interrupt it.

/** The named entities a French page actually uses. Anything else stays as written. */
const ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', auml: 'ä',
  icirc: 'î', iuml: 'ï', ocirc: 'ô', ouml: 'ö', ugrave: 'ù', ucirc: 'û', uuml: 'ü', ccedil: 'ç',
  Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç', oelig: 'œ', laquo: '«', raquo: '»',
  hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', euro: '€', deg: '°', copy: '©',
}

const HIDDEN = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe'])
const BLOCK = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'section', 'article', 'blockquote', 'dd', 'dt'])

/** Lower case for A–Z only, so every position still matches the original. */
const lower = s => s.replace(/[A-Z]+/g, m => m.toLowerCase())

const point = n => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ')

const decode = s =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, dec, hex, name) =>
    dec ? point(+dec) : hex ? point(parseInt(hex, 16)) : ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole
  )

/** Scripts and styles gone, block tags to line breaks. */
export function htmlToText(html) {
  const low = lower(html)
  const out = []
  /** Hidden tags already known to have no closing tag ahead: never search twice. */
  const unclosed = new Set()
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt < 0) break
    out.push(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end < 0 ? html.length : end + 3
      out.push(' ')
      continue
    }
    const tag = /^<(\/?)([a-z][a-z0-9]*|[!?])/.exec(low.slice(lt, lt + 24))
    if (!tag) {
      out.push('<') // "a < b", not markup
      i = lt + 1
      continue
    }
    const gt = html.indexOf('>', lt)
    if (gt < 0) {
      i = html.length
      break
    }
    i = gt + 1
    const [, closing, name] = tag
    if (!closing && HIDDEN.has(name) && !unclosed.has(name)) {
      const end = low.indexOf(`</${name}`, i)
      if (end < 0) unclosed.add(name)
      else i = end
    }
    out.push(name === 'br' || (closing && BLOCK.has(name)) ? '\n' : ' ')
  }
  out.push(html.slice(i))
  return decode(out.join(''))
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

/** What the page calls itself, or ''. */
export function titleOf(html) {
  const low = lower(html)
  const at = low.indexOf('<title')
  const from = at < 0 ? -1 : html.indexOf('>', at)
  const to = from < 0 ? -1 : low.indexOf('</title', from)
  return to < 0 ? '' : decode(html.slice(from + 1, to)).replace(/\s+/g, ' ').trim().slice(0, 300)
}
