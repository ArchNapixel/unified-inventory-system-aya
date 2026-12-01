import { useEffect, useState, type FormEvent } from 'react'
import { api, money, post, settings, type Department, useChanges } from './api'
import { Price } from './ItemTable'
import { canReverse, ReversalTag, ReverseButton, ReverseEntryDialog } from './Reversal'
import { qty } from './units'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, Tabs, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, rowButton, secondaryButton, Toast } from './Modal'

// One row per product and unit: items with the same brand + type are merged ("Faber-Castell Dust-Free Eraser · pcs",
// stock summed), so boxes from different deliveries don't stack up as separate rows. Boxes and loose pieces of the same
// product stay separate rows.
type StockRow = {
  key: string
  name: string // brand + type, or the item's name when it has none
  codes: string[] // product codes of the merged items
  unit_ids: string[] // the merged units, oldest item first: Sell and Use take from them in this order
  item_id: string
  unit_id: string // the oldest merged unit: Open opens from it
  open_max: number // how many of it are here
  quantity: number
  deliveries: number
  last_received_at: string | null // null: the stock came from opening packs, not a delivery
  item: { id: string; name: string; product_code: string | null; brand: string; type: string } | null
  // The smaller unit this one opens into and its price here; null until the admin sets what 1 holds.
  opens_into: { name: string; price: number | null } | null
  unit: {
    name: string
    price: number | null // the central price: one price per unit everywhere
    contains: number | null // "1 box = 50 pc", set by the admin at central; null = can't be opened yet
    decimals: boolean
  }
}

