import { useEffect, useState, type FormEvent } from 'react'
import { api, currencySymbol, plural, settings, type Item, type Movement } from './api'
import ItemTable, { AddItemButton, UnitList } from './ItemTable'
import Modal, { ConfirmDelete, field, primaryButton, secondaryButton } from './Modal'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Showing, useFilters } from './Filters'

// All items plus every stock movement. Admins can add, edit and delete items; encoders only view.
export default function OverallInventory({ isAdmin }: { isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const itemFilter = useFilters({ q: '', stock: '', price: '', unit: '', user: '', from: '', to: '' })
  const moveFilter = useFilters({ q: '', direction: '', place: '', user: '', from: '', to: '' })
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
  const f = itemFilter.filters
  const low = settings.low_stock_level
  const shown = items && items.filter((i) =>
    matches(f.q, i.name, i.product_code, i.added_by?.username)
    && (!f.stock || (f.stock === 'out' ? i.quantity === 0 : f.stock === 'low' ? i.quantity <= low : i.quantity > 0))
    && (!f.price || (f.price === 'none') === (i.price === null))
    && (!f.unit || i.unit === f.unit)
    && (!f.user || i.added_by?.username === f.user)
    && inDateRange(i.created_at, f.from, f.to))
  const showUnpriced = () => itemFilter.setFilters((x) => ({ ...x, price: x.price === 'none' ? '' : 'none' }))

  const m = moveFilter.filters
  const place = (x: Movement) => (x.direction === 'in' ? x.supplier : x.department?.name)
  const shownMoves = movements && movements.filter((x) =>
    matches(m.q, x.item?.name, x.item?.product_code, x.note)
    && (!m.direction || x.direction === m.direction)
    && (!m.place || place(x) === m.place)
    && (!m.user || x.recorded_by?.username === m.user)
    && inDateRange(x.created_at, m.from, m.to))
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
          <button onClick={showUnpriced} className="font-semibold underline underline-offset-2">
            {f.price === 'none' ? 'Show all items' : 'Show them'}
          </button>
        </div>
      )}

      <FilterBar
        filter={itemFilter}
        search={{ key: 'q', label: 'Search items', placeholder: 'Name, code or user' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['low', `Low (${low.toLocaleString('en-US')} or fewer)`], ['out', 'Out of stock'], ['in', 'In stock']] },
          { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price']] },
          { key: 'unit', label: 'Unit', options: distinct(items?.map((i) => i.unit) ?? []) },
          { key: 'user', label: 'Added by', options: distinct(items?.map((i) => i.added_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Added' },
        ]}
      />

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <ItemTable
        items={shown}
        onEdit={isAdmin ? setEditing : undefined}
        onDelete={isAdmin ? setDeleting : undefined}
        empty={items?.length
          ? <NoMatches onClear={itemFilter.clear} />
          : isAdmin ? <>No items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</> : 'No items yet.'}
      />

      {items && items.length > 0 && <Showing shown={shown!.length} total={items.length} noun={['item', 'items']} />}

      <h2 className="mt-12 font-display text-2xl font-bold">Stock movements</h2>
      <p className="mt-1 mb-5 text-sm text-slate-500">Every stock in and stock out, newest first.</p>

      <FilterBar
        filter={moveFilter}
        search={{ key: 'q', label: 'Search movements', placeholder: 'Item, code or note' }}
        fields={[
          { key: 'direction', label: 'Direction', options: [['in', 'Stock in (+)'], ['out', 'Stock out (−)']] },
          { key: 'place', label: 'From / to', options: distinct(movements?.map(place) ?? []) },
          { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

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
            {shownMoves?.map((m) => {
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
            {shownMoves?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">{movements?.length ? <NoMatches onClear={moveFilter.clear} /> : 'No stock has moved yet. Supply In and Supply Out entries show up here.'}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {movements && movements.length > 0 && <Showing shown={shownMoves!.length} total={movements.length} noun={['movement', 'movements']} />}
      {movements?.length === settings.history_limit && <p className="mt-1 text-sm text-slate-500">Only the newest {settings.history_limit.toLocaleString('en-US')} movements are loaded (Settings).</p>}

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
