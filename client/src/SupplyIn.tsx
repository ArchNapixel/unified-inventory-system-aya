import { useState, type FormEvent } from 'react'
import { post, type Item } from './api'

export default function SupplyIn() {
  const [error, setError] = useState('')
  const [added, setAdded] = useState('')
  const [busy, setBusy] = useState(false)

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    setBusy(true)
    setError('')
    try {
      const item = await post<Item>('/items', Object.fromEntries(new FormData(form)))
      setAdded(item.name)
      form.reset()
      form.querySelector('input')?.focus()
    } catch (err) {
      setAdded('')
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const input = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2.5 font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'

  return (
    <section className="max-w-xl">
      <h1 className="font-display text-4xl font-bold">Supply In</h1>
      <p className="mt-1 mb-7 text-sm text-slate-500">Add a new item to the inventory.</p>

      <form onSubmit={add} className="border border-navy-100 bg-white p-6 sm:p-8">
        <label className="mb-4 block text-sm font-semibold">
          Name
          <input name="name" required autoFocus className={input} />
        </label>
        <div className="mb-6 grid gap-4 sm:grid-cols-[1fr_8rem]">
          <label className="block text-sm font-semibold">
            Product code <span className="font-normal text-slate-400">(optional)</span>
            <input name="product_code" className={input} />
          </label>
          <label className="block text-sm font-semibold">
            Quantity
            <input name="quantity" type="number" min={0} defaultValue={0} required className={input} />
          </label>
        </div>

        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
        {added && (
          <p role="status" className="mb-4 text-sm text-blue-800">
            Added “{added}”. <a href="#/" className="underline">View it on the dashboard</a> or add another.
          </p>
        )}

        <button disabled={busy} className="rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:opacity-60">
          {busy ? 'Adding…' : 'Add item'}
        </button>
      </form>
    </section>
  )
}
