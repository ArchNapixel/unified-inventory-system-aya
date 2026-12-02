import { useEffect, useState, type FormEvent } from 'react'
import { api, currencySymbol, money, plural, settings, type Item, type Movement, useChanges, useConsiderationsInUse } from './api'
import ItemTable, { ActionLink, AddItemButton, useItemName } from './ItemTable'
import { inStock, isReady, needsPrice, ordered, qty, stockText } from './units'
import Modal, { ConfirmDelete, field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { ReversalTag } from './Reversal'
import { AddItemForm, type Received } from './SupplyIn'
import ReleaseStock from './ReleaseStock'
import Suggest from './Suggest'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, Tabs, useFilters, usePage } from './Filters'

// Leaves #/inventory/add or #/inventory/release, closing that popup.
const closeForm = () => { location.hash = '#/inventory' }

// All items plus every stock movement, and where stock is recorded: Add item (a delivery) and Release stock (a list of
// items to one department), for admins and encoders. `open` is the form the address asks for. Admins also edit and delete items.
export default function OverallInventory({ isAdmin, open }: { isAdmin: boolean; open: 'add' | 'release' | null }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const itemFilter = useFilters({ q: '', stock: '', price: '', brand: '', type: '', unit: '', user: '', from: '', to: '' })
  const moveFilter = useFilters({ q: '', direction: '', place: '', user: '', from: '', to: '' })
  const [editing, setEditing] = useState<Item | null>(null)
  const [priceUnitId, setPriceUnitId] = useState<string>() // a Needs price tag opens Edit item on that unit's price
  const [deleting, setDeleting] = useState<Item | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const changes = useChanges()
  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<Movement[]>('/movements').then(setMovements, (e) => setError(e.message))
  }, [changes])

  function onReceived({ item, movement }: Received, isNew: boolean) {
    setItems((list) => [item, ...(list ?? []).filter((i) => i.id !== item.id)])
    setMovements((list) => [movement, ...(list ?? [])])
    const received = `${qty(movement.quantity)} ${movement.unit?.name ?? ''}`
    const unpriced = movement.unit?.price === null ? ` ${movement.unit.name} needs a price before it can be released.` : ''
    setDone(isNew
      ? `Added “${item.name}” with ${received} in stock.${unpriced}`
      : `Added ${received} of ${item.name}. Now ${stockText(item)} in stock.${unpriced}`)
    closeForm()
  }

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

  // Central only passes stock through, so the list shows items in stock there unless the Stock filter says otherwise.
  // In-stock items that aren't ready to release (missing a price or what a pack holds) come first: they block releases.
  const stocked = items?.filter(inStock)
  const notReady = stocked?.filter((i) => !isReady(i)).length ?? 0
  const f = itemFilter.filters
  const shown = items && items.filter((i) =>
    matches(f.q, i.name, i.product_code, i.brand, i.type, i.added_by?.username)
    && (!f.brand || i.brand === f.brand)
    && (!f.type || i.type === f.type)
    && (f.stock === 'all' || (f.stock === 'out') !== inStock(i))
    && (!f.price || (f.price === 'notready' ? !isReady(i) : (f.price === 'none') === needsPrice(i)))
    && (!f.unit || i.units.some((u) => u.name === f.unit))
    && (!f.user || i.added_by?.username === f.user)
    && inDateRange(i.created_at, f.from, f.to))
    .sort((a, b) => Number(isReady(a)) - Number(isReady(b)))
  const showNotReady = () => itemFilter.setFilters((x) => ({ ...x, price: x.price === 'notready' ? '' : 'notready' }))

  const m = moveFilter.filters
  // Supplier for deliveries; department for releases and reversed releases.
  const place = (x: Movement) => x.department?.name ?? x.supplier
  const shownMoves = movements && movements.filter((x) =>
    matches(m.q, x.item?.name, x.item?.product_code, x.item?.brand, x.item?.type)
    && (!m.direction || x.direction === m.direction)
    && (!m.place || place(x) === m.place)
    && (!m.user || x.recorded_by?.username === m.user)
    && inDateRange(x.created_at, m.from, m.to))
  const itemPage = usePage(shown, f)
  const movePage = usePage(shownMoves, m)
  const [tab, setTab] = useState<'items' | 'movements'>('items')
  const cell = 'px-3 py-2'

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Overall Inventory</h1>
        <div className="flex flex-wrap gap-3">
          <ActionLink href="#/inventory/release" icon="M5 12h14">Release stock</ActionLink>
          <AddItemButton />
        </div>
      </div>

      {/* Tabs, with the "needs a price" notice on the same line so it takes no extra height. */}
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <Tabs tabs={[['items', 'Items'], ['movements', 'Stock movements']]} active={tab} onChange={setTab} />
        {isAdmin && notReady > 0 && tab === 'items' && (
          <p className="pb-1.5 text-sm text-amber-900">
            <span className="font-bold">{plural(notReady)} {notReady === 1 ? 'isn’t' : 'aren’t'} ready to release</span>: set every unit’s price and what each pack holds.{' '}
            <button onClick={showNotReady} className="font-semibold underline underline-offset-2">{f.price === 'notready' ? 'Show all' : 'Show them'}</button>
          </p>
        )}
      </div>

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {tab === 'items' ? (<>
        <FilterBar
          filter={itemFilter}
          search={{ key: 'q', label: 'Search items', placeholder: 'Search items by name, brand, type, code or user' }}
          fields={[
            { key: 'stock', label: 'Stock', options: [['out', 'Out of stock'], ['all', 'All items']] },
            { key: 'brand', label: 'Brand', options: distinct(items?.map((i) => i.brand) ?? []) },
            { key: 'type', label: 'Type', options: distinct(items?.map((i) => i.type) ?? []) },
            { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price'], ['notready', 'Not ready to release']] },
            { key: 'unit', label: 'Unit', options: distinct(items?.flatMap((i) => i.units.map((u) => u.name)) ?? []) },
            { key: 'user', label: 'Added by', options: distinct(items?.map((i) => i.added_by?.username) ?? []) },
            { from: 'from', to: 'to', label: 'Added' },
          ]}
        />
        <ItemTable
          items={itemPage.rows ?? null}
          onEdit={isAdmin ? (item, unitId) => { setEditing(item); setPriceUnitId(unitId) } : undefined}
          onDelete={isAdmin ? setDeleting : undefined}
          empty={items?.length
            ? itemFilter.active ? <NoMatches onClear={itemFilter.clear} />
              : <>Nothing is in stock at central. <button onClick={() => itemFilter.setFilters((x) => ({ ...x, stock: 'all' }))} className="font-semibold text-blue-700 hover:underline">Show all items</button></>
            : isAdmin ? <>No items yet. <a href="#/inventory/add" className="font-semibold text-blue-700 hover:underline">Add your first item</a>.</> : 'No items yet.'}
        />
        {items && <Pager pager={itemPage} total={f.stock ? items.length : stocked!.length} noun={['item', 'items']} />}
      </>) : (<>
        <FilterBar
          filter={moveFilter}
          search={{ key: 'q', label: 'Search movements', placeholder: 'Search movements by item, brand, type or code' }}
          fields={[
            { key: 'direction', label: 'Direction', options: [['in', 'Stock in (+)'], ['out', 'Stock out (−)']] },
            { key: 'place', label: 'From / to', options: distinct(movements?.map(place) ?? []) },
            { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
            { from: 'from', to: 'to', label: 'Date' },
          ]}
        />
        <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-navy-900 text-white">
              <tr>
                {['Date & time', 'Item', 'Qty', 'From / to', 'Recorded by'].map((h) => (
                  <th key={h} className={`${cell} font-bold ${h === 'Qty' ? 'text-right' : ''}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {movePage.rows?.map((m) => {
                const at = new Date(m.created_at)
                const isIn = m.direction === 'in'
                return (
                  <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                    <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                      {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className={`${cell} whitespace-nowrap`}>
                      <span className="font-bold">{m.item?.name ?? '—'}</span>
                      {m.item?.product_code && <span className="ml-2 font-mono text-xs text-slate-500">{m.item.product_code}</span>}
                    </td>
                    <td className={`${cell} text-right whitespace-nowrap`}>
                      <span className={`font-bold tabular-nums ${isIn ? 'text-green-700' : 'text-red-700'}`}>
                        <span className="sr-only">{isIn ? 'Stock in' : 'Stock out'} </span>{isIn ? '+' : '−'}{qty(m.quantity)}
                      </span> <span className="text-slate-500">{m.unit?.name}</span><ReversalTag m={m} />
                    </td>
                    <td className={cell}>{place(m) ?? '—'}</td>
                    <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  </tr>
                )
              })}
              {shownMoves?.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={moveFilter.clear} /> : 'No stock has moved yet. Supply In and Supply Out entries show up here.'}</td></tr>
              )}
              {!movements && !error && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {movements && <Pager pager={movePage} total={movements.length} noun={['movement', 'movements']} />}
        {movements?.length === settings.history_limit && <p className="text-sm text-slate-500">Only the newest {settings.history_limit.toLocaleString('en-US')} movements are loaded (Settings).</p>}
      </>)}

      <Modal open={!!editing} onClose={() => setEditing(null)} wide title="Edit item">
        {editing && <EditItemForm item={editing} priceUnitId={priceUnitId} others={items?.filter((i) => i.id !== editing.id) ?? []} onSaved={saved} onCancel={() => setEditing(null)} />}
      </Modal>
      <Modal open={open === 'add'} onClose={closeForm} title="Add item">
        <AddItemForm items={items} onReceived={onReceived} onCancel={closeForm} />
      </Modal>
      <Modal open={open === 'release'} onClose={closeForm} wide title="Release stock" description="Add items to the list, check the quantities, then release them all to one department.">
        <ReleaseStock isAdmin={isAdmin} />
      </Modal>
      <ConfirmDelete name={deleting?.name} noun="item" also="with its stock history and any of it still at departments" onConfirm={() => remove(deleting!)} onClose={() => setDeleting(null)} />
    </section>
  )
}

// Admins edit the item's name, code, brand and type, and per unit: price, contents ("1 box = 50 pc") and decimals.
// Stock is never edited here; it changes only through deliveries, releases and reversals. Prices and contents are
// shared by every item with the same brand + type (the database copies a change to all of them).
// `others`: the other items, for the spelling fix and suggestions (its own old values aren't used, so fixing a typo sticks).
function EditItemForm({ item, priceUnitId, others, onSaved, onCancel }: { item: Item; priceUnitId?: string; others: Item[]; onSaved: (item: Item) => void; onCancel: () => void }) {
  const nameBox = useItemName(item.name, others.map((i) => i.name))
  const brands = [...new Set(others.flatMap((i) => (i.brand ? [i.brand] : [])))].sort()
  const types = [...new Set(others.flatMap((i) => (i.type ? [i.type] : [])))].sort()
  const brandBox = useItemName(item.brand ?? '', brands)
  const typeBox = useItemName(item.type ?? '', types)
  const lower = (s: string | null) => (s ?? '').trim().toLowerCase()
  const moved = lower(brandBox.name) !== lower(item.brand) || lower(typeBox.name) !== lower(item.type)
  const joins = moved && others.find((i) => lower(i.brand) === lower(brandBox.name) && lower(i.type) === lower(typeBox.name))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The expiry mark is offered while some department tracks expiry dates, and always on an item that has it.
  const inUse = useConsiderationsInUse()
  const showExpiry = item.has_expiry || inUse.includes('expiry')
  const showRestricted = item.restricted || inUse.includes('restricted')
  const showSerials = item.has_serials || inUse.includes('serials')
  const [newName, setNewName] = useState('') // Add unit row: once named, the Contains lists offer it
  const units = ordered(item.units)
  const input = field.replace('mt-1.5 ', '')
  const adding = newName.trim()
  // A save that changes a price or pack contents waits here for the admin to confirm it.
  const [pending, setPending] = useState<{ body: object; changes: string[]; group: Item[]; product: string } | null>(null)

  // What the form changes in the prices and pack contents the brand + type group shares, as "box: ₱200.00 → ₱240.00".
  function sharedChanges(form: FormData) {
    const price = (p: number | null) => (p === null ? 'no price' : money(p))
    const contents = (unit: string, n: number | null, innerId: string | null) => {
      const inner = innerId === 'new' ? adding : units.find((u) => u.id === innerId)?.name
      return n && inner ? `1 ${unit} = ${qty(n)} ${inner}` : 'contents not set'
    }
    return units.flatMap((u) => {
      const out: string[] = []
      const typed = String(form.get(`price-${u.id}`) ?? '').trim()
      const next = typed === '' ? null : Number(typed)
      if (next !== u.price) out.push(`${u.name}: ${price(u.price)} → ${price(next)}`)
      if (form.has(`contains-${u.id}`)) {
        const n = String(form.get(`contains-${u.id}`)).trim()
        const innerId = String(form.get(`inner-${u.id}`) ?? '') || null
        const nextN = n === '' ? null : Number(n)
        if (nextN !== u.contains || innerId !== u.contains_unit_id)
          out.push(`${contents(u.name, u.contains, u.contains_unit_id)} → ${contents(u.name, nextN, innerId)}`)
      }
      return out
    })
  }

  async function send(body: object) {
    setBusy(true)
    setError('')
    try {
      onSaved(await api<Item>(`/items/${item.id}`, { method: 'PATCH', body: JSON.stringify(body) }))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
      setPending(null)
    }
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const body = {
      name: form.get('name'),
      product_code: form.get('product_code'),
      brand: form.get('brand'),
      type: form.get('type'),
      low_stock_level: form.get('low_stock_level'), // blank = use Settings' level
      ...(showExpiry ? { has_expiry: form.get('has_expiry') === 'on' } : {}),
      ...(showRestricted ? { restricted: form.get('restricted') === 'on' } : {}),
      ...(showSerials ? { has_serials: form.get('has_serials') === 'on' } : {}),
      units: units.map((u) => ({
        id: u.id,
        price: form.get(`price-${u.id}`),
        contains: form.get(`contains-${u.id}`),
        contains_unit_id: form.get(`inner-${u.id}`),
        decimals: form.get(`decimals-${u.id}`) === 'on',
      })),
      new_unit: adding ? { name: adding, price: form.get('price-new') } : null,
    }
    const changes = sharedChanges(form)
    if (!changes.length) return send(body)
    // The other items that share these prices and contents (same brand + type as the form says).
    const group = others.filter((i) => lower(i.brand) === lower(String(form.get('brand'))) && lower(i.type) === lower(String(form.get('type'))))
    setPending({ body, changes, group, product: `${String(form.get('brand')).trim()} ${String(form.get('type')).trim()}` })
  }

  return (
    <form onSubmit={save}>
      <div className="mb-5 grid gap-4 sm:grid-cols-[1fr_16rem]">
        <label className="block text-sm font-semibold">
          Name
          <input name="name" required maxLength={settings.max_name_length} value={nameBox.name} onChange={nameBox.onChange} onBlur={nameBox.onBlur} autoFocus={!priceUnitId} className={field} />
          {nameBox.note}
        </label>
        <label className="block text-sm font-semibold">
          Product code
          <input name="product_code" required maxLength={settings.max_code_length} defaultValue={item.product_code ?? ''} className={`${field} font-mono uppercase`} />
        </label>
        <label className="block text-sm font-semibold">
          Brand
          <Suggest name="brand" required maxLength={settings.max_name_length} options={brands} value={brandBox.name} onChange={(v) => brandBox.onChange({ target: { value: v } })} onBlur={brandBox.onBlur} placeholder="e.g. Faber-Castell" className={field} />
          {brandBox.note}
        </label>
        <label className="block text-sm font-semibold">
          Type
          <Suggest name="type" required maxLength={settings.max_name_length} options={types} value={typeBox.name} onChange={(v) => typeBox.onChange({ target: { value: v } })} onBlur={typeBox.onBlur} placeholder="e.g. Dust-Free Eraser" className={field} />
          {typeBox.note}
        </label>
        <label className="block text-sm font-semibold">
          Reorder level
          <input name="low_stock_level" type="number" inputMode="numeric" min={0} max={1_000_000} step={1} defaultValue={item.low_stock_level ?? ''} placeholder={`Default: ${settings.low_stock_level.toLocaleString('en-US')}`} className={field} />
          <span className="mt-1 block text-xs font-normal text-slate-500">Departments see LOW when the largest unit is at or below this. Blank uses the default from Settings.</span>
        </label>
        {showExpiry && (
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input name="has_expiry" type="checkbox" defaultChecked={item.has_expiry} className="mt-0.5 size-4" />
            <span><span className="font-semibold">Has an expiry date</span><br /><span className="text-slate-500">Deliveries of it ask for an expiry date. Applies to every item of this brand and type.</span></span>
          </label>
        )}
        {showSerials && (
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input name="has_serials" type="checkbox" defaultChecked={item.has_serials} className="mt-0.5 size-4" />
            <span><span className="font-semibold">Tracked by serial number</span><br /><span className="text-slate-500">Each unit has its own serial number. Can’t be changed while the item has stock. Applies to every item of this brand and type.</span></span>
          </label>
        )}
        {showRestricted && (
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input name="restricted" type="checkbox" defaultChecked={item.restricted} className="mt-0.5 size-4" />
            <span><span className="font-semibold">Restricted item</span><br /><span className="text-slate-500">Departments that track restricted items must give a reference (such as a prescription number) to sell or use it. Applies to every item of this brand and type.</span></span>
          </label>
        )}
        {joins && <p className="text-sm text-amber-900 sm:col-span-2">Saving joins the other {brandBox.name.trim()} {typeBox.name.trim()} items: this item takes their prices and pack contents.</p>}
      </div>

      <h3 className="mb-1 text-sm font-semibold">Units</h3>
      <div className="mb-6 overflow-x-auto rounded-lg border border-navy-100">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-50 text-slate-600">
            <tr>
              <th className="px-3 py-2 font-semibold">Unit</th>
              <th className="px-3 py-2 font-semibold">Price per unit ({currencySymbol()})</th>
              <th className="px-3 py-2 font-semibold">Contains</th>
              <th className="px-3 py-2 font-semibold">Decimals</th>
            </tr>
          </thead>
          <tbody>
            {units.map((u) => {
              const others = units.filter((o) => o.id !== u.id)
              // The smallest unit (another unit holds it, it holds nothing) has nothing to set here.
              const smallest = !u.contains_unit_id && units.some((o) => o.contains_unit_id === u.id)
              return (
                <tr key={u.id} className="border-t border-navy-100">
                  <td className="px-3 py-2 font-bold">{u.name}</td>
                  <td className="px-3 py-2">
                    <input name={`price-${u.id}`} aria-label={`Price per ${u.name}`} type="number" min={0} max={Math.max(settings.max_price, u.price ?? 0)} step="0.01" inputMode="decimal" onKeyDown={numberKeys} defaultValue={u.price ?? ''} placeholder="Needs price" autoFocus={u.id === priceUnitId} className={`${input} w-32`} />
                  </td>
                  <td className="px-3 py-2">
                    {!smallest && (others.length || adding) ? (
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <span>1 {u.name} =</span>
                        <input name={`contains-${u.id}`} aria-label={`How many in 1 ${u.name}`} type="number" min={0.001} max={Math.max(settings.max_contents, u.contains ?? 0)} step="any" inputMode="decimal" onKeyDown={numberKeys} defaultValue={u.contains ?? ''} className={`${input} w-24`} />
                        <select name={`inner-${u.id}`} aria-label={`Unit inside 1 ${u.name}`} defaultValue={u.contains_unit_id ?? ''} className={`${input} w-28`}>
                          <option value="">not set</option>
                          {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                          {adding && <option value="new">{adding} (new)</option>}
                        </select>
                      </div>
                    ) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2">
                    <input name={`decimals-${u.id}`} aria-label={`${u.name} allows decimals`} type="checkbox" defaultChecked={u.decimals} className="size-4 accent-blue-700" />
                  </td>
                </tr>
              )
            })}
            <tr className="border-t border-navy-100 bg-navy-50/40">
              <td className="px-3 py-2">
                <Suggest aria-label="New unit name" maxLength={settings.max_unit_length} options={settings.units} value={newName} onChange={setNewName} placeholder="Add unit, e.g. pc" className={`${input} w-32`} />
              </td>
              <td className="px-3 py-2">
                <input name="price-new" aria-label="Price per new unit" type="number" min={0} max={settings.max_price} onKeyDown={numberKeys} step="0.01" inputMode="decimal" disabled={!adding} placeholder="Needs price" className={`${input} w-32`} />
              </td>
              <td className="px-3 py-2" colSpan={2} />
            </tr>
          </tbody>
        </table>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>

      {/* Cancel comes first, so Enter doesn't confirm by accident. */}
      <Modal open={!!pending} onClose={() => setPending(null)} title={`Change ${pending?.product ?? ''}?`}>
        {pending && (
          <>
            <ul className="mb-4 list-disc pl-5 text-sm">
              {pending.changes.map((c) => <li key={c}>{c}</li>)}
            </ul>
            <p className="mb-6 text-sm text-slate-600">
              {pending.group.length > 0 && <>Items with the same brand and type share one price and pack contents, so this also changes <span className="font-bold text-navy-900">{plural(pending.group.length)}</span>: {pending.group.map((i) => (i.product_code ? `${i.name} (${i.product_code})` : i.name)).join(', ')}. </>}
              Every department sees it right away. Past sales keep the price they were sold at.
            </p>
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={() => setPending(null)} className={secondaryButton}>Cancel</button>
              <button type="button" onClick={() => send(pending.body)} disabled={busy} className={primaryButton}>{busy ? 'Saving…' : pending.group.length ? 'Change for all' : 'Save changes'}</button>
            </div>
          </>
        )}
      </Modal>
    </form>
  )
}
