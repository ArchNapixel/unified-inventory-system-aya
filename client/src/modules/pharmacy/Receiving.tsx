import { useEffect, useState, type FormEvent } from 'react'
import { api, hasConsideration, post, settings, type Department, useChanges } from '../../api'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from '../../Filters'
import Modal, { field, numberKeys, primaryButton, rowButton, secondaryButton, Toast } from '../../Modal'
import { qty } from '../../units'
import type { StockRow } from '../school-supplies/SchoolSupplies'

// One unit of one item waiting in Receiving.
type Waiting = {
  unit_id: string
  name: string
  brand: string
  type: string
  code: string | null
  unit: string
  decimals: boolean
  quantity: number
  last_received_at: string | null
}
type Batch = { quantity: string; expires_on: string; lot_no: string; no_expiry: boolean }
const newBatch = (quantity = ''): Batch => ({ quantity, expires_on: '', lot_no: '', no_expiry: false })
const today = () => new Date().toLocaleDateString('en-CA')
const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')

// The stock route merges a brand + type's items into one row; stock is accepted per unit, so it's split back here.
function toWaiting(rows: StockRow[]): Waiting[] {
  return rows.flatMap((r) => r.unit_ids.flatMap((unit_id, i) => {
    const quantity = r.batches.filter((b) => b.unit_id === unit_id).reduce((sum, b) => sum + b.quantity, 0)
    if (quantity <= 0) return []
    return [{
      unit_id, name: r.name, brand: r.item?.brand ?? '', type: r.item?.type ?? r.name,
      code: r.codes.length === r.unit_ids.length ? r.codes[i] : null,
      unit: r.unit.name, decimals: r.unit.decimals, quantity, last_received_at: r.last_received_at,
    }]
  })).sort((a, b) => a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit))
}

