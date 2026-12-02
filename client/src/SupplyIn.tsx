import { useEffect, useState, type FormEvent } from 'react'
import { api, post, settings, type Item, type Movement, useChanges, useConsiderationsInUse } from './api'
import { useItemName } from './ItemTable'
import Suggest from './Suggest'
import { guessUnit, mostSimilar } from './unitGuess'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, ReversalTag, ReverseButton, ReverseDialog } from './Reversal'
import { inStock, ordered, qty, stockText } from './units'

export type Received = { item: Item; movement: Movement }

// Every delivery to central. Add item records a new one (this is the encoders' only page); admins can reverse one here.
export default function SupplyIn({ isAdmin }: { isAdmin: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [reversing, setReversing] = useState<Movement | null>(null)

  const changes = useChanges()
  useEffect(() => {
    api<Movement[]>('/supply-in').then(setMovements, (e) => setError(e.message))
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  }, [changes])

  function onReceived({ item, movement }: Received, isNew: boolean) {
    setItems((list) => [item, ...(list ?? []).filter((i) => i.id !== item.id)])
    setMovements((list) => [movement, ...(list ?? [])])
    const received = `${qty(movement.quantity)} ${movement.unit?.name ?? ''}`
    setDone(isNew ? `Added “${item.name}” with ${received} in stock.` : `Added ${received} of ${item.name}. Now ${stockText(item)} in stock.`)
    setAdding(false)
  }

  function onReversed(original: Movement) {
    setMovements((list) => list?.map((x) => (x.id === original.id ? original : x)) ?? null)
    setDone(`Reversed the ${describe(original)}. The stock is out of the central inventory.`)
    setReversing(null)
  }

  const filter = useFilters({ q: '', place: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = movements?.filter((x) =>
    matches(f.q, x.item?.name, x.item?.product_code, x.item?.brand, x.item?.type)
    && (!f.place || x.supplier === f.place)
    && (!f.user || x.recorded_by?.username === f.user)
    && inDateRange(x.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 7 : 6

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Supply In</h1>
        <button onClick={() => setAdding(true)} className="inline-flex items-center gap-2 rounded-sm bg-blue-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
          Add item
        </button>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search deliveries', placeholder: 'Item, brand, type or code' }}
        fields={[
          { key: 'place', label: 'Supplier', options: distinct(movements?.map((x) => x.supplier) ?? []) },
          { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty in', 'Supplier', 'Recorded by'].map((h) => (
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
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span><ReversalTag m={m} /></td>
                  <td className={cell}>{m.supplier ?? '—'}</td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  {isAdmin && <td className={`${cell} text-right`}>{canReverse(m) && <ReverseButton onClick={() => setReversing(m)} />}</td>}
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : 'No deliveries recorded yet. Record arriving stock with Add item.'}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['delivery', 'deliveries']} />}

      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
      <Modal open={adding} onClose={() => setAdding(false)} title="Add item">
        <AddItemForm items={items} onReceived={onReceived} onCancel={() => setAdding(false)} />
      </Modal>
    </section>
  )
}

type FormProps = { items: Item[] | null; onReceived: (r: Received, isNew: boolean) => void; onCancel: () => void }

// Stock arriving at central. Used by Overall Inventory's Add item button. Whoever records it also says what one pack
// holds ("1 box holds 20 pcs"); prices are set by admins in Edit item.
export function AddItemForm({ items, onReceived, onCancel }: FormProps) {
  const [holds, setHolds] = useState('') // pack contents count; once typed, the smaller unit is required
  const [innerUnit, setInnerUnit] = useState('') // the smaller unit in pack contents
  const [code, setCode] = useState('')
  const nameBox = useItemName('', items?.map((i) => i.name) ?? [])
  // Brand and type: suggested from the most similar saved item when the name box is left, picked from saved values,
  // and spell-checked against them. They decide which items departments see as one product.
  const brands = [...new Set((items ?? []).flatMap((i) => (i.brand ? [i.brand] : [])))].sort()
  const types = [...new Set((items ?? []).flatMap((i) => (i.type ? [i.type] : [])))].sort()
  const brandBox = useItemName('', brands)
  const typeBox = useItemName('', types)
  // Expiry dates: asked only when the item is marked as having one, or (to mark it) while some department tracks them.
  const inUse = useConsiderationsInUse()
  const expiryInUse = inUse.includes('expiry')
  const [markSerials, setMarkSerials] = useState(false)
  const [serialText, setSerialText] = useState('') // one serial number per line
  const [markExpiry, setMarkExpiry] = useState(false)
  const [typedUnit, setTypedUnit] = useState<string | null>(null) // null until the user types a unit; then the guess stops
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The product code (required) decides the item: a known code adds to that item, a new one creates an item (even
  // when the name is taken under another code).
  const codeTyped = code.trim().toUpperCase()
  const byCode = codeTyped ? items?.find((i) => i.product_code?.toUpperCase() === codeTyped) : undefined
  const name = byCode?.name ?? nameBox.name
  const existing = byCode
  // Guess from each saved item's largest unit (what stock usually arrives in).
  const guess = !existing && typedUnit === null
    ? guessUnit(name, (items ?? []).flatMap((i) => ordered(i.units).slice(0, 1).map((u) => ({ name: i.name, unit: u.name }))))
    : null
  const unit = typedUnit ?? (existing ? ordered(existing.units)[0]?.name : guess?.unit) ?? settings.default_unit
  const known = existing?.units.find((u) => u.name.toLowerCase() === unit.trim().toLowerCase())
  // Contents already set for this unit: shown, not asked again (admins change them in Edit item).
  const inner = known?.contains_unit_id ? existing!.units.find((u) => u.id === known.contains_unit_id) : undefined
  // Contents the item's brand + type group already has for this unit: the database copies them in, so not asked.
  const brand = existing ? existing.brand ?? '' : brandBox.name
  const type = existing ? existing.type ?? '' : typeBox.name
  const inGroup = (i: Item) => !!brand && !!type && i.brand?.toLowerCase() === brand.trim().toLowerCase() && i.type?.toLowerCase() === type.trim().toLowerCase()
  const groupContents = inner ? undefined : (items ?? []).filter((i) => i.id !== existing?.id && inGroup(i)).flatMap((i) => {
    const u = i.units.find((x) => x.contains_unit_id && x.name.toLowerCase() === unit.trim().toLowerCase())
    const held = u && i.units.find((x) => x.id === u.contains_unit_id)
    return u && held ? [{ contains: u.contains ?? 0, name: held.name }] : []
  })[0]
  // Marked already: the item itself, or another item of its brand + type (the mark is shared by the group).
  const marked = existing ? existing.has_expiry : (items ?? []).some((i) => i.has_expiry && inGroup(i))
  const needsExpiry = marked || markExpiry
  // Serial numbers: the item's mark (or its group's), or ticked here while no stock exists to contradict it.
  const markedSerials = existing ? existing.has_serials : (items ?? []).some((i) => i.has_serials && inGroup(i))
  const needsSerials = markedSerials || markSerials
  const serialCount = serialText.split('\n').filter((x) => x.trim()).length
  const inline = field.replace('mt-1.5 w-full ', '')
  // A unit allows decimals (2.5 kg) when the item already says so, or for a new unit when Settings lists its name.
  const decimals = known ? known.decimals : settings.decimal_units.some((u) => u.toLowerCase() === unit.trim().toLowerCase())

  // Leaving the name box: fix its spelling, then suggest brand and type from the most similar item while both are empty.
  function nameLeft() {
    const final = nameBox.onBlur()
    if (brandBox.name || typeBox.name) return
    const like = mostSimilar(final, (items ?? []).filter((i) => i.brand && i.type))
    if (!like) return
    brandBox.set(like.brand!)
    typeBox.set(like.type!)
  }

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = Object.fromEntries(new FormData(e.currentTarget))
    try {
      const body = { ...form, has_expiry: markExpiry && !marked, has_serials: markSerials && !markedSerials }
      onReceived(await post<Received>('/supply-in', existing ? { ...body, item_id: existing.id } : body), !existing)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={add}>
      <label className="mb-4 block text-sm font-semibold">
        Product code
        <input name="product_code" required maxLength={settings.max_code_length} autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} className={`${field} font-mono uppercase`} />
      </label>
      <label className="mb-1 block text-sm font-semibold">
        Item name
        <Suggest
          name="name" required maxLength={settings.max_name_length} value={name} readOnly={!!byCode} onChange={(v) => nameBox.onChange({ target: { value: v } })}
          onBlur={byCode ? undefined : nameLeft} className={`${field} read-only:bg-slate-100`}
          options={[...new Set(items?.map((i) => i.name))]}
        />
        {!byCode && nameBox.note}
      </label>
      <div className="mt-4 mb-4 grid grid-cols-2 gap-4">
        <label className="block text-sm font-semibold">
          Brand
          {existing
            ? <input value={brand} readOnly className={`${field} bg-slate-100`} />
            : <Suggest name="brand" required maxLength={settings.max_name_length} options={brands} value={brandBox.name} onChange={(v) => brandBox.onChange({ target: { value: v } })} onBlur={brandBox.onBlur} placeholder="e.g. Faber-Castell" className={field} />}
          {!existing && brandBox.note}
        </label>
        <label className="block text-sm font-semibold">
          Type
          {existing
            ? <input value={type} readOnly className={`${field} bg-slate-100`} />
            : <Suggest name="type" required maxLength={settings.max_name_length} options={types} value={typeBox.name} onChange={(v) => typeBox.onChange({ target: { value: v } })} onBlur={typeBox.onBlur} placeholder="e.g. Dust-Free Eraser" className={field} />}
          {!existing && typeBox.note}
        </label>
      </div>
      <div className="mb-4 grid gap-4 grid-cols-2">
        <label className="block text-sm font-semibold">
          Quantity
          {needsSerials
            ? <input name="quantity" type="number" value={serialCount || ''} readOnly required title="One per serial number below" className={`${field} bg-slate-100`} />
            : <input name="quantity" type="number" min={decimals ? 0.001 : 1} max={settings.max_quantity} onKeyDown={numberKeys} step={decimals ? 'any' : 1} inputMode={decimals ? 'decimal' : 'numeric'} required className={field} />}
        </label>
        <label className="block text-sm font-semibold">
          Unit
          <Suggest name="unit" required maxLength={settings.max_unit_length} options={existing ? ordered(existing.units).map((u) => u.name) : settings.units} value={unit} onChange={setTypedUnit} className={field} />
        </label>
      </div>
      {inner ? (
        <p className="mb-4 text-sm text-slate-600">1 {known!.name} = <span className="font-bold tabular-nums">{qty(known!.contains ?? 0)}</span> {inner.name}</p>
      ) : groupContents ? (
        <p className="mb-4 text-sm text-slate-600">1 {unit.trim()} = <span className="font-bold tabular-nums">{qty(groupContents.contains)}</span> {groupContents.name}</p>
      ) : (
        <fieldset className="mb-4">
          <legend className="text-sm font-semibold">Pack contents <span className="font-normal text-slate-400">(optional)</span></legend>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
            <span>1 {unit.trim() || 'unit'} holds</span>
            <input name="contains" type="number" min={0.001} max={settings.max_contents} onKeyDown={numberKeys} step="any" inputMode="decimal" value={holds} onChange={(e) => setHolds(e.target.value)} aria-label={`How many in 1 ${unit.trim() || 'unit'}`} placeholder="20" className={`${inline} w-28`} />
            <Suggest
              name="inner_unit" required={!!holds} maxLength={settings.max_unit_length} value={innerUnit} onChange={setInnerUnit} aria-label="Smaller unit inside it" placeholder="pcs" className={`${inline} w-32`}
              options={[...new Set([...(existing?.units.map((u) => u.name) ?? []), ...settings.units])]}
            />
          </div>
        </fieldset>
      )}
      {expiryInUse && !marked && (
        <label className="mb-4 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={markExpiry} onChange={(e) => setMarkExpiry(e.target.checked)} className="mt-0.5 size-4" />
          <span><span className="font-semibold">This item has an expiry date</span><br /><span className="text-slate-500">Departments that track expiry will see it. Applies to every item of this brand and type.</span></span>
        </label>
      )}
      {needsExpiry && (
        <label className="mb-4 block text-sm font-semibold">
          Expiry date
          <input name="expires_on" type="date" required className={field} />
        </label>
      )}
      {inUse.includes('serials') && !markedSerials && !(existing && inStock(existing)) && (
        <label className="mb-4 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={markSerials} onChange={(e) => setMarkSerials(e.target.checked)} className="mt-0.5 size-4" />
          <span><span className="font-semibold">Track each unit by serial number</span><br /><span className="text-slate-500">Every unit gets a serial number, chosen by number when released or sold. Can’t be changed once the item has stock. Applies to every item of this brand and type.</span></span>
        </label>
      )}
      {needsSerials && (
        <label className="mb-4 block text-sm font-semibold">
          Serial numbers <span className="font-normal text-slate-500">(one per line; the quantity follows the count)</span>
          <textarea name="serials" required rows={4} value={serialText} onChange={(e) => setSerialText(e.target.value)} className={`${field} font-mono uppercase`} />
        </label>
      )}
      {inUse.includes('lots') && (
        <label className="mb-4 block text-sm font-semibold">
          Lot number <span className="font-normal text-slate-400">(optional)</span>
          <input name="lot_no" maxLength={settings.max_code_length} autoComplete="off" className={`${field} font-mono uppercase`} />
        </label>
      )}
      <label className="mb-6 block text-sm font-semibold">
        Supplier <span className="font-normal text-slate-400">(optional)</span>
        <input name="supplier" maxLength={settings.max_supplier_length} className={field} />
      </label>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items} className={primaryButton}>{busy ? 'Saving…' : existing ? 'Add stock' : 'Add item'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
