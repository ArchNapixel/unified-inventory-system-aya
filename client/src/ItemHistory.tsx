import { useEffect, useState, type FormEvent } from 'react'
import { api, post, settings, type Item, type Movement, useChanges } from './api'
import { FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, ReversalTag, ReverseButton, ReverseDialog, signed } from './Reversal'
import { Stock } from './ItemTable'
import { adjust, ordered, qty } from './units'

type Props = { item: Item | null; isAdmin: boolean; onClose: () => void }

// Every delivery, release and reversal for one item, with the balance after each. Admins can reverse entries here.
export default function ItemHistory({ item, isAdmin, onClose }: Props) {
  return (
    <Modal
      open={!!item}
      onClose={onClose}
      wide
      title={`History: ${item?.name ?? ''}`}
      description="Every delivery, release, count adjustment and reversal for this item, newest first, with the central stock of that unit left after each."
    >
      {item && <History item={item} isAdmin={isAdmin} />}
    </Modal>
  )
}

// What each movement was, e.g. "Release · Bookstore" or "Reversal of delivery". `all` finds what a reversal undid.
function what(m: Movement, all: Movement[]) {
  if (m.kind === 'adjust') return `Count adjustment${m.note ? ` · ${m.note}` : ''}`
  if (m.reverses) {
    if (all.find((x) => x.id === m.reverses)?.kind === 'adjust') return 'Reversal of count adjustment'
    return m.direction === 'in' ? `Reversal of release${m.department ? ` · ${m.department.name}` : ''}` : 'Reversal of delivery'
  }
  return m.direction === 'in' ? `Delivery${m.supplier ? ` · ${m.supplier}` : ''}` : `Release · ${m.department?.name ?? '—'}`
}

// Central stock of the movement's unit left after each movement (newest first), worked back from today's stock
// so the newest row always matches it.
function withStockAfter(movements: Movement[], item: Item) {
  const left = new Map(item.units.map((u) => [u.id, u.stock]))
  return movements.map((m) => {
    const after = left.get(m.unit_id) ?? 0
    left.set(m.unit_id, after - signed(m))
    return { m, after }
  })
}

function History({ item, isAdmin }: { item: Item; isAdmin: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [current, setCurrent] = useState(item)
  const [reversing, setReversing] = useState<Movement | null>(null)
  const [adjusting, setAdjusting] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const filter = useFilters({ q: '', from: '', to: '' })
  const { filters: f, clear } = filter

  const load = () => api<Movement[]>(`/items/${item.id}/movements`).then(setMovements, (e) => setError(e.message))
  const changes = useChanges()
  useEffect(() => { load() }, [item.id, changes]) // eslint-disable-line react-hooks/exhaustive-deps

  async function onReversed(original: Movement, reversal: Movement) {
    setReversing(null)
    setCurrent((i) => adjust(i, reversal.unit_id, signed(reversal)))
    setDone(`Reversed the ${describe(original)}.`)
  }

  function onAdjusted(m: Movement) {
    setAdjusting(false)
    setCurrent((i) => adjust(i, m.unit_id, signed(m)))
    setDone(`Adjusted ${current.name}: ${m.direction === 'in' ? '+' : '−'}${qty(m.quantity)} ${m.unit?.name ?? ''}.`)
  }

  const rows = movements && withStockAfter(movements, current)
  const shown = rows?.filter(({ m }) => matches(f.q, what(m, movements!), m.recorded_by?.username) && inDateRange(m.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 6 : 5

  return (
    <>
      <div className="-mt-3 mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">Now <Stock item={current} /> in stock at the central inventory.</p>
        {isAdmin && <button onClick={() => setAdjusting(true)} className={secondaryButton}>Adjust count</button>}
      </div>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this item’s history', placeholder: 'Supplier, department or user' }}
        fields={[{ from: 'from', to: 'to', label: 'Date' }]}
      />
      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'What', 'Qty', 'Stock after', 'By'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty' || h === 'Stock after' ? 'text-right' : ''}`}>{h}</th>
              ))}
              {isAdmin && <th className={cell}><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map(({ m, after }) => {
              const at = new Date(m.created_at)
              const isIn = m.direction === 'in'
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={`${cell} whitespace-nowrap`}>{what(m, movements!)}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <span className={`font-bold tabular-nums ${isIn ? 'text-green-700' : 'text-red-700'}`}>
                      <span className="sr-only">{isIn ? 'Stock in' : 'Stock out'} </span>{isIn ? '+' : '−'}{qty(m.quantity)}
                    </span> <span className="text-slate-500">{m.unit?.name}</span><ReversalTag m={m} />
                  </td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(after)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  {isAdmin && <td className={`${cell} text-right`}>{canReverse(m) && <ReverseButton onClick={() => setReversing(m)} />}</td>}
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : 'No stock has moved for this item yet.'}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['entry', 'entries']} />}

      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
      <Modal open={adjusting} onClose={() => setAdjusting(false)} title="Adjust count" description="Enter what you counted. The difference from the stock on record is saved with your reason, and can be reversed.">
        {adjusting && <AdjustForm item={current} onClose={() => setAdjusting(false)} onAdjusted={onAdjusted} />}
      </Modal>
    </>
  )
}

// Admin-only physical count for one unit: the count found and why it differs.
function AdjustForm({ item, onClose, onAdjusted }: { item: Item; onClose: () => void; onAdjusted: (m: Movement) => void }) {
  const units = ordered(item.units)
  const [unitId, setUnitId] = useState(units[0]?.id ?? '')
  const unit = units.find((u) => u.id === unitId)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = Object.fromEntries(new FormData(e.currentTarget))
    try {
      onAdjusted(await post<Movement>(`/items/${item.id}/adjust`, { ...form, unit_id: unitId }))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <label className="mb-4 block text-sm font-semibold">
        Unit counted
        <select value={unitId} onChange={(e) => setUnitId(e.target.value)} className={field}>
          {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </label>
      <p className="mb-4 text-sm">On record: <span className="font-bold tabular-nums">{qty(unit?.stock ?? 0)}</span> {unit?.name}</p>
      <label className="mb-4 block text-sm font-semibold">
        Count found
        <input name="counted" type="number" required min={0} step={unit?.decimals ? 'any' : 1} inputMode="decimal" autoFocus className={field} />
      </label>
      <label className="mb-6 block text-sm font-semibold">
        Reason
        <textarea name="reason" required maxLength={settings.max_note_length} rows={2} placeholder="e.g. 3 boxes found damaged" className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save adjustment'}</button>
        <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
