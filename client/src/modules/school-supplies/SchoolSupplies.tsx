import { useEffect, useState, type ComponentType, type FormEvent, type ReactNode } from 'react'
import { api, businessDay, hasConsideration, money, post, savedSession, settings, type Department, useChanges } from '../../api'
import { Price } from '../../ItemTable'
import SerialPicker, { type SerialRow } from '../../SerialPicker'
import { canReverse, ReversalTag, ReverseButton, ReverseEntryDialog } from '../../Reversal'
import { qty } from '../../units'
import { BookmarkTabs, distinct, FilterBar, type FilterField, inDateRange, matches, NoMatches, Pager, Tabs, useFilters, usePage } from '../../Filters'
import Catalog from './Catalog'
import Sell from './Sell'
import Requests from './Requests'
import Modal, { field, numberKeys, primaryButton, rowButton, secondaryButton, Toast } from '../../Modal'

// One row per product and unit: items with the same brand + type are merged ("Faber-Castell Dust-Free Eraser · pcs",
// stock summed), so boxes from different deliveries don't stack up as separate rows. Boxes and loose pieces of the same
// product stay separate rows.
export type StockRow = {
  key: string
  name: string // brand + type, or the item's name when it has none
  codes: string[] // product codes of the merged items
  unit_ids: string[] // the merged units, oldest item first: Sell and Use take from them in this order
  item_id: string
  low_level: number | null // the lowest reorder level among the merged items; null = none set
  unit_id: string // the oldest merged unit: Open opens from it
  open_max: number // how many of it are here
  quantity: number
  deliveries: number
  last_received_at: string | null // null: the stock came from opening packs, not a delivery
  expires_on: string | null // the nearest expiry date among its batches in stock; null = none has a date
  lots: string[] // lot numbers in stock, nearest expiry first
  batches: { unit_id: string; code: string | null; expires_on: string | null; lot_no: string | null; quantity: number }[] // one per unit, date and lot; code: its item's
  restricted: boolean // shown as a Restricted tag (when the department has that consideration)
  has_serials: boolean // tracked by serial number: sold and used by choosing serials; packs can't be opened
  item: { id: string; name: string; product_code: string | null; brand: string; type: string } | null
  // The smaller unit this one opens into, its price here and its units (one per merged item); null until the admin sets
  // what 1 holds.
  opens_into: { name: string; price: number | null; unit_ids: string[] } | null
  // Packs here that open into this unit ("5 box of 12"): a sale of pieces opens them as needed. Its unit_ids include
  // their pieces' units even when none is loose yet (such a row has quantity 0: the Stock tab leaves it out).
  packs: { name: string; contains: number; quantity: number } | null
  unit: {
    name: string
    price: number | null // the central price: one price per unit everywhere
    contains: number | null // "1 box = 50 pc", set by the admin at central; null = can't be opened yet
    decimals: boolean
  }
}

