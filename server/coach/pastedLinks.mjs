// Which links the player himself put in the conversation.
//
// The coach may only open those. A page it reads is written by a stranger, and
// could ask it to open a second address with his notes in it; that address is in
// a tool result, never in a message he typed, so it is refused here in code
// rather than left to the model's judgement.

const textOf = content =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter(p => p?.type === 'text').map(p => p.text).join('\n')
      : ''

const href = raw => {
  try {
    const u = new URL(raw)
    u.hash = ''
    return u.href
  } catch {
    return null
  }
}

/** True when `url` appears in a message he typed. A link pasted without https:// counts. */
export function pastedByPlayer(url, messages) {
  const want = href(url)
  if (!want) return false
  for (const m of messages ?? []) {
    if (m?.role !== 'user') continue
    for (const word of textOf(m.content).split(/[\s<>"'`«»“”‘’]+|\]\(/)) {
      if (!word.includes('.')) continue
      const forms = [word]
      for (let w = word; /[).,;:!?\]*]$/.test(w) && forms.length < 8; ) forms.push((w = w.slice(0, -1)))
      for (let w of forms) {
        w = w.replace(/^[(\[*]+/, '')
        if (/^https?:\/\//i.test(w) ? href(w) === want : href(`https://${w}`) === want || href(`http://${w}`) === want) return true
      }
    }
  }
  return false
}
