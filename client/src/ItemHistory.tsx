import { useEffect, useState } from 'react'
import { api, type Item, type Movement } from './api'
import { FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { Toast } from './Modal'
import { canReverse, describe, MovementNote, ReverseButton, ReverseDialog, signed } from './Reversal'
import { Stock } from './ItemTable'
import { adjust, qty } from './units'

type Props = { item: Item | null; isAdmin: boolean; onClose: () => void; onChanged: () => void }

// Every delivery, release and reversal for one item, with the balance after each. Admins can reverse entries here.
export default function ItemHistory({ item, isAdmin, onClose, onChanged }: Props) {
  return (
    <Modal
      open={!!item}
      onClose={onClose}
      wide
      title={`History: ${item?.name ?? ''}`}
      description="Every delivery, release and reversal for this item, newest first, with the central stock of that unit left after each."
    >
      {item && <History item={item} isAdmin={isAdmin} onChanged={onChanged} />}
    </Modal>
  )
}

// What each movement was, e.g. "Release · Bookstore" or "Reversal of delivery".
function what(m: Movement) {
  if (m.reverses) return m.direction === 'in' ? `Reversal of release${m.department ? ` · ${m.department.name}` : ''}` : 'Reversal of delivery'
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

function History({ item, isAdmin, onChanged }: { item: Item; isAdmin: boolean; onChanged: () => void }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [current, setCurrent] = useState(item)
  const [reversing, setReversing] = useState<Movement | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const filter = useFilters({ q: '', from: '', to: '' })
  const { filters: f, clear } = filter

  const load = () => api<Movement[]>(`/items/${item.id}/movements`).then(setMovements, (e) => setError(e.message))
  useEffect(() => { load() }, [item.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function onReversed(original: Movement, reversal: Movement) {
    setReversing(null)
    setCurrent((i) => adjust(i, reversal.unit_id, signed(reversal)))
    setDone(`Reversed the ${describe(original)}.`)
    await load()
    onChanged()
  }

  const rows = movements && withStockAfter(movements, current)
  const shown = rows?.filter(({ m }) => matches(f.q, what(m), m.note, m.reversal?.note, m.recorded_by?.username) && inDateRange(m.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 7 : 6

  return (
    <>
      <p className="-mt-3 mb-4 text-sm">Now <Stock item={current} /> in stock at the central inventory.</p>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this item’s history', placeholder: 'Supplier, department, note or user' }}
        fields={[{ from: 'from', to: 'to', label: 'Date' }]}
      />
      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'What', 'Qty', 'Stock after', 'Note', 'By'].map((h) => (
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
                  <td className={`${cell} whitespace-nowrap`}>{what(m)}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <span className={`font-bold tabular-nums ${isIn ? 'text-green-700' : 'text-red-700'}`}>
                      <span className="sr-only">{isIn ? 'Stock in' : 'Stock out'} </span>{isIn ? '+' : '−'}{qty(m.quantity)}
                    </span> <span className="text-slate-500">{m.unit?.name}</span>
                  </td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(after)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                  <td className={`${cell} max-w-64 text-slate-600`}><MovementNote m={m} /></td>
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
    </>
  )
}
