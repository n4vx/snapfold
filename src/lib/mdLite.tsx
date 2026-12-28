// Just enough markdown for what the coach writes.
//
// Both the coach and the session review emit markdown, and both used to render
// it as literal text — so a sentence the model bolded for emphasis arrived as
// `**at 70bb+ effective**`, which reads as a bug rather than as emphasis. The
// coach bolds the rule it wants followed, so it was the one line that mattered
// most, printed worst.
//
// A renderer, not a parser: headings, bullets, bold, italic and inline code, and
// nothing else. Deliberately not a markdown library — this is a local app with
// eight runtime dependencies and the model's output is a known, narrow dialect.
// Anything unrecognised falls through as the text it is, which is the correct
// failure for a coach that occasionally writes a stray asterisk.
import { Fragment, type ReactNode } from 'react'

/** Draws `[#96](hand:<id>)`, which only lib/handMentions.ts writes. */
export type HandRenderer = (id: string, label: string) => ReactNode

/** Bold, italic, code and hand links, applied inside one line. */
function inline(text: string, keyBase: string, hand?: HandRenderer): ReactNode[] {
  const out: ReactNode[] = []
  // One pass over the three forms, longest delimiter first so ** never loses to *.
  const re = /(\[#\d+\]\(hand:[^)\s]+\)|\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|(?<![\w*])\*(?!\s)[^*\n]+?(?<!\s)\*(?![\w*]))/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    const key = `${keyBase}-${i++}`
    const link = /^\[(#\d+)\]\(hand:([^)\s]+)\)$/.exec(tok)
    if (link) out.push(<Fragment key={key}>{hand ? hand(decodeURIComponent(link[2]), link[1]) : link[1]}</Fragment>)
    else if (tok.startsWith('**') || tok.startsWith('__'))
      out.push(<strong key={key}>{inline(tok.slice(2, -2), key, hand)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={key}>{tok.slice(1, -1)}</code>)
    else out.push(<em key={key}>{inline(tok.slice(1, -1), key, hand)}</em>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * Render a markdown-ish block.
 *
 * Blank lines separate paragraphs; `#`-prefixed lines are headings; `-`/`*`
 * prefixed lines are list items. Line breaks inside a paragraph are preserved,
 * because the coach uses them to lay out a rule and its evidence.
 */
export function Markdown({ text, className, hand }: { text: string; className?: string; hand?: HandRenderer }): ReactNode {
  const blocks: ReactNode[] = []
  const lines = String(text ?? '').split('\n')

  let para: string[] = []
  let list: string[] = []

  const flushPara = () => {
    if (!para.length) return
    const key = `p${blocks.length}`
    blocks.push(
      <p key={key}>
        {para.map((l, i) => (
          <span key={i}>
            {i > 0 && <br />}
            {inline(l, `${key}-${i}`, hand)}
          </span>
        ))}
      </p>
    )
    para = []
  }
  const flushList = () => {
    if (!list.length) return
    const key = `u${blocks.length}`
    blocks.push(
      <ul key={key}>
        {list.map((l, i) => (
          <li key={i}>{inline(l, `${key}-${i}`, hand)}</li>
        ))}
      </ul>
    )
    list = []
  }
  const flush = () => {
    flushPara()
    flushList()
  }

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line)

    if (!line.trim()) {
      flush()
      continue
    }
    if (heading) {
      flush()
      const key = `h${blocks.length}`
      // Levels collapse to two: the model's ## and ### are both "a heading" here,
      // and honouring four sizes in a chat bubble looks like a stylesheet bug.
      const H = heading[1].length <= 2 ? 'h4' : 'h5'
      blocks.push(<H key={key}>{inline(heading[2], key, hand)}</H>)
      continue
    }
    if (bullet) {
      flushPara()
      list.push(bullet[1])
      continue
    }
    // A continuation line under a bullet belongs to that bullet, not to a new
    // paragraph — the coach indents evidence under the rule it supports.
    if (list.length && /^\s{2,}\S/.test(raw)) {
      list[list.length - 1] += ` ${line.trim()}`
      continue
    }
    flushList()
    para.push(line)
  }
  flush()

  return <div className={className}>{blocks}</div>
}