// Pharmacy's Receiving: stock released from central, customer returns and count surpluses wait here (held) until
// someone receives them into the shelf in batches, each with its expiry date and lot number. Until then they can't be
// sold, used or opened.
export default function Receiving({ departmentId }: { departmentId: string }) {
  const [rows, setRows] = useState<Waiting[] | null>(null)
  const [lots, setLots] = useState(false)
  const [receiving, setReceiving] = useState<Waiting | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [undoId, setUndoId] = useState<string | null>(null)
  const changes = useChanges()
  useEffect(() => {
    api<StockRow[]>(`/departments/${departmentId}/receiving`).then((r) => setRows(toWaiting(r)), (e) => setError(e.message))
  }, [departmentId, changes])
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setLots(hasConsideration(list.find((d) => d.id === departmentId), 'lots')), () => {})
  }, [departmentId])

  async function undo() {
    const id = undoId!
    setUndoId(null)
    setDone('')
    try {
      await post(`/departments/${departmentId}/undo`, { entry_ids: [id], reason: 'Undone right after recording' })
      setDone('Undone. The stock is back in Receiving.')
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const filter = useFilters({ q: '', brand: '', type: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = rows?.filter((r) =>
    matches(f.q, r.name, r.code)
    && (!f.brand || r.brand === f.brand)
    && (!f.type || r.type === f.type)
    && inDateRange(r.last_received_at ?? '', f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'

  return (
    <>
      <Toast message={done} onClose={() => { setDone(''); setUndoId(null) }} action={undoId ? { label: 'Undo', onClick: () => void undo() } : undefined} />
      <p className="mb-3 text-sm text-slate-600">
        Deliveries from central, customer returns and extra stock found in a count wait here. Receive each one with its
        expiry date{lots ? ' and lot number' : ''} to put it on the shelf: until then it can’t be sold, used or opened.
      </p>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search stock waiting in Receiving', placeholder: 'Name, brand, type or code' }}
        fields={[
          { key: 'brand', label: 'Brand', options: distinct(rows?.map((r) => r.brand) ?? []) },
          { key: 'type', label: 'Type', options: distinct(rows?.map((r) => r.type) ?? []) },
          { from: 'from', to: 'to', label: 'Last delivery' },
        ]}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
            <tr>
              <th className={`${cell} font-semibold`}>Product</th>
              <th className={`${cell} text-right font-semibold`}>Waiting</th>
              <th className={`${cell} font-semibold`}>Last delivery</th>
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((r) => (
              <tr key={r.unit_id} className="border-t border-navy-50">
                <td className={cell}>
                  <div className="font-bold">{r.type}</div>
                  <div className="text-slate-500">{[r.brand, r.code].filter(Boolean).join(' · ')}</div>
                </td>
                <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(r.quantity)}</span> <span className="text-slate-500">{r.unit}</span></td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{r.last_received_at ? day(r.last_received_at) : '—'}</td>
                <td className={`${cell} text-right`}>
                  <button onClick={() => setReceiving(r)} className={`${rowButton} -my-2 text-blue-700`}>Receive</button>
                </td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">{rows?.length ? <NoMatches onClear={clear} /> : 'Nothing is waiting. Stock released from central shows up here first.'}</td></tr>
            )}
            {!rows && !error && <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {rows && <Pager pager={page} total={rows.length} noun={['item', 'items']} />}

      <Modal open={!!receiving} onClose={() => setReceiving(null)} wide title={`Receive ${receiving?.name ?? ''}`} description={receiving ? `${qty(receiving.quantity)} ${receiving.unit} waiting. Split it into batches if the boxes carry different expiry dates.` : ''}>
        {receiving && (
          <ReceiveForm
            departmentId={departmentId} row={receiving} lots={lots} onCancel={() => setReceiving(null)}
            onDone={(message, id) => { setReceiving(null); setError(''); setUndoId(id); setDone(message) }}
          />
        )}
      </Modal>
    </>
  )
}

// One line per batch: quantity, expiry date (or "Doesn't expire") and lot. Starts with one batch holding everything.
function ReceiveForm({ departmentId, row, lots, onDone, onCancel }: {
  departmentId: string
  row: Waiting
  lots: boolean
  onDone: (message: string, id: string) => void
  onCancel: () => void
}) {
  const [batches, setBatches] = useState<Batch[]>([newBatch(String(row.quantity))])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const total = batches.reduce((sum, b) => sum + (Number(b.quantity) || 0), 0)
  const left = row.quantity - total
  const set = (i: number, change: Partial<Batch>) => setBatches((all) => all.map((b, j) => (j === i ? { ...b, ...change } : b)))

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { id } = await post<{ id: string }>(`/departments/${departmentId}/receive`, {
        unit_id: row.unit_id,
        batches: batches.map((b) => ({ quantity: Number(b.quantity), expires_on: b.no_expiry ? null : b.expires_on, lot_no: b.lot_no, no_expiry: b.no_expiry })),
      })
      onDone(`Received ${qty(total)} ${row.unit} of ${row.name} into stock${left > 0 ? `; ${qty(left)} still waiting` : ''}.`, id)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const step = row.decimals ? 'any' : 1
  return (
    <form onSubmit={save}>
      <div className="mb-3 space-y-3">
        {batches.map((b, i) => (
          <fieldset key={i} className="rounded-md border border-navy-100 p-3">
            <legend className="px-1 text-sm font-semibold">Batch {(i + 1).toLocaleString('en-US')}</legend>
            <div className={`grid gap-3 ${lots ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
              <label className="block text-sm font-semibold">
                {row.unit}
                <input type="number" required min={row.decimals ? 0.001 : 1} max={row.quantity} step={step} onKeyDown={numberKeys} inputMode={row.decimals ? 'decimal' : 'numeric'} value={b.quantity} onChange={(e) => set(i, { quantity: e.target.value })} autoFocus={i === batches.length - 1} className={field} />
              </label>
              <label className="block text-sm font-semibold">
                Expiry date
                <input type="date" required={!b.no_expiry} disabled={b.no_expiry} value={b.no_expiry ? '' : b.expires_on} onChange={(e) => set(i, { expires_on: e.target.value })} className={`${field} disabled:bg-slate-100`} />
              </label>
              {lots && (
                <label className="block text-sm font-semibold">
                  Lot number <span className="font-normal text-slate-500">(optional)</span>
                  <input maxLength={settings.max_code_length} value={b.lot_no} onChange={(e) => set(i, { lot_no: e.target.value })} className={`${field} uppercase`} />
                </label>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={b.no_expiry} onChange={(e) => set(i, { no_expiry: e.target.checked })} className="size-4 accent-blue-700" />
                Doesn’t expire
              </label>
              {!b.no_expiry && b.expires_on && b.expires_on < today() && <span role="alert" className="font-semibold text-red-700">This date has passed: the stock is already expired.</span>}
              {batches.length > 1 && <button type="button" onClick={() => setBatches((all) => all.filter((_, j) => j !== i))} className="ml-auto font-semibold text-red-700 hover:underline">Remove batch</button>}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <button type="button" onClick={() => setBatches((all) => [...all, newBatch(left > 0 ? String(left) : '')])} className="font-semibold text-blue-700 hover:underline">+ Add another batch</button>
        <span className={left < 0 ? 'font-semibold text-red-700' : 'text-slate-600'}>
          {qty(total)} of {qty(row.quantity)} {row.unit}
          {left > 0 && ` · ${qty(left)} will keep waiting`}
          {left < 0 && ` · ${qty(-left)} more than is waiting`}
        </span>
      </div>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy || left < 0 || total <= 0} className={primaryButton}>{busy ? 'Saving…' : `Receive ${qty(total)} ${row.unit}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