// Something that changed this department's stock, with only its lines here.
type HistoryEntry = {
  id: string
  kind: 'release' | 'open' | 'reverse' | 'receive' | 'sale' | 'use'
  note: string | null
  reverses: string | null
  created_at: string
  recorded_by: { username: string } | null
  lines: { id: number; quantity: number; price: number | null; unit_id: string; item: { name: string; product_code: string | null; brand: string | null; type: string | null } | null; unit: { name: string } | null }[]
  reversal: { note: string | null; created_at: string; recorded_by: { username: string } | null } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')
const what = { release: 'Delivery from central', open: 'Opened', reverse: 'Reversal', receive: 'Delivery', sale: 'Sold', use: 'Used' }
// What the Reverse dialog calls each kind, and what reversing it does (anything else goes back to central).
const noun = { release: 'delivery', receive: 'delivery', open: 'opening', sale: 'sale', use: 'use', reverse: 'reversal' }
const undoes: Partial<Record<HistoryEntry['kind'], string>> = {
  open: 'The packs come back and the pieces are taken away, if they’re all still here.',
  sale: 'The stock comes back to this department.',
  use: 'The stock comes back to this department.',
}
// The product an entry is about, as the stock list names it: brand + type, else the item's name.
const productName = (e: HistoryEntry) => {
  const item = e.lines[0]?.item
  return item?.brand && item.type ? `${item.brand} ${item.type}` : item?.name
}
// "−1 box · +50 pc"; a sale adds its amount: "−3 pc · ₱30.00". Lines of the same unit and direction are added up, so a
// sale taken from two merged items reads as one.
function changes(e: HistoryEntry) {
  const sums = new Map<string, { quantity: number; amount: number | null }>()
  for (const l of e.lines) {
    const key = `${l.quantity < 0 ? '−' : '+'} ${l.unit?.name ?? ''}`
    const s = sums.get(key) ?? { quantity: 0, amount: null }
    sums.set(key, { quantity: s.quantity + Math.abs(l.quantity), amount: l.price === null ? s.amount : (s.amount ?? 0) + Math.abs(l.quantity) * l.price })
  }
  return [...sums].map(([key, s]) => `${key[0]}${qty(s.quantity)} ${key.slice(2)}${s.amount === null ? '' : ` · ${money(s.amount)}`}`).join(' · ')
}

// A pack opens only once the admin has set what it holds and priced the smaller unit (open_pack checks it too).
const canOpen = (r: StockRow) => r.unit.contains !== null && r.opens_into?.price != null

// The Stock tab shows one row per product (its units side by side), grouped under its Type.
// A product is a brand + type; `rows` are its units here, the bulk unit first.
type Product = { key: string; label: string; name: string; rows: StockRow[] }
type TypeGroup = { type: string; products: Product[] }
// Above this many products the groups start collapsed, so a big department opens as a short list of types.
// ponytail: fixed cut-off; move it to Settings if owners want to tune it.
const collapseAbove = 50

function groupByType(rows: StockRow[]): TypeGroup[] {
  const products = new Map<string, Product>()
  for (const r of rows) {
    const key = `${r.item?.brand}|${r.item?.type}`.toLowerCase()
    const p = products.get(key) ?? { key, label: r.item?.brand ?? r.name, name: r.name, rows: [] }
    p.rows.push(r)
    products.set(key, p)
  }
  const types = new Map<string, Product[]>()
  for (const p of products.values()) {
    p.rows.sort((a, b) => Number(b.unit.contains !== null) - Number(a.unit.contains !== null) || a.unit.name.localeCompare(b.unit.name))
    const type = p.rows[0].item?.type ?? ''
    types.set(type, [...(types.get(type) ?? []), p].sort((a, b) => a.label.localeCompare(b.label)))
  }
  return [...types].map(([type, products]) => ({ type, products }))
    .sort((a, b) => a.type.localeCompare(b.type))
}

// ["38 box", "60 pcs"]: stock added up per unit name; totalText joins them ("38 box · 60 pcs").
function unitTotals(rows: StockRow[]) {
  const sums = new Map<string, number>()
  for (const r of rows) sums.set(r.unit.name, (sums.get(r.unit.name) ?? 0) + r.quantity)
  return [...sums].map(([unit, n]) => ({ unit, n }))
}
const totalText = (rows: StockRow[]) => unitTotals(rows).map(({ unit, n }) => `${qty(n)} ${unit}`).join(' · ')

// `staff`: shown to the department's own staff, without links and actions only admins have. Admins and staff
// can both open packs and record sales and use; only admins reverse entries.
export default function DepartmentInventory({ id, staff = false }: { id: string; staff?: boolean }) {
  const isAdmin = !staff
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [history, setHistory] = useState<HistoryEntry[] | null>(null)
  const [opening, setOpening] = useState<Product | null>(null)
  const [selling, setSelling] = useState<{ product: Product; kind: 'sale' | 'use' } | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({}) // types the user opened or closed
  const [reversing, setReversing] = useState<HistoryEntry | null>(null)
  const filter = useFilters({ q: '', stock: '', price: '', brand: '', type: '', from: '', to: '' })
  const historyFilter = useFilters({ q: '', kind: '', from: '', to: '' })
  const hf = historyFilter.filters
  const { filters: f, clear } = filter
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  // Stock and history change together (an opening touches both), so they're always reloaded together.
  function load() {
    const fail = (e: Error) => setError(e.message)
    api<StockRow[]>(`/departments/${id}/stock`).then(
      (rows) => setStock(rows.sort((a, b) => a.name.localeCompare(b.name) || a.unit.name.localeCompare(b.unit.name))),
      fail,
    )
    api<HistoryEntry[]>(`/departments/${id}/history`).then(setHistory, fail)
  }
  const refresh = useChanges()
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === id) ?? null), (e) => setError(e.message))
    load()
  }, [id, refresh]) // eslint-disable-line react-hooks/exhaustive-deps

  function changed(message: string) {
    setOpening(null)
    setSelling(null)
    setReversing(null)
    setError('')
    setDone(message)
    load()
  }

  const low = settings.low_stock_level
  const shown = stock?.filter((r) =>
    matches(f.q, r.name, r.item?.name, ...r.codes)
    && (!f.brand || r.item?.brand === f.brand)
    && (!f.type || r.item?.type === f.type)
    && (!f.stock || (f.stock === 'low' ? r.quantity <= low : r.quantity > low))
    && (!f.price || (f.price === 'none') === (r.unit.price === null))
    && inDateRange(r.last_received_at ?? '', f.from, f.to))
  const allGroups = stock ? groupByType(stock) : []
  const productCount = allGroups.reduce((n, g) => n + g.products.length, 0)
  const groups = shown ? groupByType(shown) : []
  const shownCount = groups.reduce((n, g) => n + g.products.length, 0)
  // While searching or filtering every matching group is open, so no result hides in a closed one.
  // A lone group is always open (collapsing it would leave an empty-looking table).
  const canToggle = allGroups.length > 1 && !filter.active
  const isOpen = (type: string) => !canToggle || (expanded[type] ?? productCount <= collapseAbove)
  const allOpen = groups.every((g) => isOpen(g.type))
  const setAll = (open: boolean) => setExpanded(Object.fromEntries(allGroups.map((g) => [g.type, open])))
  const lowCount = stock?.filter((r) => r.quantity <= low).length ?? 0
  const lastDelivery = stock?.reduce<string | null>((max, r) => (r.last_received_at && (!max || r.last_received_at > max) ? r.last_received_at : max), null)
  const historyShown = history?.filter((e) =>
    e.lines.some((l) => matches(hf.q, l.item?.name, l.item?.product_code, l.item?.brand, l.item?.type))
    && (!hf.kind || (hf.kind === 'reverse' ? !!e.reverses : !e.reverses && e.kind === hf.kind))
    && inDateRange(e.created_at, hf.from, hf.to))
  const historyPage = usePage(historyShown, hf)
  const [tab, setTab] = useState<'stock' | 'history'>('stock')
  const cell = 'px-3 py-2'

  if (department === null) {
    return <p className="text-sm text-slate-500">That department doesn’t exist. <a href="#/departments" className="font-semibold text-blue-700 hover:underline">See all departments</a></p>
  }
  const name = department?.name ?? '…'

  return (
    <section>
      <div className="mb-3">
        {!staff && <a href="#/departments" className="text-sm font-semibold text-blue-700 hover:underline">← Departments</a>}
        <h1 className="mt-1 font-display text-2xl font-bold">
          {name}
          {department?.code && <span className="ml-3 align-middle font-mono text-base font-normal text-slate-500">{department.code}</span>}
          {department && !department.active && <span className="ml-3 rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 align-middle font-sans text-xs font-bold text-slate-600">Inactive</span>}
        </h1>
      </div>

      <dl className="mb-3 grid gap-3 sm:grid-cols-3">
        {[
          ['Products', stock ? `${productCount.toLocaleString('en-US')} product${productCount === 1 ? '' : 's'}` : '…'],
          [`Low stock (${low.toLocaleString('en-US')} or fewer)`, stock ? lowCount.toLocaleString('en-US') : '…'],
          ['Last delivery', stock ? (lastDelivery ? day(lastDelivery) : '—') : '…'],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-navy-100 bg-white px-4 py-2">
            <dt className="text-sm text-slate-500">{label}</dt>
            <dd className="font-display text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mb-3">
        <Tabs tabs={[['stock', 'Stock'], ['history', 'History']]} active={tab} onChange={setTab} />
      </div>

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {tab === 'stock' && (<>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this department’s items', placeholder: 'Name, brand, type or code' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['low', `Low (${low.toLocaleString('en-US')} or fewer)`], ['ok', `Above ${low.toLocaleString('en-US')}`]] },
          { key: 'brand', label: 'Brand', options: distinct(stock?.map((r) => r.item?.brand) ?? []) },
          { key: 'type', label: 'Type', options: distinct(stock?.map((r) => r.item?.type) ?? []) },
          { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price']] },
          { from: 'from', to: 'to', label: 'Last received' },
        ]}
        extra={canToggle && (
          <button onClick={() => setAll(!allOpen)} className="shrink-0 rounded-sm border border-slate-400 bg-white px-4 py-2 text-sm font-bold hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      />

      {/* Scrolls inside a screen-high box instead of paging, so a type's products never split across pages;
          the column titles and each type's heading stay pinned while scrolling. */}
      <div className="max-h-[calc(100vh-19rem)] overflow-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 z-20 bg-navy-900 text-white">
            <tr className="h-9">
              <th className={`${cell} font-bold`}>Product</th>
              <th className={`${cell} text-right font-bold`}>Qty</th>
              <th className={`${cell} text-right font-bold`}>Price</th>
              <th className={`${cell} text-right font-bold`}>Deliveries</th>
              <th className={`${cell} font-bold`}>Last received</th>
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          {groups.map((g) => {
            const open = isOpen(g.type)
            const rows = g.products.flatMap((p) => p.rows)
            const lowHere = rows.filter((r) => r.quantity <= low).length
            return (
              <tbody key={g.type}>
                <tr className="border-t border-navy-200 align-top">
                  {/* Each cell is pinned under the column titles while its group scrolls past. */}
                  <th scope="rowgroup" className="sticky top-9 z-10 bg-navy-50 p-0 text-left font-normal">
                    {(() => {
                      const label = (
                        <>
                          <span className="font-display text-base font-bold">{g.type}</span>
                          <span className="rounded-full bg-white px-2 text-xs font-semibold text-slate-600 tabular-nums ring-1 ring-navy-100">
                            {g.products.length.toLocaleString('en-US')} product{g.products.length === 1 ? '' : 's'}
                          </span>
                        </>
                      )
                      return canToggle ? (
                        <button
                          onClick={() => setExpanded((x) => ({ ...x, [g.type]: !open }))}
                          aria-expanded={open}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-navy-100 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none"
                        >
                          <svg aria-hidden viewBox="0 0 24 24" className={`size-4 shrink-0 fill-none stroke-current stroke-2 transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`}><path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                          {label}
                        </button>
                      ) : <div className="flex items-center gap-2 px-3 py-2.5">{label}</div>
                    })()}
                  </th>
                  <td className="sticky top-9 z-10 bg-navy-50 px-3 py-2.5 text-right whitespace-nowrap text-slate-600">
                    {unitTotals(rows).map(({ unit, n }) => <div key={unit}><span className="font-semibold tabular-nums">{qty(n)}</span> {unit}</div>)}
                  </td>
                  <td colSpan={4} className="sticky top-9 z-10 bg-navy-50 px-3 py-2.5 text-right">
                    {lowHere > 0 && <span className="rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{lowHere.toLocaleString('en-US')} low</span>}
                  </td>
                </tr>
                {open && g.products.map((p) => {
                  const sellable = p.rows.some((r) => r.unit.price !== null)
                  const openable = p.rows.some(canOpen)
                  const last = p.rows.reduce<string | null>((max, r) => (r.last_received_at && (!max || r.last_received_at > max) ? r.last_received_at : max), null)
                  return (
                    <tr key={p.key} className="border-t border-navy-100 align-top">
                      <td className={`${cell} pl-9 font-bold`}>{p.label}</td>
                      <td className={`${cell} text-right whitespace-nowrap`}>
                        {p.rows.map((r) => (
                          <div key={r.key}>
                            {r.quantity <= low && <span className="mr-2 rounded-sm border border-red-700 bg-red-50 px-1.5 text-xs font-bold text-red-700">LOW</span>}
                            <span className="font-bold tabular-nums">{qty(r.quantity)}</span> <span className="text-slate-500">{r.unit.name}</span>
                          </div>
                        ))}
                      </td>
                      {/* Always the current central price, so the owner's changes show here right away. */}
                      <td className={`${cell} text-right`}>{p.rows.map((r) => <div key={r.key}><Price price={r.unit.price} unit={r.unit.name} /></div>)}</td>
                      <td className={`${cell} text-right tabular-nums`}>{p.rows.reduce((n, r) => n + r.deliveries, 0).toLocaleString('en-US')}</td>
                      <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{last ? day(last) : '—'}</td>
                      <td className={`${cell} text-right whitespace-nowrap`}>
                        <div className="-my-2 flex justify-end gap-2">
                          <button
                            onClick={() => setSelling({ product: p, kind: 'sale' })}
                            disabled={!sellable}
                            title={sellable ? undefined : 'Needs a price before it can be sold'}
                            className={`${rowButton} text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400`}
                          >Sell</button>
                          <button onClick={() => setSelling({ product: p, kind: 'use' })} className={`${rowButton} text-blue-700`}>Use</button>
                          <button
                            onClick={() => setOpening(p)}
                            disabled={!openable}
                            title={openable ? undefined : 'The owner hasn’t set what a pack holds or priced the smaller unit yet'}
                            className={`${rowButton} text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400`}
                          >Open</button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            )
          })}
          <tbody>
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  {stock?.length
                    ? <NoMatches onClear={clear} />
                    : staff ? `No stock has been released to ${name} yet.`
                    : <>No stock released to {name} yet. <a href="#/inventory/release" className="font-semibold text-blue-700 hover:underline">Release stock</a> to send items here.</>}
                </td>
              </tr>
            )}
            {!stock && !error && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {productCount > 0 && (
        <p className="mt-2 text-sm text-slate-500">
          Showing {shownCount.toLocaleString('en-US')} of {productCount.toLocaleString('en-US')} product{productCount === 1 ? '' : 's'}
        </p>
      )}
      </>)}

      {tab === 'history' && (<>
      {history?.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing yet. Deliveries from central, opened packs, sales and use show up here.</p>
      ) : (<>
        <FilterBar
          filter={historyFilter}
          search={{ key: 'q', label: 'Search this department’s history', placeholder: 'Item or code' }}
          fields={[
            { key: 'kind', label: 'What', options: [['release', 'Delivery from central'], ['sale', 'Sold'], ['use', 'Used'], ['open', 'Opened'], ['reverse', 'Reversal']] },
            { from: 'from', to: 'to', label: 'Date' },
          ]}
        />
        <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
              <tr>
                {['Date & time', 'What', 'Item', 'Change', 'By'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
                {isAdmin && <th className="px-3 py-2"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {historyPage.rows?.map((e) => {
                const at = new Date(e.created_at)
                return (
                  <tr key={e.id} className="border-t border-navy-50">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500 tabular-nums">{day(e.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{what[e.kind]}</td>
                    <td className="px-3 py-2 font-semibold">{productName(e) ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">{changes(e)}<ReversalTag m={e} /></td>
                    <td className="px-3 py-2">{e.recorded_by?.username ?? '—'}</td>
                    {isAdmin && <td className="px-3 py-2 text-right">{canReverse(e) && <ReverseButton onClick={() => setReversing(e)} />}</td>}
                  </tr>
                )
              })}
              {historyShown?.length === 0 && (
                <tr><td colSpan={isAdmin ? 6 : 5} className="px-4 py-6 text-center text-slate-500"><NoMatches onClear={historyFilter.clear} /></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </>)}
      {history && <Pager pager={historyPage} total={history.length} noun={['entry', 'entries']} />}
      {history?.length === settings.history_limit && <p className="text-sm text-slate-500">The latest {settings.history_limit.toLocaleString('en-US')} are shown.</p>}
      </>)}

      <Modal open={!!opening} onClose={() => setOpening(null)} title={`Open ${opening?.name ?? ''}`} description={`${opening ? totalText(opening.rows) : ''} at ${name}`}>
        {opening && <OpenForm departmentId={id} departmentName={name} rows={opening.rows.filter(canOpen)} onDone={changed} onCancel={() => setOpening(null)} />}
      </Modal>
      <Modal
        open={!!selling}
        onClose={() => setSelling(null)}
        title={`${selling?.kind === 'use' ? 'Use' : 'Sell'} ${selling?.product.name ?? ''}`}
        description={`${selling ? totalText(selling.product.rows) : ''} at ${name}${selling?.kind === 'use' ? '. For supplies the business uses up itself: no money is recorded.' : ''}`}
      >
        {selling && (
          <SaleForm
            departmentId={id} departmentName={name} kind={selling.kind} onDone={changed} onCancel={() => setSelling(null)}
            rows={selling.kind === 'sale' ? selling.product.rows.filter((r) => r.unit.price !== null) : selling.product.rows}
          />
        )}
      </Modal>
      <ReverseEntryDialog
        entry={reversing && { id: reversing.id, created_at: reversing.created_at, noun: noun[reversing.kind], summary: `${what[reversing.kind].toLowerCase()} of ${productName(reversing) ?? 'an item'} (${changes(reversing)})` }}
        description={`${(reversing && undoes[reversing.kind]) ?? 'The stock returns to the central inventory.'} Both entries stay in the history.`}
        onClose={() => setReversing(null)}
        onReversed={() => changed(`Reversed the ${reversing ? noun[reversing.kind] : 'entry'}.`)}
      />
    </section>
  )
}

// `rows`: the product's units the form can act on (bulk first); with more than one, a Unit dropdown picks which.
type FormProps = { departmentId: string; departmentName: string; rows: StockRow[]; onDone: (message: string) => void; onCancel: () => void }

function useUnitChoice(rows: StockRow[]) {
  const [key, setKey] = useState(rows[0].key)
  const row = rows.find((r) => r.key === key) ?? rows[0]
  const picker = rows.length > 1 && (
    <label className="mb-4 block text-sm font-semibold">
      Unit
      <select value={row.key} onChange={(e) => setKey(e.target.value)} className={field}>
        {rows.map((r) => <option key={r.key} value={r.key}>{r.unit.name} · {qty(r.quantity)} here{r.unit.price !== null ? ` · ${money(r.unit.price)} each` : ''}</option>)}
      </select>
    </label>
  )
  return { row, picker }
}

// Opening packs, using what the admin set ("1 box = 50 pc"): how many to open, and the count actually found for a
// short box (a reason is then required).
function OpenForm({ departmentId, departmentName, rows, onDone, onCancel }: FormProps) {
  const { row, picker } = useUnitChoice(rows)
  const { unit } = row
  const [count, setCount] = useState('1')
  const [actual, setActual] = useState<string | null>(null) // null until typed: then the expected count shows
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const holds = unit.contains ?? 0
  const innerName = row.opens_into?.name ?? ''
  const expected = (Number(count) || 0) * holds
  const found = actual === null ? expected : Number(actual) || 0
  const differs = actual !== null && found !== expected

  async function open(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = Object.fromEntries(new FormData(e.currentTarget))
    try {
      await post(`/departments/${departmentId}/open`, { ...form, unit_id: row.unit_id, actual: actual === null ? '' : actual })
      onDone(`Opened ${qty(Number(count))} ${unit.name} of ${row.name}: +${qty(found)} ${innerName} at ${departmentName}.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={open}>
      {picker}
      <p className="mb-4 text-sm">1 {unit.name} = <span className="font-bold tabular-nums">{qty(holds)}</span> {innerName}</p>
      <div className="mb-4 grid grid-cols-2 gap-4">
        <label className="block text-sm font-semibold">
          {unit.name} to open
          <input name="count" type="number" required min={unit.decimals ? 0.001 : 1} max={row.open_max} step={unit.decimals ? 'any' : 1} value={count} onChange={(e) => setCount(e.target.value)} autoFocus className={field} />
        </label>
        <label className="block text-sm font-semibold">
          {innerName} actually inside
          <input type="number" min={0} step="any" value={actual ?? String(expected)} onChange={(e) => setActual(e.target.value)} className={field} />
        </label>
      </div>
      {differs && (
        <label className="mb-4 block text-sm font-semibold">
          Why the count differs <span className="font-normal text-amber-800">(required: expected {qty(expected)})</span>
          <input name="note" required placeholder="e.g. two pens missing" className={field} />
        </label>
      )}
      {holds > 0 && innerName && <p className="mb-5 text-sm text-slate-600">{departmentName} gets <span className="font-bold tabular-nums">{qty(found)}</span> {innerName}.</p>}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Opening…' : `Open ${qty(Number(count) || 0)} ${unit.name}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

// Selling (at the price that applies here, which staff can't change) or using up stock. The server records the price.
function SaleForm({ departmentId, departmentName, rows, kind, onDone, onCancel }: FormProps & { kind: 'sale' | 'use' }) {
  const { row, picker } = useUnitChoice(rows)
  const { unit } = row
  const [quantity, setQuantity] = useState('1')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(quantity) || 0

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post(`/departments/${departmentId}/sales`, { ...Object.fromEntries(new FormData(e.currentTarget)), unit_ids: row.unit_ids, kind })
      onDone(`${kind === 'sale' ? 'Sold' : 'Used'} ${qty(n)} ${unit.name} of ${row.name} at ${departmentName}${kind === 'sale' && unit.price !== null ? ` for ${money(n * unit.price)}` : ''}.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      {picker}
      <label className="mb-4 block text-sm font-semibold">
        {unit.name} {kind === 'sale' ? 'sold' : 'used'}
        <input name="quantity" type="number" required min={unit.decimals ? 0.001 : 1} max={row.quantity} step={unit.decimals ? 'any' : 1} inputMode={unit.decimals ? 'decimal' : 'numeric'} value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus className={field} />
      </label>
      {kind === 'sale' && unit.price !== null && (
        <p className="mb-5 text-sm text-slate-600">
          {qty(n)} {unit.name} × {money(unit.price)} = <span className="font-bold tabular-nums">{money(n * unit.price)}</span>
        </p>
      )}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : `${kind === 'sale' ? 'Sell' : 'Use'} ${qty(n)} ${unit.name}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
