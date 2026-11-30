import { useEffect, useState } from 'react'
import { api, plural, type Item, type Session } from './api'
import ItemTable, { AddItemButton } from './ItemTable'
import { secondaryButton } from './Modal'

export default function Dashboard({ session }: { session: Session }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  async function remove(item: Item) {
    if (!confirm(`Delete "${item.name}"? This can’t be undone.`)) return
    try {
      await api(`/items/${item.id}`, { method: 'DELETE' })
      setItems((list) => list?.filter((i) => i.id !== item.id) ?? null)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const q = query.trim().toLowerCase()
  const shown = items && items.filter((i) => !q || [i.name, i.product_code, i.added_by?.username].some((v) => v?.toLowerCase().includes(q)))

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Master Dashboard</h1>
          <p className="mt-1 text-sm text-slate-500">{items ? plural(items.length) : 'Loading…'}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {session.role === 'admin' && (
            <a href="#/departments/new" className={`mt-2 inline-flex items-center gap-2 bg-white ${secondaryButton}`}>
              <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
              Add department
            </a>
          )}
          <AddItemButton />
        </div>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="min-w-0 flex-1 basis-72">
          <span className="sr-only">Search items</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, code or user"
            className="w-full rounded-sm border border-slate-400 bg-white px-4 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-200"
          />
        </label>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <ItemTable
        items={shown}
        onDelete={session.role === 'admin' ? remove : undefined}
        empty={items?.length
          ? <>No items match “{query.trim()}”. <button onClick={() => setQuery('')} className="font-semibold text-blue-700 hover:underline">Clear search</button></>
          : <>No items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</>}
      />

      {items && items.length > 0 && <p className="mt-6 text-sm text-slate-500">Showing {shown!.length.toLocaleString()} of {plural(items.length)}</p>}
    </section>
  )
}
