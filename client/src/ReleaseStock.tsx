import { useEffect, useState } from 'react'
import { api, hasConsideration, post, productName, settings, type Department, type Item, useChanges } from './api'
import { type Draft, draftKey, empty, loadDraft } from './releaseDraft'
import SerialPicker, { type SerialRow } from './SerialPicker'
import { distinct, FilterBar, matches, useFilters } from './Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { inStock, qty, restockQty } from './units'

// What central can release: one row per product and unit ("Faber-Castell Dust-Free Eraser · box"), the stock of every
// item (product code) of that brand + type added up. A serial item stays a row of its own, since its serial numbers
// belong to one item.
type Row = {
  key: string; groupKey: string; name: string; unit: string; brand: string; type: string
  codes: string[] // the product codes in it, oldest first (the order the stock is drawn in); searched, not shown
  unit_ids: string[] // the units that can be released (unpriced ones are left out)
  stock: number; decimals: boolean; tracked: boolean
  skipped: number // items of it whose unit has no price yet, so it can't be released
}

function buildRows(items: Item[]): Row[] {
  const rows = new Map<string, Row>()
  for (const i of items.filter(inStock).sort((a, b) => a.created_at.localeCompare(b.created_at) || (a.product_code ?? '').localeCompare(b.product_code ?? ''))) {
    for (const u of i.units.filter((x) => x.stock > 0)) {
      const groupKey = `${i.brand}|${i.type}|${u.name}`.toLowerCase()
      const key = i.has_serials ? u.id : groupKey
      const row = rows.get(key) ?? { key, groupKey, name: i.has_serials ? i.name : productName(i.brand, i.type), unit: u.name, brand: i.brand, type: i.type, codes: [], unit_ids: [], stock: 0, decimals: u.decimals, tracked: i.has_serials, skipped: 0 }
      rows.set(key, row)
      row.codes.push(i.product_code ?? i.name)
      if (u.price === null) row.skipped++
      else { row.unit_ids.push(u.id); row.stock += u.stock }
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit))
}

// Why a line can't be sent yet, or null when it's fine (or just not filled in yet: that only keeps Release disabled).
function lineProblem(row: Row, typed: string) {
  if (typed.trim() === '') return null
  const n = Number(typed)
  if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
  if (!row.decimals && n !== Math.trunc(n)) return `${row.unit} can’t be split. Enter a whole number.`
  if (n > row.stock) return `Only ${qty(row.stock)} ${row.unit} at central.`
  if (n > settings.max_quantity) return `Release up to ${qty(settings.max_quantity)} at a time (Settings).`
  if (Number(n.toFixed(3)) !== n) return 'Use at most 3 decimal places.'
  return null
}

// "215 box · 40 ream": the list's total per unit name.
function totals(lines: { row?: Row; quantity: string }[]) {
  const sums = new Map<string, number>()
  for (const l of lines) if (l.row) sums.set(l.row.unit, (sums.get(l.row.unit) ?? 0) + (Number(l.quantity) || 0))
  return [...sums].map(([name, n]) => `${qty(n)} ${name}`).join(' · ')
}

type DepartmentStock = { key: string; quantity: number; low_level: number | null }

const unitTag = 'ml-2 inline-block rounded-sm border border-navy-900 bg-navy-50 px-2 py-0.5 align-middle text-xs font-bold text-navy-900'
const smallButton = 'rounded-sm border px-3 py-1.5 text-sm font-bold whitespace-nowrap focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'

