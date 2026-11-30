import { useEffect, useState, type FormEvent } from 'react'
import { api, post, settings, type Item, type Movement } from './api'
import { UnitList, useItemName } from './ItemTable'
import { guessUnit, mostSimilar } from './unitGuess'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import { field, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, ReversalTag, ReverseButton, ReverseDialog } from './Reversal'
import { ordered, qty, stockText } from './units'

export type Received = { item: Item; movement: Movement }

// Every delivery to central, to view. Stock is added from Overall Inventory; admins can reverse a delivery here.
export default function SupplyIn({ isAdmin }: { isAdmin: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [reversing, setReversing] = useState<Movement | null>(null)

  useEffect(() => {
    api<Movement[]>('/supply-in').then(setMovements, (e) => setError(e.message))
  }, [])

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
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : <>No deliveries recorded yet. Record arriving stock with Add item on <a href="#/inventory" className="font-semibold text-blue-700 hover:underline">Overall Inventory</a>.</>}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['delivery', 'deliveries']} />}

      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
    </section>
  )
}

type FormProps = { items: Item[] | null; onReceived: (r: Received, isNew: boolean) => void; onCancel: () => void }

// Stock arriving at central. Used by Overall Inventory's Add item button. Whoever records it also says what one pack
// holds ("1 box holds 20 pcs"); prices are set by admins in Edit item.
export function AddItemForm({ items, onReceived, onCancel }: FormProps) {
  const [holds, setHolds] = useState('') // pack contents count; once typed, the smaller unit is required
  const [code, setCode] = useState('')
  const nameBox = useItemName('', items?.map((i) => i.name) ?? [])
  // Brand and type: suggested from the most similar saved item when the name box is left, picked from saved values,
  // and spell-checked against them. They decide which items departments see as one product.
  const brands = [...new Set((items ?? []).flatMap((i) => (i.brand ? [i.brand] : [])))].sort()
  const types = [...new Set((items ?? []).flatMap((i) => (i.type ? [i.type] : [])))].sort()
  const brandBox = useItemName('', brands)
  const typeBox = useItemName('', types)
  const [suggestedFrom, setSuggestedFrom] = useState<string | null>(null)
  const [picked, setPicked] = useState('') // which item, when several share the typed name
  const [typedUnit, setTypedUnit] = useState<string | null>(null) // null until the user types a unit; then the guess stops
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The product code decides the item: a known code adds to that item, a new one creates an item (even when the
  // name is taken under another code). No code: matched by name (any case), after the spelling fix on leaving the box.
  const codeTyped = code.trim().toUpperCase()
  const byCode = codeTyped ? items?.find((i) => i.product_code?.toUpperCase() === codeTyped) : undefined
  const name = byCode?.name ?? nameBox.name
  const typed = name.trim().toLowerCase()
  const sameName = !codeTyped && typed ? items?.filter((i) => i.name.toLowerCase() === typed) ?? [] : []
  const existing = byCode ?? (sameName.length === 1 ? sameName[0] : sameName.find((i) => i.id === picked))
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
    setSuggestedFrom(like.name)
  }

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
      <label className="mb-4 block text-sm font-semibold">
        Product code <span className="font-normal text-slate-400">(optional)</span>
        <input name="product_code" autoFocus list="item-codes" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} className={`${field} font-mono uppercase`} />
      </label>
      <datalist id="item-codes">
        {items?.filter((i) => i.product_code).map((i) => <option key={i.id} value={i.product_code!}>{i.name}</option>)}
      </datalist>
      <label className="mb-1 block text-sm font-semibold">
        Item name
        <input name="name" required list="item-names" autoComplete="off" value={name} readOnly={!!byCode} onChange={nameBox.onChange} onBlur={byCode ? undefined : nameLeft} className={`${field} read-only:bg-slate-100`} />
        {!byCode && nameBox.note}
      </label>
      <datalist id="item-names">
        {items?.map((i) => <option key={i.id} value={i.name}>{[i.product_code ?? 'No code', `${stockText(i)} in stock`].join(' · ')}</option>)}
      </datalist>
      {sameName.length > 1 && (
        <label className="mt-3 block text-sm font-semibold">
          {sameName.length.toLocaleString('en-US')} items are called “{sameName[0].name}”. Which one arrived?
          <select required value={picked} onChange={(e) => setPicked(e.target.value)} className={field}>
            <option value="">Choose by product code</option>
            {sameName.map((i) => <option key={i.id} value={i.id}>{i.product_code ?? 'No code'} · {stockText(i)} in stock</option>)}
          </select>
        </label>
      )}
      <p className="mt-1 mb-4 text-sm text-slate-500">
        {existing
          ? <>Existing item{existing.product_code && <> <span className="font-mono">{existing.product_code}</span></>} · {stockText(existing)} in stock. This adds to it.</>
          : sameName.length > 1 ? null
          : typed ? (codeTyped ? <>New item with code <span className="font-mono">{codeTyped}</span>.</> : 'New item.')
          : 'Enter a product code, or start typing a name to pick an existing item.'}
      </p>
      <div className="mb-4 grid grid-cols-2 gap-4">
        <label className="block text-sm font-semibold">
          Brand
          {existing
            ? <input value={brand || 'Not set'} readOnly className={`${field} bg-slate-100`} />
            : <input name="brand" required list="brands" autoComplete="off" value={brandBox.name} onChange={(e) => { brandBox.onChange(e); setSuggestedFrom(null) }} onBlur={brandBox.onBlur} placeholder="e.g. Faber-Castell" className={field} />}
          {!existing && brandBox.note}
        </label>
        <label className="block text-sm font-semibold">
          Type
          {existing
            ? <input value={type || 'Not set'} readOnly className={`${field} bg-slate-100`} />
            : <input name="type" required list="types" autoComplete="off" value={typeBox.name} onChange={(e) => { typeBox.onChange(e); setSuggestedFrom(null) }} onBlur={typeBox.onBlur} placeholder="e.g. Dust-Free Eraser" className={field} />}
          {!existing && typeBox.note}
        </label>
        <datalist id="brands">{brands.map((b) => <option key={b} value={b} />)}</datalist>
        <datalist id="types">{types.map((t) => <option key={t} value={t} />)}</datalist>
        {!existing && suggestedFrom && <p className="col-span-2 -mt-3 text-xs text-slate-500">Suggested from “{suggestedFrom}”. Change them if this is a different product.</p>}
        {existing && !(existing.brand && existing.type) && <p className="col-span-2 -mt-3 text-xs text-slate-500">An admin sets this item’s brand and type in Edit item.</p>}
      </div>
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
      {inner ? (
        <p className="mb-4 text-sm text-slate-600">1 {known!.name} holds <span className="font-bold tabular-nums">{qty(known!.contains ?? 0)}</span> {inner.name}.</p>
      ) : groupContents ? (
        <p className="mb-4 text-sm text-slate-600">1 {unit.trim()} holds <span className="font-bold tabular-nums">{qty(groupContents.contains)}</span> {groupContents.name}, as for other {brand} {type}.</p>
      ) : (
        <fieldset className="mb-4">
          <legend className="text-sm font-semibold">Pack contents <span className="font-normal text-slate-400">(leave empty if it isn’t opened into smaller units)</span></legend>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm">
            <span>1 {unit.trim() || 'unit'} holds</span>
            <input name="contains" type="number" min={0.001} step="any" inputMode="decimal" value={holds} onChange={(e) => setHolds(e.target.value)} aria-label={`How many in 1 ${unit.trim() || 'unit'}`} placeholder="20" className={`${inline} w-28`} />
            <input name="inner_unit" required={!!holds} list="inner-units" autoComplete="off" aria-label="Smaller unit inside it" placeholder="pcs" className={`${inline} w-32`} />
            <datalist id="inner-units">{[...new Set([...(existing?.units.map((u) => u.name) ?? []), ...settings.units])].map((u) => <option key={u} value={u} />)}</datalist>
          </div>
        </fieldset>
      )}
      <label className="mb-6 block text-sm font-semibold">
        Supplier <span className="font-normal text-slate-400">(optional)</span>
        <input name="supplier" className={field} />
      </label>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items} className={primaryButton}>{busy ? 'Saving…' : existing ? 'Add stock' : 'Add item'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
