import { useEffect, useState } from 'react'
import { api, money, plural, post, productName, requestedProducts, settings, type Item, type StockRequest, useChanges } from './api'
import { healthOf, lowShare, type Health } from './health'
import { AddItemButton } from './ItemTable'
import { inStock, isReady, qty } from './units'

// One summary per active department (module) from GET /api/dashboard; every module gets the same card.
type DepartmentSummary = {
  id: string
  name: string
  code: string | null
  stock_value: number
  products: number
  low: number
  sales_value: number
  sales: number
  uses: number
  last_delivery: string | null
  considerations: string[] // what the department has switched on: each shows only what it covers
  expiring: number // ('expiry' only) products with a batch expiring within Settings' days (expired ones included)
  expired: number
}
// An item with stock still at central (central passes stock on, so this is stock not yet released) and when it last came in.
type Waiting = { id: string; name: string; brand: string; type: string; product_code: string; value: number; units: { unit: string; quantity: number }[]; received: string | null }
// A LOW product at a department; days_left is its stock value ÷ what was sold and used per day over Settings' cover_days.
type RunningLow = { department_id: string; department: string; brand: string; type: string; unit: string; quantity: number; value: number; days_left: number | null }
type Overview = {
  central_value: number
  departments: DepartmentSummary[]
  sales_by_day: { day: string; value: number }[] // from the previous period's start, days in this browser's time zone
  sales_by_hour: { hour: number; value: number }[] // from the period's start (used for Today), hours in the same time zone
  central_waiting: Waiting[]
  running_low: RunningLow[]
}

// Sales and uses count from local midnight this many days back (1 = today).
const periods = [
  { days: 1, label: 'Today', before: 'yesterday' },
  { days: 7, label: 'Last 7 days', before: 'the 7 days before' },
  { days: 30, label: 'Last 30 days', before: 'the 30 days before' },
]
const midnight = (daysBack: number) => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - daysBack)
  return d
}
const startOf = (days: number) => midnight(days - 1).toISOString()
const dayKey = (d: Date) => d.toLocaleDateString('en-CA') // YYYY-MM-DD, local, as sales_by_day gives it
const count = (n: number) => n.toLocaleString('en-US')
const thisHour = () => new Date().getHours()
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const daysAgo = (iso: string) => {
  const n = Math.round((midnight(0).getTime() - new Date(new Date(iso).setHours(0, 0, 0, 0)).getTime()) / 86_400_000)
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${count(n)} days ago`
}
// How long a notification has been up: "Just now", "25m", "3h", "2d".
const age = (iso: string) => {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${count(minutes)}m`
  if (minutes < 1440) return `${count(Math.floor(minutes / 60))}h`
  return `${count(Math.floor(minutes / 1440))}d`
}

// How the department cards are ordered; the choice is remembered in this browser. Ties keep the server's name order.
// "Fastest selling" ranks by sales in the chosen period for now.
const sorts = {
  value: { label: 'Highest value', cmp: (a: DepartmentSummary, b: DepartmentSummary) => b.stock_value - a.stock_value },
  az: { label: 'A–Z', cmp: (a: DepartmentSummary, b: DepartmentSummary) => a.name.localeCompare(b.name) },
  sales: { label: 'Fastest selling', cmp: (a: DepartmentSummary, b: DepartmentSummary) => b.sales_value - a.sales_value || b.sales - a.sales || b.stock_value - a.stock_value },
  low: { label: 'Most low stock', cmp: (a: DepartmentSummary, b: DepartmentSummary) => (lowShare(b.low, b.products) ?? -1) - (lowShare(a.low, a.products) ?? -1) || b.stock_value - a.stock_value },
}
type SortKey = keyof typeof sorts
const savedSort = (): SortKey => {
  const key = localStorage.getItem('dashboard-sort')
  return key && key in sorts ? (key as SortKey) : 'value'
}

// Card colour by how much of a department's stock is LOW (limits in Settings). Colour is never the only signal: the card says "N% low".
const healthStyle: Record<Health, { edge: string; badge: string; swatch: string }> = {
  good: { edge: 'border-l-green-600', badge: 'border-green-700 bg-green-50 text-green-800', swatch: 'bg-green-600' },
  watch: { edge: 'border-l-amber-400', badge: 'border-amber-600 bg-amber-50 text-amber-800', swatch: 'bg-amber-400' },
  warn: { edge: 'border-l-orange-500', badge: 'border-orange-700 bg-orange-50 text-orange-800', swatch: 'bg-orange-500' },
  critical: { edge: 'border-l-red-600', badge: 'border-red-700 bg-red-50 text-red-700', swatch: 'bg-red-600' },
  none: { edge: 'border-l-slate-300', badge: 'border-slate-400 bg-slate-50 text-slate-600', swatch: 'bg-slate-300' },
}

