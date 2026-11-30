import { useEffect, useState, type FormEvent } from 'react'
import { api, plural, type Item, type Session } from './api'
import ItemTable, { AddItemButton, UnitList } from './ItemTable'
import Modal, { ConfirmDelete, field, primaryButton, secondaryButton } from './Modal'

export default function Dashboard({ session }: { session: Session }) {
  const isAdmin = session.role === 'admin'
  const [items, setItems] = useState<Item[] | null>(null)
  const [query, setQuery] = useState('')
  const [unpricedOnly, setUnpricedOnly] = useState(false)
  const [editing, setEditing] = useState<Item | null>(null)
  const [deleting, setDeleting] = useState<Item | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  async function remove(item: Item) {
    setDeleting(null)
    try {
      await api(`/items/${item.id}`, { method: 'DELETE' })
      setItems((list) => list?.filter((i) => i.id !== item.id) ?? null)
      setDone(`Deleted “${item.name}”.`)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  function saved(item: Item) {
    setItems((list) => list?.map((i) => (i.id === item.id ? item : i)) ?? null)
    setDone(`Saved “${item.name}”.`)
    setEditing(null)
  }

  const unpriced = items?.filter((i) => i.price === null).length ?? 0
  const q = query.trim().toLowerCase()
  const shown = items && items.filter((i) =>
    (!unpricedOnly || i.price === null) && (!q || [i.name, i.product_code, i.added_by?.username].some((v) => v?.toLowerCase().includes(q))))

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Master Dashboard</h1>
          <p className="mt-1 text-sm text-slate-500">{items ? plural(items.length) : 'Loading…'}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {isAdmin && (
            <a href="#/departments/new" className={`mt-2 inline-flex items-center gap-2 bg-white ${secondaryButton}`}>
              <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
              Add department
            </a>
          )}
          <AddItemButton />
        </div>
      </div>

      {isAdmin && unpriced > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-amber-700 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <p><span className="font-bold">{plural(unpriced)} need{unpriced === 1 ? 's' : ''} a price.</span> They can’t be released to a department until you set one.</p>
          <button onClick={() => setUnpricedOnly(!unpricedOnly)} className="font-semibold underline underline-offset-2">
            {unpricedOnly ? 'Show all items' : 'Show them'}
          </button>
        </div>
      )}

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

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <ItemTable
        items={shown}
        onEdit={isAdmin ? setEditing : undefined}
        onDelete={isAdmin ? setDeleting : undefined}
        empty={items?.length
          ? <>No items match these filters. <button onClick={() => { setQuery(''); setUnpricedOnly(false) }} className="font-semibold text-blue-700 hover:underline">Clear filters</button></>
          : <>No items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</>}
      />

      {items && items.length > 0 && <p className="mt-6 text-sm text-slate-500">Showing {shown!.length.toLocaleString()} of {plural(items.length)}</p>}

      <Modal open={!!editing} onClose={() => setEditing(null)} title="Edit item" description="Change the item’s details and price. The new price applies everywhere, including every department.">
        {editing && <EditItemForm item={editing} onSaved={saved} onCancel={() => setEditing(null)} />}
      </Modal>
      <ConfirmDelete name={deleting?.name} noun="item" onConfirm={() => remove(deleting!)} onClose={() => setDeleting(null)} />
    </section>
  )
}

function EditItemForm({ item, onSaved, onCancel }: { item: Item; onSaved: (item: Item) => void; onCancel: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const body = JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))
      onSaved(await api<Item>(`/items/${item.id}`, { method: 'PATCH', body }))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <label className="mb-4 block text-sm font-semibold">
        Name
        <input name="name" required defaultValue={item.name} autoFocus className={field} />
      </label>
      <div className="mb-4 grid gap-4 sm:grid-cols-[1fr_8rem]">
        <label className="block text-sm font-semibold">
          Product code <span className="font-normal text-slate-400">(optional)</span>
          <input name="product_code" defaultValue={item.product_code ?? ''} className={field} />
        </label>
        <label className="block text-sm font-semibold">
          Unit
          <input name="unit" required list="units" autoComplete="off" defaultValue={item.unit} className={field} />
        </label>
      </div>
      <UnitList />
      <label className="mb-6 block text-sm font-semibold">
        Price per unit (₱) <span className="font-normal text-slate-400">(leave empty if not priced yet)</span>
        <input name="price" type="number" min={0} step="0.01" inputMode="decimal" defaultValue={item.price ?? ''} className={field} />
      </label>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
