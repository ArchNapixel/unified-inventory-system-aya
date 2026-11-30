import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, plural, post, type Item } from './api'
import ItemTable, { AddItemButton } from './ItemTable'

// The modal is open while the URL is #/supply-in/new, so the dashboard's button can open it directly.
export default function SupplyIn({ adding }: { adding: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [added, setAdded] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setLoadError(e.message))
  }, [])

  function onAdded(item: Item) {
    setItems((list) => [item, ...(list ?? [])])
    setAdded(item.name)
    location.hash = '#/supply-in'
  }

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Supply In</h1>
          <p className="mt-1 text-sm text-slate-500">{items ? `${plural(items.length)} in the inventory, newest first` : 'Loading…'}</p>
        </div>
        <AddItemButton />
      </div>

      {added && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">Added “{added}”.</p>}
      {loadError && <p role="alert" className="mb-4 text-sm text-red-600">{loadError}</p>}

      <ItemTable items={items} showTime empty={<>No items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</>} />

      <AddItemModal open={adding} onAdded={onAdded} />
    </section>
  )
}

function AddItemModal({ open, onAdded }: { open: boolean; onAdded: (item: Item) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const d = dialog.current!
    if (open && !d.open) {
      setError('')
      d.querySelector('form')?.reset()
      d.showModal()
    }
    if (!open && d.open) d.close()
  }, [open])

  // Esc, Cancel and clicking the backdrop all end up here.
  const close = () => { if (location.hash === '#/supply-in/new') location.hash = '#/supply-in' }

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onAdded(await post<Item>('/items', Object.fromEntries(new FormData(e.currentTarget))))
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const input = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2.5 font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'

  return (
    <dialog
      ref={dialog}
      aria-labelledby="add-item-title"
      onClose={close}
      onClick={(e) => { if (e.target === e.currentTarget) close() }}
      className="m-auto w-[calc(100%-2rem)] max-w-xl border border-navy-100 bg-white p-0 text-navy-900 shadow-xl backdrop:bg-navy-950/50"
    >
      <form onSubmit={add} className="p-6 sm:p-8">
        <h2 id="add-item-title" className="font-display text-3xl font-bold">Add item</h2>
        <p className="mt-1 mb-6 text-sm text-slate-500">Add a new item to the inventory.</p>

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

        <div className="flex flex-wrap gap-3">
          <button disabled={busy} className="rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:opacity-60">
            {busy ? 'Adding…' : 'Add item'}
          </button>
          <button type="button" onClick={close} className="rounded-sm border border-slate-400 px-6 py-3 text-sm font-bold hover:bg-navy-50">
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  )
}
