import { useEffect, useState } from 'react'
import { api, plural, settings, type Department, type Movement } from './api'
import { Price } from './ItemTable'
import { MovementNote } from './Reversal'
import { qty } from './units'
import { FilterBar, inDateRange, matches, NoMatches, Pager, Tabs, useFilters, usePage } from './Filters'

// One row per item and unit: a department can hold boxes and loose pieces of the same item.
type StockRow = {
  item_id: string
  unit_id: string
  quantity: number
  deliveries: number
  last_received_at: string
  item: { id: string; name: string; product_code: string | null; unit: string; price: number | null } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')

// `staff`: shown to the department's own staff, without links to pages only admins and encoders have.
export default function DepartmentInventory({ id, staff = false }: { id: string; staff?: boolean }) {
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [deliveries, setDeliveries] = useState<Movement[] | null>(null)
  const filter = useFilters({ q: '', stock: '', price: '', from: '', to: '' })
  const { filters: f, clear } = filter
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


  const low = settings.low_stock_level
  const shown = stock?.filter((r) =>
    matches(f.q, r.item?.name, r.item?.product_code)
    && (!f.stock || (f.stock === 'low' ? r.quantity <= low : r.quantity > low))
    && (!f.price || (f.price === 'none') === (r.item?.price == null))
    && inDateRange(r.last_received_at, f.from, f.to))
  const itemCount = new Set(stock?.map((r) => r.item_id)).size
  const lowCount = stock?.filter((r) => r.quantity <= low).length ?? 0
  const lastDelivery = stock?.reduce<string | null>((max, r) => (!max || r.last_received_at > max ? r.last_received_at : max), null)
  const page = usePage(shown, f)
  const deliveryPage = usePage(deliveries, null)
  const [tab, setTab] = useState<'stock' | 'deliveries'>('stock')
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
          ['Items', stock ? plural(itemCount) : '…'],
          [`Low stock (${low.toLocaleString('en-US')} or fewer)`, stock ? lowCount.toLocaleString('en-US') : '…'],
          ['Last delivery', stock ? (lastDelivery ? day(lastDelivery) : '—') : '…'],
        ].map(([label, value]) => (
          <div key={label} className="border border-navy-100 bg-white px-4 py-2">
            <dt className="text-sm text-slate-500">{label}</dt>
            <dd className="font-display text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mb-3">
        <Tabs tabs={[['stock', 'Stock'], ['deliveries', 'Recent deliveries']]} active={tab} onChange={setTab} />
      </div>

      {tab === 'stock' && (<>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this department’s items', placeholder: 'Name or code' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['low', `Low (${low.toLocaleString('en-US')} or fewer)`], ['ok', `Above ${low.toLocaleString('en-US')}`]] },
          { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price']] },
          { from: 'from', to: 'to', label: 'Last received' },
        ]}
      />

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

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
            {page.rows?.map((r) => (
              <tr key={r.unit_id} className="border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-bold`}>{r.item?.name ?? '—'}</td>
                <td className={`${cell} font-mono text-[13px]`}>{r.item?.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {r.quantity <= settings.low_stock_level && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{qty(r.quantity)}</span> <span className="text-slate-500">{r.item?.unit}</span>
                </td>
                {/* Always the item's current price, so the owner's changes show here right away. */}
                <td className={`${cell} text-right`}>{r.item && <Price price={r.item.price} unit={r.item.unit} />}</td>
                <td className={`${cell} text-right tabular-nums`}>{r.deliveries.toLocaleString('en-US')}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{day(r.last_received_at)}</td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  {stock?.length
                    ? <NoMatches onClear={clear} />
                    : staff ? `No stock has been released to ${name} yet.`
                    : <>No stock released to {name} yet. <a href="#/supply-out/new" className="font-semibold text-blue-700 hover:underline">Release stock</a> to send items here.</>}
                </td>
              </tr>
            )}
            {!stock && !error && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {stock && <Pager pager={page} total={stock.length} noun={['item', 'items']} />}
      </>)}

      {tab === 'deliveries' && (<>
      {deliveries?.length === 0 ? (
        <p className="text-sm text-slate-500">None yet.</p>
      ) : (
        <div className="overflow-x-auto border border-navy-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
              <tr>
                {['Date & time', 'Item', 'Qty', 'Note', 'Recorded by'].map((h) => (
                  <th key={h} className={`px-3 py-2 font-semibold ${h === 'Qty' ? 'text-right' : ''}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {deliveryPage.rows?.map((m) => {
                const at = new Date(m.created_at)
                return (
                  <tr key={m.id} className="border-t border-navy-50">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500 tabular-nums">{day(m.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-3 py-2 font-semibold">{m.item?.name ?? '—'}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap"><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                    <td className="px-3 py-2 text-slate-600"><MovementNote m={m} /></td>
                    <td className="px-3 py-2">{m.recorded_by?.username ?? '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {deliveries && <Pager pager={deliveryPage} total={deliveries.length} noun={['delivery', 'deliveries']} />}
      {deliveries?.length === settings.recent_deliveries && <p className="text-sm text-slate-500">The latest {settings.recent_deliveries.toLocaleString('en-US')} are shown.{!staff && <> <a href="#/supply-out" className="font-semibold text-blue-700 hover:underline">See all releases</a></>}</p>}
      </>)}
    </section>
  )
}
