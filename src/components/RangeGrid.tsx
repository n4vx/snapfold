// The 13x13 preflop grid. Every chart in this app is rendered through it, so a
// range reads the same wherever it appears.
import { gridLabels } from '../lib/ranges'

interface Props {
  /** returns 'in' (gold), 'alt' (red) or null for each 169 label */
  classify: (label: string) => 'in' | 'alt' | null
  highlight?: string | null // label to outline (e.g. hero's current hand)
  /** Makes the squares buttons; the picked one is outlined via `highlight`. */
  onPick?: (label: string) => void
}

const LABELS = gridLabels()

export default function RangeGrid({ classify, highlight, onPick }: Props) {
  return (
    <div className="rgrid">
      {LABELS.flat().map(label => {
        const cls = classify(label)
        const isPair = label.length === 2
        const className = `cell${cls ? ' ' + cls : ''}${isPair ? ' pair' : ''}${highlight === label ? ' lit' : ''}`
        const style = highlight === label ? { outline: '2px solid var(--ink)', zIndex: 1 } : undefined
        return onPick ? (
          <button
            key={label}
            type="button"
            className={className}
            style={style}
            aria-pressed={highlight === label}
            onClick={() => onPick(label)}
          >
            {label}
          </button>
        ) : (
          <div key={label} className={className} style={style}>
            {label}
          </div>
        )
      })}
    </div>
  )
}
