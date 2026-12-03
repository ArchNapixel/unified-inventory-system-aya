import { useEffect, useState, type KeyboardEvent } from 'react'
import { api, money, post, savedSession, settings, useChanges } from '../../api'
import { distinct, FilterBar, matches, useFilters } from '../../Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton } from '../../Modal'
import SerialPicker, { type SerialRow } from '../../SerialPicker'
import { qty } from '../../units'
import type { PageContext, StockRow } from '../school-supplies/SchoolSupplies'
import { inReach, unitTag } from '../school-supplies/sellList'
import { addOne, asksLot, type HwLine, type HwRow, type Kind, lineProblem, lineQuantity, lineReady, listTotal, lotsOf, missing, noLot, reachOf, toRequest } from './hwSell'

type Draft = { kind: Kind; note: string; lines: HwLine[]; later: boolean; customer: string; phone: string }
const empty: Draft = { kind: 'sale', note: '', lines: [], later: false, customer: '', phone: '' }
const today = () => new Date().toLocaleDateString('en-CA')
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('en-CA')
const modes: [Kind, string, string][] = [['sale', 'Sell', 'Sold'], ['use', 'Use', 'Used'], ['return', 'Return', 'Returned']]
const small = 'rounded-sm border border-slate-400 bg-white px-2 py-1 text-sm outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'

