import { useEffect, useState, type FormEvent } from 'react'
import { api, post, productKey, requestSummary, settings, type StockRequest, useChanges } from '../../api'
import { FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from '../../Filters'
import Modal, { field, numberKeys, primaryButton, rowButton, secondaryButton } from '../../Modal'
import { qty, restockQty } from '../../units'
import { levelOf, type Product, statusOf } from './SchoolSupplies'
import { unitTag } from './sellList'

const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold whitespace-nowrap'
const statusTag: Record<StockRequest['status'], [string, string]> = {
  open: ['Sent', `${pill} border-blue-700 bg-blue-50 text-blue-800`],
  seen: ['Seen', `${pill} border-green-700 bg-green-50 text-green-800`],
  done: ['Released', `${pill} border-green-700 bg-green-50 text-green-800`], // from before requests became notifications
  declined: ['Declined', `${pill} border-red-700 bg-red-50 text-red-700`], // likewise
  cancelled: ['Cancelled', `${pill} border-slate-400 bg-slate-50 text-slate-600`],
}

// The department's requests to central: what it asked for and whether the owner has seen it (a request is a notification
// on the Master Dashboard, not an order). New request opens the form; `asking` lets the Stock tab's Request stock open it too.
export default function Requests({ departmentId, products, asking, setAsking, onDone }: {
  departmentId: string
  products: Product[] | null // the department's stock, as the Stock tab groups it
  asking: boolean
  setAsking: (open: boolean) => void
  onDone: (message: string) => void
}) {
  const [requests, setRequests] = useState<StockRequest[] | null>(null)
  const [error, setError] = useState('')
  const changes = useChanges()
  useEffect(() => {
    api<StockRequest[]>(`/departments/${departmentId}/requests`).then(setRequests, (e) => setError(e.message))
  }, [departmentId, changes])

  const filter = useFilters({ q: '', status: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = requests?.filter((r) =>
    matches(f.q, r.note, ...r.lines.flatMap((l) => [l.brand, l.type, l.unit]))
    && (!f.status || r.status === f.status)
    && inDateRange(r.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'

  async function cancel(r: StockRequest) {
    try {
      await post(`/departments/${departmentId}/requests/${r.id}/cancel`, {})
      onDone('Cancelled the request.')
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search requests', placeholder: 'Product or note' }}
        fields={[
          { key: 'status', label: 'Status', options: Object.entries(statusTag).map(([k, [label]]): [string, string] => [k, label]) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
        extra={<button onClick={() => setAsking(true)} className={`${primaryButton} shrink-0 px-4 py-2`}>New request</button>}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
            <tr>
              {['Date', 'Products', 'Status', 'By'].map((h) => <th key={h} className={`${cell} font-semibold`}>{h}</th>)}
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((r) => {
              const [label, style] = statusTag[r.status]
              return (
                <tr key={r.id} className="border-t border-navy-50 align-top">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{new Date(r.created_at).toLocaleDateString('en-CA')}</td>
                  <td className={cell}>
                    {requestSummary(r)}
                    {r.note && <span className="block text-slate-500">“{r.note}”</span>}
                  </td>
                  <td className={cell}>
                    <span className={style}>{label}</span>
                    {r.status === 'declined' && r.closed_note && <span className="mt-1 block text-slate-600">{r.closed_note}</span>}
                  </td>
                  <td className={cell}>{r.requested_by?.username ?? '—'}</td>
                  <td className={`${cell} text-right`}>
                    {r.status === 'open' && <button onClick={() => void cancel(r)} className={`${rowButton} -my-2 text-red-700`}>Cancel</button>}
                  </td>
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">{requests?.length ? <NoMatches onClear={clear} /> : 'No requests yet. Choose New request to ask central for stock.'}</td></tr>
            )}
            {!requests && !error && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {requests && <Pager pager={page} total={requests.length} noun={['request', 'requests']} />}

      <Modal open={asking} onClose={() => setAsking(false)} wide title="Request stock" description="Tick what you need from central and how many. Low products are ticked already.">
        {products && <RequestForm departmentId={departmentId} products={products} onDone={onDone} onCancel={() => setAsking(false)} />}
      </Modal>
    </>
  )
}

// What can be asked for: each product here in each of its units. Low products start ticked in their largest unit,
// with enough to get back above their reorder level.
function RequestForm({ departmentId, products, onDone, onCancel }: { departmentId: string; products: Product[]; onDone: (message: string) => void; onCancel: () => void }) {
  const choices = products.flatMap((p) => p.rows.map((row) => ({ key: productKey(p.brand, p.type, row.unit.name), product: p, row })))
  const byKey = new Map(choices.map((c) => [c.key, c]))
  const [picked, setPicked] = useState<Record<string, string>>(() => Object.fromEntries(products
    .filter((p) => statusOf(p) === 'low')
    .map((p) => [productKey(p.brand, p.type, p.rows[0].unit.name), String(restockQty(p.rows[0].quantity, levelOf(p), Infinity) ?? 1)])))
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const filter = useFilters({ q: '', stock: '' })
  const f = filter.filters
  const shown = choices.filter((c) => matches(f.q, c.product.name, c.product.brand, c.product.type, c.row.unit.name) && (!f.stock || statusOf(c.product) === f.stock))

  const problem = (key: string) => {
    const typed = picked[key]
    if (typed === undefined || typed.trim() === '') return null
    const n = Number(typed)
    const { unit } = byKey.get(key)!.row
    if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
    if (!unit.decimals && n !== Math.trunc(n)) return `${unit.name} can’t be split. Enter a whole number.`
    if (n > settings.max_quantity) return `Up to ${qty(settings.max_quantity)} at a time (Settings).`
    return null
  }
  const keys = Object.keys(picked).filter((k) => byKey.has(k))
  const ready = keys.length > 0 && keys.every((k) => picked[k].trim() !== '' && !problem(k))

  async function send(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post(`/departments/${departmentId}/requests`, {
        note,
        lines: keys.map((k) => {
          const { product, row } = byKey.get(k)!
          return { brand: product.brand, type: product.type, unit: row.unit.name, quantity: Number(picked[k]) }
        }),
      })
      onDone(`Sent a request for ${keys.length.toLocaleString('en-US')} product${keys.length === 1 ? '' : 's'} to central.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const toggle = (key: string, on: boolean) => setPicked((x) => {
    const { [key]: _, ...rest } = x // eslint-disable-line @typescript-eslint/no-unused-vars
    return on ? { ...x, [key]: '1' } : rest
  })

  return (
    <form onSubmit={send}>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search products', placeholder: 'Name, brand, type or unit' }}
        fields={[{ key: 'stock', label: 'Stock', options: [['low', 'Low'], ['ok', 'Available']] }]}
      />
      <ul className="max-h-[calc(100vh-26rem)] min-h-40 overflow-y-auto rounded-lg border border-navy-900 bg-white text-sm">
        {shown.map(({ key, product, row }) => {
          const on = picked[key] !== undefined
          const bad = on && problem(key)
          return (
            <li key={key} className="flex flex-wrap items-center gap-3 border-t border-navy-100 px-3 py-2 first:border-t-0">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input type="checkbox" checked={on} onChange={(e) => toggle(key, e.target.checked)} className="size-4 accent-blue-700" />
                <span className="min-w-0">
                  <span className="font-bold">{product.name}</span>
                  <span className={unitTag}>{row.unit.name}</span>
                  {statusOf(product) === 'low' && <span className="ml-2 text-xs font-bold text-amber-800">Low</span>}
                </span>
              </label>
              <span className="text-slate-500 tabular-nums">{qty(row.quantity)} here</span>
              {on && (
                <label className="flex items-center gap-2">
                  <span className="sr-only">How many {row.unit.name} of {product.name}</span>
                  <input
                    type="number" value={picked[key]} onChange={(e) => setPicked((x) => ({ ...x, [key]: e.target.value }))} placeholder="Qty"
                    min={row.unit.decimals ? 0.001 : 1} max={settings.max_quantity} step={row.unit.decimals ? 'any' : 1} onKeyDown={numberKeys}
                    inputMode={row.unit.decimals ? 'decimal' : 'numeric'} aria-invalid={!!bad}
                    className="w-20 rounded-sm border border-slate-400 px-2 py-1 text-right tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                  />
                </label>
              )}
              {bad && <span role="alert" className="basis-full text-xs text-red-600">{bad}</span>}
            </li>
          )
        })}
        {!shown.length && <li className="px-4 py-6 text-center text-slate-500">{choices.length ? 'No products match these filters.' : 'Nothing in stock here yet. Say what you need in the note.'}</li>}
      </ul>
      <label className="mt-4 mb-4 block text-sm font-semibold">
        Note <span className="font-normal text-slate-500">(optional; also for anything not listed, such as products you’ve run out of)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={settings.max_note_length} className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !ready} className={primaryButton}>{busy ? 'Sending…' : `Send request (${keys.length.toLocaleString('en-US')})`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
