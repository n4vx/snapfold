// Which rules graded this tournament, and a way to bring it up to date.
//
// Grades are no longer redone when the rules change (src/lib/gradingVersion.ts):
// a tournament keeps the grades it was given, and this says which version gave
// them. Older ones get a Regrade button, which regrades only these files.
// Deliberately plain — the whole app is being redesigned.
import { useState } from 'react'
import { changesSince, GRADING_VERSION, isOlderGrading } from '../lib/gradingVersion'
import { regradeFiles } from '../lib/api'

export default function GradingTag({ version, files }: { version: string | null; files: string[] }) {
  const [state, setState] = useState<{ busy: boolean; done: number; total: number; error: string | null }>({
    busy: false,
    done: 0,
    total: 0,
    error: null,
  })
  // Nothing stored yet: there is no grading to describe.
  if (!version) return null
  const older = isOlderGrading(version)

  if (!older) {
    return (
      <span className="muted small" title="Graded with the current rules">
        grading {version}
      </span>
    )
  }

  const regrade = async () => {
    setState({ busy: true, done: 0, total: 0, error: null })
    try {
      await regradeFiles(files, p => setState(s => ({ ...s, done: p.done, total: p.total })))
      setState({ busy: false, done: 0, total: 0, error: null })
    } catch (e: any) {
      setState({ busy: false, done: 0, total: 0, error: String(e?.message ?? e) })
    }
  }

  return (
    <span className="small" style={{ color: 'var(--warn)' }} title={['What changed since:', ...changesSince(version)].join('\n')}>
      grading {version} · current is {GRADING_VERSION}{' '}
      <button type="button" className="btn small" disabled={state.busy} onClick={regrade}>
        {state.busy ? (state.total ? `Regrading… ${state.done}/${state.total}` : 'Regrading…') : 'Regrade'}
      </button>
      {state.error && <span style={{ color: 'var(--neg)' }}> {state.error}</span>}
    </span>
  )
}
