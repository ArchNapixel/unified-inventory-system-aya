import { useState } from 'react'
import { settings } from './api'
import { field } from './Modal'

export type SerialRow = { id: string; serial: string; unit_id: string; item_id: string }

const maxShown = 500 // rows drawn at once; searching narrows a longer list

// Choose specific serial numbers from the ones in stock: search, tick one by one, or select everything shown.
export default function SerialPicker({ available, selected, onChange }: { available: SerialRow[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const [q, setQ] = useState('')
  const chosen = new Set(selected)
  const needle = q.trim().toUpperCase()
  const matching = available.filter((s) => s.serial.includes(needle))
  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter((x) => x !== id) : [...selected, id])
  const count = available.filter((s) => chosen.has(s.id)).length

  return (
    <div>
      <label className="block text-sm font-semibold">
        Search serial numbers
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={settings.max_search_length} autoComplete="off" className={`${field} font-mono uppercase`} />
      </label>
      <div className="my-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-slate-600"><span className="font-bold tabular-nums">{count.toLocaleString('en-US')}</span> of {available.length.toLocaleString('en-US')} selected</span>
        <span className="flex gap-3">
          <button type="button" onClick={() => onChange([...new Set([...selected, ...matching.map((s) => s.id)])])} disabled={!matching.length} className="font-semibold text-blue-700 hover:underline disabled:text-slate-400 disabled:no-underline">
            Select all shown ({matching.length.toLocaleString('en-US')})
          </button>
          <button type="button" onClick={() => onChange([])} disabled={!count} className="font-semibold text-blue-700 hover:underline disabled:text-slate-400 disabled:no-underline">Clear</button>
        </span>
      </div>
      <ul className="max-h-64 overflow-y-auto rounded-lg border border-navy-100 text-sm">
        {matching.slice(0, maxShown).map((s) => (
          <li key={s.id} className="border-t border-navy-100 first:border-t-0">
            <label className="flex items-center gap-2 px-3 py-1.5 hover:bg-navy-50/60">
              <input type="checkbox" checked={chosen.has(s.id)} onChange={() => toggle(s.id)} className="size-4" />
              <span className="font-mono">{s.serial}</span>
            </label>
          </li>
        ))}
        {!matching.length && <li className="px-3 py-4 text-center text-slate-500">{available.length ? 'No serial numbers match.' : 'No serial numbers in stock.'}</li>}
        {matching.length > maxShown && <li className="border-t border-navy-100 px-3 py-2 text-center text-slate-500">Showing the first {maxShown.toLocaleString('en-US')}. Search to narrow the list.</li>}
      </ul>
    </div>
  )
}