// Hardware's own sell list: one customer is one list. Unlike the other modules', serial items go on it (tick their serial
// numbers on the line), a product with more than one lot asks which lot the line takes, a returned line can be ticked
// Defective (it goes straight to Defects with its reason), and a sale can be picked up later (For pick-up). The list is
// kept in this browser per user, so a reload doesn't lose it. Recording saves every line together or none, and the
// message offers Undo.
export default function HardwareSell({ departmentId, ctx, reasons }: { departmentId: string; ctx: PageContext; reasons: string[] }) {
  const { stock, departmentName, onDone } = ctx
  const draftKey = `hw-sell:${savedSession()?.username ?? ''}:${departmentId}`
  const [draft, setDraft] = useState<Draft>(() => ({ ...empty, ...JSON.parse(localStorage.getItem(draftKey) ?? 'null') }))
  useEffect(() => { localStorage.setItem(draftKey, JSON.stringify(draft)) }, [draftKey, draft])
  const [on, setOn] = useState(today)
  const [clearing, setClearing] = useState(false)
  const [picking, setPicking] = useState<string | null>(null) // the line whose serial numbers are being chosen
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const filter = useFilters({ q: '', brand: '', type: '' })
  const f = filter.filters
  const { kind } = draft
  const verb = modes.find((m) => m[0] === kind)![2]

  // In-stock serial numbers, for serial items' lines.
  const refresh = useChanges()
  const [serials, setSerials] = useState<SerialRow[] | null>(null)
  const anySerial = !!stock?.some((r) => r.has_serials)
  useEffect(() => {
    if (anySerial) api<SerialRow[]>(`/departments/${departmentId}/serials`).then(setSerials, (e) => setError(e.message))
  }, [anySerial, departmentId, refresh])

  const all = stock ?? []
  const toHw = (r: StockRow): HwRow => ({
    key: r.key, unit: r.unit.name, price: r.unit.price, decimals: r.unit.decimals, serial: r.has_serials,
    stock: r.has_serials ? r.quantity : inReach(r.quantity, r.packs), lots: lotsOf(r.batches),
  })
  const hwRows = new Map(all.map((r) => [r.key, toHw(r)]))
  const byKey = new Map(all.map((r) => [r.key, r]))
  const addable = (r: StockRow) => kind === 'return' || (hwRows.get(r.key)!.stock > 0 && (kind === 'use' || r.unit.price !== null))
  const shown = all.filter((r) => matches(f.q, r.name, r.item?.name, ...r.codes) && (!f.brand || r.item?.brand === f.brand) && (!f.type || r.item?.type === f.type))

  const lines = draft.lines.map((l) => ({ ...l, row: byKey.get(l.key), hw: hwRows.get(l.key), problem: stock ? lineProblem(hwRows.get(l.key), l, kind, settings.max_quantity) : null }))
  const listed = new Set(draft.lines.map((l) => l.key))
  const total = listTotal(draft.lines, hwRows, kind)
  const later = kind === 'sale' && draft.later
  const ready = lines.length > 0 && lines.every((l) => !l.problem && lineReady(l.hw, l, kind)) && (!later || draft.customer.trim() !== '')
  const todo = lines.map((l) => missing(l.hw, l, kind)).find(Boolean)

  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))
  const add = (r: StockRow) => update({ lines: addOne(draft.lines, r.key, r.has_serials) })
  const remove = (key: string) => update({ lines: draft.lines.filter((l) => l.key !== key) })
  const setLine = (key: string, change: Partial<HwLine>) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, ...change } : l)) })
  const setKind = (k: Kind) => update({ kind: k })

  // Enter in the search box adds the one product it points to: an exact product code first (a scanner), else the only match.
  function searchEnter(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Enter' || (e.target as HTMLInputElement).type !== 'search') return
    const term = f.q.trim().toLowerCase()
    const exact = all.filter((r) => addable(r) && r.codes.some((c) => c.toLowerCase() === term))
    const hits = exact.length ? exact : shown.filter(addable)
    if (term && hits.length === 1) {
      add(hits[0])
      filter.reset(['q'])
    }
  }

  async function record() {
    setBusy(true)
    setError('')
    try {
      const { ids } = await post<{ ids: string[] }>(`/departments/${departmentId}/hw/sell`, {
        kind, note: draft.note, lines: lines.map((l) => toRequest(l.row!, l.hw!, l, kind)),
        ...(later && { customer: draft.customer, phone: draft.phone }),
        ...(on !== today() && { at: new Date(`${on}T23:59:00`).toISOString() }),
      })
      const n = lines.length
      const defects = kind === 'return' ? lines.filter((l) => l.defective).length : 0
      setDraft({ ...empty, kind })
      setOn(today())
      onDone(`${verb} ${n.toLocaleString('en-US')} line${n === 1 ? '' : 's'} at ${departmentName}${kind !== 'use' ? ` for ${money(total)}` : ''}${on !== today() ? `, dated ${on}` : ''}.`
        + (later ? ` ${draft.customer.trim()} picks it up later: see For pick-up.` : '')
        + (defects ? ` ${defects.toLocaleString('en-US')} went to Defects.` : ''), ids)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const cell = 'px-3 py-2'
  const panel = 'flex h-[calc(100vh-22rem)] min-h-64 flex-col rounded-lg border border-navy-900 bg-white'
  const lineCount = `${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'}`
  const hint = { sale: '', use: 'Supplies the store uses up itself: no money is recorded.', return: 'What customers bring back: back into stock at today’s price, or to Defects when ticked Defective.' }[kind]
  const pickingLine = lines.find((l) => l.key === picking)

  return (
    <>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0" onKeyDown={searchEnter}>
          <FilterBar
            filter={filter}
            search={{ key: 'q', label: 'Search products to add', placeholder: 'Name, brand, type or code (Enter adds it)' }}
            fields={[
              { key: 'brand', label: 'Brand', options: distinct(all.map((r) => r.item?.brand)) },
              { key: 'type', label: 'Type', options: distinct(all.map((r) => r.item?.type)) },
            ]}
          />
          <div className={panel}>
            <div className="border-b border-navy-100 px-3 py-2 text-sm text-slate-500">Showing {shown.length.toLocaleString('en-US')} of {all.length.toLocaleString('en-US')} products</div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {shown.map((r) => {
                const ok = addable(r)
                const hw = hwRows.get(r.key)!
                return (
                  <li key={r.key} className="border-t border-navy-100 first:border-t-0">
                    <label className={`flex items-center gap-3 px-3 py-2 ${ok ? 'cursor-pointer hover:bg-navy-50/40' : 'text-slate-400'}`}>
                      <input type="checkbox" checked={listed.has(r.key)} disabled={!ok && !listed.has(r.key)} onChange={(e) => (e.target.checked ? add(r) : remove(r.key))} className="size-4 accent-blue-700" />
                      <span className="min-w-0 flex-1">
                        <span className="font-bold">{r.name}</span>
                        <span className={unitTag}>{r.unit.name}</span>
                        <span className="block text-xs text-slate-500">{qty(hw.stock)} here{hw.serial ? ' · serial numbers' : ''}{hw.lots.some((l) => l.lot) ? ` · ${hw.lots.length} lot${hw.lots.length === 1 ? '' : 's'}` : ''}</span>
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

        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div role="radiogroup" aria-label="Sold, used or returned" className="inline-flex rounded-sm border border-slate-400 bg-white p-0.5 text-sm font-bold">
              {modes.map(([k, label]) => (
                <button key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className="rounded-sm px-4 py-1.5 aria-checked:bg-navy-900 aria-checked:text-white">{label}</button>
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
                    const hw = l.hw
                    const price = l.row?.unit.price ?? null
                    const n = lineQuantity(hw, l, kind)
                    return (
                      <tr key={l.key} className="border-t border-navy-100 align-top first:border-t-0">
                        <td className={cell}>
                          <span className="font-bold">{l.row?.name ?? 'Item no longer here'}</span>
                          {l.row && <span className={unitTag}>{l.row.unit.name}</span>}
                          {/* Several lots here: which one this line takes (one lot per line, so shades never mix). */}
                          {hw && asksLot(hw, kind) && (
                            <label className="mt-1 block text-xs font-semibold text-slate-600">
                              Lot{' '}
                              <select value={l.lot} onChange={(e) => setLine(l.key, { lot: e.target.value })} className={small} aria-invalid={!l.lot}>
                                <option value="">Choose…</option>
                                {hw.lots.map((x) => <option key={x.lot ?? noLot} value={x.lot ?? noLot}>{x.lot ? `Lot ${x.lot}` : 'No lot'} · {qty(x.quantity)} here</option>)}
                              </select>
                            </label>
                          )}
                          {kind === 'return' && (
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                              <label className="inline-flex items-center gap-1.5 font-semibold">
                                <input type="checkbox" checked={l.defective} onChange={(e) => setLine(l.key, { defective: e.target.checked })} className="size-4 accent-red-700" />
                                Defective
                              </label>
                              {l.defective && (reasons.length
                                ? <select value={l.reason} onChange={(e) => setLine(l.key, { reason: e.target.value })} aria-label="Why it’s defective" className={small}>
                                    <option value="">Why?</option>
                                    {reasons.map((r) => <option key={r}>{r}</option>)}
                                  </select>
                                : <input value={l.reason} onChange={(e) => setLine(l.key, { reason: e.target.value })} maxLength={settings.max_note_length} placeholder="Why?" aria-label="Why it’s defective" className={small} />)}
                            </div>
                          )}
                          {l.problem && <span role="alert" className="block text-xs text-red-600">{l.problem}</span>}
                        </td>
                        <td className={`${cell} whitespace-nowrap`}>
                          {hw?.serial ? (
                            kind === 'return'
                              ? <input value={l.typed} onChange={(e) => setLine(l.key, { typed: e.target.value })} placeholder="Serial numbers" aria-label={`Serial numbers of ${l.row?.name} brought back`} className={`${small} w-40 font-mono uppercase`} />
                              : <button onClick={() => setPicking(l.key)} className="rounded-sm border border-blue-700 px-3 py-1 text-sm font-semibold text-blue-700 hover:bg-blue-50">{n ? `${n.toLocaleString('en-US')} chosen` : 'Choose serials'}</button>
                          ) : (
                            <label className="flex items-center gap-2">
                              <span className="sr-only">Quantity of {l.row?.name} in {l.row?.unit.name}</span>
                              <input
                                type="number" value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} placeholder="Qty"
                                min={hw?.decimals ? 0.001 : 1} max={Math.min(kind === 'return' || !hw ? Infinity : reachOf(hw, l, kind), settings.max_quantity)} onKeyDown={numberKeys}
                                step={hw?.decimals ? 'any' : 1} inputMode={hw?.decimals ? 'decimal' : 'numeric'} aria-invalid={!!l.problem}
                                className="w-20 rounded-sm border border-slate-400 px-2 py-1 text-right tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                              />
                              {kind !== 'return' && hw && <span className="text-slate-500">/ {qty(reachOf(hw, l, kind))}</span>}
                            </label>
                          )}
                        </td>
                        <td className={`${cell} text-right whitespace-nowrap tabular-nums`}>
                          {kind !== 'use' && price !== null && <>{money(n * price)}<span className="block text-xs text-slate-500">{money(price)} each</span></>}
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
              {/* Paid now, picked up later: the customer's name puts the sale in For pick-up. */}
              {kind === 'sale' && (
                <div className="mb-3">
                  <label className="inline-flex items-center gap-2 text-sm font-semibold">
                    <input type="checkbox" checked={draft.later} onChange={(e) => update({ later: e.target.checked })} className="size-4 accent-blue-700" />
                    Customer picks up later
                  </label>
                  {draft.later && (
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      <label className="block text-sm font-semibold">
                        Customer’s name
                        <input value={draft.customer} required maxLength={settings.max_name_length} onChange={(e) => update({ customer: e.target.value })} autoFocus className={`${field} py-2 text-sm`} />
                      </label>
                      <label className="block text-sm font-semibold">
                        Phone <span className="font-normal text-slate-500">(optional)</span>
                        <input value={draft.phone} type="tel" maxLength={settings.max_code_length} onChange={(e) => update({ phone: e.target.value })} className={`${field} py-2 text-sm`} />
                      </label>
                    </div>
                  )}
                </div>
              )}
              <div className={`mb-3 grid gap-3 ${settings.max_backdate_days > 0 ? 'sm:grid-cols-[1fr_11rem]' : ''}`}>
                <label className="block text-sm font-semibold">
                  Note <span className="font-normal text-slate-500">(optional)</span>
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
                {busy ? 'Saving…' : `Record ${{ sale: 'sale', use: 'use', return: 'return' }[kind]} · ${lineCount}${later ? ' · for pick-up' : ''}${on !== today() ? ` · ${on}` : ''}`}
              </button>
              {lines.some((l) => l.problem) && <p className="mt-2 text-sm text-red-600">Fix the lines marked in red first.</p>}
              {!lines.some((l) => l.problem) && todo && <p className="mt-2 text-sm text-slate-500">On every line: {todo}.</p>}
              {!lines.some((l) => l.problem) && !todo && later && !draft.customer.trim() && <p className="mt-2 text-sm text-slate-500">Enter the customer’s name.</p>}
            </div>
          </div>
        </div>
      </div>

      <Modal open={!!pickingLine} onClose={() => setPicking(null)} title={`Serial numbers: ${pickingLine?.row?.name ?? ''}`} description={`Tick the ones ${kind === 'use' ? 'used' : 'sold'}, or scan them into the search.`}>
        {pickingLine && (<>
          {serials
            ? <SerialPicker available={serials.filter((s) => pickingLine.row?.unit_ids.includes(s.unit_id))} selected={pickingLine.serials} onChange={(ids) => setLine(pickingLine.key, { serials: ids })} />
            : <p className="text-sm text-slate-500">Loading serial numbers…</p>}
          <button onClick={() => setPicking(null)} className={`mt-4 ${primaryButton}`}>Done</button>
        </>)}
      </Modal>
      <Modal open={clearing} onClose={() => setClearing(false)} title="Clear the list?" description={`This removes all ${lineCount} from the list. Nothing has been recorded, and stock doesn’t change.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setClearing(false)} className={secondaryButton}>Cancel</button>
          <button onClick={() => { update({ lines: [] }); setClearing(false) }} className="rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800">Clear list</button>
        </div>
      </Modal>
    </>
  )
}
