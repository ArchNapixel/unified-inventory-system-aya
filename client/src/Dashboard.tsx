import { useEffect, useState } from 'react'
import { api, plural, type Item, useChanges } from './api'
import { AddItemButton } from './ItemTable'
import { secondaryButton } from './Modal'
import { inStock, isReady } from './units'

// Admin-only overview; the full item list and stock movements live on Overall Inventory.
export default function Dashboard() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')

  const changes = useChanges()
  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [changes])

  // In-stock items central can't release yet (a unit without a price, or a pack without its contents).
  const notReady = items?.filter((i) => inStock(i) && !isReady(i)).length ?? 0
  const stats = [
    { label: 'Items', value: items?.length },
    { label: 'Not ready to release', value: notReady },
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

      {notReady > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-700 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <p><span className="font-bold">{plural(notReady)} {notReady === 1 ? 'isn’t' : 'aren’t'} ready to release.</span> Set every unit’s price and what each pack holds before stock can go to a department.</p>
          <a href="#/inventory" className="font-semibold underline underline-offset-2">Go to Overall Inventory</a>
        </div>
      )}

      <dl className="grid gap-4 sm:grid-cols-2">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-navy-100 bg-white px-5 py-4">
            <dt className="text-sm text-slate-500">{s.label}</dt>
            <dd className="mt-1 font-display text-3xl font-bold tabular-nums">{items ? s.value!.toLocaleString('en-US') : '…'}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-sm"><a href="#/inventory" className="font-semibold text-blue-700 hover:underline">See all items and stock movements</a></p>
    </section>
  )
}
