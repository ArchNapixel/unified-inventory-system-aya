import { useEffect, useState } from 'react'
import { api, money, settings, type AuditEntry, type Department, type Item } from './api'

// Fields shown per audited table, in display order.
const tableFields: Record<string, Record<string, string>> = {
  items: { name: 'Name', product_code: 'Product code', quantity: 'Quantity', unit: 'Unit', price: 'Price' },
  stock_movements: { quantity: 'Quantity', department_id: 'Department', supplier: 'Supplier',note: 'Note' },
  departments: { name: 'Name', code: 'Code', active: 'Active' },
  settings: {
    low_stock_level: 'Low stock level', units: 'Unit suggestions', default_unit: 'Default unit', recent_deliveries: 'Recent deliveries',
    history_limit: 'Rows in history lists', min_password_length: 'Minimum password length', currency: 'Currency',
  },
}
const actions = {
  insert: { label: 'Added', className: 'border-blue-700 bg-blue-50 text-blue-800' },
  update: { label: 'Edited', className: 'border-amber-700 bg-amber-50 text-amber-800' },
  delete: { label: 'Deleted', className: 'border-red-700 bg-red-50 text-red-700' },
}
const movementActions = {
  out: { label: 'Released', className: 'border-navy-900 bg-navy-50 text-navy-900' },
  in: { label: 'Stock in', className: 'border-blue-700 bg-blue-50 text-blue-800' },
}

const badge = (e: AuditEntry) =>
  e.table_name === 'stock_movements' && e.action === 'insert' ? movementActions[e.after?.direction === 'in' ? 'in' : 'out'] : actions[e.action]

const show = (v: unknown) =>
  v === null || v === undefined || v === '' ? '—' : typeof v === 'number' ? v.toLocaleString('en-US') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : String(v)

// Department names change; look them up from the current list so entries show today's name.
type Names = Record<string, { name: string }>

function Changes({ entry, departments }: { entry: AuditEntry; departments: Names }) {
  const value = (k: string, v: unknown) =>
    k === 'price' && v !== null && v !== undefined ? money(Number(v)) : show(k === 'department_id' ? departments[String(v)]?.name ?? v : v)
  const { before, after } = entry
  const fields = tableFields[entry.table_name] ?? tableFields.items
  const keys = Object.keys(fields)
  if (entry.action === 'update') {
    const changed = keys.filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
    return (
      <ul className="space-y-0.5">
        {changed.map((k) => (
          <li key={k}>
            <span className="text-slate-500">{fields[k]}:</span> {value(k, before?.[k])} <span aria-label="changed to">→</span> <span className="font-semibold">{value(k, after?.[k])}</span>
          </li>
        ))}
      </ul>
    )
  }
  const row = after ?? before
  return (
    <span className="text-slate-600">
      {/* Movements skip empty fields: releases have no supplier, stock-ins no department. */}
      {keys.filter((k) => k !== 'name' && (entry.table_name !== 'stock_movements' || row?.[k] != null)).map((k) => `${fields[k]} ${value(k, row?.[k])}`).join(' · ')}
    </span>
  )
}

function dayStart(date: string, addDays = 0) {
  const d = new Date(`${date}T00:00`)
  d.setDate(d.getDate() + addDays)
  return d.toISOString()
}

