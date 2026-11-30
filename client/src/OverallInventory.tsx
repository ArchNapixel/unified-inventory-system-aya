import { useEffect, useState, type FormEvent } from 'react'
import { api, currencySymbol, plural, settings, type Item, type Movement } from './api'
import ItemTable, { AddItemButton, UnitList } from './ItemTable'
import Modal, { ConfirmDelete, field, primaryButton, secondaryButton } from './Modal'

// All items plus every stock movement. Admins can add, edit and delete items; encoders only view.
export default function OverallInventory({ isAdmin }: { isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [query, setQuery] = useState('')
  const [unpricedOnly, setUnpricedOnly] = useState(false)
  const [editing, setEditing] = useState<Item | null>(null)
  const [deleting, setDeleting] = useState<Item | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<Movement[]>('/movements').then(setMovements, (e) => setError(e.message))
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
  const cell = 'px-4 py-3.5 align-top'

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Overall Inventory</h1>
          <p className="mt-1 text-sm text-slate-500">{items ? plural(items.length) : 'Loading…'}</p>
        </div>
        {isAdmin && <AddItemButton />}
      </div>

      {isAdmin && unpriced > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-amber-700 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <p><span className="font-bold">{plural(unpriced)} need{unpriced === 1 ? 's' : ''} a price.</span> They can’t be released to a department until you set one.</p>
          <button onClick={() => setUnpricedOnly(!unpricedOnly)} className="font-semibold underline underline-offset-2">
            {unpricedOnly ? 'Show all items' : 'Show them'}
          </button>
        </div>
      )}

      <label className="mb-6 block">
        <span className="sr-only">Search items</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name, code or user"
          className="w-full rounded-sm border border-slate-400 bg-white px-4 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-200"
        />
      </label>

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <ItemTable
        items={shown}
        onEdit={isAdmin ? setEditing : undefined}
        onDelete={isAdmin ? setDeleting : undefined}
        empty={items?.length
          ? <>No items match these filters. <button onClick={() => { setQuery(''); setUnpricedOnly(false) }} className="font-semibold text-blue-700 hover:underline">Clear filters</button></>
          : isAdmin ? <>No items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</> : 'No items yet.'}
      />

      {items && items.length > 0 && <p className="mt-6 text-sm text-slate-500">Showing {shown!.length.toLocaleString('en-US')} of {plural(items.length)}</p>}

      <h2 className="mt-12 font-display text-2xl font-bold">Stock movements</h2>
      <p className="mt-1 mb-5 text-sm text-slate-500">Every stock in and stock out, newest first.</p>

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Qty', 'From / to', 'Note', 'Recorded by'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty' ? 'text-right' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {movements?.map((m) => {
              const at = new Date(m.created_at)
              const isIn = m.direction === 'in'
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={cell}>
                    <div className="font-bold">{m.item?.name ?? '—'}</div>
                    {m.item?.product_code && <div className="font-mono text-xs text-slate-500">{m.item.product_code}</div>}
                  </td>
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <span className={`font-bold tabular-nums ${isIn ? 'text-green-700' : 'text-red-700'}`}>
                      <span className="sr-only">{isIn ? 'Stock in' : 'Stock out'} </span>{isIn ? '+' : '−'}{m.quantity.toLocaleString('en-US')}
                    </span> <span className="text-slate-500">{m.item?.unit}</span>
                  </td>
                  <td className={cell}>{(isIn ? m.supplier : m.department?.name) ?? '—'}</td>
                  <td className={`${cell} text-slate-600`}>{m.note ?? '—'}</td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                </tr>
              )
            })}
            {movements?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">No stock has moved yet. Supply In and Supply Out entries show up here.</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {movements?.length === settings.history_limit && <p className="mt-6 text-sm text-slate-500">Showing the newest {settings.history_limit.toLocaleString('en-US')} movements.</p>}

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
        Price per unit ({currencySymbol()}) <span className="font-normal text-slate-400">(leave empty if not priced yet)</span>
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