// Central → a department, many products at once. The department comes first ("Release to"): every product then shows
// a gauge of what that department has against its reorder level, and + Add fills in enough to get it back above the
// level (Add all low does it for every product it's low on). Products that still need a price wait in their own folded
// section. On the right, each line has a stepper and says what the department will have after. Lines central can't
// send (a request for something it has none of) wait aside and don't block the rest. The whole list saves together or
// nothing does (stock is drawn from the oldest product code first). Shown in a popup on Overall Inventory and Supply
// Out; the list is kept in the browser (releaseDraft.ts), and the server checks it all again.
export default function ReleaseStock({ isAdmin }: { isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const [draft, setDraft] = useState(loadDraft)
  const [confirming, setConfirming] = useState<'send' | 'clear' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [serials, setSerials] = useState<SerialRow[] | null>(null) // central's in-stock serial numbers
  const [picking, setPicking] = useState<string | null>(null) // the row whose serial numbers are being chosen
  const [there, setThere] = useState<Map<string, DepartmentStock> | null>(null) // what the chosen department has now
  const filter = useFilters({ q: '', brand: '', type: '', level: '' })
  const f = filter.filters

  const changes = useChanges()
  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<SerialRow[]>('/serials').then(setSerials, (e) => setError(e.message))
    api<Department[]>('/departments').then((d) => {
      const active = d.filter((x) => x.active)
      setDepartments(active)
      // With only one department to release to, it's chosen already.
      if (active.length === 1) setDraft((x) => (x.department_id ? x : { ...x, department_id: active[0].id }))
    }, (e) => setError(e.message))
  }, [changes])
  useEffect(() => { localStorage.setItem(draftKey(), JSON.stringify(draft)) }, [draft])
  useEffect(() => {
    setThere(null)
    if (!draft.department_id) return
    let current = true
    api<DepartmentStock[]>(`/departments/${draft.department_id}/stock`).then((rows) => current && setThere(new Map(rows.map((r) => [r.key, r]))), () => current && setThere(new Map()))
    return () => { current = false }
  }, [draft.department_id, changes])

  const rows = items ? buildRows(items) : []
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const department = departments?.find((d) => d.id === draft.department_id)

  // What the chosen department has of a row and its reorder level (the item's own, else Settings'); null until known.
  const at = (r: Row) => {
    if (!department || !there) return null
    const have = there.get(r.groupKey)
    // A row of 0 is pieces it has only inside unopened boxes: none of this unit there.
    return { has: !!have && have.quantity > 0, quantity: have?.quantity ?? 0, level: have?.low_level ?? settings.low_stock_level }
  }
  // Low: it has some and is at or under its level. With none there (never sent, or sold out) it's left to the owner.
  const isLow = (r: Row) => { const a = at(r); return !!a && a.has && a.quantity <= a.level }
  const suggestion = (r: Row) => { const a = at(r); return a?.has ? restockQty(a.quantity, a.level, Math.min(r.stock, settings.max_quantity)) : null }

  const lines = draft.lines.map((l) => {
    const row = byKey.get(l.key)
    const usable = !!row && row.stock > 0 // central has it, priced
    const chosen = l.serial_ids ?? []
    const here = new Set((serials ?? []).filter((x) => row?.unit_ids.includes(x.unit_id)).map((x) => x.id))
    const blank = row?.tracked ? chosen.length === 0 : l.quantity.trim() === ''
    const problem = !items || !usable ? null
      : row.tracked ? (serials && chosen.some((id) => !here.has(id)) ? 'Some serial numbers are no longer in stock. Choose again.' : null)
      : lineProblem(row, l.quantity)
    return { ...l, row: usable ? row : undefined, missing: !!items && !usable, problem, blank }
  })
  const sending = lines.filter((l) => !l.missing)
  const waiting = lines.filter((l) => l.missing) // can't be sent now; kept aside, not released
  const picked = new Set(draft.lines.map((l) => l.key))

  const matching = rows.filter((r) =>
    matches(f.q, r.name, r.brand, r.type, ...r.codes)
    && (!f.brand || r.brand === f.brand)
    && (!f.type || r.type === f.type)
    && (!f.level || (f.level === 'low' ? isLow(r) : f.level === 'new' ? at(r)?.has === false : at(r)?.has && !isLow(r))))
  const ready = matching.filter((r) => r.stock > 0)
  const unpriced = matching.filter((r) => r.stock <= 0)
  const lowToAdd = rows.filter((r) => r.stock > 0 && !r.tracked && !picked.has(r.key) && isLow(r) && suggestion(r))

  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))
  function add(row: Row) {
    setDone('')
    const s = row.tracked ? null : suggestion(row)
    setDraft((d) => ({ ...d, lines: [...d.lines, { key: row.key, quantity: s ? String(s) : '', ...(row.tracked ? { serial_ids: [] } : {}) }] }))
    // Straight to its quantity box.
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-qty="${CSS.escape(row.key)}"]`)?.select())
  }
  const addAllLow = () => setDraft((d) => ({ ...d, lines: [...d.lines, ...lowToAdd.map((r) => ({ key: r.key, quantity: String(suggestion(r)) }))] }))
  const setQuantity = (key: string, quantity: string) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) })
  const step = (key: string, by: number, row: Row) => {
    const now = Number(draft.lines.find((l) => l.key === key)?.quantity) || 0
    setQuantity(key, String(Math.max(row.decimals ? 0.001 : 1, Math.min(now + by, row.stock, settings.max_quantity))))
  }
  const remove = (key: string) => update({ lines: draft.lines.filter((l) => l.key !== key) })
  const setChosen = (key: string, ids: string[]) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, serial_ids: ids, quantity: String(ids.length) } : l)) })

  // Serial items can go only to a department that tracks serial numbers (the database refuses otherwise).
  const serialGap = !!department && sending.some((l) => l.row?.tracked) && !hasConsideration(department, 'serials')
  const canSend = sending.length > 0 && !!department && !serialGap && sending.every((l) => !l.problem && !l.blank)
  const summary = totals(sending.map((l) => ({ row: l.row, quantity: l.row?.tracked ? String(l.serial_ids?.length ?? 0) : l.quantity })))

  async function send() {
    setBusy(true)
    setError('')
    try {
      await post('/supply-out', {
        department_id: draft.department_id,
        note: draft.note,
        lines: sending.map((l) => (l.row!.tracked ? { serial_ids: l.serial_ids } : { unit_ids: l.row!.unit_ids, quantity: Number(l.quantity) })),
        request_id: draft.request_id,
      })
      setDone(`Released ${sending.length.toLocaleString('en-US')} line${sending.length === 1 ? '' : 's'} (${summary}) to ${department!.name}${draft.request_id ? '. Their request is done' : ''}.`)
      setDraft({ ...empty, department_id: draft.department_id })
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
    setConfirming(null)
  }

  // Sized so the popup fits a 1366×768 screen; each panel scrolls on its own.
  const panel = 'flex h-[calc(100vh-24rem)] min-h-64 flex-col rounded-lg border border-navy-900 bg-white'
  const sectionHead = 'sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-navy-100 bg-navy-50 px-3 py-1.5 text-xs font-bold tracking-wide text-slate-600 uppercase'

  // The department's stock against its reorder level: a bar that fills to twice the level, red at or under it.
  function gauge(r: Row) {
    const a = at(r)
    if (!a) return null
    if (!a.has) return <span className="mt-1 block w-fit rounded-sm bg-slate-100 px-1.5 text-xs font-semibold text-slate-600">None at {department!.name}</span>
    const low = a.quantity <= a.level
    return (
      <span className="mt-1 flex items-center gap-2 text-xs text-slate-500" title={`${department!.name} has ${qty(a.quantity)} ${r.unit}; reorder at ${qty(a.level)}`}>
        <span className="relative h-1.5 w-20 overflow-hidden rounded-full bg-slate-200" aria-hidden>
          <span className={`absolute inset-y-0 left-0 rounded-full ${low ? 'bg-red-600' : 'bg-green-600'}`} style={{ width: `${Math.min(100, (a.quantity / Math.max(a.level * 2, 1)) * 100)}%` }} />
          <span className="absolute inset-y-0 w-px bg-navy-900" style={{ left: '50%' }} />
        </span>
        <span className={low ? 'font-semibold text-red-700' : ''}>{qty(a.quantity)} there{low ? ' · low' : ''}</span>
      </span>
    )
  }

  return (
    <>
      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {/* Where it's going, first: everything below reads against it. */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="text-sm font-bold">Release to</span>
        {departments && departments.length <= 4 ? (
          <div role="radiogroup" aria-label="Department" className="inline-flex flex-wrap rounded-sm border border-slate-400 bg-white p-0.5 text-sm font-bold">
            {departments.map((d) => (
              <button key={d.id} role="radio" aria-checked={d.id === draft.department_id} onClick={() => update({ department_id: d.id })} className="rounded-sm px-4 py-1.5 aria-checked:bg-navy-900 aria-checked:text-white">{d.name}</button>
            ))}
          </div>
        ) : (
          <select aria-label="Department" value={draft.department_id} onChange={(e) => update({ department_id: e.target.value })} className={`${field.replace('mt-1.5 w-full', 'w-auto')} py-1.5 text-sm`}>
            <option value="">{departments ? 'Choose a department' : 'Loading departments…'}</option>
            {departments?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        )}
        {draft.request_id && (
          <span className="flex flex-wrap items-center gap-x-3 rounded-sm border border-blue-700 bg-blue-50 px-3 py-1 text-sm text-blue-900">
            Filling {department?.name ?? 'a department'}’s request: {sending.length.toLocaleString('en-US')} of {lines.length.toLocaleString('en-US')} can be sent
            <button onClick={() => update({ request_id: undefined })} className="font-semibold underline underline-offset-2">Stop filling it</button>
          </span>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.1fr]">
        {/* Central's products */}
        <div className="min-w-0">
          <FilterBar
            filter={filter}
            search={{ key: 'q', label: 'Search central’s products', placeholder: 'Name, brand, type or product code' }}
            fields={[
              { key: 'brand', label: 'Brand', options: distinct(rows.map((r) => r.brand)) },
              { key: 'type', label: 'Type', options: distinct(rows.map((r) => r.type)) },
              { key: 'level', label: department ? `At ${department.name}` : 'At the department', options: [['low', 'Low'], ['ok', 'Enough'], ['new', 'None there']] },
            ]}
          />
          <div className={panel}>
            <div className="flex items-center justify-between gap-2 border-b border-navy-100 px-3 py-2 text-sm text-slate-500">
              <span>Showing {matching.length.toLocaleString('en-US')} of {rows.length.toLocaleString('en-US')} products</span>
              {lowToAdd.length > 0 && (
                <button onClick={addAllLow} className={`${smallButton} border-red-700 bg-white text-red-700 hover:bg-red-50`}>Add all low ({lowToAdd.length.toLocaleString('en-US')})</button>
              )}
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {ready.map((r) => {
                const s = !r.tracked && !picked.has(r.key) ? suggestion(r) : null
                return (
                  <li key={r.key} className="flex items-center gap-3 border-t border-navy-100 px-3 py-2.5 first:border-t-0">
                    <div className="min-w-0 flex-1">
                      <span className="font-bold">{r.name}</span>
                      <span className={unitTag}>{r.unit}</span>
                      {gauge(r)}
                    </div>
                    <div className="text-right">
                      <span className="block font-display text-lg leading-tight font-bold tabular-nums">{qty(r.stock)}</span>
                      <span className="block text-xs text-slate-500">at central</span>
                    </div>
                    {picked.has(r.key)
                      ? <span className="w-24 text-center text-sm font-semibold text-green-700">On list ✓</span>
                      : (
                        <button onClick={() => add(r)} disabled={!department || (r.tracked && !serials)} title={department ? undefined : 'Choose where it goes first'} className={`${smallButton} w-24 border-blue-700 text-blue-700 hover:bg-blue-50 disabled:border-slate-300 disabled:text-slate-400 disabled:hover:bg-transparent`}>
                          + Add{s ? <span className="block text-xs font-semibold">{qty(s)} suggested</span> : null}
                        </button>
                      )}
                  </li>
                )
              })}
              {items && !ready.length && <li className="px-4 py-6 text-center text-slate-500">{rows.some((r) => r.stock > 0) ? 'No products match these filters.' : 'Nothing at central is priced and in stock.'}</li>}
              {!items && !error && <li className="px-4 py-6 text-center text-slate-500">Loading…</li>}
              {unpriced.length > 0 && (
                <li>
                  <details className="group border-t border-navy-100">
                    <summary className={`${sectionHead} cursor-pointer list-none`}>
                      <span>Needs a price before it can go ({unpriced.length.toLocaleString('en-US')})</span>
                      <span aria-hidden className="transition-transform group-open:rotate-180">▾</span>
                    </summary>
                    <ul>
                      {unpriced.map((r) => (
                        <li key={r.key} className="flex items-center gap-3 border-t border-navy-50 px-3 py-2 text-slate-500 first:border-t-0">
                          <span className="min-w-0 flex-1"><span className="font-semibold">{r.name}</span><span className={`${unitTag} border-slate-400 bg-white text-slate-500`}>{r.unit}</span></span>
                          {isAdmin && <a href="#/inventory" className="font-semibold text-blue-700 hover:underline">Set price</a>}
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              )}
            </ul>
          </div>
        </div>

        {/* The list being released */}
        <div className="min-w-0">
          <div className={`${panel} h-[calc(100vh-21rem)]`}>
            <div className="flex items-center justify-between gap-3 border-b border-navy-100 px-3 py-2 text-sm">
              <span className="font-semibold">
                {department ? `To ${department.name}` : 'The list'} · {sending.length.toLocaleString('en-US')} line{sending.length === 1 ? '' : 's'}
                {summary && <span className="font-normal text-slate-500"> · {summary}</span>}
              </span>
              {lines.length > 0 && <button onClick={() => setConfirming('clear')} className="font-semibold text-red-700 hover:underline">Clear list</button>}
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {sending.map((l) => {
                const row = l.row!
                const a = at(row)
                const after = a ? a.quantity + (row.tracked ? (l.serial_ids?.length ?? 0) : Number(l.quantity) || 0) : null
                return (
                  <li key={l.key} className="border-t border-navy-100 px-3 py-2.5 first:border-t-0">
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <span className="font-bold">{row.name}</span>
                        <span className={unitTag}>{row.unit}</span>
                        {after !== null && <span className="block text-xs text-slate-500">{department!.name} will have <span className={`font-semibold tabular-nums ${after > a!.level ? 'text-green-700' : 'text-red-700'}`}>{qty(after)}</span></span>}
                      </div>
                      {row.tracked ? (
                        <button onClick={() => setPicking(l.key)} className={`${smallButton} border-blue-700 text-blue-700 hover:bg-blue-50`}>
                          {qty(l.serial_ids?.length ?? 0)} of {qty((serials ?? []).filter((x) => row.unit_ids.includes(x.unit_id)).length)} serials · Choose
                        </button>
                      ) : (
                        <div className="flex items-center">
                          <button type="button" onClick={() => step(l.key, -1, row)} aria-label={`One less ${row.unit}`} className="size-8 rounded-l-sm border border-slate-400 font-bold hover:bg-navy-50">−</button>
                          <input
                            type="number" data-qty={l.key} value={l.quantity} onChange={(e) => setQuantity(l.key, e.target.value)} placeholder="Qty"
                            aria-label={`Quantity of ${row.name} in ${row.unit}`}
                            min={row.decimals ? 0.001 : 1} max={Math.min(row.stock, settings.max_quantity)} onKeyDown={numberKeys} step={row.decimals ? 'any' : 1} inputMode={row.decimals ? 'decimal' : 'numeric'}
                            aria-invalid={!!l.problem}
                            className="h-8 w-16 border-y border-slate-400 px-2 text-center tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                          />
                          <button type="button" onClick={() => step(l.key, 1, row)} aria-label={`One more ${row.unit}`} className="size-8 rounded-r-sm border border-slate-400 font-bold hover:bg-navy-50">+</button>
                          <button type="button" onClick={() => setQuantity(l.key, String(Math.min(row.stock, settings.max_quantity)))} title="Send all central has" className="ml-2 text-xs font-semibold text-slate-500 hover:text-blue-700 hover:underline">of {qty(row.stock)}</button>
                        </div>
                      )}
                      <button onClick={() => remove(l.key)} aria-label={`Remove ${row.name} ${row.unit}`} className="rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 hover:text-red-700">×</button>
                    </div>
                    {l.problem && <span role="alert" className="mt-1 block text-xs text-red-600">{l.problem}</span>}
                  </li>
                )
              })}
              {!lines.length && (
                <li className="px-6 py-10 text-center text-slate-500">
                  <span className="block font-semibold text-navy-900">Nothing on the list yet</span>
                  {department ? <>Choose + Add on a product, or Add all low to top up everything {department.name} is low on.</> : 'Choose where the stock is going first.'}
                </li>
              )}
              {waiting.length > 0 && (
                <li>
                  <div className={sectionHead}><span>Can’t send now ({waiting.length.toLocaleString('en-US')}) · not released</span></div>
                  <ul>
                    {waiting.map((l) => {
                      const known = byKey.get(l.key)
                      return (
                        <li key={l.key} className="flex items-center gap-3 border-t border-navy-50 px-3 py-2 text-slate-500 first:border-t-0">
                          <span className="min-w-0 flex-1">
                            <span className={`font-semibold ${known ? '' : 'capitalize'}`}>{known?.name ?? l.key.split('|').slice(0, 2).join(' ')}</span>
                            <span className={`${unitTag} border-slate-400 bg-white text-slate-500`}>{known?.unit ?? l.key.split('|')[2]}</span>
                            <span className="block text-xs">{l.quantity && `${qty(Number(l.quantity))} asked · `}{known ? 'needs a price at central' : 'none at central'}</span>
                          </span>
                          <button onClick={() => remove(l.key)} aria-label="Remove it from the list" className="rounded-sm px-2 text-lg leading-none hover:bg-navy-50 hover:text-red-700">×</button>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              )}
            </ul>
            <div className="border-t border-navy-100 p-3">
              <label className="mb-3 block text-sm font-semibold">
                Note <span className="font-normal text-slate-500">(optional)</span>
                <input value={draft.note} maxLength={settings.max_note_length} onChange={(e) => update({ note: e.target.value })} className={`${field} py-2 text-sm`} />
              </label>
              <button onClick={() => setConfirming('send')} disabled={!canSend || busy} className={`w-full ${primaryButton}`}>
                {department ? `Release ${sending.length.toLocaleString('en-US')} line${sending.length === 1 ? '' : 's'} to ${department.name}` : 'Choose where it goes'}
              </button>
              {sending.some((l) => l.problem) && <p className="mt-2 text-sm text-red-600">Fix the lines marked in red first.</p>}
              {!sending.some((l) => l.problem) && sending.some((l) => l.blank) && <p className="mt-2 text-sm text-slate-500">Enter a quantity (or choose serial numbers) on every line.</p>}
              {serialGap && <p role="alert" className="mt-2 text-sm text-red-600">{department!.name} doesn’t track serial numbers. Remove the serial items from the list.</p>}
            </div>
          </div>
        </div>
      </div>

      <Modal open={confirming === 'send'} onClose={() => setConfirming(null)} title={`Release to ${department?.name ?? ''}?`}
        description={`${sending.length.toLocaleString('en-US')} line${sending.length === 1 ? '' : 's'}: ${summary}.${waiting.length ? ` ${waiting.length.toLocaleString('en-US')} that can’t be sent stay off.` : ''} Central’s stock goes down right away. A mistake is undone line by line with Reverse on Supply Out.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setConfirming(null)} className={secondaryButton}>Cancel</button>
          <button onClick={send} disabled={busy} className={primaryButton}>{busy ? 'Releasing…' : 'Release stock'}</button>
        </div>
      </Modal>
      <Modal open={!!picking} onClose={() => setPicking(null)} title="Choose serial numbers" description={`${byKey.get(picking ?? '')?.name ?? ''}: only the ones you tick are released.`}>
        {picking && (
          <SerialPicker
            available={(serials ?? []).filter((x) => byKey.get(picking)?.unit_ids.includes(x.unit_id))}
            selected={draft.lines.find((l) => l.key === picking)?.serial_ids ?? []}
            onChange={(ids) => setChosen(picking, ids)}
          />
        )}
        <div className="mt-4"><button onClick={() => setPicking(null)} className={primaryButton}>Done</button></div>
      </Modal>
      <Modal open={confirming === 'clear'} onClose={() => setConfirming(null)} title="Clear the list?" description={`This removes all ${lines.length.toLocaleString('en-US')} lines from the list. Nothing has been released, and stock doesn’t change.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setConfirming(null)} className={secondaryButton}>Cancel</button>
          <button onClick={() => { update({ lines: [] }); setConfirming(null) }} className="rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800">Clear list</button>
        </div>
      </Modal>
    </>
  )
}
