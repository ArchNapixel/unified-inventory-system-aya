import { useEffect, useState } from 'react'
import { api, type Item, type Session } from './api'

export default function Dashboard({ session }: { session: Session }) {
  const [items, setItems] = useState<Item[] | null>(null)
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

  const isAdmin = session.role === 'admin'

  return (
    <section>
      <div className="mb-4 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Master Dashboard</h1>
          <p className="text-sm text-slate-500">{items ? `${items.length} item${items.length === 1 ? '' : 's'}` : 'Loading…'}</p>
        </div>
        <a href="#/supply-in" className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white hover:bg-sky-600 focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:outline-none">
          Add item
        </a>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-xl border border-sky-100 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-sky-100 bg-sky-50/60 text-slate-500">
            <tr>
              <th className="px-4 py-2 font-medium">ID</th>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Product code</th>
              <th className="px-4 py-2 text-right font-medium">Qty</th>
              <th className="px-4 py-2 font-medium">Added by</th>
              <th className="px-4 py-2 font-medium">Date added</th>
              {isAdmin && <th className="px-4 py-2"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {items?.map((i) => (
              <tr key={i.id} className="border-b border-sky-50 last:border-0">
                <td className="px-4 py-2 font-mono text-xs text-slate-400" title={i.id}>{i.id.slice(0, 8)}</td>
                <td className="px-4 py-2">{i.name}</td>
                <td className="px-4 py-2 text-slate-500">{i.product_code ?? '—'}</td>
                <td className="px-4 py-2 text-right tabular-nums">{i.quantity}</td>
                <td className="px-4 py-2">{i.added_by?.username ?? '—'}</td>
                <td className="px-4 py-2 whitespace-nowrap text-slate-500">{new Date(i.created_at).toLocaleString()}</td>
                {isAdmin && (
                  <td className="px-4 py-2 text-right">
                    <button onClick={() => remove(i)} className="text-red-600 hover:underline">Delete</button>
                  </td>
                )}
              </tr>
            ))}
            {items?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                  No items yet. <a href="#/supply-in" className="text-sky-600 hover:underline">Add your first item</a> in Supply In.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