export default function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [itemNames, setItemNames] = useState<Record<string, Item>>({})
  const [departmentNames, setDepartmentNames] = useState<Names>({})
  const [users, setUsers] = useState<string[]>([])
  const [filters, setFilters] = useState({ from: '', to: '', user: '', q: '' })
  const [error, setError] = useState('')

  useEffect(() => {
    api<{ username: string }[]>('/audit-log/users').then((u) => setUsers(u.map((x) => x.username)), () => {})
    // Movement entries store only item_id; look names up from the current items.
    api<Item[]>('/items').then((list) => setItemNames(Object.fromEntries(list.map((i) => [i.id, i]))), () => {})
    api<Department[]>('/departments').then((list) => setDepartmentNames(Object.fromEntries(list.map((d) => [d.id, d]))), () => {})
  }, [])

  useEffect(() => {
    const params = new URLSearchParams()
    if (filters.from) params.set('from', dayStart(filters.from))
    if (filters.to) params.set('to', dayStart(filters.to, 1))
    if (filters.user) params.set('user', filters.user)
    if (filters.q.trim()) params.set('q', filters.q.trim())
    // Short delay so typing in the search box doesn't send a request per keystroke.
    const t = setTimeout(() => {
      api<AuditEntry[]>(`/audit-log?${params}`).then((e) => { setEntries(e); setError('') }, (e) => setError(e.message))
    }, 250)
    return () => clearTimeout(t)
  }, [filters])

  const set = (key: keyof typeof filters) => (e: { target: { value: string } }) => setFilters((f) => ({ ...f, [key]: e.target.value }))
  const filtered = Object.values(filters).some(Boolean)
  const input = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'
  const cell = 'px-4 py-3 align-top'

  return (
    <section>
      <h1 className="font-display text-4xl font-bold">Audit Log</h1>
      <p className="mt-1 mb-7 text-sm text-slate-500">Every change to inventory: when, who, and what changed. Entries can’t be edited or deleted.</p>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-[10rem_10rem_10rem_1fr_auto] lg:items-end">
        <label className="text-sm font-semibold">From<input type="date" value={filters.from} onChange={set('from')} max={filters.to || undefined} className={input} /></label>
        <label className="text-sm font-semibold">To<input type="date" value={filters.to} onChange={set('to')} min={filters.from || undefined} className={input} /></label>
        <label className="text-sm font-semibold">
          User
          <select value={filters.user} onChange={set('user')} className={input}>
            <option value="">All users</option>
            {users.map((u) => <option key={u}>{u}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold">Item<input type="search" value={filters.q} onChange={set('q')} placeholder="Name or product code" className={input} /></label>
        <button
          onClick={() => setFilters({ from: '', to: '', user: '', q: '' })}
          disabled={!filtered}
          className="rounded-sm px-3 py-2 text-sm font-semibold text-blue-700 hover:underline disabled:invisible"
        >
          Clear filters
        </button>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date', 'Time', 'User', 'Action', 'Item', 'Changes'].map((h) => <th key={h} className={`${cell} font-bold`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {entries?.map((e) => {
              const row = e.after ?? e.before
              // Item entries carry the item itself; movement entries point at it by item_id.
              const item = e.table_name === 'stock_movements' ? itemNames[String(row?.item_id)] : row
              const b = badge(e)
              const at = new Date(e.at)
              return (
                <tr key={e.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap tabular-nums`}>{at.toLocaleDateString('en-CA')}</td>
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                  <td className={cell}>{e.user?.username ?? <span className="text-slate-400" title="Changed outside the app, e.g. in the Supabase SQL editor">outside app</span>}</td>
                  <td className={cell}>
                    <span className={`rounded-sm border px-2 py-0.5 text-xs font-bold whitespace-nowrap ${b.className}`}>{b.label}</span>
                  </td>
                  <td className={cell}>
                    <div className="font-bold">{show(e.table_name === 'settings' ? 'Settings' : item?.name)}</div>
                    <div className="font-mono text-xs text-slate-500" title={e.record_id}>{show(item?.product_code ?? (item as Record<string, unknown> | undefined)?.code ?? e.record_id.slice(0, 8))}</div>
                  </td>
                  <td className={cell}><Changes entry={e} departments={departmentNames} /></td>
                </tr>
              )
            })}
            {entries?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">{filtered ? 'No entries match these filters.' : 'No changes recorded yet.'}</td></tr>
            )}
            {!entries && !error && (
              <tr><td colSpan={6} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {entries && entries.length > 0 && (
        <p className="mt-6 text-sm text-slate-500">
          Showing {entries.length.toLocaleString('en-US')} entr{entries.length === 1 ? 'y' : 'ies'}, newest first
          {entries.length === settings.history_limit && ` (only the newest ${settings.history_limit.toLocaleString('en-US')}; narrow the dates to see older ones)`}
        </p>
      )}
    </section>
  )
}
