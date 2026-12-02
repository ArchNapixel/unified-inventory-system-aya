import { useEffect, useState } from 'react'
import { api, money, plural, settings, type Item, type StockRequest, useChanges } from './api'
import { healthOf, lowShare, type Health } from './health'
import { AddItemButton } from './ItemTable'
import { inStock, isReady } from './units'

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
type Overview = { central_value: number; departments: DepartmentSummary[] }

// Sales and uses count from local midnight this many days back (1 = today).
const periods = [
  { days: 1, label: 'Today' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
]
const startOf = (days: number) => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - (days - 1))
  return d.toISOString()
}
const count = (n: number) => n.toLocaleString('en-US')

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

// Admin-only overview; the full item list and stock movements live on Overall Inventory.
export default function Dashboard() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [requests, setRequests] = useState<StockRequest[]>([]) // departments' open stock requests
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
    api<Overview>(`/dashboard?since=${encodeURIComponent(startOf(days))}`).then(setOverview, (e) => setError(e.message))
  }, [changes, days])

  // In-stock items still missing setup (a unit without a price, which can't be released, or a pack without its contents).
  const notReady = items?.filter((i) => inStock(i) && !isReady(i)).length ?? 0
  const departments = overview?.departments
  const sum = (key: 'stock_value' | 'sales_value') => departments?.reduce((t, d) => t + d[key], 0) ?? 0
  const period = periods.find((p) => p.days === days)!.label.toLowerCase()
  const stats = [
    { label: 'Items', value: items && count(items.length) },
    { label: 'Needs setup', value: items && count(notReady) },
    { label: 'Stock value at central', value: overview && money(overview.central_value) },
    { label: 'Stock value at departments', value: overview && money(sum('stock_value')) },
  ]

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Master Dashboard</h1>
        <div className="flex flex-wrap gap-3">
          <AddItemButton />
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {requests.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-700 bg-blue-50 px-5 py-3 text-sm text-blue-900">
          <p><span className="font-bold">{requests.length.toLocaleString('en-US')} stock request{requests.length === 1 ? '' : 's'} waiting</span> from {[...new Set(requests.map((r) => r.department?.name ?? 'a department'))].join(', ')}.</p>
          <a href="#/supply-out" className="font-semibold underline underline-offset-2">Fill them in Supply Out</a>
        </div>
      )}

      {notReady > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-700 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <p><span className="font-bold">{plural(notReady)} {notReady === 1 ? 'needs' : 'need'} setup.</span> A unit without a price can’t be released, and a pack without its contents can’t be opened or sold by the piece.</p>
          <a href="#/inventory" className="font-semibold underline underline-offset-2">Go to Overall Inventory</a>
        </div>
      )}

      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-navy-100 bg-white px-5 py-4">
            <dt className="text-sm text-slate-500">{s.label}</dt>
            <dd className="mt-1 font-display text-3xl font-bold tabular-nums">{s.value ?? '…'}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-sm"><a href="#/inventory" className="font-semibold text-blue-700 hover:underline">See all items and stock movements</a></p>

      <div className="mt-8 mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold">Departments</h2>
          {departments && departments.length > 0 && (
            <p className="text-sm text-slate-500">Sales {period}: <span className="font-semibold text-navy-900 tabular-nums">{money(sum('sales_value'))}</span> across all departments</p>
          )}
        </div>
        <div role="group" aria-label="Sales and use period" className="inline-flex rounded-sm border border-slate-400 bg-white text-sm">
          {periods.map((p) => (
            <button
              key={p.days}
              onClick={() => setDays(p.days)}
              aria-pressed={p.days === days}
              className="px-4 py-2 font-semibold not-first:border-l not-first:border-slate-400 hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-pressed:bg-blue-700 aria-pressed:text-white"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {departments && departments.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div role="group" aria-label="Order departments by" className="inline-flex rounded-sm border border-slate-400 bg-white text-sm">
            {(Object.keys(sorts) as SortKey[]).map((key) => (
              <button
                key={key}
                onClick={() => chooseSort(key)}
                aria-pressed={key === sort}
                className="px-4 py-2 font-semibold not-first:border-l not-first:border-slate-400 hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-pressed:bg-navy-900 aria-pressed:text-white"
              >
                {sorts[key].label}
              </button>
            ))}
          </div>
          {/* Legend: the bands come from Settings. */}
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
        </div>
      )}

      {!departments ? <p className="text-sm text-slate-500">Loading departments…</p>
        : !departments.length ? (
          <div className="rounded-lg border border-dashed border-slate-400 bg-white px-5 py-8 text-center">
            <p className="font-semibold">No active departments</p>
          </div>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
    </section>
  )
}
