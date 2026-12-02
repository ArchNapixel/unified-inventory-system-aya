import { useEffect, useState, type KeyboardEvent } from 'react'
import { money, post, savedSession, settings } from '../../api'
import { distinct, FilterBar, matches, useFilters } from '../../Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton } from '../../Modal'
import { qty } from '../../units'
import type { StockRow } from './SchoolSupplies'
import { addOne, inReach, type Kind, lineProblem, listTotal, type SellLine, type SellRow } from './sellList'

type Draft = { kind: Kind; note: string; lines: SellLine[] }
const empty: Draft = { kind: 'sale', note: '', lines: [] }

// The unit as a tag beside the product's name, so box and pcs can't be mixed up.
const unitTag = 'ml-2 inline-block rounded-sm border border-navy-900 bg-navy-50 px-2 py-0.5 align-middle text-xs font-bold text-navy-900'

const today = () => new Date().toLocaleDateString('en-CA')
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('en-CA')
const modes: [Kind, string, string][] = [
  ['sale', 'Sell', 'Sold'],
  ['use', 'Use', 'Used'],
  ['return', 'Return', 'Returned'],
]

// Selling many products at once. Counter sales: one customer is one list, recorded and cleared. End of day: keep
// adding to the list all day and record it at closing (dated back up to Settings' days, for a tally typed in the next
// morning). Use is for supplies the business uses up itself; Return takes back what a customer brings back, refunded at
// today's price. The list is kept in this browser per user and department, so a reload or closed tab doesn't lose it.
// The list shows each product with its unit as a tag (codes still work in search). Recording saves at once (one entry per line, all together or none, at the prices that apply then: the server takes
// them, never this page), and the message offers Undo. Pieces can be sold while they're still in unopened boxes: the
// boxes are opened as needed. Serial items aren't listed: this module doesn't track serial numbers.
export default function Sell({ departmentId, departmentName, stock, onDone }: {
  departmentId: string
  departmentName: string
  stock: StockRow[] | null // every row, including pieces with none loose yet (see the stock route)
  onDone: (message: string, undo?: string[]) => void
}) {
  const draftKey = `sell-list:${savedSession()?.username ?? ''}:${departmentId}`
  const [draft, setDraft] = useState<Draft>(() => ({ ...empty, ...JSON.parse(localStorage.getItem(draftKey) ?? 'null') }))
  useEffect(() => { localStorage.setItem(draftKey, JSON.stringify(draft)) }, [draftKey, draft])
  const [on, setOn] = useState(today) // the date it's recorded for; not kept with the list, so it never goes stale
  const [clearing, setClearing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const filter = useFilters({ q: '', brand: '', type: '', price: '' })
  const f = filter.filters
  const { kind } = draft
  const verb = modes.find((m) => m[0] === kind)![2]

  const all = (stock ?? []).filter((r) => !r.has_serials)
  const reach = (r: StockRow) => inReach(r.quantity, r.packs)
  const sellRows = new Map<string, SellRow>(all.map((r) => [r.key, { key: r.key, unit: r.unit.name, stock: reach(r), price: r.unit.price, decimals: r.unit.decimals }]))
  const byKey = new Map(all.map((r) => [r.key, r]))

  // Can it go on the list? Sales need a price; sales and use need stock (loose or in packs); returns need neither.
  const addable = (r: StockRow) => kind === 'return' || (reach(r) > 0 && (kind === 'use' || r.unit.price !== null))
  const shown = all.filter((r) =>
    matches(f.q, r.name, r.item?.name, ...r.codes)
    && (!f.brand || r.item?.brand === f.brand)
    && (!f.type || r.item?.type === f.type)
    && (!f.price || (f.price === 'none') === (r.unit.price === null)))

  const lines = draft.lines.map((l) => ({ ...l, row: byKey.get(l.key), problem: stock ? lineProblem(sellRows.get(l.key), l.quantity, kind, settings.max_quantity) : null }))
  const listed = new Set(draft.lines.map((l) => l.key))
  const total = listTotal(draft.lines, sellRows)
  const ready = lines.length > 0 && lines.every((l) => !l.problem && l.quantity.trim() !== '')

  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))
  const add = (key: string) => update({ lines: addOne(draft.lines, key) })
  const remove = (key: string) => update({ lines: draft.lines.filter((l) => l.key !== key) })
  const setQuantity = (key: string, quantity: string) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) })

  // Enter in the search box adds the one product it points to: an exact product code first (a barcode scanner types the
  // code and presses Enter), else the only addable match. Again on a listed product adds 1 more.
  function searchEnter(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Enter' || (e.target as HTMLInputElement).type !== 'search') return
    const term = f.q.trim().toLowerCase()
    const exact = all.filter((r) => addable(r) && r.codes.some((c) => c.toLowerCase() === term))
    const hits = exact.length ? exact : shown.filter(addable)
    if (term && hits.length === 1) {
      add(hits[0].key)
      filter.reset(['q'])
    }
  }

  // No confirmation: the list is on screen, and the message after offers Undo.
  async function record() {
    setBusy(true)
    setError('')
    try {
      const { ids } = await post<{ ids: string[] }>(`/departments/${departmentId}/sales/many`, {
        kind, note: draft.note, lines: lines.map((l) => ({ unit_ids: l.row!.unit_ids, quantity: Number(l.quantity) })),
        // A back date is recorded at the end of that day, so it lands after that day's counter sales.
        ...(on !== today() && { at: new Date(`${on}T23:59:00`).toISOString() }),
      })
      const n = lines.length
      setDraft({ ...empty, kind })
      setOn(today())
      onDone(`${verb} ${n.toLocaleString('en-US')} line${n === 1 ? '' : 's'} at ${departmentName}${kind !== 'use' ? ` for ${money(total)}` : ''}${on !== today() ? `, dated ${on}` : ''}.`, ids)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const cell = 'px-3 py-2'
  const panel = 'flex h-[calc(100vh-22rem)] min-h-64 flex-col rounded-lg border border-navy-900 bg-white'
  const lineCount = `${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'}`
  const hint = { sale: '', use: 'Supplies the business uses up itself: no money is recorded.', return: 'What customers bring back: it goes back into stock, refunded at today’s price.' }[kind]

  return (
    <>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* What's here */}
        <div className="min-w-0" onKeyDown={searchEnter}>
          <FilterBar
            filter={filter}
            search={{ key: 'q', label: 'Search products to add', placeholder: 'Name, brand, type or code (Enter adds it)' }}
            fields={[
              { key: 'brand', label: 'Brand', options: distinct(all.map((r) => r.item?.brand)) },
              { key: 'type', label: 'Type', options: distinct(all.map((r) => r.item?.type)) },
              { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price']] },
            ]}
          />
          <div className={panel}>
            <div className="border-b border-navy-100 px-3 py-2 text-sm text-slate-500">
              Showing {shown.length.toLocaleString('en-US')} of {all.length.toLocaleString('en-US')} products
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {shown.map((r) => {
                const ok = addable(r)
                return (
                  <li key={r.key} className="border-t border-navy-100 first:border-t-0">
                    <label className={`flex items-center gap-3 px-3 py-2 ${ok ? 'cursor-pointer hover:bg-navy-50/40' : 'text-slate-400'}`}>
                      <input type="checkbox" checked={listed.has(r.key)} disabled={!ok && !listed.has(r.key)} onChange={(e) => (e.target.checked ? add(r.key) : remove(r.key))} className="size-4 accent-blue-700" />
                      <span className="min-w-0 flex-1">
                        <span className="font-bold">{r.name}</span>
                        <span className={unitTag}>{r.unit.name}</span>
                      </span>
                      {r.unit.price === null
                        ? <span className="rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold whitespace-nowrap text-amber-800">Needs price</span>
                        : <span className="whitespace-nowrap tabular-nums">{money(r.unit.price)}</span>}
                    </label>
                  </li>
                )
              })}
              {stock && !shown.length && <li className="px-4 py-6 text-center text-slate-500">{all.length ? 'No products match these filters.' : `Nothing is in stock at ${departmentName} yet.`}</li>}
              {!stock && <li className="px-4 py-6 text-center text-slate-500">Loading…</li>}
            </ul>
          </div>
        </div>

        {/* The list */}
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div role="radiogroup" aria-label="Sold, used or returned" className="inline-flex rounded-sm border border-slate-400 bg-white p-0.5 text-sm font-bold">
              {modes.map(([k, label]) => (
                <button key={k} role="radio" aria-checked={kind === k} onClick={() => update({ kind: k })} className="rounded-sm px-4 py-1.5 aria-checked:bg-navy-900 aria-checked:text-white">{label}</button>
              ))}
            </div>
            {hint && <span className="text-sm text-slate-500">{hint}</span>}
          </div>
          <div className={panel}>
            <div className="flex items-center justify-between gap-3 border-b border-navy-100 px-3 py-2 text-sm">
              <span className="font-semibold">{lineCount}</span>
              {lines.length > 0 && <button onClick={() => setClearing(true)} className="font-semibold text-red-700 hover:underline">Clear list</button>}
            </div>
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left text-sm">
                <tbody>
                  {lines.map((l) => {
                    const price = l.row?.unit.price ?? null
                    return (
                      <tr key={l.key} className="border-t border-navy-100 align-top first:border-t-0">
                        <td className={cell}>
                          <span className="font-bold">{l.row?.name ?? 'Item no longer here'}</span>
                          {l.row && <span className={unitTag}>{l.row.unit.name}</span>}
                          {l.problem && <span role="alert" className="block text-xs text-red-600">{l.problem}</span>}
                        </td>
                        <td className={`${cell} whitespace-nowrap`}>
                          <label className="flex items-center gap-2">
                            <span className="sr-only">Quantity of {l.row?.name} in {l.row?.unit.name}</span>
                            <input
                              type="number" value={l.quantity} onChange={(e) => setQuantity(l.key, e.target.value)} placeholder="Qty"
                              min={l.row?.unit.decimals ? 0.001 : 1} max={Math.min(kind === 'return' ? Infinity : sellRows.get(l.key)?.stock ?? Infinity, settings.max_quantity)} onKeyDown={numberKeys}
                              step={l.row?.unit.decimals ? 'any' : 1} inputMode={l.row?.unit.decimals ? 'decimal' : 'numeric'} aria-invalid={!!l.problem}
                              className="w-20 rounded-sm border border-slate-400 px-2 py-1 text-right tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                            />
                            {kind !== 'return' && <span className="text-slate-500">/ {l.row ? qty(sellRows.get(l.key)!.stock) : '—'}</span>}
                          </label>
                        </td>
                        <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>
                          {kind !== 'use' && price !== null && <>{money((Number(l.quantity) || 0) * price)}<span className="block text-xs text-slate-500">{money(price)} each</span></>}
                        </td>
                        <td className={`${cell} text-right`}>
                          <button onClick={() => remove(l.key)} aria-label={`Remove ${l.row?.name ?? 'line'} ${l.row?.unit.name ?? ''}`} className="rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 hover:text-red-700">×</button>
                        </td>
                      </tr>
                    )
                  })}
                  {!lines.length && <tr><td className="px-4 py-6 text-center text-slate-500">Nothing on the list yet. Tick products on the left, or type or scan a product code and press Enter.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="border-t border-navy-100 p-3">
              {kind !== 'use' && (
                <p className="mb-2 flex items-baseline justify-between text-sm">
                  <span className="font-semibold">{kind === 'return' ? 'Refund' : 'Total'}</span>
                  <span className="font-display text-2xl font-bold tabular-nums">{money(total)}</span>
                </p>
              )}
              <div className={`mb-3 grid gap-3 ${settings.max_backdate_days > 0 ? 'sm:grid-cols-[1fr_11rem]' : ''}`}>
                <label className="block text-sm font-semibold">
                  Note <span className="font-normal text-slate-500">(optional, e.g. “end of day”)</span>
                  <input value={draft.note} maxLength={settings.max_note_length} onChange={(e) => update({ note: e.target.value })} className={`${field} py-2 text-sm`} />
                </label>
                {settings.max_backdate_days > 0 && (
                  <label className="block text-sm font-semibold">
                    Date
                    <input type="date" required value={on} min={daysAgo(settings.max_backdate_days)} max={today()} onChange={(e) => setOn(e.target.value || today())} className={`${field} py-2 text-sm`} />
                  </label>
                )}
              </div>
              <button onClick={record} disabled={!ready || busy} className={`w-full ${primaryButton}`}>
                {busy ? 'Saving…' : `Record ${{ sale: 'sale', use: 'use', return: 'return' }[kind]} · ${lineCount}${on !== today() ? ` · ${on}` : ''}`}
              </button>
              {lines.some((l) => l.problem) && <p className="mt-2 text-sm text-red-600">Fix the lines marked in red first.</p>}
              {!lines.some((l) => l.problem) && lines.some((l) => l.quantity.trim() === '') && <p className="mt-2 text-sm text-slate-500">Enter a quantity on every line.</p>}
            </div>
          </div>
        </div>
      </div>

      <Modal open={clearing} onClose={() => setClearing(false)} title="Clear the list?" description={`This removes all ${lineCount} from the list. Nothing has been recorded, and stock doesn’t change.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setClearing(false)} className={secondaryButton}>Cancel</button>
          <button onClick={() => { update({ lines: [] }); setClearing(false) }} className="rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800">Clear list</button>
        </div>
      </Modal>
    </>
  )
}
