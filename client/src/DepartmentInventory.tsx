import { useEffect, useState } from 'react'
import { api, plural, settings, type Department, type Movement } from './api'
import { Price } from './ItemTable'

type StockRow = {
  item_id: string
  quantity: number
  deliveries: number
  last_received_at: string
  item: { id: string; name: string; product_code: string | null; unit: string; price: number | null } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')

export default function DepartmentInventory({ id }: { id: string }) {
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [deliveries, setDeliveries] = useState<Movement[] | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const fail = (e: Error) => setError(e.message)
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === id) ?? null), fail)
    api<StockRow[]>(`/departments/${id}/stock`).then(
      (rows) => setStock(rows.sort((a, b) => (a.item?.name ?? '').localeCompare(b.item?.name ?? ''))),
      fail,
    )
    api<Movement[]>(`/supply-out?department=${id}`).then((m) => setDeliveries(m.slice(0, settings.recent_deliveries)), fail)
  }, [id])

  if (department === null) {
    return <p className="text-sm text-slate-500">That department doesn’t exist. <a href="#/departments" className="font-semibold text-blue-700 hover:underline">See all departments</a></p>
  }

  const q = query.trim().toLowerCase()
  const shown = stock?.filter((r) => !q || [r.item?.name, r.item?.product_code].some((v) => v?.toLowerCase().includes(q)))
  const totalUnits = stock?.reduce((sum, r) => sum + r.quantity, 0) ?? 0
  const lastDelivery = stock?.reduce<string | null>((max, r) => (!max || r.last_received_at > max ? r.last_received_at : max), null)
  const cell = 'px-4 py-3.5'
  const name = department?.name ?? '…'

  return (
    <section>
      <div className="mb-7">
        <a href="#/departments" className="text-sm font-semibold text-blue-700 hover:underline">← Departments</a>
        <h1 className="mt-2 font-display text-4xl font-bold">
          {name}
          {department?.code && <span className="ml-3 align-middle font-mono text-base font-normal text-slate-500">{department.code}</span>}
          {department && !department.active && <span className="ml-3 rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 align-middle font-sans text-xs font-bold text-slate-600">Inactive</span>}
        </h1>
        <p className="mt-1 text-sm text-slate-500">Stock released to this department from the central inventory.</p>
      </div>

      <dl className="mb-7 grid gap-3 sm:grid-cols-3">
        {[
          ['Items', stock ? plural(stock.length) : '…'],
          ['Total units', stock ? totalUnits.toLocaleString('en-US') : '…'],
          ['Last delivery', stock ? (lastDelivery ? day(lastDelivery) : '—') : '…'],
        ].map(([label, value]) => (
          <div key={label} className="border border-navy-100 bg-white px-5 py-4">
            <dt className="text-sm text-slate-500">{label}</dt>
            <dd className="mt-1 font-display text-3xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="min-w-0 flex-1 basis-72">
          <span className="sr-only">Search this department’s items</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or code"
            className="w-full rounded-sm border border-slate-400 bg-white px-4 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-blue-700 focus:ring-2 focus:ring-blue-200"
          />
        </label>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} font-bold`}>Product code</th>
              <th className={`${cell} text-right font-bold`}>Qty</th>
              <th className={`${cell} text-right font-bold`}>Price</th>
              <th className={`${cell} text-right font-bold`}>Deliveries</th>
              <th className={`${cell} font-bold`}>Last received</th>
            </tr>
          </thead>
          <tbody>
            {shown?.map((r) => (
              <tr key={r.item_id} className="border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-bold`}>{r.item?.name ?? '—'}</td>
                <td className={`${cell} font-mono text-[13px]`}>{r.item?.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {r.quantity <= settings.low_stock_level && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{r.quantity.toLocaleString('en-US')}</span> <span className="text-slate-500">{r.item?.unit}</span>
                </td>
                {/* Always the item's current price, so the owner's changes show here right away. */}
                <td className={`${cell} text-right`}>{r.item && <Price price={r.item.price} unit={r.item.unit} />}</td>
                <td className={`${cell} text-right tabular-nums`}>{r.deliveries.toLocaleString('en-US')}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{day(r.last_received_at)}</td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-slate-500">
                  {stock?.length
                    ? <>No items match “{query.trim()}”. <button onClick={() => setQuery('')} className="font-semibold text-blue-700 hover:underline">Clear search</button></>
                    : <>No stock released to {name} yet. <a href="#/supply-out/new" className="font-semibold text-blue-700 hover:underline">Release stock</a> to send items here.</>}
                </td>
              </tr>
            )}
            {!stock && !error && <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>

      <h2 className="mt-10 mb-4 font-display text-2xl font-bold">Recent deliveries</h2>
      {deliveries?.length === 0 ? (
        <p className="text-sm text-slate-500">None yet.</p>
      ) : (
        <div className="overflow-x-auto border border-navy-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
              <tr>
                {['Date & time', 'Item', 'Qty', 'Note', 'Recorded by'].map((h) => (
                  <th key={h} className={`px-4 py-2.5 font-semibold ${h === 'Qty' ? 'text-right' : ''}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {deliveries?.map((m) => {
                const at = new Date(m.created_at)
                return (
                  <tr key={m.id} className="border-t border-navy-50">
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-500 tabular-nums">{day(m.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-4 py-2.5 font-semibold">{m.item?.name ?? '—'}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap"><span className="font-bold tabular-nums">{m.quantity.toLocaleString('en-US')}</span> <span className="text-slate-500">{m.item?.unit}</span></td>
                    <td className="px-4 py-2.5 text-slate-600">{m.note ?? '—'}</td>
                    <td className="px-4 py-2.5">{m.recorded_by?.username ?? '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {deliveries?.length === settings.recent_deliveries && <p className="mt-3 text-sm text-slate-500">Showing the latest {settings.recent_deliveries.toLocaleString('en-US')}. <a href="#/supply-out" className="font-semibold text-blue-700 hover:underline">See all releases</a></p>}
    </section>
  )
}
