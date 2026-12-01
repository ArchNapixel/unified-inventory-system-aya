import { useEffect, useState } from 'react'
import { api, type Item } from './api'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import ItemHistory from './ItemHistory'
import { Stock } from './ItemTable'
import { inStock } from './units'

// Every item, found by product code; clicking a row opens its central history (deliveries, releases, reversals).
export default function ItemRecord({ isAdmin }: { isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState('')
  const [historyOf, setHistoryOf] = useState<Item | null>(null)
  const filter = useFilters({ q: '', stock: '', brand: '', type: '', from: '', to: '' })
  const { filters: f, clear } = filter

  // Reloaded after a reversal in the History popup, so the Stock column stays current.
  const load = () => api<Item[]>('/items').then(setItems, (e) => setError(e.message))
  useEffect(() => { load() }, [])

  const shown = items?.filter((i) =>
    matches(f.q, i.product_code)
    && (!f.stock || (f.stock === 'in') === inStock(i))
    && (!f.brand || i.brand === f.brand)
    && (!f.type || i.type === f.type)
    && inDateRange(i.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = 6

  return (
    <section>
      <h1 className="mb-3 font-display text-2xl font-bold">Item Record</h1>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search by product code', placeholder: 'Type a product code' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['in', 'In stock'], ['out', 'Out of stock']] },
          { key: 'brand', label: 'Brand', options: distinct(items?.map((i) => i.brand) ?? []) },
          { key: 'type', label: 'Type', options: distinct(items?.map((i) => i.type) ?? []) },
          { from: 'from', to: 'to', label: 'Added' },
        ]}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Product code', 'Name', 'Brand', 'Type', 'Stock at central', 'Date added'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Stock at central' ? 'text-right' : ''}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((i) => (
              // The whole row opens the history; the code cell's button is the keyboard way in (Enter bubbles up as a click).
              <tr key={i.id} onClick={() => setHistoryOf(i)} className="cursor-pointer border-t border-navy-100 even:bg-navy-50/60 hover:bg-blue-50">
                <td className={cell}>
                  <button aria-label={`History of ${i.name}`} className="rounded-sm font-mono text-[13px] font-semibold text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
                    {i.product_code ?? '—'}
                  </button>
                </td>
                <td className={`${cell} font-bold`}>{i.name}</td>
                <td className={cell}>{i.brand ?? '—'}</td>
                <td className={cell}>{i.type ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}><Stock item={i} /></td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{new Date(i.created_at).toLocaleDateString('en-CA')}</td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{items?.length ? <NoMatches onClear={clear} /> : 'No items yet. Items added on Supply In show up here.'}</td></tr>
            )}
            {!items && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {items && <Pager pager={page} total={items.length} noun={['item', 'items']} />}

      <ItemHistory item={historyOf} isAdmin={isAdmin} onClose={() => setHistoryOf(null)} onChanged={load} />
    </section>
  )
}
