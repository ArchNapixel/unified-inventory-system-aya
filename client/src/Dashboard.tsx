import { useEffect, useState } from 'react'
import { api, type Item, type Session } from './api'

const LOW_STOCK = 10

const plural = (n: number) => `${n.toLocaleString()} item${n === 1 ? '' : 's'}`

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
  const shown = items?.filter((i) => !q || [i.name, i.product_code, i.added_by?.username].some((v) => v?.toLowerCase().includes(q))) ?? []
  const isAdmin = session.role === 'admin'
  const cell = 'px-4 py-3.5'

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Master Dashboard</h1>
          <p className="mt-1 text-sm text-slate-500">{items ? plural(items.length) : 'Loading…'}</p>
        </div>
        <a href="#/supply-in" className="mt-2 inline-flex items-center gap-2 rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
          Add item
        </a>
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
        <p className="text-sm text-slate-500">Low stock is {LOW_STOCK} or fewer units</p>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>ID</th>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} font-bold`}>Product code</th>
              <th className={`${cell} text-right font-bold`}>Qty</th>
              <th className={`${cell} font-bold`}>Added by</th>
              <th className={`${cell} font-bold`}>Date added</th>
              {isAdmin && <th className={cell}><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.id} className="border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-mono text-xs text-slate-500`} title={i.id}>{i.id.slice(0, 8)}</td>
                <td className={`${cell} font-bold`}>{i.name}</td>
                <td className={`${cell} font-mono text-[13px]`}>{i.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {i.quantity <= LOW_STOCK && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{i.quantity.toLocaleString()}</span>
                </td>
                <td className={cell}>{i.added_by?.username ?? '—'}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{new Date(i.created_at).toLocaleDateString('en-CA')}</td>
                {isAdmin && (
                  <td className={`${cell} text-right`}>
                    <button onClick={() => remove(i)} className="text-red-700 hover:underline">Delete</button>
                  </td>
                )}
              </tr>
            ))}
            {items && shown.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-slate-500">
                  {items.length === 0
                    ? <>No items yet. <a href="#/supply-in" className="font-semibold text-blue-700 hover:underline">Add your first item</a> in Supply In.</>
                    : <>No items match “{query.trim()}”. <button onClick={() => setQuery('')} className="font-semibold text-blue-700 hover:underline">Clear search</button></>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {items && items.length > 0 && <p className="mt-6 text-sm text-slate-500">Showing {shown.length.toLocaleString()} of {plural(items.length)}</p>}
    </section>
  )
}
