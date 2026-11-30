import { useEffect, useState, type FormEvent } from 'react'

type Item = { id: number; name: string; sku: string | null; quantity: number }

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { headers: { 'Content-Type': 'application/json' }, ...init })
  const body = await res.json()
  if (!res.ok) throw new Error(body.error ?? 'Request failed')
  return body
}

export default function App() {
  const [items, setItems] = useState<Item[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    try {
      const item = await api<Item>('/items', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) })
      setItems([item, ...items])
      form.reset()
      setError('')
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function remove(id: number) {
    try {
      await api(`/items/${id}`, { method: 'DELETE' })
      setItems(items.filter((i) => i.id !== id))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="mb-6 text-2xl font-semibold">Inventory</h1>

      <form onSubmit={add} className="mb-6 flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-sm">
          Name
          <input name="name" required className="rounded border px-2 py-1" />
        </label>
        <label className="flex flex-col text-sm">
          SKU
          <input name="sku" className="rounded border px-2 py-1" />
        </label>
        <label className="flex flex-col text-sm">
          Quantity
          <input name="quantity" type="number" min={0} defaultValue={0} className="w-24 rounded border px-2 py-1" />
        </label>
        <button className="rounded bg-gray-900 px-4 py-1.5 text-white hover:bg-gray-700">Add item</button>
      </form>

      {error && <p className="mb-4 text-red-600">{error}</p>}

      <table className="w-full text-left text-sm">
        <thead className="border-b text-gray-500">
          <tr><th className="py-2">Name</th><th>SKU</th><th className="text-right">Qty</th><th /></tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} className="border-b">
              <td className="py-2">{i.name}</td>
              <td>{i.sku ?? '—'}</td>
              <td className="text-right tabular-nums">{i.quantity}</td>
              <td className="text-right">
                <button onClick={() => { if (confirm(`Delete "${i.name}"?`)) remove(i.id) }} className="text-red-600 hover:underline">
                  Delete
                </button>
              </td>
            </tr>
          ))}
          {items.length === 0 && (
            <tr><td colSpan={4} className="py-6 text-center text-gray-500">No items yet. Add your first one above.</td></tr>
          )}
        </tbody>
      </table>
    </main>
  )
}
