import { useEffect, useState } from 'react'
import { api, money, settings, type AuditEntry, type Department, type Item, useChanges } from './api'
import { dayStart, FilterBar, Pager, useFilters, usePage } from './Filters'
import { qty } from './units'

// Fields shown per audited table, in display order.
const tableFields: Record<string, Record<string, string>> = {
  // quantity, unit and price: item entries from before units per item.
  items: { name: 'Name', product_code: 'Product code', quantity: 'Quantity', unit: 'Unit', price: 'Price' },
  item_units: { name: 'Unit', price: 'Price', contains: 'Contains', contains_unit_id: 'of', decimals: 'Decimals' },
  stock_entries: { supplier: 'Supplier', note: 'Note' },
  stock_movements: { quantity: 'Quantity', department_id: 'Department', supplier: 'Supplier', note: 'Note' }, // before the stock ledger
  departments: { name: 'Name', code: 'Code', active: 'Active' },
  brands: { name: 'Name', active: 'Active', merged_from: 'Merged from' },
  types: { name: 'Name', active: 'Active', merged_from: 'Merged from' },
  catalog_categories: { name: 'Name' },
  catalog_items: {}, // ids only: which category and type
  settings: {
    low_stock_level: 'Low stock level', units: 'Unit suggestions', default_unit: 'Default unit', default_inner_unit: 'Default smaller unit', decimal_units: 'Units that allow decimals', recent_deliveries: 'Recent deliveries',
    history_limit: 'Rows in history lists', page_size: 'Rows per page', min_password_length: 'Minimum password length', currency: 'Currency',
    expiry_warn_days: 'Days before expiry to warn', health_watch_pct: 'Amber card at (%)', health_warn_pct: 'Orange card at (%)', health_critical_pct: 'Red card at (%)',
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
const opened = { label: 'Opened', className: 'border-navy-900 bg-white text-navy-900' }
const sold = { label: 'Sold', className: 'border-emerald-700 bg-emerald-50 text-emerald-800' }
const used = { label: 'Used', className: 'border-slate-500 bg-slate-50 text-slate-700' }
const returned = { label: 'Returned', className: 'border-emerald-700 bg-white text-emerald-800' }
const adjusted = { label: 'Adjusted', className: 'border-violet-700 bg-violet-50 text-violet-800' }
const dated = { label: 'Expiry set', className: 'border-amber-700 bg-white text-amber-800' }
const accepted = { label: 'Received into stock', className: 'border-blue-700 bg-white text-blue-800' }
const stockTables =['stock_entries', 'stock_movements']

// Ledger entries say kind (receive/release/reverse/open/sale/use); movements from before the ledger say direction.
const badge = (e: AuditEntry) =>
  !stockTables.includes(e.table_name) || e.action !== 'insert' ? actions[e.action]
    : e.after?.reverses ? reversal
    : e.after?.kind === 'open' ? opened
    : e.after?.kind === 'sale' ? sold
    : e.after?.kind === 'use' ? used
    : e.after?.kind === 'return' ? returned
    : e.after?.kind === 'adjust' ? adjusted
    : e.after?.kind === 'date' ? dated
    : e.after?.kind === 'accept' ? accepted
    : movementActions[e.after?.direction === 'in' || e.after?.kind === 'receive' ? 'in' : 'out']

const show = (v: unknown) =>
  v === null || v === undefined || v === '' ? '—' : typeof v === 'number' ? v.toLocaleString('en-US') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : String(v)

// Department and unit names change; look them up from the current lists so entries show today's names.
type Names = Record<string, { name: string }>

// A stock entry's lines: "−5 box at central · +5 box at Bookstore".
const lineText = (entry: AuditEntry, departments: Names) => (entry.lines ?? []).map((l) =>
  `${l.quantity < 0 ? '−' : '+'}${qty(Math.abs(l.quantity))} ${l.unit?.name ?? ''} at ${l.department_id ? departments[l.department_id]?.name ?? 'a department' : 'central'}`)

// One line of text describing what changed; the table cuts it off with "…" and shows it in full on hover.
function changes(entry: AuditEntry, departments: Names, units: Names) {
  const value = (k: string, v: unknown) =>
    k === 'price' && v !== null && v !== undefined ? money(Number(v))
      : show(k === 'department_id' ? departments[String(v)]?.name ?? v : (k === 'contains_unit_id' || k === 'unit_id') && v ? units[String(v)]?.name ?? v : v)
  const { before, after } = entry
  const fields = tableFields[entry.table_name] ?? tableFields.items
  const keys = Object.keys(fields)
  if (entry.action === 'update') {
    return keys.filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]))
      .map((k) => `${fields[k]}: ${value(k, before?.[k])} → ${value(k, after?.[k])}`).join(' · ')
  }
  const row = after ?? before
  // Fields the row doesn't have are skipped; stock entries also skip empty ones (releases have no supplier).
  const own = keys.filter((k) => k !== 'name' && row && k in row && (!stockTables.includes(entry.table_name) || row[k] != null))
  return [...lineText(entry, departments), ...own.map((k) => `${fields[k]} ${value(k, row?.[k])}`)].join(' · ')
}

