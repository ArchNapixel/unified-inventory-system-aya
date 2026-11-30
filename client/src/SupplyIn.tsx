import { useEffect, useState, type FormEvent } from 'react'
import { api, currencySymbol, post, settings, type Item, type Movement } from './api'
import { AddItemButton, UnitList } from './ItemTable'
import { guessUnit } from './unitGuess'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, MovementNote, ReverseButton, ReverseDialog } from './Reversal'
import { adjust, ordered, qty, stockText } from './units'

// The modal is open while the URL is #/supply-in/new, so the dashboard's button can open it directly.
const close = () => { if (location.hash === '#/supply-in/new') location.hash = '#/supply-in' }

type Received = { item: Item; movement: Movement }

export default function SupplyIn({ adding, isAdmin }: { adding: boolean; isAdmin: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [reversing, setReversing] = useState<Movement | null>(null)

  useEffect(() => {
    api<Movement[]>('/supply-in').then(setMovements, (e) => setError(e.message))
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [])

  function onReceived({ item, movement }: Received, isNew: boolean) {
    setMovements((list) => [movement, ...(list ?? [])])
    setItems((list) => [item, ...(list ?? []).filter((i) => i.id !== item.id)])
    const received = `${qty(movement.quantity)} ${movement.unit?.name ?? ''}`
    const unpriced = movement.unit?.price === null ? ` ${movement.unit.name} needs a price before it can be released.` : ''
    setDone(isNew
      ? `Added “${item.name}” with ${received} in stock.${unpriced}`
      : `Added ${received} of ${item.name}. Now ${stockText(item)} in stock.${unpriced}`)
    close()
  }

  function onReversed(original: Movement) {
    setMovements((list) => list?.map((x) => (x.id === original.id ? original : x)) ?? null)
    setItems((list) => list?.map((i) => (i.id === original.item_id ? adjust(i, original.unit_id, -original.quantity) : i)) ?? null)
    setDone(`Reversed the ${describe(original)}. The stock is out of the central inventory.`)
    setReversing(null)
  }

  const filter = useFilters({ q: '', place: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = movements?.filter((x) =>
    matches(f.q, x.item?.name, x.item?.product_code, x.note)
    && (!f.place || x.supplier === f.place)
    && (!f.user || x.recorded_by?.username === f.user)
    && inDateRange(x.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 8 : 7

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Supply In</h1>
        </div>
        <AddItemButton />
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search deliveries', placeholder: 'Item, code or note' }}
        fields={[
          { key: 'place', label: 'Supplier', options: distinct(movements?.map((x) => x.supplier) ?? []) },
          { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty in', 'Supplier', 'Note', 'Recorded by'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty in' ? 'text-right' : ''}`}>{h}</th>
              ))}
              {isAdmin && <th className={cell}><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((m) => {
              const at = new Date(m.created_at)
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={`${cell} font-bold`}>{m.item?.name ?? '—'}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{m.item?.product_code ?? '—'}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                  <td className={cell}>{m.supplier ?? '—'}</td>
                  <td className={`${cell} text-slate-600`}><MovementNote m={m} /></td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  {isAdmin && <td className={`${cell} text-right`}>{canReverse(m) && <ReverseButton onClick={() => setReversing(m)} />}</td>}
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : <>No deliveries recorded yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add item</a> when stock arrives.</>}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['delivery', 'deliveries']} />}

      <Modal open={adding} onClose={close} title="Add item" description="Record stock that arrived. Pick an existing item to add to it, or type a new name to create one.">
        <AddItemForm items={items} isAdmin={isAdmin} onReceived={onReceived} />
      </Modal>
      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
    </section>
  )
}

type FormProps = { items: Item[] | null; isAdmin: boolean; onReceived: (r: Received, isNew: boolean) => void }

function AddItemForm({ items, isAdmin, onReceived }: FormProps) {
  const [name, setName] = useState('')
  const [typedUnit, setTypedUnit] = useState<string | null>(null) // null until the user types a unit; then the guess stops
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const typed = name.trim().toLowerCase()
  // ponytail: exact name match (any case); a near-miss spelling creates a new item.
  const existing = typed ? items?.find((i) => i.name.toLowerCase() === typed) : undefined
  // Guess from each saved item's largest unit (what stock usually arrives in).
  const guess = !existing && typedUnit === null
    ? guessUnit(name, (items ?? []).flatMap((i) => ordered(i.units).slice(0, 1).map((u) => ({ name: i.name, unit: u.name }))))
    : null
  const unit = typedUnit ?? (existing ? ordered(existing.units)[0]?.name : guess?.unit) ?? settings.default_unit
  const known = existing?.units.find((u) => u.name.toLowerCase() === unit.trim().toLowerCase())
  // A unit allows decimals (2.5 kg) when the item already says so, or for a new unit when Settings lists its name.
  const decimals = known ? known.decimals : settings.decimal_units.some((u) => u.toLowerCase() === unit.trim().toLowerCase())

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
        {items?.map((i) => <option key={i.id} value={i.name}>{[i.product_code, `${stockText(i)} in stock`].filter(Boolean).join(' · ')}</option>)}
      </datalist>
      <p className="mb-4 text-sm text-slate-500">
        {existing
          ? <>Existing item · {stockText(existing)} in stock. This adds to it.</>
          : typed ? 'New item.' : 'Start typing to pick an existing item.'}
      </p>

      {!existing && (
        <label className="mb-4 block text-sm font-semibold">
          Product code <span className="font-normal text-slate-400">(optional)</span>
          <input name="product_code" className={field} />
        </label>
      )}
      <div className="mb-4 grid gap-4 grid-cols-2">
        <label className="block text-sm font-semibold">
          Quantity
          <input name="quantity" type="number" min={decimals ? 0.001 : 1} step={decimals ? 'any' : 1} inputMode={decimals ? 'decimal' : 'numeric'} required className={field} />
        </label>
        <label className="block text-sm font-semibold">
          Unit <span className="font-normal text-slate-400">(as it arrived: box, case, sack…)</span>
          <input name="unit" required list={existing ? 'item-units' : 'units'} autoComplete="off" value={unit} onChange={(e) => setTypedUnit(e.target.value)} className={field} />
          {existing ? <datalist id="item-units">{ordered(existing.units).map((u) => <option key={u.id} value={u.name} />)}</datalist> : <UnitList />}
          {guess && <span className="mt-1 block text-xs font-normal text-slate-500">{guess.from ? `Suggested from “${guess.from}”` : `Common unit for “${guess.keyword}”`}</span>}
          {existing && !known && unit.trim() && <span className="mt-1 block text-xs font-normal text-slate-500">“{unit.trim()}” is a new unit for this item.</span>}
        </label>
      </div>
      {!known && isAdmin && (
        <label className="mb-4 block text-sm font-semibold">
          Price per {unit.trim() || 'unit'} ({currencySymbol()}) <span className="font-normal text-slate-400">(optional, you can set it later)</span>
          <input name="price" type="number" min={0} step="0.01" inputMode="decimal" className={field} />
        </label>
      )}
      {!known && !isAdmin && <p className="mb-4 text-sm text-slate-500">The owner sets the price. Stock in this unit can’t be released until it has one.</p>}
      <label className="mb-4 block text-sm font-semibold">
        Supplier <span className="font-normal text-slate-400">(optional)</span>
        <input name="supplier" className={field} />
      </label>
      <label className="mb-6 block text-sm font-semibold">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <textarea name="note" rows={2} className={field} />
      </label>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items} className={primaryButton}>{busy ? 'Saving…' : existing ? 'Add stock' : 'Add item'}</button>
        <button type="button" onClick={close} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
