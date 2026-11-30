import { useEffect, useState } from 'react'
import { api, money, settings, type AuditEntry, type Department, type Item } from './api'
import { dayStart, FilterBar, Pager, useFilters, usePage } from './Filters'

// Fields shown per audited table, in display order.
const tableFields: Record<string, Record<string, string>> = {
  items: { name: 'Name', product_code: 'Product code', quantity: 'Quantity', unit: 'Unit', price: 'Price' },
  stock_movements: { quantity: 'Quantity', department_id: 'Department', supplier: 'Supplier', note: 'Note' },
  departments: { name: 'Name', code: 'Code', active: 'Active' },
  settings: {
    low_stock_level: 'Low stock level', units: 'Unit suggestions', default_unit: 'Default unit', recent_deliveries: 'Recent deliveries',
    history_limit: 'Rows in history lists', page_size: 'Rows per page', min_password_length: 'Minimum password length', currency: 'Currency',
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

const reversal = { label: 'Reversal', className: 'border-amber-700 bg-amber-50 text-amber-800' }

const badge = (e: AuditEntry) =>
  e.table_name !== 'stock_movements' || e.action !== 'insert' ? actions[e.action]
    : e.after?.reverses ? reversal : movementActions[e.after?.direction === 'in' ? 'in' : 'out']

const show = (v: unknown) =>
  v === null || v === undefined || v === '' ? '—' : typeof v === 'number' ? v.toLocaleString('en-US') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : String(v)

// Department names change; look them up from the current list so entries show today's name.
type Names = Record<string, { name: string }>

// One line of text describing what changed; the table cuts it off with "…" and shows it in full on hover.
function changes(entry: AuditEntry, departments: Names) {
  const value = (k: string, v: unknown) =>
    k === 'price' && v !== null && v !== undefined ? money(Number(v)) : show(k === 'department_id' ? departments[String(v)]?.name ?? v : v)
  const { before, after } = entry
  const fields = tableFields[entry.table_name] ?? tableFields.items
  const keys = Object.keys(fields)
  if (entry.action === 'update') {
    return keys.filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
      .map((k) => `${fields[k]}: ${value(k, before?.[k])} → ${value(k, after?.[k])}`).join(' · ')
  }
  const row = after ?? before
  // Movements skip empty fields: releases have no supplier, stock-ins no department.
  return keys.filter((k) => k !== 'name' && (entry.table_name !== 'stock_movements' || row?.[k] != null)).map((k) => `${fields[k]} ${value(k, row?.[k])}`).join(' · ')
}

export default function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [itemNames, setItemNames] = useState<Record<string, Item>>({})
  const [departmentNames, setDepartmentNames] = useState<Names>({})
  const [users, setUsers] = useState<string[]>([])
  const filter = useFilters({ q: '', table: '', action: '', user: '', from: '', to: '' })
  const { filters, active: filtered } = filter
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
    if (filters.table) params.set('table', filters.table)
    if (filters.action) params.set('action', filters.action)
    // Short delay so typing in the search box doesn't send a request per keystroke.
    const t = setTimeout(() => {
      api<AuditEntry[]>(`/audit-log?${params}`).then((e) => { setEntries(e); setError('') }, (e) => setError(e.message))
    }, 250)
    return () => clearTimeout(t)
  }, [filters])

  const page = usePage(entries, filters)
  const cell = 'px-3 py-2'

  return (
    <section>
      <h1 className="mb-3 font-display text-2xl font-bold">Audit Log</h1>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search items', placeholder: 'Name or product code' }}
        fields={[
          { key: 'table', label: 'Type', options: [['items', 'Items'], ['stock_movements', 'Stock movements'], ['departments', 'Departments'], ['settings', 'Settings']] },
          { key: 'action', label: 'Action', options: [['insert', 'Added'], ['update', 'Edited'], ['delete', 'Deleted'], ['in', 'Stock in'], ['out', 'Released']] },
          { key: 'user', label: 'User', options: users },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date', 'Time', 'User', 'Action', 'Item', 'Changes'].map((h) => <th key={h} className={`${cell} font-bold`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((e) => {
              const row = e.after ?? e.before
              // Item entries carry the item itself; movement entries point at it by item_id.
              const item = e.table_name === 'stock_movements' ? itemNames[String(row?.item_id)] : row
              const b = badge(e)
              const at = new Date(e.at)
              const text = changes(e, departmentNames)
              return (
                <tr key={e.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap tabular-nums`}>{at.toLocaleDateString('en-CA')}</td>
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                  <td className={cell}>{e.user?.username ?? <span className="text-slate-400" title="Changed outside the app, e.g. in the Supabase SQL editor">outside app</span>}</td>
                  <td className={cell}>
                    <span className={`rounded-sm border px-2 py-0.5 text-xs font-bold whitespace-nowrap ${b.className}`}>{b.label}</span>
                  </td>
                  <td className={`${cell} whitespace-nowrap`}>
                    <span className="font-bold">{show(e.table_name === 'settings' ? 'Settings' : item?.name)}</span>{' '}
                    <span className="font-mono text-xs text-slate-500" title={e.record_id}>{show(item?.product_code ?? (item as Record<string, unknown> | undefined)?.code ?? e.record_id.slice(0, 8))}</span>
                  </td>
                  <td className={`${cell} max-w-md truncate text-slate-600`} title={text}>{text}</td>
                </tr>
              )
            })}
            {entries?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{filtered ? 'No entries match these filters.' : 'No changes recorded yet.'}</td></tr>
            )}
            {!entries && !error && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {entries && <Pager pager={page} total={entries.length} noun={['entry', 'entries']} />}
      {entries?.length === settings.history_limit && <p className="text-sm text-slate-500">Only the newest {settings.history_limit.toLocaleString('en-US')} entries are loaded; narrow the dates to see older ones.</p>}
    </section>
  )
}
