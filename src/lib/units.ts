// App-wide display units (bb / chips / both), synced via localStorage.
import type { Currency } from './types'
import { useEffect, useState } from 'react'
import { fmtAmount } from './format'

export type Units = 'bb' | 'chips' | 'both'

const KEY = 'felt-units'
const EVT = 'felt-units-changed'

export function useUnits(): [Units, (u: Units) => void] {
  const [units, setLocal] = useState<Units>(() => {
    const v = localStorage.getItem(KEY)
    return v === 'chips' || v === 'both' ? v : 'bb'
  })
  useEffect(() => {
    const h = () => {
      const v = localStorage.getItem(KEY)
      setLocal(v === 'chips' || v === 'both' ? v : 'bb')
    }
    window.addEventListener(EVT, h)
    return () => window.removeEventListener(EVT, h)
  }, [])
  const set = (v: Units) => {
    try { localStorage.setItem(KEY, v) } catch { /* private mode */ }
    window.dispatchEvent(new Event(EVT))
  }
  return [units, set]
}

/**
 * Chips as big blinds *at that hand's blind level* — pass the hand's own bbSize
 * and the figure tracks the tournament, so 450 chips is 4.5bb early and 0.2bb
 * at the final table. Empty string when the blind size is unknown.
 */
export function fmtBB(chips: number, bbSize: number): string {
  if (!bbSize) return ''
  const v = chips / bbSize
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : String(Math.round(v * 100) / 100)}bb`
}

/** Format a chip amount in the chosen units. bbSize 0 → falls back to chips. */
export function fmtUnits(
  chips: number,
  bbSize: number,
  currency: Currency,
  units: Units
): string {
  const chipsStr = fmtAmount(chips, currency)
  if (!bbSize || units === 'chips') return chipsStr
  const bbStr = fmtBB(chips, bbSize)
  if (units === 'bb') return bbStr
  return `${bbStr} · ${chipsStr}`
}
