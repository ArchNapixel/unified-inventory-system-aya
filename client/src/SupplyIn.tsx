import { useEffect, useState, type FormEvent } from 'react'
import { api, post, type Item, type Movement } from './api'
import { AddItemButton } from './ItemTable'
import Modal, { field, primaryButton, secondaryButton } from './Modal'

// The modal is open while the URL is #/supply-in/new, so the dashboard's button can open it directly.
const close = () => { if (location.hash === '#/supply-in/new') location.hash = '#/supply-in' }

type Received = { item: Item; movement: Movement }

export default function SupplyIn({ adding }: { adding: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  useEffect(() => {
    api<Movement[]>('/supply-in').then(setMovements, (e) => setError(e.message))
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  function onReceived({ item, movement }: Received, isNew: boolean) {
    setMovements((list) => [movement, ...(list ?? [])])
    setItems((list) => [item, ...(list ?? []).filter((i) => i.id !== item.id)])
    setDone(isNew
      ? `Added “${item.name}” with ${item.quantity.toLocaleString()} in stock.`
      : `Added ${movement.quantity.toLocaleString()} × ${item.name}. Now ${item.quantity.toLocaleString()} in stock.`)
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
        <AddItemButton />
      </div>

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty in', 'Supplier', 'Note', 'Recorded by'].map((h) => (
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
                  <td className={`${cell} text-slate-600`}>{m.note ?? '—'}</td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                </tr>
              )
            })}
            {movements?.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-500">No deliveries recorded yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add item</a> when stock arrives.</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={adding} onClose={close} title="Add item" description="Record stock that arrived. Pick an existing item to add to it, or type a new name to create one.">
        <AddItemForm items={items} onReceived={onReceived} />
      </Modal>
    </section>
  )
}

function AddItemForm({ items, onReceived }: { items: Item[] | null; onReceived: (r: Received, isNew: boolean) => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const typed = name.trim().toLowerCase()
  // ponytail: exact name match (any case); a near-miss spelling creates a new item.
  const existing = typed ? items?.find((i) => i.name.toLowerCase() === typed) : undefined

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = Object.fromEntries(new FormData(e.currentTarget))
    try {
      onReceived(await post<Received>('/supply-in', existing ? { ...form, item_id: existing.id } : form), !existing)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={add}>
      <label className="mb-1 block text-sm font-semibold">
        Item name
        <input name="name" required autoFocus list="item-names" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className={field} />
      </label>
      <datalist id="item-names">
        {items?.map((i) => <option key={i.id} value={i.name}>{[i.product_code, `${i.quantity.toLocaleString()} in stock`].filter(Boolean).join(' · ')}</option>)}
      </datalist>
      <p className="mb-4 text-sm text-slate-500">
        {existing
          ? <>Existing item · {existing.quantity.toLocaleString()} in stock. This adds to it.</>
          : typed ? 'New item.' : 'Start typing to pick an existing item.'}
      </p>

      <div className="mb-4 grid gap-4 sm:grid-cols-[1fr_8rem]">
        {existing ? (
          <div className="text-sm font-semibold">
            Product code
            <p className="mt-2 font-mono font-normal">{existing.product_code ?? '—'}</p>
          </div>
        ) : (
          <label className="block text-sm font-semibold">
            Product code <span className="font-normal text-slate-400">(optional)</span>
            <input name="product_code" className={field} />
          </label>
        )}
        <label className="block text-sm font-semibold">
          Quantity
          <input name="quantity" type="number" min={1} step={1} required className={field} />
        </label>
      </div>
      <label className="mb-4 block text-sm font-semibold">
        Supplier <span className="font-normal text-slate-400">(optional)</span>
        <input name="supplier" className={field} />
      </label>
      <label className="mb-6 block text-sm font-semibold">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <textarea name="note" rows={2} className={field} />
      </label>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items} className={primaryButton}>{busy ? 'Saving…' : existing ? 'Add stock' : 'Add item'}</button>
        <button type="button" onClick={close} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
