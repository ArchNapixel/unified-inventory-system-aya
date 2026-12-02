import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api, post, savedSession, settings, type Item, type Movement, useChanges, useConsiderationsInUse, useNames } from './api'
import { useItemName } from './ItemTable'
import Suggest from './Suggest'
import { guessUnit, mostSimilar } from './unitGuess'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, ReversalTag, ReverseButton, ReverseDialog } from './Reversal'
import { inStock, ordered, qty } from './units'
import { lineProblems, type Problems } from './receive'

// Every delivery to central. Add item records a whole delivery at once (this is the encoders' only page); admins can reverse a line here.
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

  // The save reloads the lists (see useChanges), so only the message and closing are left to do.
  function onReceived(message: string) {
    setDone(message)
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
      <Modal open={adding} onClose={() => setAdding(false)} wide title="Add items" description="Add each item that arrived, then save the whole delivery at once.">
        <ReceiveDelivery items={items} onReceived={onReceived} onCancel={() => setAdding(false)} />
      </Modal>
    </section>
  )
}

// One item of the delivery being built: `body` is what's sent; the rest is how the list shows it.
type Line = { body: Record<string, unknown>; code: string; name: string; detail: string }
type Draft = { supplier: string; note: string; lines: Line[] }

// The list is kept in this browser per user, so a closed popup or tab doesn't lose a long delivery.
const draftKey = () => `receive-list:${savedSession()?.username ?? ''}`
const loadDraft = (): Draft => ({ supplier: '', note: '', lines: [], ...JSON.parse(localStorage.getItem(draftKey()) ?? 'null') })

type ReceiveProps = { items: Item[] | null; onReceived: (message: string) => void; onCancel: () => void }

// A delivery arriving at central: add each item with the form, then save the whole list at once (all or nothing).
// Used by Supply In's and Overall Inventory's Add item button.
export function ReceiveDelivery({ items, onReceived, onCancel }: ReceiveProps) {
  const [draft, setDraft] = useState(loadDraft)
  const [formKey, setFormKey] = useState(0) // a new key gives the line form a fresh start (Clear)
  const [clearing, setClearing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { localStorage.setItem(draftKey(), JSON.stringify(draft)) }, [draft])
  const { lines } = draft
  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))

  function addLine(line: Line) {
    update({ lines: [...lines, line] })
    setError('')
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      // Items of one brand + type share each unit's pack contents (the database copies them in), so only the first
      // new item of a group says them; resending them on a later line would count as changing what's already set.
      const told = new Set<string>()
      const bodies = lines.map(({ body }) => {
        if (body.item_id || !body.inner_unit) return body
        const key = [body.brand, body.type, body.unit].map((x) => String(x ?? '').trim().toLowerCase()).join('|')
        if (!told.has(key)) { told.add(key); return body }
        const { contains, inner_unit, ...rest } = body // eslint-disable-line @typescript-eslint/no-unused-vars
        return rest
      })
      await post('/supply-in', { supplier: draft.supplier, note: draft.note, lines: bodies })
      localStorage.removeItem(draftKey())
      onReceived(`Received ${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'}${draft.supplier.trim() ? ` from ${draft.supplier.trim()}` : ''}.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      <div className="grid gap-5 lg:grid-cols-2">
        {/* The item being filled in */}
        <div className="min-w-0 self-start rounded-lg border border-navy-100 p-4">
          <LineForm key={formKey} items={items} lines={lines} onAdd={addLine} onClear={() => setFormKey((k) => k + 1)} />
        </div>

        {/* The delivery so far; only its list scrolls. Sized so the popup fits a 1366×768 screen. */}
        <div className="flex min-w-0 flex-col lg:h-[calc(100vh-14rem)] lg:min-h-96">
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-semibold">
              Supplier <span className="font-normal text-slate-400">(optional)</span>
              <input value={draft.supplier} onChange={(e) => update({ supplier: e.target.value })} maxLength={settings.max_supplier_length} className={field} />
            </label>
            <label className="block text-sm font-semibold">
              Note <span className="font-normal text-slate-400">(optional)</span>
              <input value={draft.note} onChange={(e) => update({ note: e.target.value })} maxLength={settings.max_note_length} className={field} />
            </label>
          </div>

          <div className="flex min-h-48 flex-1 flex-col rounded-lg border border-navy-900 bg-white">
            <div className="flex items-center justify-between gap-3 border-b border-navy-100 px-3 py-2 text-sm">
              <span className="font-semibold">On this delivery: {lines.length.toLocaleString('en-US')} line{lines.length === 1 ? '' : 's'}</span>
              {lines.length > 0 && <button onClick={() => setClearing(true)} className="font-semibold text-red-700 hover:underline">Clear list</button>}
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {lines.map((l, n) => (
                <li key={l.code} className="flex items-center gap-3 border-t border-navy-100 px-3 py-2 first:border-t-0">
                  <div className="min-w-0 flex-1">
                    <span className="mr-2 font-mono text-[13px] text-slate-500">{l.code}</span>
                    <span className="font-bold">{l.name}</span>
                    <span className="block text-slate-500">{l.detail}</span>
                  </div>
                  <button onClick={() => update({ lines: lines.filter((_, i) => i !== n) })} aria-label={`Remove ${l.name}`} className="rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 hover:text-red-700">×</button>
                </li>
              ))}
              {!lines.length && <li className="px-4 py-6 text-center text-slate-500">Nothing yet. Fill in an item on the left and choose Add to list.</li>}
            </ul>
          </div>

          {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}

          <div className="mt-3 flex flex-wrap gap-3">
            <button onClick={save} disabled={busy || !lines.length} className={primaryButton}>{busy ? 'Saving…' : `Save delivery (${lines.length.toLocaleString('en-US')})`}</button>
            <button type="button" onClick={onCancel} className={secondaryButton}>Close</button>
          </div>
        </div>
      </div>

      <Modal open={clearing} onClose={() => setClearing(false)} title="Clear the list?" description={`This removes all ${lines.length.toLocaleString('en-US')} lines from the list. Nothing has been saved, and stock doesn’t change.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setClearing(false)} className={secondaryButton}>Cancel</button>
          <button onClick={() => { update({ lines: [] }); setClearing(false) }} className="rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800">Clear list</button>
        </div>
      </Modal>
    </>
  )
}