// Something that changed this department's stock, with only its lines here.
export type HistoryEntry = {
  id: string
  kind: 'release' | 'open' | 'reverse' | 'receive' | 'sale' | 'use' | 'return' | 'adjust' | 'date' | 'accept' | 'defect' | 'repair' | 'lot'
  note: string | null
  reverses: string | null
  created_at: string
  recorded_at: string | null // when it was typed in, if dated earlier; null = created_at
  recorded_by: { username: string } | null
  lines: { id: number; quantity: number; price: number | null; unit_id: string; expires_on: string | null; lot_no: string | null; item: { name: string; product_code: string | null; brand: string | null; type: string | null } | null; unit: { name: string } | null }[]
  reversal: { note: string | null; created_at: string; recorded_by: { username: string } | null } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')
const what = { release: 'Delivery from central', open: 'Opened', reverse: 'Reversal', receive: 'Delivery', sale: 'Sold', use: 'Used', return: 'Returned', adjust: 'Count', date: 'Expiry set', accept: 'Received into stock', defect: 'Defective', repair: 'Repaired', lot: 'Lot set' }
// What the Reverse dialog calls each kind, and what reversing it does (anything else goes back to central).
const noun = { release: 'delivery', receive: 'delivery', open: 'opening', sale: 'sale', use: 'use', reverse: 'reversal', return: 'return', adjust: 'count', date: 'expiry date', accept: 'receipt', defect: 'defect', repair: 'repair', lot: 'lot' }
const undoes: Partial<Record<HistoryEntry['kind'], string>> = {
  open: 'The packs come back and the pieces are taken away, if they’re all still here.',
  sale: 'The stock comes back to this department.',
  use: 'The stock comes back to this department.',
  return: 'The returned stock comes off this department again.',
  adjust: 'The stock goes back to what it was before the count.',
  date: 'The stock goes back to the expiry date and lot it had before.',
  accept: 'The stock goes back to Receiving, if it’s all still here.',
  defect: 'The stock comes back from Defects to the shelf.',
  repair: 'The stock goes back to Defects, if it’s all still here.',
  lot: 'The stock goes back to the lot it had before.',
}
// Staff undo their own sales, uses, returns and openings for Settings' minutes after typing them in (the server checks too).
const staffUndoable: HistoryEntry['kind'][] = ['sale', 'use', 'return', 'open', 'date', 'accept', 'defect', 'repair', 'lot']
const canUndo = (e: HistoryEntry) => !e.reverses && !e.reversal && staffUndoable.includes(e.kind)
  && e.recorded_by?.username === savedSession()?.username
  && Date.now() - new Date(e.recorded_at ?? e.created_at).getTime() < settings.staff_undo_minutes * 60_000
// The product an entry is about, as the stock list names it: brand + type, else the item's name.
const productName = (e: HistoryEntry) => {
  const item = e.lines[0]?.item
  return item?.brand && item.type ? `${item.brand} ${item.type}` : item?.name
}
// "−1 box · +50 pc"; a sale adds its amount: "−3 pc · ₱30.00". Lines of the same unit and direction are added up, so a
// sale taken from two merged items reads as one. A re-dating (or its reversal) reads "40 box: no date → 2027-03-01 · lot X".
// A receipt reads as its batches: "+60 box · exp 2027-03-01 · lot A · +40 box · no expiry".
function changes(e: HistoryEntry) {
  if (e.kind === 'accept') {
    return e.lines.filter((l) => l.quantity > 0).map((l) => `+${qty(l.quantity)} ${l.unit?.name ?? ''} · ${l.expires_on ? `exp ${l.expires_on}` : 'no expiry'}${l.lot_no ? ` · lot ${l.lot_no}` : ''}`).join(' · ')
  }
  // Hardware's lots: "40 box: no lot → lot A".
  if (e.kind === 'lot' || (e.kind === 'reverse' && e.lines.length === 2 && e.lines[0].unit_id === e.lines[1].unit_id && e.lines[0].expires_on === e.lines[1].expires_on && e.lines[0].lot_no !== e.lines[1].lot_no)) {
    const sums = new Map<string, { unit: string; from: string | null; to: string | null; quantity: number }>()
    for (let i = 0; i + 1 < e.lines.length; i += 2) {
      const [a, b] = e.lines[i].quantity < 0 ? [e.lines[i], e.lines[i + 1]] : [e.lines[i + 1], e.lines[i]]
      const key = `${a.unit?.name}|${a.lot_no}|${b.lot_no}`
      const x = sums.get(key) ?? { unit: a.unit?.name ?? '', from: a.lot_no, to: b.lot_no, quantity: 0 }
      x.quantity += b.quantity
      sums.set(key, x)
    }
    return [...sums.values()].map((x) => `${qty(x.quantity)} ${x.unit}: ${x.from ? `lot ${x.from}` : 'no lot'} → ${x.to ? `lot ${x.to}` : 'no lot'}`).join(' · ')
  }
  const [from, to] = e.lines
  if (e.lines.length === 2 && from.unit_id === to.unit_id && from.quantity < 0 && from.quantity === -to.quantity) {
    return `${qty(to.quantity)} ${to.unit?.name ?? ''}: ${from.expires_on ?? 'no date'} → ${to.expires_on ?? 'no date'}${to.lot_no ? ` · lot ${to.lot_no}` : ''}`
  }
  const sums = new Map<string, { quantity: number; amount: number | null }>()
  for (const l of e.lines) {
    const key = `${l.quantity < 0 ? '−' : '+'} ${l.unit?.name ?? ''}`
    const s = sums.get(key) ?? { quantity: 0, amount: null }
    sums.set(key, { quantity: s.quantity + Math.abs(l.quantity), amount: l.price === null ? s.amount : (s.amount ?? 0) + Math.abs(l.quantity) * l.price })
  }
  return [...sums].map(([key, s]) => `${key[0]}${qty(s.quantity)} ${key.slice(2)}${s.amount === null ? '' : ` · ${money(s.amount)}`}`).join(' · ')
}

// A pack opens only once the admin has set what it holds and priced the smaller unit (open_pack checks it too).
const canOpen = (r: StockRow) => r.unit.contains !== null && r.opens_into?.price != null && !r.has_serials

// The Stock tab shows one flat row per product: a brand + type, its units side by side (the bulk unit first).
export type Product = { key: string; brand: string; type: string; name: string; rows: StockRow[] }

function toProducts(rows: StockRow[]): Product[] {
  const products = new Map<string, Product>()
  for (const r of rows) {
    const key = `${r.item?.brand}|${r.item?.type}`.toLowerCase()
    const p = products.get(key) ?? { key, brand: r.item?.brand ?? '', type: r.item?.type ?? r.name, name: r.name, rows: [] }
    p.rows.push(r)
    products.set(key, p)
  }
  for (const p of products.values()) {
    p.rows.sort((a, b) => Number(b.unit.contains !== null) - Number(a.unit.contains !== null) || a.unit.name.localeCompare(b.unit.name))
  }
  return [...products.values()]
}

// A product's reorder level: the lowest among its items', else the low stock level from Settings.
export const levelOf = (p: Product) => {
  const own = p.rows.map((r) => r.low_level).filter((n): n is number => n !== null)
  return own.length ? Math.min(...own) : settings.low_stock_level
}
// Out: nothing left in any unit. Low: its largest unit (the first row) is at or under its reorder level.
// Same rule as dashboard() in supabase/schema.sql.
export type Status = 'out' | 'low' | 'ok'
export const statusOf = (p: Product): Status =>
  p.rows.every((r) => r.quantity <= 0) ? 'out' : p.rows[0].quantity <= levelOf(p) ? 'low' : 'ok'
const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold'
export const statusStyle: Record<Status, { label: string; badge: string; bar: string }> = {
  ok: { label: 'Available', badge: `${pill} border-green-700 bg-green-50 text-green-800`, bar: 'border-l-transparent' },
  low: { label: 'Low', badge: `${pill} border-amber-700 bg-amber-50 text-amber-800`, bar: 'border-l-amber-500' },
  out: { label: 'No Stock', badge: `${pill} border-red-700 bg-red-50 text-red-700`, bar: 'border-l-red-600' },
}
const lastReceived = (p: Product) =>
  p.rows.reduce<string | null>((max, r) => (r.last_received_at && (!max || r.last_received_at > max) ? r.last_received_at : max), null)

// Expiry dates, shown only by departments with the 'expiry' consideration. A product's date is the nearest of its
// batches' (the stock that goes first); "soon" is within Settings' days. Today is the business's (Settings' time zone).
export type Expiry = 'expired' | 'soon'
export const expiryOf = (date: string | null): Expiry | null =>
  !date ? null : date < businessDay() ? 'expired' : date <= businessDay(settings.expiry_warn_days) ? 'soon' : null
// Some of its stock here has no expiry date yet (Set expiry).
const undated = (p: Product) => p.rows.some((r) => r.batches.some((b) => !b.expires_on))
const productExpiry = (p: Product) => p.rows.map((r) => r.expires_on).filter((d): d is string => !!d).sort()[0] ?? null
// Its stock by unit and expiry date, nearest first (no date last): batches with other lots or of other merged items add up.
function productBatches(p: Product) {
  const sums = new Map<string, { unit: string; expires_on: string | null; quantity: number }>()
  for (const r of p.rows) for (const b of r.batches) {
    if (b.quantity <= 0) continue
    const key = `${r.unit.name}|${b.expires_on}`
    const s = sums.get(key) ?? { unit: r.unit.name, expires_on: b.expires_on, quantity: 0 }
    s.quantity += b.quantity
    sums.set(key, s)
  }
  return [...sums.values()].sort((a, b) => (a.expires_on ?? '9999-12-31').localeCompare(b.expires_on ?? '9999-12-31') || a.unit.localeCompare(b.unit))
}
export const expiryStyle: Record<Expiry, { label: string; badge: string }> = {
  expired: { label: 'Expired', badge: `${pill} border-red-700 bg-red-50 text-red-700` },
  soon: { label: 'Expires soon', badge: `${pill} border-amber-700 bg-amber-50 text-amber-800` },
}

// Sortable columns. Qty sorts by the product's smallest unit count, so the emptiest come first; Status puts
// No Stock, then Low, then Available.
type SortKey = 'product' | 'status' | 'qty' | 'last' | 'expiry'
const statusRank: Record<Status, number> = { out: 0, low: 1, ok: 2 }
const sortValue: Record<SortKey, (p: Product) => string | number> = {
  product: (p) => `${p.type} ${p.brand}`,
  status: (p) => statusRank[statusOf(p)],
  qty: (p) => Math.min(...p.rows.map((r) => r.quantity)),
  last: (p) => lastReceived(p) ?? '',
  expiry: (p) => productExpiry(p) ?? '9999-12-31', // no date sorts last
}
function sortProducts(products: Product[], { key, desc }: { key: SortKey; desc: boolean }) {
  return products.sort((a, b) => {
    const [x, y] = [sortValue[key](a), sortValue[key](b)]
    const c = typeof x === 'number' ? x - (y as number) : x.localeCompare(y as string)
    return (desc ? -c : c) || String(sortValue.product(a)).localeCompare(String(sortValue.product(b)))
  })
}

// ["38 box", "60 pcs"]: stock added up per unit name; totalText joins them ("38 box · 60 pcs").
function unitTotals(rows: StockRow[]) {
  const sums = new Map<string, number>()
  for (const r of rows) sums.set(r.unit.name, (sums.get(r.unit.name) ?? 0) + r.quantity)
  return [...sums].map(([unit, n]) => ({ unit, n }))
}
export const totalText = (rows: StockRow[]) => unitTotals(rows).map(({ unit, n }) => `${qty(n)} ${unit}`).join(' · ')

// What a module adds to this page (Hardware): its own Sell tab in place of this one, tabs after Sell, actions in each
// stock row's ⋮ menu, its forms (rendered here, so they share the page's message and Undo), a note under each
// product's name and a note in Count. Each gets the page's context.
export type PageContext = {
  stock: StockRow[] | null // every row, as the Sell tab gets it
  products: Product[] // what's on the shelf, one per brand + type
  departmentName: string
  // A save's message; `undo` is what its Undo reverses: entry ids (the department's Undo) or the module's own undo.
  onDone: (message: string, undo?: string[] | (() => Promise<unknown>) | null) => void
}
export type ModuleParts = {
  sell?: (ctx: PageContext) => ReactNode
  tabs?: [label: string, content: (ctx: PageContext) => ReactNode][]
  rowActions?: (p: Product) => MenuItem[]
  forms?: (ctx: PageContext) => ReactNode
  productNote?: (p: Product) => ReactNode
  countNote?: (row: StockRow) => ReactNode
}

// `staff`: shown to the department's own staff, without links and actions only admins have. Admins and staff
// can both open packs and record sales and use; only admins reverse entries. `extraTabs`: a module's own tabs, shown
// first, the first open by default (Pharmacy's Queue and Receiving). `expiryTab`: a module's Expiry tracking tab, shown after
// them when the department tracks expiry; the Expiring soon card opens it on expired and expiring stock. `parts`: see ModuleParts.
export default function SchoolSupplies({ id, staff = false, extraTabs = [], expiryTab: ExpiryTab, parts = {} }: {
  id: string
  staff?: boolean
  extraTabs?: [label: string, content: ReactNode][]
  expiryTab?: ComponentType<{ departmentId: string; status: string }>
  parts?: ModuleParts
}) {
  const isAdmin = !staff
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [history, setHistory] = useState<HistoryEntry[] | null>(null)
  const [opening, setOpening] = useState<Product | null>(null)
  const [counting, setCounting] = useState<Product | null>(null)
  const [dating, setDating] = useState<Product | null>(null) // Set expiry
  const [asking, setAsking] = useState(false) // the Request stock form
  const [undoIds, setUndoIds] = useState<string[] | (() => Promise<unknown>) | null>(null) // what the message's Undo reverses
  const [selling, setSelling] = useState<{ product: Product; kind: 'sale' | 'use' } | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'product', desc: false })
  const [reversing, setReversing] = useState<HistoryEntry | null>(null)
  const filter = useFilters({ q: '', stock: '', expiry: '', brand: '', type: '', from: '', to: '' })
  const historyFilter = useFilters({ q: '', kind: '', from: '', to: '' })
  const hf = historyFilter.filters
  const { filters: f, clear } = filter
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const track = hasConsideration(department, 'expiry')
  const receives = hasConsideration(department, 'receiving')
  // With Receiving, stock is dated before it reaches the shelf, so stock here without a date doesn't expire: no
  // "No expiry date" tag or view.
  const askDates = track && !receives
  // Typed on its own so the spread below keeps each key exact (an inline spread widens it to string).
  const expiryField: FilterField<typeof f>[] = track
    ? [{ key: 'expiry', label: 'Expiry', options: [['expiring', 'Expired or expiring soon'], ['expired', 'Expired'], ['soon', 'Expires soon'], ...(askDates ? [['undated', 'No expiry date'] as [string, string]] : [])] }]
    : []
  const lotsOn = hasConsideration(department, 'lots')
  const restricts = hasConsideration(department, 'restricted')
  const serialsOn = hasConsideration(department, 'serials')
  const cols = 6 + (track ? 1 : 0)
  // A module tab's key is its label.
  const [tab, setTab] = useState<string>(extraTabs[0]?.[0] ?? 'stock')
  // Every save in the app and every return to the window reload these (useChanges): a save's own onDone needn't.
  const refresh = useChanges()
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === id) ?? null), (e) => setError(e.message))
    api<StockRow[]>(`/departments/${id}/stock`).then(
      (rows) => setStock(rows.sort((a, b) => a.name.localeCompare(b.name) || a.unit.name.localeCompare(b.unit.name))),
      (e) => setError(e.message),
    )
  }, [id, refresh])
  // History is the heaviest read, so it loads only while its tab is open (the last list stays up while it reloads).
  useEffect(() => {
    if (tab === 'history') api<HistoryEntry[]>(`/departments/${id}/history`).then(setHistory, (e) => setError(e.message))
  }, [id, refresh, tab])

  function changed(message: string, undo: string[] | (() => Promise<unknown>) | null = null) {
    setOpening(null)
    setCounting(null)
    setDating(null)
    setAsking(false)
    setUndoIds(undo)
    setSelling(null)
    setReversing(null)
    setError('')
    setDone(message)
  }

  // The message's Undo: reverses what was just recorded, the sale before any box it opened.
  async function undo() {
    const ids = undoIds!
    setUndoIds(null)
    setDone('')
    try {
      if (typeof ids === 'function') await ids()
      else await post(`/departments/${id}/undo`, { entry_ids: ids, reason: 'Undone right after recording' })
      changed(typeof ids === 'function' ? 'Undone.' : 'Undone. The stock is back as it was.')
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const undoBy = (entry: HistoryEntry) => (reason: string) => post(`/departments/${id}/undo`, { entry_ids: [entry.id], reason })

  // Units are filtered first, then grouped into products; the Stock filter is about the whole product.
  // Rows of pieces with none loose (only in unopened packs) are for the Sell tab.
  const shelf = stock?.filter((r) => r.quantity > 0) ?? null
  const shownRows = shelf?.filter((r) =>
    matches(f.q, r.name, r.item?.name, ...r.codes)
    && (!f.brand || r.item?.brand === f.brand)
    && (!f.type || r.item?.type === f.type)    && inDateRange(r.last_received_at ?? '', f.from, f.to))
  const allProducts = shelf ? toProducts(shelf) : []
  const productCount = allProducts.length
  const expiryView = (p: Product, view: string) => {
    if (view === 'undated') return undated(p)
    const e = expiryOf(productExpiry(p))
    return view === 'expiring' ? !!e : e === view
  }
  const products = sortProducts(toProducts(shownRows ?? []).filter((p) => (!f.stock || statusOf(p) === f.stock) && (!track || !f.expiry || expiryView(p, f.expiry))), sort)
  const expiringCount = allProducts.filter((p) => expiryOf(productExpiry(p))).length
  const lowCount = allProducts.filter((p) => statusOf(p) === 'low').length
  // Quick views above the table: each sets the Stock and Expiry filters, so they show as chips like any filter.
  // No price view: stock reaches a department only once it's priced.
  const showView = (stockView: string, expiry = '') => filter.setFilters((x) => ({ ...x, stock: stockView, expiry }))
  const views: [label: string, count: number, stock: string, expiry: string][] = [
    ['All', productCount, '', ''],
    ['Low', lowCount, 'low', ''],
    ['No Stock', allProducts.filter((p) => statusOf(p) === 'out').length, 'out', ''],
    ...(askDates ? [['Needs expiry date', allProducts.filter(undated).length, '', 'undated'] as [string, number, string, string]] : []),
  ]
  const lastDelivery = shelf?.reduce<string | null>((max, r) => (r.last_received_at && (!max || r.last_received_at > max) ? r.last_received_at : max), null)
  const historyShown = history?.filter((e) =>
    e.lines.some((l) => matches(hf.q, l.item?.name, l.item?.product_code, l.item?.brand, l.item?.type))
    && (!hf.kind || (hf.kind === 'reverse' ? !!e.reverses : !e.reverses && e.kind === hf.kind))
    && inDateRange(e.created_at, hf.from, hf.to))
  const historyPage = usePage(historyShown, hf)
  const expiryTabOn = !!ExpiryTab && track
  // The status Expiry tracking opens with ('' = all); n remounts it when the card is clicked again.
  const [expiryStart, setExpiryStart] = useState({ status: '', n: 0 })
  const openTab = (t: string) => { setTab(t); setExpiryStart((x) => ({ ...x, status: '' })) }
  const pageTabs: [string, string][] = [...extraTabs.map(([label]): [string, string] => [label, label]), ...(expiryTabOn ? [['expiry', 'Expiry tracking'] as [string, string]] : []), ['stock', 'Stock'], ['catalog', 'Catalog'], ['sell', 'Sell'], ...(parts.tabs ?? []).map(([label]): [string, string] => [label, label]), ['requests', 'Requests'], ['history', 'History']]
  const ctx: PageContext = { stock, products: allProducts, departmentName: department?.name ?? '…', onDone: changed }
  const cell = 'px-3 py-2'
  const focus = 'focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'
  // A column title that sorts by it: click again to flip the order.
  const sortHead = (key: SortKey, label: string, right = false) => (
    <th aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined} className={`${cell} ${right ? 'text-right' : ''}`}>
      <button onClick={() => setSort((s) => ({ key, desc: s.key === key && !s.desc }))} className={`inline-flex items-center gap-1 rounded-sm font-bold hover:underline ${focus}`}>
        {label}
        <svg aria-hidden viewBox="0 0 24 24" className={`size-3.5 fill-none stroke-current stroke-2 ${sort.key === key ? '' : 'opacity-30'} ${sort.key === key && sort.desc ? 'rotate-180' : ''}`}><path d="m6 15 6-6 6 6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </th>
  )
  const stat = (label: string, value: string) => (<>
    <span className="block text-sm text-slate-500">{label}</span>
    <span className="block font-display text-2xl font-bold tabular-nums">{value}</span>
  </>)
  const card = 'rounded-lg border border-navy-100 bg-white px-4 py-2 text-left'

  if (department === null) {
    return <p className="text-sm text-slate-500">That department doesn’t exist. <a href="#/departments" className="font-semibold text-blue-700 hover:underline">See all departments</a></p>
  }
  const name = department?.name ?? '…'

  return (
    <section className="relative">
      <div className="mb-3">
        {!staff && <a href="#/departments" className="text-sm font-semibold text-blue-700 hover:underline">← Departments</a>}
        <h1 className="mt-1 font-display text-2xl font-bold">
          {name}
          {department?.code && <span className="ml-3 align-middle font-mono text-base font-normal text-slate-500">{department.code}</span>}
          {department && !department.active && <span className="ml-3 rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 align-middle font-sans text-xs font-bold text-slate-600">Inactive</span>}
        </h1>
      </div>

      <div className={`mb-3 grid gap-3 ${track ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
        <div className={card}>{stat('Products', stock ? `${productCount.toLocaleString('en-US')} product${productCount === 1 ? '' : 's'}` : '…')}</div>
        {/* Clicking it shows just the low products in the Stock tab. */}
        <button onClick={() => { setTab('stock'); showView('low') }} title="Show low stock" className={`${card} hover:border-slate-400 ${focus}`}>
          {stat('Low stock',stock ? lowCount.toLocaleString('en-US') : '…')}
        </button>
        {track && (
          <button
            onClick={() => {
              if (expiryTabOn) { setTab('expiry'); setExpiryStart((x) => ({ status: 'expiring', n: x.n + 1 })) }
              else { setTab('stock'); filter.setFilters((x) => ({ ...x, stock: '', expiry: 'expiring' })) }
            }}
            title="Show expired and expiring stock"
            className={`${card} hover:border-slate-400 ${focus}`}>
            {stat('Expiring soon', stock ? expiringCount.toLocaleString('en-US') : '…')}
          </button>
        )}
        <div className={card}>{stat('Last delivery', stock ? (lastDelivery ? day(lastDelivery) : '—') : '…')}</div>
      </div>

      {/* Wide screens: bookmarks in the right margin. Narrower: the usual tab row. */}
      <div className="hidden 2xl:block">
        <BookmarkTabs tabs={pageTabs} active={tab} onChange={openTab} />
      </div>
      <div className="mb-3 2xl:hidden">
        <Tabs tabs={pageTabs} active={tab} onChange={openTab} />
      </div>

      <Toast message={done} onClose={() => { setDone(''); setUndoIds(null) }} action={undoIds ? { label: 'Undo', onClick: () => void undo() } : undefined} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {extraTabs.find(([label]) => label === tab)?.[1]}
      {tab === 'expiry' && ExpiryTab && <ExpiryTab key={expiryStart.n} departmentId={id} status={expiryStart.status} />}

      {tab === 'stock' && (<>
      <div role="group" aria-label="Quick views" className="mb-3 flex flex-wrap items-center gap-2">
        {views.map(([label, n, stockView, expiryView]) => (
          <button
            key={label}
            onClick={() => showView(stockView, expiryView)}
            aria-pressed={f.stock === stockView && f.expiry === expiryView}
            className={`rounded-full border border-slate-300 bg-white px-3 py-1 text-sm font-semibold hover:border-slate-400 aria-pressed:border-navy-900 aria-pressed:bg-navy-900 aria-pressed:text-white ${focus}`}
          >
            {label} <span className="ml-1 font-normal tabular-nums opacity-75">{stock ? n.toLocaleString('en-US') : '…'}</span>
          </button>
        ))}
        {/* Asks central for stock: the form starts with the Low products ticked. */}
        <button onClick={() => { setTab('requests'); setAsking(true) }} className={`ml-auto rounded-sm border border-blue-700 bg-white px-4 py-1.5 text-sm font-bold text-blue-700 hover:bg-blue-50 ${focus}`}>
          Request stock{lowCount > 0 ? ` (${lowCount.toLocaleString('en-US')} low)` : ''}
        </button>
      </div>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this department’s items', placeholder: 'Name, brand, type or code' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['low', 'Low'],['out', 'No Stock'], ['ok', 'Available']] },
          { key: 'brand', label: 'Brand', options: distinct(shelf?.map((r) => r.item?.brand) ?? []) },
          { key: 'type', label: 'Type', options: distinct(shelf?.map((r) => r.item?.type) ?? []) },          ...expiryField,
          { from: 'from', to: 'to', label: 'Last received' },
        ]}
      />

      {/* Scrolls inside a screen-high box instead of paging; the column titles stay pinned while scrolling. */}
      <div className="max-h-[calc(100vh-22rem)] overflow-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 z-10 bg-navy-900 text-white">
            <tr className="h-9">
              {sortHead('product', 'Product')}
              {sortHead('status', 'Status')}
              {sortHead('qty', 'Qty', true)}
              <th className={`${cell} text-right font-bold`}>Price</th>
              {sortHead('last', 'Last received')}
              {track && sortHead('expiry', 'Expires')}
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => {
              const status = statusStyle[statusOf(p)]
              const openable = p.rows.some(canOpen)
              const serial = p.rows.some((r) => r.has_serials)
              const last = lastReceived(p)
              const expires = productExpiry(p)
              return (
                <tr key={p.key} className="border-t border-navy-100 align-top hover:bg-navy-50/40">
                  {/* A coloured edge marks low and empty products while scanning. */}
                  <td className={`${cell} border-l-4 ${status.bar}`}>
                    <div className="font-bold">{p.type}</div>
                    {p.brand && <div className="text-slate-500">{p.brand}</div>}
                    {/* The merged items' own codes, to match a box on the shelf to this row. */}
                    <div className="font-mono text-xs text-slate-500">{distinct(p.rows.flatMap((r) => r.codes)).join(', ')}</div>
                    {serialsOn && serial && <span className={`${pill} mt-1 mr-1 inline-block border-slate-500 bg-slate-50 text-slate-700`}>Serial numbers</span>}
                    {restricts && p.rows.some((r) => r.restricted) && <span className={`${pill} mt-1 inline-block border-violet-700 bg-violet-50 text-violet-800`}>Restricted</span>}
                    {parts.productNote?.(p)}
                  </td>
                  <td className={`${cell} whitespace-nowrap`}><span className={status.badge}>{status.label}</span></td>
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    {p.rows.map((r, i) => (
                      <div key={r.key}>
                        <span className={`font-bold tabular-nums ${i === 0 && statusOf(p) === 'low' ? 'text-red-700' : ''}`}>{qty(r.quantity)}</span> <span className="text-slate-500">{r.unit.name}</span>
                      </div>
                    ))}
                  </td>
                  {/* Always the current central price, so the owner's changes show here right away. */}
                  <td className={`${cell} text-right`}>{p.rows.map((r) => <div key={r.key}><Price price={r.unit.price} unit={r.unit.name} /></div>)}</td>
                  <td className={`${cell} whitespace-nowrap tabular-nums`}>
                    {last ? day(last) : '—'}
                  </td>
                  {track && (
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>
                      {/* Every batch on its own line, so staff see how much expires when, not just the nearest date. */}
                      {productBatches(p).map((b) => {
                        const e = expiryOf(b.expires_on)
                        return (
                          <div key={`${b.unit}|${b.expires_on}`}>
                            <span className="font-bold">{qty(b.quantity)}</span> <span className="text-slate-500">{b.unit}</span> · {b.expires_on ?? 'no date'}
                            {e && <span className={`${expiryStyle[e].badge} ml-1`}>{expiryStyle[e].label}</span>}
                          </div>
                        )
                      })}
                      {!expires && !undated(p) && '—'}
                      {askDates && undated(p) && <span className={`${pill} mt-1 block w-fit border-slate-500 bg-slate-50 text-slate-700`}>No expiry date</span>}
                    </td>
                  )}
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <div className="-my-1 flex items-center justify-end gap-1">
                      {track && <button onClick={() => setDating(p)} title="Enter or correct the expiry date of stock here" className={`${rowButton} py-1 text-blue-700`}>Set expiry</button>}
                      <RowMenu label={p.name} items={[
                        { text: 'Use', onClick: () => setSelling({ product: p, kind: 'use' }) },
                        { text: 'Open packs', onClick: () => setOpening(p), disabled: !openable, title: openable ? undefined : serial ? 'Items tracked by serial number can’t be opened' : 'The owner hasn’t set what a pack holds or priced the smaller unit yet' },
                        { text: 'Count', onClick: () => setCounting(p), disabled: serial, title: serial ? 'Items tracked by serial number change only with their serial numbers' : 'Record a count of what’s actually here' },
                        ...(parts.rowActions?.(p) ?? []),
                      ]} />
                    </div>
                  </td>
                </tr>
              )
            })}
            {stock && products.length === 0 && (
              <tr>
                <td colSpan={cols} className="px-4 py-6 text-center text-slate-500">
                  {shelf?.length
                    ? <NoMatches onClear={clear} />
                    : staff ? `No stock has been released to ${name} yet.`
                    : <>No stock released to {name} yet. <a href="#/inventory/release" className="font-semibold text-blue-700 hover:underline">Release stock</a> to send items here.</>}
                </td>
              </tr>
            )}
            {!stock && !error && <tr><td colSpan={cols} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {productCount > 0 && (
        <p className="mt-2 text-sm text-slate-500">
          Showing {products.length.toLocaleString('en-US')} of {productCount.toLocaleString('en-US')} product{productCount === 1 ? '' : 's'}
        </p>
      )}
      </>)}

      {tab === 'catalog' && <Catalog departmentId={id} products={shelf ? allProducts : null} />}

      {tab === 'requests' && <Requests departmentId={id} products={shelf ? allProducts : null} asking={asking} setAsking={setAsking} onDone={changed} />}

      {tab === 'sell' && (parts.sell ? parts.sell(ctx) : <Sell departmentId={id} departmentName={name} stock={stock} onDone={changed} />)}
      {parts.tabs?.find(([label]) => label === tab)?.[1](ctx)}

      {tab === 'history' && (<>
      {history?.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing yet. Deliveries from central, opened packs, sales and use show up here.</p>
      ) : (<>
        <FilterBar
          filter={historyFilter}
          search={{ key: 'q', label: 'Search this department’s history', placeholder: 'Item or code' }}
          fields={[
            { key: 'kind', label: 'What', options: [['release', 'Delivery from central'], ['sale', 'Sold'], ['use', 'Used'], ['return', 'Returned'], ['open', 'Opened'], ['adjust', 'Count'], ...(track ? [['date', 'Expiry set'] as [string, string]] : []), ...(receives ? [['accept', 'Received into stock'] as [string, string]] : []),
              // Hardware's kinds, listed once the history has one
              ...(['defect', 'repair', 'lot'] as const).filter((k) => history?.some((e) => e.kind === k)).map((k): [string, string] => [k, what[k]]), ['reverse', 'Reversal']] },
            { from: 'from', to: 'to', label: 'Date' },
          ]}
        />
        <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
              <tr>
                {['Date & time', 'What', 'Item', 'Change', 'By'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
                <th className="px-3 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {historyPage.rows?.map((e) => {
                const at = new Date(e.created_at)
                return (
                  <tr key={e.id} className="border-t border-navy-50">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500 tabular-nums">{day(e.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{what[e.kind]}{(e.kind === 'adjust' || e.kind === 'defect') && e.note ? <span className="block text-xs text-slate-500">{e.note}</span> : null}</td>
                    <td className="px-3 py-2 font-semibold">{productName(e) ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">{changes(e)}<ReversalTag m={e} /></td>
                    <td className="px-3 py-2">{e.recorded_by?.username ?? '—'}</td>
                    <td className="px-3 py-2 text-right">{(isAdmin ? canReverse(e) : canUndo(e)) && <ReverseButton onClick={() => setReversing(e)} />}</td>
                  </tr>
                )
              })}
              {historyShown?.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500"><NoMatches onClear={historyFilter.clear} /></td></tr>
              )}
              {!history && !error && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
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
        via={isAdmin || !reversing ? undefined : undoBy(reversing)}
      />
      <Modal open={!!counting} onClose={() => setCounting(null)} title={`Count ${counting?.name ?? ''}`} description={`${counting ? totalText(counting.rows) : ''} on record at ${name}. Enter what’s actually here: the difference is saved with your reason.`}>
        {counting && <CountForm departmentId={id} departmentName={name} rows={counting.rows} note={parts.countNote} onDone={changed} onCancel={() => setCounting(null)} />}
      </Modal>
      {parts.forms?.(ctx)}
      <Modal open={!!dating} onClose={() => setDating(null)} title={`Set expiry: ${dating?.name ?? ''}`} description={`Date stock that arrived without an expiry date, or correct one. Date part of it to split a delivery with two dates.`}>
        {dating && <ExpiryForm departmentId={id} departmentName={name} rows={dating.rows} lots={lotsOn} onDone={changed} onCancel={() => setDating(null)} />}
      </Modal>
    </section>
  )
}

// `rows`: the product's units the form can act on (bulk first); with more than one, a Unit dropdown picks which.
// A row's other actions behind ⋮. Placed fixed from the button, so the table's scroll box doesn't clip it (and above the
// button near the bottom of the screen); closes on Escape, a click elsewhere or scrolling.
export type MenuItem = { text: string; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean } // danger: red, for a delete
export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number } | null>(null)
  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    addEventListener('scroll', close, true)
    addEventListener('resize', close)
    return () => { removeEventListener('scroll', close, true); removeEventListener('resize', close) }
  }, [at])
  function toggle(button: HTMLElement) {
    if (at) return setAt(null)
    const r = button.getBoundingClientRect()
    const right = innerWidth - r.right
    setAt(r.bottom + 150 > innerHeight ? { bottom: innerHeight - r.top + 4, right } : { top: r.bottom + 4, right })
  }
  const item = 'block w-full px-3 py-1.5 text-left text-sm font-semibold hover:bg-navy-50 focus-visible:bg-navy-50 focus-visible:outline-none disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent'
  return (
    <span onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAt(null) }} onKeyDown={(e) => { if (e.key === 'Escape') setAt(null) }}>
      <button
        onClick={(e) => toggle(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={`More actions for ${label}`}
        className="rounded-sm px-2 py-0.5 text-lg leading-none font-bold text-slate-600 hover:bg-navy-50 hover:text-navy-900 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none"
      >⋮</button>
      {at && (
        <span role="menu" style={at} className="fixed z-30 w-36 overflow-hidden rounded-md border border-navy-100 bg-white py-1 text-left shadow-md">
          {items.map((i) => (
            <button key={i.text} role="menuitem" disabled={i.disabled} title={i.title} onClick={() => { setAt(null); i.onClick() }} className={`${item} ${i.danger ? 'text-red-700' : 'text-blue-700'}`}>{i.text}</button>
          ))}
        </span>
      )}
    </span>
  )
}

type FormProps = { departmentId: string; departmentName: string; rows: StockRow[]; onDone: (message: string, undo?: string[]) => void; onCancel: () => void }

export function useUnitChoice(rows: StockRow[]) {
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
      const { id } = await post<{ id: string }>(`/departments/${departmentId}/open`, { ...form, unit_id: row.unit_id, actual: actual === null ? '' : actual })
      onDone(`Opened ${qty(Number(count))} ${unit.name} of ${row.name}: +${qty(found)} ${innerName} at ${departmentName}.`, [id])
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
          <input name="count" type="number" required min={unit.decimals ? 0.001 : 1} max={Math.min(row.open_max, settings.max_quantity)} onKeyDown={numberKeys} step={unit.decimals ? 'any' : 1} value={count} onChange={(e) => setCount(e.target.value)} autoFocus className={field} />
        </label>
        <label className="block text-sm font-semibold">
          {innerName} actually inside
          <input type="number" min={0} max={expected} onKeyDown={numberKeys} step="any" value={actual ?? String(expected)} onChange={(e) => setActual(e.target.value)} className={field} />
        </label>
      </div>
      {differs && (
        <label className="mb-4 block text-sm font-semibold">
          Why the count differs <span className="font-normal text-amber-800">(required: expected {qty(expected)})</span>
          <input name="note" required maxLength={settings.max_note_length} placeholder="e.g. two pens missing" className={field} />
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
  // A serial item is sold by choosing its serial numbers here (one unit each), not by typing a quantity.
  const serial = rows.some((r) => r.has_serials)
  const [available, setAvailable] = useState<SerialRow[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (!serial) return
    const mine = new Set(rows.flatMap((r) => r.unit_ids))
    api<SerialRow[]>(`/departments/${departmentId}/serials`).then((all) => setAvailable(all.filter((x) => mine.has(x.unit_id))), (e) => setError(e.message))
  }, [serial, departmentId]) // eslint-disable-line react-hooks/exhaustive-deps
  const n = serial ? picked.length : Number(quantity) || 0

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const form = Object.fromEntries(new FormData(e.currentTarget))
      const { id } = await post<{ id: string | string[] }>(`/departments/${departmentId}/sales`, serial ? { ...form, serial_ids: picked, kind } : { ...form, unit_ids: row.unit_ids, kind })
      onDone(`${kind === 'sale' ? 'Sold' : 'Used'} ${qty(n)} ${unit.name} of ${row.name} at ${departmentName}${kind === 'sale' && unit.price !== null ? ` for ${money(n * unit.price)}` : ''}.`, [id].flat())
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      {serial ? (
        <div className="mb-4">
          <p className="mb-2 text-sm font-semibold">Which {kind === 'sale' ? 'were sold' : 'were used'}?</p>
          {available ? <SerialPicker available={available} selected={picked} onChange={setPicked} /> : <p className="text-sm text-slate-500">Loading serial numbers…</p>}
        </div>
      ) : (<>
      {picker}
      <label className="mb-4 block text-sm font-semibold">
        {unit.name} {kind === 'sale' ? 'sold' : 'used'}
        <input name="quantity" type="number" required min={unit.decimals ? 0.001 : 1} max={Math.min(row.quantity, settings.max_quantity)} onKeyDown={numberKeys} step={unit.decimals ? 'any' : 1} inputMode={unit.decimals ? 'decimal' : 'numeric'} value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus className={field} />
      </label>
      </>)}
      {kind === 'sale' && unit.price !== null && (
        <p className="mb-5 text-sm text-slate-600">
          {qty(n)} {unit.name} × {money(unit.price)} = <span className="font-bold tabular-nums">{money(n * unit.price)}</span>
        </p>
      )}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy || (serial && n === 0)} className={primaryButton}>{busy ? 'Saving…' : `${kind === 'sale' ? 'Sell' : 'Use'} ${qty(n)} ${unit.name}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

// Set expiry: moves some or all of one batch (a unit with its date and lot) to a new expiry date and lot, saved as an
// Expiry set entry. Starts on `start` (Expiry tracking's row), else the first stock with no date. `lots`: the department
// tracks lot numbers.
export function ExpiryForm({ departmentId, departmentName, rows, lots, start: chosen, onDone, onCancel }: FormProps & {
  lots: boolean
  start?: { unit_id: string; expires_on: string | null; lot_no: string | null }
}) {
  const batches = rows.flatMap((r) => r.batches.map((b) => ({ ...b, row: r })))
  const start = Math.max(0, batches.findIndex((b) => chosen
    ? b.unit_id === chosen.unit_id && b.expires_on === chosen.expires_on && b.lot_no === chosen.lot_no
    : !b.expires_on))
  const [index, setIndex] = useState(start)
  const batch = batches[index]
  const [quantity, setQuantity] = useState(String(batch.quantity))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const label = (b: typeof batch) => `${qty(b.quantity)} ${b.row.unit.name} · ${b.expires_on ?? 'No expiry date'}${b.lot_no ? ` · lot ${b.lot_no}` : ''}`

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const form = Object.fromEntries(new FormData(e.currentTarget))
      const { id } = await post<{ id: string }>(`/departments/${departmentId}/expiry`, {
        unit_id: batch.unit_id, from_expires: batch.expires_on, from_lot: batch.lot_no, quantity, expires_on: form.expires_on, lot_no: form.lot_no ?? batch.lot_no,
      })
      onDone(`Set ${qty(Number(quantity))} ${batch.row.unit.name} of ${batch.row.name} at ${departmentName} to expire ${form.expires_on}.`, [id])
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  // key: choosing other stock starts its date and lot fields over from what it has.
  return (
    <form onSubmit={save} key={index}>
      {batches.length > 1 && (
        <label className="mb-4 block text-sm font-semibold">
          Stock
          <select value={index} onChange={(e) => { const i = Number(e.target.value); setIndex(i); setQuantity(String(batches[i].quantity)) }} className={field}>
            {batches.map((b, i) => <option key={i} value={i}>{label(b)}</option>)}
          </select>
        </label>
      )}
      {batches.length === 1 && <p className="mb-4 text-sm text-slate-600">{label(batch)}</p>}
      <label className="mb-4 block text-sm font-semibold">
        {batch.row.unit.name} to date
        <input type="number" required min={batch.row.unit.decimals ? 0.001 : 1} max={batch.quantity} step={batch.row.unit.decimals ? 'any' : 1} onKeyDown={numberKeys} inputMode={batch.row.unit.decimals ? 'decimal' : 'numeric'} value={quantity} onChange={(e) => setQuantity(e.target.value)} className={field} />
      </label>
      <label className="mb-4 block text-sm font-semibold">
        Expiry date
        <input name="expires_on" type="date" required defaultValue={batch.expires_on ?? ''} autoFocus className={field} />
      </label>
      {lots && (
        <label className="mb-4 block text-sm font-semibold">
          Lot number <span className="font-normal text-slate-500">(optional)</span>
          <input name="lot_no" maxLength={settings.max_code_length} defaultValue={batch.lot_no ?? ''} className={`${field} uppercase`} />
        </label>
      )}
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Set expiry date'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

// A physical count of one unit of a product here (staff and admins): what was found and why it differs. The difference
// from the stock on record is saved as a Count entry in History (count_department_stock); admins can reverse it.
function CountForm({ departmentId, departmentName, rows, note, onDone, onCancel }: FormProps & { note?: (row: StockRow) => ReactNode }) {
  const { row, picker } = useUnitChoice(rows)
  const { unit } = row
  // What was typed, for the unit it was typed for; another unit starts from its own stock on record.
  const [typed, setTyped] = useState<{ key: string; value: string } | null>(null)
  const counted = typed?.key === row.key ? typed.value : String(row.quantity)
  const setCounted = (value: string) => setTyped({ key: row.key, value })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const diff = (Number(counted) || 0) - row.quantity

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const form = Object.fromEntries(new FormData(e.currentTarget))
      await post(`/departments/${departmentId}/count`, { ...form, unit_ids: row.unit_ids })
      onDone(`Counted ${qty(Number(counted))} ${unit.name} of ${row.name} at ${departmentName} (${diff > 0 ? '+' : '−'}${qty(Math.abs(diff))}).`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      {picker}
      <label className="mb-4 block text-sm font-semibold">
        {unit.name} found <span className="font-normal text-slate-500">(on record: {qty(row.quantity)})</span>
        {note?.(row)}
        <input name="counted" type="number" required min={0} max={settings.max_quantity} onKeyDown={numberKeys} step={unit.decimals ? 'any' : 1} inputMode={unit.decimals ? 'decimal' : 'numeric'} value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus className={field} />
      </label>
      <label className="mb-4 block text-sm font-semibold">
        Reason
        <input name="reason" required maxLength={settings.max_note_length} placeholder="e.g. two broken, monthly count" className={field} />
      </label>
      {counted.trim() !== '' && diff !== 0 && <p className="mb-5 text-sm text-slate-600">The record changes by <span className="font-bold tabular-nums">{diff > 0 ? '+' : '−'}{qty(Math.abs(diff))}</span> {unit.name}.</p>}
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy || counted.trim() === '' || diff === 0} className={primaryButton}>{busy ? 'Saving…' : 'Save count'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
