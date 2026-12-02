import { useEffect, useState } from 'react'
import { api, type Department, type Movement, useChanges } from './api'
import { downloadCsv } from './csv'
import { dayStart, FilterBar, matches, NoMatches, Pager, Tabs, useFilters, usePage } from './Filters'
import { secondaryButton } from './Modal'
import { qty } from './units'

// Release report (admins): what each department received from central, for a date range. Releases that were
// reversed are left out. Counts only; no prices or money.
type Total = { key: string; department: string; brand: string; type: string; unit: string; quantity: number; deliveries: number; last: string }

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')
const productName = (m: Movement) => (m.item?.brand && m.item.type ? `${m.item.brand} ${m.item.type}` : m.item?.name ?? '—')

// One row per department, product (brand + type) and unit; items of the same product add up.
function totalsOf(movements: Movement[]) {
  const totals = new Map<string, Total>()
  for (const m of movements) {
    const [brand, type] = m.item?.brand && m.item.type ? [m.item.brand, m.item.type] : ['', m.item?.name ?? '—']
    const department = m.department?.name ?? '—'
    const key = `${department}|${brand}|${type}|${m.unit?.name}`.toLowerCase()
    const t = totals.get(key) ?? { key, department, brand, type, unit: m.unit?.name ?? '', quantity: 0, deliveries: 0, last: m.created_at }
    t.quantity += m.quantity
    t.deliveries += 1
    if (m.created_at > t.last) t.last = m.created_at
    totals.set(key, t)
  }
  return [...totals.values()].sort((a, b) => a.department.localeCompare(b.department) || `${a.brand} ${a.type}`.localeCompare(`${b.brand} ${b.type}`) || a.unit.localeCompare(b.unit))
}

export default function Reports() {
  const filter = useFilters({ q: '', department: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const [departments, setDepartments] = useState<Department[]>([])
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [error, setError] = useState('')
  const [view, setView] = useState<'product' | 'delivery'>('product')

  const changes = useChanges()
  useEffect(() => { api<Department[]>('/departments').then(setDepartments, (e) => setError(e.message)) }, [changes])
  // The department and dates are asked of the server (it has no row limit); the search box filters what came back.
  useEffect(() => {
    const params = new URLSearchParams()
    if (f.department) params.set('department', f.department)
    if (f.from) params.set('from', dayStart(f.from))
    if (f.to) params.set('to', dayStart(f.to, 1))
    setMovements(null)
    api<Movement[]>(`/reports/releases?${params}`).then((m) => { setError(''); setMovements(m) }, (e) => setError(e.message))
  }, [f.department, f.from, f.to, changes])

  const shown = movements?.filter((m) => matches(f.q, m.item?.name, m.item?.product_code, m.item?.brand, m.item?.type))
  const totals = shown && totalsOf(shown)
  const rows = view === 'product' ? totals : shown
  const page = usePage(rows as (Total | Movement)[] | null | undefined, { ...f, view })
  const departmentName = departments.find((d) => d.id === f.department)?.name
  const cell = 'px-3 py-2'

  function exportCsv() {
    if (!shown || !totals) return
    const name = ['releases', departmentName ?? 'all-departments', f.from, f.to, view === 'delivery' ? 'by-delivery' : ''].filter(Boolean).join('-').replace(/[^\w.-]+/g, '_')
    downloadCsv(`${name}.csv`, view === 'product'
      ? [['Department', 'Brand', 'Type', 'Unit', 'Quantity received', 'Deliveries', 'Last delivery'],
        ...totals.map((t) => [t.department, t.brand, t.type, t.unit, t.quantity, t.deliveries, day(t.last)])]
      : [['Date', 'Time', 'Product code', 'Item', 'Brand', 'Type', 'Quantity', 'Unit', 'Department', 'Recorded by'],
        ...shown.map((m) => [day(m.created_at), new Date(m.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), m.item?.product_code, m.item?.name, m.item?.brand, m.item?.type, m.quantity, m.unit?.name, m.department?.name, m.recorded_by?.username])])
  }

  const card = 'rounded-lg border border-navy-100 bg-white px-4 py-2 text-left'
  const stat = (label: string, value: string) => (<>
    <span className="block text-sm text-slate-500">{label}</span>
    <span className="block font-display text-2xl font-bold tabular-nums">{value}</span>
  </>)

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Reports</h1>
        <button onClick={exportCsv} disabled={!rows?.length} className={secondaryButton}>Export CSV</button>
      </div>
      <p className="mb-3 text-sm text-slate-600">What each department received from central. Releases that were reversed are left out.</p>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search releases', placeholder: 'Item, brand, type or code' }}
        fields={[
          { key: 'department', label: 'Department', options: departments.map((d): [string, string] => [d.id, d.name]) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      <div className="mb-3 grid gap-3 sm:grid-cols-3">
        <div className={card}>{stat('Releases', shown ? shown.length.toLocaleString('en-US') : '…')}</div>
        <div className={card}>{stat('Products', totals ? new Set(totals.map((t) => `${t.brand}|${t.type}`.toLowerCase())).size.toLocaleString('en-US') : '…')}</div>
        <div className={card}>{stat('Departments', shown ? new Set(shown.map((m) => m.department_id)).size.toLocaleString('en-US') : '…')}</div>
      </div>

      <div className="mb-3">
        <Tabs tabs={[['product', 'By product'], ['delivery', 'By delivery']]} active={view} onChange={setView} />
      </div>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {(view === 'product'
                ? ['Department', 'Product', 'Qty received', 'Deliveries', 'Last delivery']
                : ['Date & time', 'Item', 'Product code', 'Qty', 'Department', 'Recorded by']
              ).map((h) => <th key={h} className={`${cell} font-bold ${h.startsWith('Qty') || h === 'Deliveries' ? 'text-right' : ''}`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {view === 'product'
              ? (page.rows as Total[] | undefined)?.map((t) => (
                <tr key={t.key} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={cell}>{t.department}</td>
                  <td className={cell}><div className="font-bold">{t.type}</div>{t.brand && <div className="text-slate-500">{t.brand}</div>}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(t.quantity)}</span> <span className="text-slate-500">{t.unit}</span></td>
                  <td className={`${cell} text-right tabular-nums`}>{t.deliveries.toLocaleString('en-US')}</td>
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{day(t.last)}</td>
                </tr>
              ))
              : (page.rows as Movement[] | undefined)?.map((m) => {
                const at = new Date(m.created_at)
                return (
                  <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                    <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{day(m.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className={`${cell} font-bold`}>{productName(m)}</td>
                    <td className={`${cell} font-mono text-[13px]`}>{m.item?.product_code ?? '—'}</td>
                    <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                    <td className={cell}>{m.department?.name ?? '—'}</td>
                    <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  </tr>
                )
              })}
            {rows?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : 'No releases in this range.'}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {rows && <Pager pager={page} total={rows.length} noun={view === 'product' ? ['row', 'rows'] : ['release', 'releases']} />}
    </section>
  )
}
