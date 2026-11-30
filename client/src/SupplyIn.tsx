import { useEffect, useState, type FormEvent } from 'react'
import { api, post, type Item, type Movement } from './api'
import { ActionLink, AddItemButton } from './ItemTable'
import Modal, { field, primaryButton, secondaryButton } from './Modal'

// The modals open from the URL (#/supply-in/new, #/supply-in/receive), so other pages can link straight to them.
const close = () => { if (location.hash !== '#/supply-in') location.hash = '#/supply-in' }

export default function SupplyIn({ modal }: { modal: 'add' | 'receive' | null }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  useEffect(() => {
    api<Movement[]>('/supply-in').then(setMovements, (e) => setError(e.message))
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  function onAdded(item: Item) {
    setItems((list) => [item, ...(list ?? [])])
    setDone(`Added “${item.name}”.`)
    close()
  }

  function onReceived(m: Movement) {
    const now = (items?.find((i) => i.id === m.item_id)?.quantity ?? 0) + m.quantity
    setMovements((list) => [m, ...(list ?? [])])
    setItems((list) => list?.map((i) => (i.id === m.item_id ? { ...i, quantity: now } : i)) ?? null)
    setDone(`Received ${m.quantity.toLocaleString()} × ${m.item?.name ?? 'item'}. Now ${now.toLocaleString()} in stock.`)
    close()
  }

  const cell = 'px-4 py-3.5 align-top'
  const count = movements?.length ?? 0

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Supply In</h1>
          <p className="mt-1 text-sm text-slate-500">{movements ? `${count.toLocaleString()} deliver${count === 1 ? 'y' : 'ies'} received, newest first` : 'Loading…'}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <AddItemButton />
          <ActionLink href="#/supply-in/receive" icon="M12 4v11m0 0-4-4m4 4 4-4">Receive stock</ActionLink>
        </div>
      </div>

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty in', 'Supplier', 'Reference', 'Note', 'Recorded by'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty in' ? 'text-right' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {movements?.map((m) => {
              const at = new Date(m.created_at)
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={`${cell} font-bold`}>{m.item?.name ?? '—'}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{m.item?.product_code ?? '—'}</td>
                  <td className={`${cell} text-right font-bold tabular-nums`}>{m.quantity.toLocaleString()}</td>
                  <td className={cell}>{m.supplier ?? '—'}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{m.reference ?? '—'}</td>
                  <td className={`${cell} text-slate-600`}>{m.note ?? '—'}</td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                </tr>
              )
            })}
            {movements?.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-12 text-center text-slate-500">No deliveries received yet. <a href="#/supply-in/receive" className="font-semibold text-blue-700 hover:underline">Receive stock</a> when a supplier delivers more of an item.</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={8} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={modal === 'add'} onClose={close} title="Add item" description="Add a new item to the inventory.">
        <AddItemForm onAdded={onAdded} />
      </Modal>
      <Modal open={modal === 'receive'} onClose={close} title="Receive stock" description="Record a delivery of an existing item. Its quantity goes up right away.">
        <ReceiveForm items={items} onReceived={onReceived} />
      </Modal>
    </section>
  )
}

function ReceiveForm({ items, onReceived }: { items: Item[] | null; onReceived: (m: Movement) => void }) {
  const [itemId, setItemId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = items?.find((i) => i.id === itemId)

  async function receive(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onReceived(await post<Movement>('/supply-in', Object.fromEntries(new FormData(e.currentTarget))))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  if (items?.length === 0) {
    return (
      <div>
        <p className="mb-6 text-sm">There are no items yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add an item</a> first.</p>
        <button type="button" onClick={close} className={secondaryButton}>Close</button>
      </div>
    )
  }

  return (
    <form onSubmit={receive}>
      <label className="mb-4 block text-sm font-semibold">
        Item
        <select name="item_id" required value={itemId} onChange={(e) => setItemId(e.target.value)} autoFocus className={field}>
          <option value="" disabled>{items ? 'Choose an item' : 'Loading items…'}</option>
          {items?.map((i) => (
            <option key={i.id} value={i.id}>
              {[i.name, i.product_code, `${i.quantity.toLocaleString()} in stock`].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </label>
      <div className="mb-4 grid gap-4 sm:grid-cols-[8rem_1fr]">
        <label className="block text-sm font-semibold">
          Quantity
          <input name="quantity" type="number" min={1} step={1} required className={field} />
        </label>
        <label className="block text-sm font-semibold">
          Supplier <span className="font-normal text-slate-400">(optional)</span>
          <input name="supplier" className={field} />
        </label>
      </div>
      <label className="mb-4 block text-sm font-semibold">
        Reference no. <span className="font-normal text-slate-400">(optional, e.g. delivery receipt or invoice)</span>
        <input name="reference" className={field} />
      </label>
      <label className="mb-6 block text-sm font-semibold">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <textarea name="note" rows={2} className={field} />
      </label>

      {selected && <p className="-mt-3 mb-5 text-sm text-slate-500">{selected.quantity.toLocaleString()} {selected.name} in stock now.</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items} className={primaryButton}>{busy ? 'Saving…' : 'Receive stock'}</button>
        <button type="button" onClick={close} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

function AddItemForm({ onAdded }: { onAdded: (item: Item) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onAdded(await post<Item>('/items', Object.fromEntries(new FormData(e.currentTarget))))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={add}>
      <label className="mb-4 block text-sm font-semibold">
        Name
        <input name="name" required autoFocus className={field} />
      </label>
      <div className="mb-6 grid gap-4 sm:grid-cols-[1fr_8rem]">
        <label className="block text-sm font-semibold">
          Product code <span className="font-normal text-slate-400">(optional)</span>
          <input name="product_code" className={field} />
        </label>
        <label className="block text-sm font-semibold">
          Quantity
          <input name="quantity" type="number" min={0} defaultValue={0} required className={field} />
        </label>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Adding…' : 'Add item'}</button>
        <button type="button" onClick={close} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
