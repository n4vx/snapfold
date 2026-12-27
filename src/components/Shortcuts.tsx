// The keyboard shortcuts, written down once.
//
// Shown in two places — the Settings page and the panel the rail's keyboard
// button opens — so it is one list. It describes the keys the replayer actually
// listens for (src/views/Replayer.tsx, its keydown handler); add a key there and
// it belongs here too, or this list quietly starts lying.

const KEYS: [string, string[]][] = [
  ['Step through actions', ['←', '→']],
  ['Switch hands', ['↑', '↓']],
  ['Previous or next decision', ['[', ']']],
  ['Find current decision', ['F']],
  ['Star a hand', ['S']],
  ['First or last action', ['Home', 'End']],
  ['Close the coach or a panel', ['Esc']],
  // Listened for by the coach's text box (views/Coach.tsx), in the panel and the popout.
  ['Dictate to the coach (start or stop)', ['⌘', '⇧', 'Space']],
]

export default function Shortcuts() {
  return (
    <dl className="keys">
      {KEYS.map(([what, keys]) => (
        <div key={what} className="keys-row">
          <dt>{what}</dt>
          <dd>
            {keys.map(k => (
              <kbd key={k}>{k}</kbd>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  )
}
