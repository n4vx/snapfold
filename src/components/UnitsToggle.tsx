// bb / chips / both, remembered across the app. See lib/units.ts.
import { useUnits, type Units } from '../lib/units'

const OPTIONS: { key: Units; label: string }[] = [
  { key: 'bb', label: 'bb' },
  { key: 'chips', label: 'chips' },
  { key: 'both', label: 'both' },
]

export default function UnitsToggle() {
  const [units, setUnits] = useUnits()
  return (
    <span className="units-toggle">
      {OPTIONS.map(o => (
        <button
          key={o.key}
          className={`btn${units === o.key ? ' on' : ''}`}
          onClick={() => setUnits(o.key)}
          title="Show amounts in big blinds, chips, or both"
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}