const NEW_UNIT = '__new__' // the unit picker's "New unit…" choice
const squash = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '') // ERASER-1 and eraser 1 look alike

type LineFormProps = { items: Item[] | null; lines: Line[]; onAdd: (line: Line) => void; onClear: () => void }

// One item arriving. Whoever records it also says what one pack holds ("1 box holds 20 pcs"); prices are set by admins
// in Edit item. Adding queues the line and keeps the form as it is (the next item is often the same but for its
// code); Clear empties it. Nothing is saved until the delivery is.
// ponytail: a product code can be on the list once; a second unit of the same item goes in as another delivery.
function LineForm({ items, lines, onAdd, onClear }: LineFormProps) {
  const queued = lines.map((l) => l.code)
  const [holds, setHolds] = useState('') // pack contents count; once typed, the smaller unit is required
  const [innerUnit, setInnerUnit] = useState(settings.default_inner_unit) // the smaller unit in pack contents
  const [code, setCode] = useState('')
  const nameBox = useItemName('')
  // Brand and type: suggested from the most similar saved item when the name box is left, and picked from saved values.
  // They decide which items departments see as one product.
  const { names: brands } = useNames('brands')
  const { names: types, group: typeGroup } = useNames('types')
  const brandBox = useItemName('')
  const typeBox = useItemName('')
  // Serial numbers are offered only while some department tracks them.
  const inUse = useConsiderationsInUse()
  const [markSerials, setMarkSerials] = useState(false)
  const [serialText, setSerialText] = useState('') // one serial number per line
  const [typedUnit, setTypedUnit] = useState<string | null>(null) // null until the user picks or types a unit; then the guess stops
  const [quantity, setQuantity] = useState('')
  const [tried, setTried] = useState(false) // Add to list was pressed: empty boxes are called out too
  // The product code (required) decides the item: a known code adds to that item, a new one creates an item (even
  // when the name is taken under another code).
  const codeTyped = code.trim().toUpperCase()
  const byCode = codeTyped ? items?.find((i) => i.product_code?.toUpperCase() === codeTyped) : undefined
  // A saved code that differs only in dashes or spaces: probably the same item, mistyped.
  const similar = codeTyped.length >= 3 && !byCode ? items?.find((i) => i.product_code && squash(i.product_code) === squash(codeTyped)) : undefined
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
  const same = (a: unknown, b: string) => String(a ?? '').trim().toLowerCase() === b.trim().toLowerCase()
  const groupContents = inner ? undefined : (items ?? []).filter((i) => i.id !== existing?.id && inGroup(i)).flatMap((i) => {
    const u = i.units.find((x) => x.contains_unit_id && x.name.toLowerCase() === unit.trim().toLowerCase())
    const held = u && i.units.find((x) => x.id === u.contains_unit_id)
    return u && held ? [{ contains: u.contains ?? 0, name: held.name }] : []
  })[0] ?? (() => {
    // Or a new item already on this delivery: it will be saved first, and the database copies its contents across.
    const l = lines.find((x) => !x.body.item_id && !!x.body.inner_unit && !!x.body.contains && !!brand && !!type && same(x.body.brand, brand) && same(x.body.type, type) && same(x.body.unit, unit))
    return l ? { contains: Number(l.body.contains), name: String(l.body.inner_unit) } : undefined
  })()
  // Serial numbers: the item's mark (or its group's), or ticked here while no stock exists to contradict it.
  const markedSerials = existing ? existing.has_serials : (items ?? []).some((i) => i.has_serials && inGroup(i))
  const needsSerials = markedSerials || markSerials
  const serialCount = serialText.split('\n').filter((x) => x.trim()).length
  const inline = field.replace('mt-1.5 w-full ', '')
  // A unit allows decimals (2.5 kg) when the item already says so, or for a new unit when Settings lists its name.
  const decimals = known ? known.decimals : settings.decimal_units.some((u) => u.toLowerCase() === unit.trim().toLowerCase())

  // Every reason this line would be refused, shown beside its box as it is typed (receive.ts).
  const packAsked = !inner && !groupContents
  const target = existing?.units.find((u) => u.name.toLowerCase() === innerUnit.trim().toLowerCase())
  let loops = false // the smaller unit already holds this one
  for (let at = target, n = 0; known && at && n < 20; n++) {
    if (at.id === known.id) { loops = true; break }
    const next: typeof at | undefined = existing!.units.find((u) => u.id === at!.contains_unit_id)
    at = next
  }
  const serialList = needsSerials ? serialText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : null
  const input = { code, name, brand, type, unit, quantity, decimals, packAsked, holds, inner: innerUnit, loops, serials: serialList, queued }
  const problems = lineProblems(input, settings, tried, queued.length)
  const err = (k: keyof Problems) => problems[k] && <span role="alert" className="mt-1 block text-xs font-normal text-red-600">{problems[k]}</span>
  const bad = 'aria-invalid:border-red-600'

  // Leaving the name box: suggest brand and type from the most similar item while both are empty.
  function nameLeft() {
    const final = nameBox.name
    if (brandBox.name || typeBox.name) return
    const like = mostSimilar(final, (items ?? []).filter((i) => i.brand && i.type))
    if (!like) return
    brandBox.set(like.brand!)
    typeBox.set(like.type!)
  }

  // A barcode scanner types the code and presses Enter: go on to the next box instead of adding a half-filled line.
  function codeKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    ;(e.currentTarget.form!.elements.namedItem(byCode ? 'quantity' : 'name') as HTMLElement | null)?.focus()
  }

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (Object.keys(lineProblems(input, settings, true, queued.length)).length) return setTried(true)
    const form = Object.fromEntries(new FormData(e.currentTarget))
    // The smaller unit is filled in for convenience: it only counts once how many a pack holds is typed.
    if (!holds) delete form.inner_unit
    const body = { ...form, has_serials: markSerials && !markedSerials, ...(existing ? { item_id: existing.id } : {}) }
    const detail = [`${qty(Number(form.quantity))} ${unit.trim()}`, existing ? null : 'new item', needsSerials ? `${serialCount.toLocaleString('en-US')} serials` : null]
    onAdd({ body, code: codeTyped, name, detail: detail.filter(Boolean).join(' · ') })
    // Keep what was added: a saved item's values become typed ones, so a new code alone can follow. Serials are per unit, so they go.
    nameBox.set(name); brandBox.set(brand); typeBox.set(type); setTypedUnit(unit); setSerialText(''); setTried(false)
    const codeBox = e.currentTarget.elements.namedItem('product_code') as HTMLInputElement
    codeBox.focus()
    codeBox.select()
  }

  return (
    // noValidate: the browser's own pop-ups are off, so the messages below are the only ones.
    <form noValidate onSubmit={add}>
      <div className="mb-4 grid grid-cols-2 gap-4">
      <label className="block text-sm font-semibold">
        Product code
        <input name="product_code" required maxLength={settings.max_code_length} autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={codeKey} aria-invalid={!!problems.code} className={`${field} ${bad} font-mono uppercase`} />
        {err('code')}
        {existing && <span className="mt-1 block text-xs font-normal text-slate-500" role="status">Saved item: this stock is added to it.</span>}
        {similar && (
          <span className="mt-1 block text-xs font-normal text-amber-800" role="status">
            Did you mean <button type="button" onClick={() => setCode(similar.product_code!)} className="font-mono font-semibold text-blue-700 hover:underline">{similar.product_code}</button> ({similar.name})?
          </span>
        )}
      </label>
      <label className="block text-sm font-semibold">
        Item name
        <Suggest
          name="name" required maxLength={settings.max_name_length} value={name} readOnly={!!byCode} onChange={(v) => nameBox.onChange({ target: { value: v } })}
          onBlur={byCode ? undefined : nameLeft} aria-invalid={!!problems.name} className={`${field} ${bad} read-only:bg-slate-100`}
          options={[...new Set(items?.map((i) => i.name))]}
        />
        {err('name')}
      </label>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-4">
        <label className="block text-sm font-semibold">
          Brand
          {existing
            ? <input value={brand} readOnly className={`${field} bg-slate-100`} />
            : <Suggest name="brand" required maxLength={settings.max_name_length} options={brands} value={brandBox.name} onChange={(v) => brandBox.onChange({ target: { value: v } })} placeholder="e.g. Faber-Castell" aria-invalid={!!problems.brand} className={`${field} ${bad}`} />}
          {!existing && err('brand')}
        </label>
        <label className="block text-sm font-semibold">
          Type
          {existing
            ? <input value={type} readOnly className={`${field} bg-slate-100`} />
            : <Suggest name="type" required maxLength={settings.max_name_length} options={types} group={typeGroup} value={typeBox.name} onChange={(v) => typeBox.onChange({ target: { value: v } })} placeholder="e.g. Dust-Free Eraser" aria-invalid={!!problems.type} className={`${field} ${bad}`} />}
          {!existing && err('type')}
        </label>
      </div>
      <div className="mb-4 grid gap-4 grid-cols-2">
        <label className="block text-sm font-semibold">
          Quantity
          {needsSerials
            ? <input name="quantity" type="number" value={serialCount || ''} readOnly required title="One per serial number below" aria-invalid={!!problems.quantity} className={`${field} ${bad} bg-slate-100`} />
            : <input name="quantity" type="number" min={decimals ? 0.001 : 1} max={settings.max_quantity} onKeyDown={numberKeys} step={decimals ? 'any' : 1} inputMode={decimals ? 'decimal' : 'numeric'} required value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-invalid={!!problems.quantity} className={`${field} ${bad}`} />}
          {err('quantity')}
        </label>
        <label className="block text-sm font-semibold">
          Unit
          {existing ? (
            // A saved item's units are picked, so a typo can't start a new unit by accident; "New unit…" is a deliberate choice.
            <>
              <select value={known ? known.name : NEW_UNIT} onChange={(e) => setTypedUnit(e.target.value === NEW_UNIT ? '' : e.target.value)} className={field}>
                {ordered(existing.units).map((u) => <option key={u.id} value={u.name}>{u.name}</option>)}
                <option value={NEW_UNIT}>New unit…</option>
              </select>
              {known
                ? <input type="hidden" name="unit" value={unit} />
                : <Suggest name="unit" required autoFocus maxLength={settings.max_unit_length} options={settings.units} value={unit} onChange={setTypedUnit} placeholder="e.g. case" aria-invalid={!!problems.unit} className={`${field} ${bad}`} />}
            </>
          ) : (
            <Suggest name="unit" required maxLength={settings.max_unit_length} options={settings.units} value={unit} onChange={setTypedUnit} aria-invalid={!!problems.unit} className={`${field} ${bad}`} />
          )}
          {err('unit')}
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
            <input name="contains" type="number" min={0.001} max={settings.max_contents} onKeyDown={numberKeys} step="any" inputMode="decimal" value={holds} onChange={(e) => setHolds(e.target.value)} aria-label={`How many in 1 ${unit.trim() || 'unit'}`} placeholder="20" aria-invalid={!!problems.holds} className={`${inline} ${bad} w-28`} />
            <Suggest
              name="inner_unit" required={!!holds} maxLength={settings.max_unit_length} value={innerUnit} onChange={setInnerUnit} aria-label="Smaller unit inside it" aria-invalid={!!problems.inner} className={`${inline} ${bad} w-32`}
              options={[...new Set([...(existing?.units.map((u) => u.name) ?? []), ...settings.units])]}
            />
          </div>
          {err('holds')}
          {err('inner')}
        </fieldset>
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
          <textarea name="serials" required rows={4} value={serialText} onChange={(e) => setSerialText(e.target.value)} aria-invalid={!!problems.serials} className={`${field} ${bad} font-mono uppercase`} />
          {err('serials')}
        </label>
      )}

      {problems.line && <p role="alert" className="mb-2 text-sm text-red-600">{problems.line}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={!items} className={secondaryButton}>Add to list</button>
        <button type="button" onClick={onClear} className={secondaryButton}>Clear</button>
      </div>
    </form>
  )
}