export default function AuditLog() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [itemNames, setItemNames] = useState<Record<string, Item>>({})
  const [departmentNames, setDepartmentNames] = useState<Names>({})
  const [unitNames, setUnitNames] = useState<Names>({})
  const [users, setUsers] = useState<string[]>([])
  const filter = useFilters({ q: '', table: '', action: '', user: '', from: '', to: '' })
  const { filters, active: filtered } = filter
  const [error, setError] = useState('')
  const refresh = useChanges()

  useEffect(() => {
    api<{ username: string }[]>('/audit-log/users').then((u) => setUsers(u.map((x) => x.username)), () => {})
    // Movement entries store only item_id; look names up from the current items.
    api<Item[]>('/items').then((list) => {
      setItemNames(Object.fromEntries(list.map((i) => [i.id, i])))
      setUnitNames(Object.fromEntries(list.flatMap((i) => i.units.map((u) => [u.id, u]))))
    }, () => {})
    api<Department[]>('/departments').then((list) => setDepartmentNames(Object.fromEntries(list.map((d) => [d.id, d]))), () => {})
  }, [refresh])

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
  }, [filters, refresh])

  const page = usePage(entries, filters)
  const cell = 'px-3 py-2'

  return (
    <section>
      <h1 className="mb-3 font-display text-2xl font-bold">Audit Log</h1>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search items', placeholder: 'Name or product code' }}
        fields={[
          {
            key: 'table',
            label: 'Type',
            options: [['items', 'Items'], ['item_units', 'Units and prices'], ['stock_entries', 'Stock in and out'], ['stock_movements', 'Stock movements (before units)'], ['departments', 'Departments'], ['settings', 'Settings'], ['brands', 'Brands'], ['types', 'Types'], ['catalog_categories', 'Catalog categories'], ['catalog_items', 'Catalog items']],
          },
          { key: 'action', label: 'Action', options: [['insert', 'Added'], ['update', 'Edited'], ['delete', 'Deleted'], ['in', 'Stock in'], ['out', 'Released'], ['open', 'Opened'], ['sale', 'Sold'], ['use', 'Used'], ['return', 'Returned'], ['adjust', 'Adjusted'], ['date', 'Expiry set'], ['accept', 'Received into stock'], ['reverse', 'Reversal']] },
          { key: 'user', label: 'User', options: users },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date', 'Time', 'User', 'Action', 'Item', 'Changes'].map((h) => <th key={h} className={`${cell} font-bold`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((e) => {
              const row = e.after ?? e.before
              // Item entries carry the item itself; units and old movements point at it by item_id; stock entries via
              // their lines.
              const item = e.table_name === 'stock_entries' ? e.lines?.[0]?.item
                : e.table_name === 'stock_movements' || e.table_name === 'item_units' ? itemNames[String(row?.item_id)] : row
              const b = badge(e)
              const at = new Date(e.at)
              const text = changes(e, departmentNames, unitNames)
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
