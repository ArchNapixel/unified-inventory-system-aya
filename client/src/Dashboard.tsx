import { useEffect, useState } from 'react'
import { api, plural, settings, type Item } from './api'
import { AddItemButton } from './ItemTable'
import { secondaryButton } from './Modal'
import { isLow, needsPrice } from './units'

// Admin-only overview; the full item list and stock movements live on Overall Inventory.
export default function Dashboard() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  const unpriced = items?.filter(needsPrice).length ?? 0
  const stats = [
    { label: 'Items', value: items?.length },
    { label: `Low stock (${settings.low_stock_level.toLocaleString('en-US')} or fewer)`, value: items?.filter((i) => isLow(i, settings.low_stock_level)).length },
    { label: 'Need a price', value: unpriced },
  ]

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Master Dashboard</h1>
        <div className="flex flex-wrap gap-3">
          <a href="#/departments/new" className={`inline-flex items-center gap-2 bg-white ${secondaryButton}`}>
            <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
            Add department
          </a>
          <AddItemButton />
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {unpriced > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-amber-700 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <p><span className="font-bold">{plural(unpriced)} need{unpriced === 1 ? 's' : ''} a price</span> for at least one unit. An unpriced unit can’t be released to a department.</p>
          <a href="#/inventory" className="font-semibold underline underline-offset-2">Go to Overall Inventory</a>
        </div>
      )}

      <dl className="grid gap-4 sm:grid-cols-3">
        {stats.map((s) => (
          <div key={s.label} className="border border-navy-100 bg-white px-5 py-4">
            <dt className="text-sm text-slate-500">{s.label}</dt>
            <dd className="mt-1 font-display text-3xl font-bold tabular-nums">{items ? s.value!.toLocaleString('en-US') : '…'}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-sm"><a href="#/inventory" className="font-semibold text-blue-700 hover:underline">See all items and stock movements</a></p>
    </section>
  )
}
