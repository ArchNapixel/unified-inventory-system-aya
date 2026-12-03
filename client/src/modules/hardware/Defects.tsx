import { useEffect, useState, type FormEvent } from 'react'
import { api, money, post, settings, useChanges } from '../../api'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from '../../Filters'
import { field, numberKeys, primaryButton, rowButton, secondaryButton } from '../../Modal'
import SerialPicker, { type SerialRow } from '../../SerialPicker'
import { qty } from '../../units'
import { type PageContext, type Product, useUnitChoice } from '../school-supplies/SchoolSupplies'
import { lotsOf, noLot } from './hwSell'

// Hardware's Defects (HARDWAREMODULEROADMAP.md, Phase 2): stock taken off the shelf (Mark defective) or brought back
// defective by a customer waits here until it's written off, sent back to the supplier, or repaired (back on the shelf).

type Status = 'waiting' | 'written_off' | 'supplier' | 'repaired'
type Defect = {
  id: string; source: 'stock' | 'return'; reason: string; status: Status; closed_note: string | null; closed_at: string | null; created_at: string
  recorded_by: { username: string } | null; closed_by_user: { username: string } | null
  name: string; code: string | null; unit: string; quantity: number; value: number; lots: string[]; serials: string[]
}

const statusLabel: Record<Status, string> = { waiting: 'Waiting', written_off: 'Written off', supplier: 'Back to supplier', repaired: 'Repaired' }
const statusStyle: Record<Status, string> = {
  waiting: 'border-amber-700 bg-amber-50 text-amber-800', written_off: 'border-slate-500 bg-slate-50 text-slate-700',
  supplier: 'border-blue-700 bg-blue-50 text-blue-800', repaired: 'border-green-700 bg-green-50 text-green-800',
}
const sourceLabel = { stock: 'Shelf', return: 'Customer return' }
// How a waiting defect can end: its button and the message after.
const endings: [Exclude<Status, 'waiting'>, string, string][] = [
  ['written_off', 'Write off', 'Wrote off'], ['supplier', 'Back to supplier', 'Sent back to the supplier'], ['repaired', 'Repaired', 'Repaired: back on the shelf'],
]
const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold whitespace-nowrap'
const when = (iso: string) => `${new Date(iso).toLocaleDateString('en-CA')} ${new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
const amount = (d: Defect) => (d.serials.length ? `${d.serials.length.toLocaleString('en-US')} ${d.unit}` : `${qty(d.quantity)} ${d.unit}`)

export function DefectsTab({ departmentId, ctx }: { departmentId: string; ctx: PageContext }) {
  const [defects, setDefects] = useState<Defect[] | null>(null)
  const [busy, setBusy] = useState('') // the defect whose button was just tapped
  const [error, setError] = useState('')
  const refresh = useChanges()
  useEffect(() => {
    api<Defect[]>(`/departments/${departmentId}/hw/defects`).then(setDefects, (e) => setError(e.message))
  }, [departmentId, refresh])
  // Opens on what still needs deciding; the Status chip clears it.
  const filter = useFilters({ q: '', status: 'waiting', source: '', reason: '', by: '', from: '', to: '' })
  const f = filter.filters
  const all = defects ?? []
  const shown = defects?.filter((d) =>
    matches(f.q, d.name, d.code, d.reason, ...d.lots, ...d.serials)
    && (!f.status || d.status === f.status) && (!f.source || d.source === f.source) && (!f.reason || d.reason === f.reason)
    && (!f.by || d.recorded_by?.username === f.by) && inDateRange(d.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const base = `/departments/${departmentId}/hw/defects`

  // One tap: close it (or reopen it); the message's Undo does the opposite.
  async function act(d: Defect, to: Status | 'reopen') {
    setBusy(d.id)
    setError('')
    try {
      const what = `${amount(d)} of ${d.name}`
      if (to === 'reopen') {
        await post(`${base}/${d.id}/reopen`, {})
        const was = d.status
        ctx.onDone(`Reopened ${what}: waiting in Defects again${was === 'repaired' ? ', off the shelf' : ''}.`, () => post(`${base}/${d.id}/close`, { status: was }))
      } else {
        await post(`${base}/${d.id}/close`, { status: to })
        ctx.onDone(`${endings.find((x) => x[0] === to)![2]}: ${what}.`, () => post(`${base}/${d.id}/reopen`, {}))
      }
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy('')
  }

  const cell = 'px-3 py-2'
  return (<>
    {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
    <FilterBar
      filter={filter}
      search={{ key: 'q', label: 'Search defects', placeholder: 'Product, code, serial number, lot or reason' }}
      fields={[
        { key: 'status', label: 'Status', options: Object.entries(statusLabel) },
        { key: 'source', label: 'From', options: Object.entries(sourceLabel) },
        { key: 'reason', label: 'Reason', options: distinct(all.map((d) => d.reason)) },
        { key: 'by', label: 'Recorded by', options: distinct(all.map((d) => d.recorded_by?.username)) },
        { from: 'from', to: 'to', label: 'Date' },
      ]}
    />
    <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
          <tr>
            {['Date & time', 'Product', 'Qty', 'From', 'Reason', 'By', 'Status'].map((h) => <th key={h} className={`${cell} font-semibold ${h === 'Qty' ? 'text-right' : ''}`}>{h}</th>)}
            <th className={cell}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {page.rows?.map((d) => (
            <tr key={d.id} className="border-t border-navy-100 align-top">
              <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{when(d.created_at)}</td>
              <td className={cell}>
                <span className="font-bold">{d.name}</span>
                {d.code && <span className="block font-mono text-xs text-slate-500">{d.code}</span>}
                {d.lots.length > 0 && <span className="block text-xs text-slate-500">Lot {d.lots.join(', ')}</span>}
                {d.serials.length > 0 && <span className="block font-mono text-xs text-slate-500">{d.serials.join(', ')}</span>}
              </td>
              <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>
                <span className="font-bold">{amount(d)}</span>
                {d.value > 0 && <span className="block text-xs text-slate-500">{money(d.value)}</span>}
              </td>
              <td className={`${cell} whitespace-nowrap`}>{sourceLabel[d.source]}</td>
              <td className={cell}>{d.reason}</td>
              <td className={cell}>{d.recorded_by?.username ?? '—'}</td>
              <td className={cell}>
                <span className={`${pill} ${statusStyle[d.status]}`}>{statusLabel[d.status]}</span>
                {d.closed_at && <span className="mt-1 block text-xs whitespace-nowrap text-slate-500">{when(d.closed_at)}{d.closed_by_user ? ` · ${d.closed_by_user.username}` : ''}</span>}
                {d.closed_note && <span className="block text-xs text-slate-500">{d.closed_note}</span>}
              </td>
              <td className={`${cell} text-right whitespace-nowrap`}>
                <div className="-my-1 flex justify-end gap-1">
                  {d.status === 'waiting'
                    ? endings.map(([to, label]) => (
                        <button key={to} disabled={!!busy} onClick={() => act(d, to)} className={`${rowButton} py-1 disabled:opacity-60 ${to === 'written_off' ? 'text-red-700' : 'text-blue-700'}`}>{label}</button>
                      ))
                    : <button disabled={!!busy} onClick={() => act(d, 'reopen')} title={d.status === 'repaired' ? 'Back to waiting: the repaired stock leaves the shelf again' : 'Back to waiting'} className={`${rowButton} py-1 text-blue-700 disabled:opacity-60`}>Reopen</button>}
                </div>
              </td>
            </tr>
          ))}
          {defects && !shown?.length && (
            <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">
              {all.length
                ? (f.status === 'waiting' && Object.values(f).filter(Boolean).length === 1 ? 'Nothing is waiting in Defects.' : <NoMatches onClear={filter.clear} />)
                : 'Nothing in Defects yet. Use Mark defective in a stock row’s ⋮ menu, or tick Defective on a return in Sell.'}
            </td></tr>
          )}
          {!defects && !error && <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
        </tbody>
      </table>
    </div>
    <Pager pager={page} total={all.length} noun={['defect', 'defects']} />
    {all.length === settings.history_limit && <p className="text-sm text-slate-500">The latest {settings.history_limit.toLocaleString('en-US')} are shown.</p>}
  </>)
}

// Stock row ⋮ → Mark defective: serial numbers for a serial item, else a quantity (and which lot, when there's more than
// one here). The reason comes from Settings' list. The message's Undo puts it back on the shelf.
export function MarkDefective({ departmentId, departmentName, product, reasons, onDone, onCancel }: {
  departmentId: string; departmentName: string; product: Product; reasons: string[]
  onDone: PageContext['onDone']; onCancel: () => void
}) {
  const serial = product.rows.some((r) => r.has_serials)
  const { row, picker } = useUnitChoice(product.rows)
  const lots = lotsOf(row.batches)
  const asksLot = !serial && lots.length > 1
  const [chosenLot, setLot] = useState('')
  const lot = lots.some((l) => (l.lot ?? noLot) === chosenLot) ? chosenLot : '' // a lot of another unit doesn't carry over
  const [quantity, setQuantity] = useState('1')
  const [reason, setReason] = useState(reasons.length === 1 ? reasons[0] : '')
  const [available, setAvailable] = useState<SerialRow[] | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!serial) return
    const mine = new Set(product.rows.flatMap((r) => r.unit_ids))
    api<SerialRow[]>(`/departments/${departmentId}/serials`).then((all) => setAvailable(all.filter((s) => mine.has(s.unit_id))), (e) => setError(e.message))
  }, [serial, departmentId, product])
  const reach = asksLot && lot ? lots.find((l) => (l.lot ?? noLot) === lot)?.quantity ?? 0 : row.quantity
  const n = serial ? picked.length : Number(quantity) || 0
  const unitName = serial ? product.rows[0].unit.name : row.unit.name

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { id } = await post<{ id: string }>(`/departments/${departmentId}/hw/defects`, serial
        ? { serial_ids: picked, reason }
        : { unit_ids: row.unit_ids, quantity, reason, ...(asksLot && (lot === noLot ? { no_lot: true } : { lot })) })
      onDone(`Marked ${qty(n)} ${unitName} of ${product.name} defective at ${departmentName}: it waits in Defects.`, [id])
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      {serial ? (
        <div className="mb-4">
          <p className="mb-2 text-sm font-semibold">Which are defective?</p>
          {available ? <SerialPicker available={available} selected={picked} onChange={setPicked} /> : <p className="text-sm text-slate-500">Loading serial numbers…</p>}
        </div>
      ) : (<>
        {picker}
        {asksLot && (
          <label className="mb-4 block text-sm font-semibold">
            Lot
            <select required value={lot} onChange={(e) => setLot(e.target.value)} className={field}>
              <option value="">Choose…</option>
              {lots.map((l) => <option key={l.lot ?? noLot} value={l.lot ?? noLot}>{l.lot ? `Lot ${l.lot}` : 'No lot'} · {qty(l.quantity)} here</option>)}
            </select>
          </label>
        )}
        <label className="mb-4 block text-sm font-semibold">
          {row.unit.name} defective
          <input type="number" required min={row.unit.decimals ? 0.001 : 1} max={Math.min(reach, settings.max_quantity)} onKeyDown={numberKeys} step={row.unit.decimals ? 'any' : 1} inputMode={row.unit.decimals ? 'decimal' : 'numeric'} value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus className={field} />
        </label>
      </>)}
      <label className="mb-5 block text-sm font-semibold">
        Reason
        {reasons.length
          ? <select required value={reason} onChange={(e) => setReason(e.target.value)} className={field}>
              <option value="">Choose…</option>
              {reasons.map((r) => <option key={r}>{r}</option>)}
            </select>
          : <input required value={reason} maxLength={settings.max_note_length} onChange={(e) => setReason(e.target.value)} className={field} />}
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy || n <= 0} className={primaryButton}>{busy ? 'Saving…' : `Mark ${qty(n)} ${unitName} defective`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