const card = 'rounded-lg border border-navy-100 bg-white'
const link = 'font-semibold text-blue-700 hover:underline'
const toggle = 'px-4 py-2 font-semibold not-first:border-l not-first:border-slate-400 hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'

// Admin-only overview; the full item list and stock movements live on Central Inventory.
export default function Dashboard() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [requests, setRequests] = useState<StockRequest[]>([]) // departments' unread stock requests
  const [days, setDays] = useState(periods[0].days)
  const [sort, setSort] = useState<SortKey>(savedSort)
  const [error, setError] = useState('')

  function chooseSort(key: SortKey) {
    setSort(key)
    localStorage.setItem('dashboard-sort', key)
  }

  const changes = useChanges()
  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<StockRequest[]>('/requests').then(setRequests, (e) => setError(e.message))
  }, [changes])
  useEffect(() => {
    const q = new URLSearchParams({ since: startOf(days), prev: startOf(days * 2), tz: timeZone })
    api<Overview>(`/dashboard?${q}`).then(setOverview, (e) => setError(e.message))
  }, [changes, days])

  // In-stock items still missing setup (a unit without a price, which can't be released, or a pack without its contents).
  const notReady = items?.filter((i) => inStock(i) && !isReady(i)).length ?? 0
  const departments = overview?.departments
  const sum = (key: 'stock_value' | 'sales_value') => departments?.reduce((t, d) => t + d[key], 0) ?? 0
  const chosen = periods.find((p) => p.days === days)!
  const period = chosen.label.toLowerCase()
  const stats = [
    { label: 'Items', value: items && count(items.length) },
    { label: 'Needs setup', value: items && count(notReady) },
    { label: 'Stock value at central', value: overview && money(overview.central_value) },
    { label: 'Stock value at departments', value: overview && money(sum('stock_value')) },
  ]

  return (
    <section data-wide>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Master Dashboard</h1>
        <div className="flex flex-wrap gap-3">
          <AddItemButton />
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {/* From xl: the main column on the left and a side column (notifications, waiting, running low) on the right that
          stays in view while scrolling. Narrower: the side column sits under the stat tiles. */}
      <div className="grid gap-x-6 gap-y-6 xl:grid-cols-[minmax(0,1fr)_23.75rem] xl:grid-rows-[auto_1fr]">
      <div className="min-w-0 xl:col-start-1">
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-2 2xl:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className={`${card} px-5 py-4`}>
            <dt className="text-sm text-slate-500">{s.label}</dt>
            <dd className="mt-1 font-display text-3xl font-bold tabular-nums">{s.value ?? '…'}</dd>
          </div>
        ))}
      </dl>
      </div>

      <aside aria-label="Needs attention" className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-5 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:max-h-[calc(100vh-2.5rem)] xl:self-start xl:overflow-y-auto no-scrollbar">
        <Notifications requests={requests} notReady={notReady} departments={departments ?? []} onError={setError} />
        <WaitingAtCentral overview={overview} />
        <RunningLowList overview={overview} />
      </aside>

      <div className="min-w-0 xl:col-start-1">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-xl font-bold">Sales</h2>
        <div role="group" aria-label="Sales and use period" className="inline-flex rounded-sm border border-slate-400 bg-white text-sm">
          {periods.map((p) => (
            <button key={p.days} onClick={() => setDays(p.days)} aria-pressed={p.days === days} className={`${toggle} aria-pressed:bg-blue-700 aria-pressed:text-white`}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      <SalesTrend overview={overview} days={days} before={chosen.before} />

      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h2 className="font-display text-xl font-bold">Departments</h2>
        {departments && departments.length > 0 && (
          /* Legend: the bands come from Settings. */
          <ul aria-label="Card colours: share of products that are low" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
            {([
              ['good', `under ${count(settings.health_watch_pct)}%`],
              ['watch', `${count(settings.health_watch_pct)}–${count(settings.health_warn_pct - 1)}%`],
              ['warn', `${count(settings.health_warn_pct)}–${count(settings.health_critical_pct - 1)}%`],
              ['critical', `${count(settings.health_critical_pct)}%+`],
            ] as [Health, string][]).map(([h, text]) => (
              <li key={h} className="flex items-center gap-1.5"><span aria-hidden className={`size-3 rounded-sm ${healthStyle[h].swatch}`} />{text} low</li>
            ))}
          </ul>
        )}
      </div>

      {departments && departments.length > 0 && (
        <div role="group" aria-label="Order departments by" className="mb-3 inline-flex rounded-sm border border-slate-400 bg-white text-sm">
          {(Object.keys(sorts) as SortKey[]).map((key) => (
            <button key={key} onClick={() => chooseSort(key)} aria-pressed={key === sort} className={`${toggle} aria-pressed:bg-navy-900 aria-pressed:text-white`}>
              {sorts[key].label}
            </button>
          ))}
        </div>
      )}

      {!departments ? <p className="text-sm text-slate-500">Loading departments…</p>
        : !departments.length ? (
          <div className="rounded-lg border border-dashed border-slate-400 bg-white px-5 py-8 text-center">
            <p className="font-semibold">No active departments</p>
          </div>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 2xl:grid-cols-3">
            {[...departments].sort(sorts[sort].cmp).map((d) => {
              const health = healthOf(d.low, d.products, settings)
              const share = lowShare(d.low, d.products)
              return (
              <li key={d.id}>
                <a href={`#/departments/${d.id}`} className={`block h-full rounded-lg border border-l-4 border-navy-100 ${healthStyle[health].edge} bg-white px-5 py-4 hover:border-y-blue-700 hover:border-r-blue-700 hover:bg-navy-50/60 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none`}>
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-display text-lg font-bold">{d.name}</h3>
                    {d.code && <span className="text-sm text-slate-500">{d.code}</span>}
                  </div>
                  <span className={`mt-1 inline-block rounded-sm border px-2 py-0.5 text-xs font-bold ${healthStyle[health].badge}`}>
                    {share === null ? 'No stock yet' : `${count(share)}% low`}
                  </span>
                  <p className="mt-1 font-display text-2xl font-bold tabular-nums">{money(d.stock_value)}</p>
                  <p className="text-sm text-slate-500">stock on hand</p>
                  <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                    <div>
                      <dt className="text-slate-500">Products</dt>
                      <dd className="flex items-center gap-2 font-semibold tabular-nums">
                        {count(d.products)}
                        {d.low > 0 && <span className="rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">{count(d.low)} low</span>}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Sales {period}</dt>
                      <dd className="font-semibold tabular-nums">{money(d.sales_value)} <span className="font-normal text-slate-500">({count(d.sales)})</span></dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Used {period}</dt>
                      <dd className="font-semibold tabular-nums">{count(d.uses)}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Last delivery</dt>
                      <dd className="font-semibold tabular-nums">{d.last_delivery ? new Date(d.last_delivery).toLocaleDateString('en-CA') : 'None yet'}</dd>
                    </div>
                    {d.considerations.includes('expiry') && (
                      <div>
                        <dt className="text-slate-500">Expiring soon</dt>
                        <dd className="flex items-center gap-2 font-semibold tabular-nums">
                          {count(d.expiring)}
                          {d.expired > 0 && <span className="rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{count(d.expired)} expired</span>}
                        </dd>
                      </div>
                    )}
                  </dl>
                </a>
              </li>
              )
            })}
          </ul>
        )}
      </div>
      </div>
    </section>
  )
}

// One department's notifications: its unread stock requests merged (each product once) and its expiring stock.
type Notice = { id: string; name: string; requests: StockRequest[]; products: string[]; latest: string | null; expiring: number; expired: number }

// Everything that wants the owner's attention, one block per department, so the list grows with departments and not
// with requests: items that need setup first, then departments with expired stock, then the newest requests.
// Says "Nothing new" when there's nothing, so the side column doesn't jump.
function Notifications({ requests, notReady, departments, onError }: {
  requests: StockRequest[]
  notReady: number
  departments: DepartmentSummary[]
  onError: (message: string) => void
}) {
  const notices = new Map<string, Notice>()
  const noticeOf = (id: string, name: string) => {
    const n = notices.get(id) ?? { id, name, requests: [], products: [], latest: null, expiring: 0, expired: 0 }
    notices.set(id, n)
    return n
  }
  for (const r of requests) {
    const n = noticeOf(r.department_id, r.department?.name ?? 'A department')
    n.requests.push(r)
    n.products = [...new Set([...n.products, ...requestedProducts(r)])]
    if (!n.latest || r.created_at > n.latest) n.latest = r.created_at
  }
  for (const d of departments) {
    if (!d.considerations.includes('expiry') || d.expiring <= 0) continue
    Object.assign(noticeOf(d.id, d.name), { name: d.name, expiring: d.expiring, expired: d.expired })
  }
  const list = [...notices.values()].sort((a, b) =>
    Number(b.expired > 0) - Number(a.expired > 0) || (b.latest ?? '').localeCompare(a.latest ?? '') || a.name.localeCompare(b.name))
  const total = list.length + (notReady > 0 ? 1 : 0)

  const row = 'border-t border-navy-100 px-5 py-3 text-sm first:border-t-0'
  return (
    <section aria-labelledby="notifications" className={card}>
      <h2 id="notifications" className="flex items-center gap-2 border-b border-navy-100 px-5 py-2.5 font-display text-lg font-bold">
        Notifications
        {total > 0 && <span className="rounded-sm bg-navy-900 px-2 py-0.5 text-xs font-bold text-white tabular-nums">{count(total)}</span>}
      </h2>
      {!total && <p className="px-5 py-4 text-sm text-slate-500">Nothing new.</p>}
      <ul>
        {notReady > 0 && (
          <li className={`${row} flex flex-wrap items-center gap-x-4 gap-y-1`}>
            <p className="min-w-0 flex-1"><span className="font-bold">{plural(notReady)} {notReady === 1 ? 'needs' : 'need'} setup.</span> A unit without a price can’t be released, and a pack without its contents can’t be opened or sold by the piece.</p>
            <a href="#/inventory" className={link}>Go to Central Inventory</a>
          </li>
        )}
        {list.map((n) => <li key={n.id} className={row}><DepartmentNotice notice={n} onError={onError} /></li>)}
      </ul>
    </section>
  )
}

const shownProducts = 3 // product names a closed block shows

// A department's block: closed, a one-line summary and the first few products; open, every product and the expiry line.
// Mark as read marks the requests shown here, not any that came in since.
function DepartmentNotice({ notice: n, onError }: { notice: Notice; onError: (message: string) => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const more = n.products.length - shownProducts

  async function markRead() {
    setBusy(true)
    try {
      await post('/requests/seen', { ids: n.requests.map((r) => r.id) })
    } catch (err) {
      onError((err as Error).message)
    }
    setBusy(false)
  }

  const summary = [
    n.products.length > 0 && `${count(n.products.length)} product${n.products.length === 1 ? '' : 's'} requested`,
    n.expiring > 0 && `${count(n.expiring)} expiring soon`,
  ].filter(Boolean).join(' · ')
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 items-center gap-1.5 rounded-sm text-left font-bold hover:underline focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
          <svg aria-hidden viewBox="0 0 24 24" className={`size-4 shrink-0 fill-none stroke-current stroke-2 ${open ? 'rotate-90' : ''}`}><path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {n.name}
        </button>
        {n.latest && (
          <time dateTime={n.latest} title={new Date(n.latest).toLocaleString('en-CA', { dateStyle: 'short', timeStyle: 'short' })} className="shrink-0 text-xs font-semibold text-slate-500 tabular-nums">
            {age(n.latest)}
          </time>
        )}
      </div>
      <p className="mt-0.5 pl-5.5 text-slate-600">
        {summary}
        {n.expired > 0 && <>{' · '}<span className="font-bold text-red-700">{count(n.expired)} expired</span></>}
      </p>

      {!open && n.products.length > 0 && (
        <p className="mt-1 pl-5.5 font-semibold">
          {n.products.slice(0, shownProducts).join(', ')}
          {more > 0 && <>{' '}<button onClick={() => setOpen(true)} className={`${link} font-normal`}>+{count(more)} more</button></>}
        </p>
      )}
      {open && n.products.length > 0 && (
        <div className="mt-2 pl-5.5">
          <p className="text-xs font-semibold text-slate-500">Requested · {count(n.products.length)} product{n.products.length === 1 ? '' : 's'} from {count(n.requests.length)} request{n.requests.length === 1 ? '' : 's'}</p>
          <ul className="mt-1 list-disc pl-5 font-semibold">{n.products.map((name) => <li key={name}>{name}</li>)}</ul>
        </div>
      )}
      {open && n.expiring > 0 && (
        <p className="mt-2 pl-5.5">
          <span className="text-xs font-semibold text-slate-500">Expiry · </span>
          {count(n.expiring)} product{n.expiring === 1 ? '' : 's'} expire within {count(settings.expiry_warn_days)} days
          {n.expired > 0 && <>, <span className="font-bold text-red-700">{count(n.expired)} already expired</span></>}.
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-3 pl-5.5">
        {n.expiring > 0 && <a href={`#/departments/${n.id}`} className={link}>Open {n.name}</a>}
        {n.requests.length > 0 && (
          <button onClick={() => void markRead()} disabled={busy} className="rounded-sm border border-slate-400 bg-white px-3 py-1.5 font-bold whitespace-nowrap hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:opacity-60">
            {busy ? 'Marking…' : 'Mark as read'}
          </button>
        )}
      </div>
    </>
  )
}

// Central only passes stock on, so stock still here is waiting to be released. Oldest first: what's been sitting longest.
function WaitingAtCentral({ overview }: { overview: Overview | null }) {
  const list = overview?.central_waiting
  const shown = list?.slice(0, settings.page_size)
  return (
    <section aria-labelledby="waiting" className={`${card} flex flex-col`}>
      <div className="flex items-baseline justify-between gap-3 border-b border-navy-100 px-5 py-2.5">
        <h2 id="waiting" className="font-display text-lg font-bold">Waiting at central</h2>
        {overview && <span className="font-semibold tabular-nums">{money(overview.central_value)}</span>}
      </div>
      {!list ? <p className="px-5 py-4 text-sm text-slate-500">Loading…</p>
        : !list.length ? <p className="px-5 py-6 text-center text-sm text-slate-500">Nothing waiting. Everything received has gone out to the departments.</p>
          : (
            <ul className="flex-1 text-sm">
              {shown!.map((w) => (
                <li key={w.id} className="flex items-start justify-between gap-4 border-t border-navy-50 px-5 py-2 first:border-t-0">
                  <div className="min-w-0">
                    <p className="font-bold">{productName(w.brand, w.type)} <span className="font-normal text-slate-500">{w.product_code}</span></p>
                    <p className="text-slate-600 tabular-nums">{w.units.map((u) => `${qty(u.quantity)} ${u.unit}`).join(' · ')}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-semibold tabular-nums">{money(w.value)}</p>
                    <p className="text-slate-500">{w.received ? `in ${daysAgo(w.received)}` : 'no delivery on record'}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
      {list && list.length > 0 && (
        <p className="border-t border-navy-100 px-5 py-2.5 text-sm">
          {list.length > shown!.length && <span className="mr-3 text-slate-500">and {count(list.length - shown!.length)} more</span>}
          <a href="#/supply-out/release" className={link}>Release stock</a>
        </p>
      )}
    </section>
  )
}

// LOW products across departments, the soonest to run out first (by what's been selling over Settings' cover_days).
function RunningLowList({ overview }: { overview: Overview | null }) {
  const list = overview?.running_low
  const shown = list?.slice(0, settings.page_size)
  return (
    <section aria-labelledby="running-low" className={`${card} flex flex-col`}>
      <div className="flex items-baseline justify-between gap-3 border-b border-navy-100 px-5 py-2.5">
        <h2 id="running-low" className="font-display text-lg font-bold">Running low</h2>
        {list && <span className="text-sm text-slate-500">{count(list.length)} product{list.length === 1 ? '' : 's'} at or under the reorder level</span>}
      </div>
      {!list ? <p className="px-5 py-4 text-sm text-slate-500">Loading…</p>
        : !list.length ? <p className="px-5 py-6 text-center text-sm text-slate-500">No department is low on anything.</p>
          : (
            <ul className="flex-1 text-sm">
              {shown!.map((r) => (
                <li key={`${r.department_id}|${r.brand}|${r.type}`}>
                  <a href={`#/departments/${r.department_id}`} className="flex items-start justify-between gap-4 border-t border-navy-50 px-5 py-2 hover:bg-navy-50/60 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
                    <div className="min-w-0">
                      <p className="font-bold">{productName(r.brand, r.type)}</p>
                      <p className="text-slate-600">{r.department}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-semibold tabular-nums">{qty(r.quantity)} {r.unit} left</p>
                      <p className="text-slate-500">
                        {r.days_left === null ? `none sold in ${count(settings.cover_days)} days`
                          : r.days_left < 1 ? 'runs out today'
                            : `about ${count(r.days_left)} day${r.days_left === 1 ? '' : 's'} left`}
                      </p>
                    </div>
                  </a>
                </li>
              ))}
            </ul>
          )}
      {list && list.length > shown!.length && (
        <p className="border-t border-navy-100 px-5 py-2.5 text-sm text-slate-500">and {count(list.length - shown!.length)} more</p>
      )}
    </section>
  )
}

// Sales across all departments for the chosen period, against the period before; for 7 or 30 days, a bar per day.
function SalesTrend({ overview, days, before }: { overview: Overview | null; days: number; before: string }) {
  const [hover, setHover] = useState<number | null>(null)
  if (!overview) return <div className={`${card} px-5 py-4 text-sm text-slate-500`}>Loading…</div>

  const byDay = new Map(overview.sales_by_day.map((d) => [d.day, Number(d.value)]))
  const start = dayKey(midnight(days - 1))
  const previous = overview.sales_by_day.filter((d) => d.day < start).reduce((t, d) => t + Number(d.value), 0)
  // Today: a bar per hour of the day. Longer periods: a bar per day.
  const hourly = days === 1
  const byHour = new Map(overview.sales_by_hour.map((h) => [h.hour, Number(h.value)]))
  const hourName = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' })
  const dayName = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const bars = hourly
    ? Array.from({ length: 24 }, (_, h) => ({ name: hourName(h), value: byHour.get(h) ?? 0 }))
    : Array.from({ length: days }, (_, i) => {
      const date = midnight(days - 1 - i)
      return { name: dayName(date), value: byDay.get(dayKey(date)) ?? 0 }
    })
  const total = bars.reduce((t, b) => t + b.value, 0)
  const max = Math.max(...bars.map((b) => b.value), 1)
  const change = previous > 0 ? Math.round(((total - previous) / previous) * 100) : null
  const focus = bars[hover ?? (hourly ? thisHour() : bars.length - 1)] // Today starts on the current hour

  return (
    <div className={`${card} px-5 py-4`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <p className="font-display text-3xl font-bold tabular-nums">{money(total)}</p>
        <p className="text-sm text-slate-600">
          {change === null
            ? (previous === 0 && total > 0 ? `No sales ${before}` : `Same as ${before}`)
            : change === 0 ? `Same as ${before}`
              : <><span className={`font-bold ${change > 0 ? 'text-green-700' : 'text-red-700'}`}>{change > 0 ? '▲' : '▼'} {count(Math.abs(change))}%</span> vs {before} ({money(previous)})</>}
        </p>
      </div>
      <>
          <p className="mt-3 text-sm text-slate-500 tabular-nums" aria-live="polite">{focus.name}: <span className="font-semibold text-navy-900">{money(focus.value)}</span></p>
          {/* One series: one hue, thin bars with a 2px gap, rounded at the top. Hover or focus a bar to read it. */}
          <div className="mt-2 flex h-32 items-end gap-0.5 border-b border-slate-300" onMouseLeave={() => setHover(null)} aria-hidden>
            {bars.map((b, i) => (
              <div key={i} onMouseEnter={() => setHover(i)} className="flex h-full flex-1 items-end">
                <div
                  className={`w-full rounded-t-sm ${i === hover ? 'bg-blue-900' : 'bg-blue-700'}`}
                  style={{ height: b.value ? `${Math.max((b.value / max) * 100, 2)}%` : 0 }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-xs text-slate-500" aria-hidden>
            <span>{bars[0].name}</span>
            {hourly && <span>{bars[12].name}</span>}
            <span>{bars[bars.length - 1].name}</span>
          </div>
          {/* sr-only on a wrapper: a table won't shrink to 1px, so it would stretch the page below the layout. */}
          <div className="sr-only">
            <table>
              <caption>Sales per {hourly ? 'hour' : 'day'}</caption>
              <thead><tr><th>{hourly ? 'Hour' : 'Day'}</th><th>Sales</th></tr></thead>
              <tbody>{bars.map((b, i) => <tr key={i}><td>{b.name}</td><td>{money(b.value)}</td></tr>)}</tbody>
            </table>
          </div>
      </>
    </div>
  )
}
