import { useEffect, useState } from 'react'
import { api, hasConsideration, post, productName, settings, type Department, type Item, useChanges } from './api'
import { type Draft, draftKey, empty, loadDraft } from './releaseDraft'
import SerialPicker, { type SerialRow } from './SerialPicker'
import { distinct, FilterBar, matches, useFilters } from './Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { inStock, qty } from './units'

// What central can release: one row per product and unit ("Faber-Castell Dust-Free Eraser · box"), the stock of every
// item (product code) of that brand + type added up. A serial item stays a row of its own, since its serial numbers
// belong to one item.
type Row = {
  key: string; groupKey: string; name: string; unit: string; brand: string; type: string
  codes: string[] // the product codes in it, oldest first (the order the stock is drawn in)
  unit_ids: string[] // the units that can be released (unpriced ones are left out)
  stock: number; decimals: boolean; tracked: boolean
  skipped: number // items of it whose unit has no price yet, so it can't be released
}

// The list being released (releaseDraft.ts) is kept in this browser per user. Quantities are checked against stock
// again here and by the server when sent.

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
  return [...rows.values()]
}

// Why a line can't be sent yet, or null when it's fine (or just not filled in yet: that only keeps Release disabled).
function lineProblem(row: Row | undefined, typed: string) {
  if (!row || row.stock <= 0) return 'No longer in stock. Remove it.'
  if (typed.trim() === '') return null
  const n = Number(typed)
  if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
  if (!row.decimals && n !== Math.trunc(n)) return `${row.unit} can’t be split. Enter a whole number.`
  if (n > row.stock) return `Only ${qty(row.stock)} ${row.unit} in stock.`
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

// Central → a department, many products at once. Choose the department first: each product then shows what it already
// has and its reorder level, so the quantity can be chosen. Pick products on the left, type the quantity of each on the
// right (stock is drawn from the oldest product code first), then send the whole list in one go: everything saves
// together or nothing does. Shown in a popup on Overall Inventory and Supply Out; closing it keeps the list (saved in the browser).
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
  const filter = useFilters({ q: '', brand: '', type: '', ready: '' })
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

  // Lines whose product has gone from central keep showing, with a note to remove them.
  const lines = draft.lines.map((l) => {
    const row = byKey.get(l.key)
    const chosen = l.serial_ids ?? []
    const here = new Set((serials ?? []).filter((x) => row?.unit_ids.includes(x.unit_id)).map((x) => x.id))
    const blank = row?.tracked ? chosen.length === 0 : l.quantity.trim() === ''
    const problem = !items ? null
      : row?.tracked ? (row.stock <= 0 ? 'No longer in stock. Remove it.' : serials && chosen.some((id) => !here.has(id)) ? 'Some serial numbers are no longer in stock. Choose again.' : null)
      : lineProblem(row, l.quantity)
    return { ...l, row, problem, blank }
  })
  const picked = new Set(draft.lines.map((l) => l.key))
  const stocked = rows.filter((r) => r.stock > 0)
  const shown = rows.filter((r) =>
    matches(f.q, r.name, r.brand, r.type, ...r.codes)
    && (!f.brand || r.brand === f.brand)
    && (!f.type || r.type === f.type)
    && (!f.ready || (f.ready === 'ready') === (r.stock > 0)))

  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))
  function add(row: Row) {
    setDone('')
    setDraft((d) => ({ ...d, lines: [...d.lines, { key: row.key, quantity: '', ...(row.tracked ? { serial_ids: [] } : {}) }] }))
    // Straight to its quantity box.
    setTimeout(() => document.querySelector<HTMLInputElement>(`[data-qty="${CSS.escape(row.key)}"]`)?.focus())
  }
  const setQuantity = (key: string, quantity: string) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, quantity } : l)) })
  const remove = (key: string) => update({ lines: draft.lines.filter((l) => l.key !== key) })
  const setChosen = (key: string, ids: string[]) => update({ lines: draft.lines.map((l) => (l.key === key ? { ...l, serial_ids: ids, quantity: String(ids.length) } : l)) })

  // Serial items can go only to a department that tracks serial numbers (the database refuses otherwise).
  const serialGap = !!department && lines.some((l) => l.row?.tracked) && !hasConsideration(department, 'serials')
  const ready = lines.length > 0 && !!department && !serialGap && lines.every((l) => !l.problem && !l.blank)
  const summary = totals(lines.map((l) => ({ row: l.row, quantity: l.row?.tracked ? String(l.serial_ids?.length ?? 0) : l.quantity })))

  async function send() {
    setBusy(true)
    setError('')
    try {
      await post('/supply-out', {
        department_id: draft.department_id,
        note: draft.note,
        lines: lines.map((l) => (l.row!.tracked ? { serial_ids: l.serial_ids } : { unit_ids: l.row!.unit_ids, quantity: Number(l.quantity) })),
        request_id: draft.request_id,
      })
      setDone(`Released ${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'} (${summary}) to ${department!.name}${draft.request_id ? '. Their request is done' : ''}.`)
      setDraft({ ...empty, department_id: draft.department_id })
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
    setConfirming(null)
  }

  const cell = 'px-3 py-2'
  // Sized so the popup fits a 1366×768 screen; each panel scrolls on its own.
  const panel = 'flex h-[calc(100vh-22rem)] min-h-64 flex-col rounded-lg border border-navy-900 bg-white'
  const codesText = (r: Row) => r.codes.slice(0, 3).join(', ') + (r.codes.length > 3 ? ` +${(r.codes.length - 3).toLocaleString('en-US')}` : '')
  // What the chosen department has of a row, and its reorder level (the item's own, else Settings').
  function atDepartment(r: Row) {
    if (!department || !there) return null
    const have = there.get(r.groupKey)
    const level = have?.low_level ?? settings.low_stock_level
    const low = (have?.quantity ?? 0) <= level
    return <span className={`block ${low ? 'text-amber-800' : 'text-slate-500'}`}>{department.name}: {have ? `${qty(have.quantity)} ${r.unit}` : 'none yet'} · reorder at {qty(level)}</span>
  }

  return (
    <>
      <Toast message={done} onClose={() => setDone('')} />
      {draft.request_id && (
        <p className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-700 bg-blue-50 px-4 py-2 text-sm text-blue-900">
          <span>Filling {department?.name ?? 'a department'}’s request. Change any quantity or remove lines central can’t send: releasing marks the request done.</span>
          <button onClick={() => update({ request_id: undefined })} className="font-semibold underline underline-offset-2">Stop filling it</button>
        </p>
      )}
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Products at central */}
        <div className="min-w-0">
          <FilterBar
            filter={filter}
            search={{ key: 'q', label: 'Search products', placeholder: 'Brand, type, name or product code' }}
            fields={[
              { key: 'brand', label: 'Brand', options: distinct(stocked.map((r) => r.brand)) },
              { key: 'type', label: 'Type', options: distinct(stocked.map((r) => r.type)) },
              { key: 'ready', label: 'Price', options: [['ready', 'Priced'], ['not', 'Needs price']] },
            ]}
          />
          <div className={panel}>
            <div className="border-b border-navy-100 px-3 py-2 text-sm text-slate-500">
              Showing {shown.length.toLocaleString('en-US')} of {rows.length.toLocaleString('en-US')} products in stock
              {!department && <span className="ml-2 font-semibold text-amber-800">Choose a department first</span>}
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {shown.map((r) => (
                <li key={r.key} className="flex items-center gap-3 border-t border-navy-100 px-3 py-2 first:border-t-0">
                  <div className="min-w-0 flex-1">
                    <span className="font-bold">{r.name}</span>
                    <span className="ml-2 text-slate-500">{r.unit}</span>
                    <span className="block text-slate-500"><span className="font-mono text-[13px]">{codesText(r)}</span> · {r.stock > 0 ? `${qty(r.stock)} ${r.unit} in stock` : 'none ready'}</span>
                    {r.skipped > 0 && <span className="block text-amber-800">{r.skipped.toLocaleString('en-US')} item{r.skipped === 1 ? '' : 's'} without a {r.unit} price, left out</span>}
                    {atDepartment(r)}
                  </div>
                  {r.stock <= 0
                    ? <span className="rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold whitespace-nowrap text-amber-800">Needs price</span>
                    : picked.has(r.key)
                      ? <span className="px-3 text-sm font-semibold whitespace-nowrap text-green-700">Added ✓</span>
                      : <button onClick={() => add(r)} disabled={!department || (r.tracked && !serials)} className="rounded-sm border border-blue-700 px-3 py-1.5 text-sm font-bold whitespace-nowrap text-blue-700 hover:bg-blue-50 disabled:border-slate-300 disabled:text-slate-400 disabled:hover:bg-transparent">+ Add</button>}
                </li>
              ))}
              {items && !shown.length && <li className="px-4 py-6 text-center text-slate-500">{stocked.length ? 'No products match these filters.' : 'Nothing is in stock at central.'}</li>}
              {!items && !error && <li className="px-4 py-6 text-center text-slate-500">Loading…</li>}
            </ul>
          </div>
          {isAdmin && rows.some((r) => r.stock <= 0 || r.skipped > 0) && (
            <p className="mt-2 text-sm text-slate-500">A unit is released once it has a price. <a href="#/inventory" className="font-semibold text-blue-700 hover:underline">Set prices in Overall Inventory</a>.</p>
          )}
        </div>

        {/* The list being released */}
        <div className="min-w-0">
          <label className="mb-3 block text-sm font-semibold">
            <span className="sr-only">Department</span>
            <select value={draft.department_id} onChange={(e) => update({ department_id: e.target.value })} className={`${field} mt-0 py-2 text-sm`}>
              <option value="">{departments ? 'Release to which department?' : 'Loading departments…'}</option>
              {departments?.map((d) => <option key={d.id} value={d.id}>{d.code ? `${d.name} (${d.code})` : d.name}</option>)}
            </select>
          </label>
          <div className={panel}>
            <div className="flex items-center justify-between gap-3 border-b border-navy-100 px-3 py-2 text-sm">
              <span className="font-semibold">{lines.length.toLocaleString('en-US')} line{lines.length === 1 ? '' : 's'}{summary && <span className="font-normal text-slate-500"> · {summary}</span>}</span>
              {lines.length > 0 && <button onClick={() => setConfirming('clear')} className="font-semibold text-red-700 hover:underline">Clear list</button>}
            </div>
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left text-sm">
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key} className="border-t border-navy-100 align-top first:border-t-0">
                      <td className={cell}>
                        <span className="font-bold">{l.row?.name ?? '…'}</span>
                        <span className="ml-2 text-slate-500">{l.row?.unit}</span>
                        {l.problem && <span role="alert" className="block text-xs text-red-600">{l.problem}</span>}
                      </td>
                      <td className={`${cell} whitespace-nowrap`}>
                        {l.row?.tracked ? (
                          <button onClick={() => setPicking(l.key)} className="rounded-sm border border-blue-700 px-3 py-1 font-bold text-blue-700 hover:bg-blue-50">
                            {qty(l.serial_ids?.length ?? 0)} of {qty((serials ?? []).filter((x) => l.row!.unit_ids.includes(x.unit_id)).length)} serials · Choose
                          </button>
                        ) : (
                          <label className="flex items-center gap-2">
                            <span className="sr-only">Quantity of {l.row?.name} in {l.row?.unit}</span>
                            <input
                              type="number" data-qty={l.key} value={l.quantity} onChange={(e) => setQuantity(l.key, e.target.value)} placeholder="Qty"
                              min={l.row?.decimals ? 0.001 : 1} max={Math.min(l.row?.stock ?? Infinity, settings.max_quantity)} onKeyDown={numberKeys} step={l.row?.decimals ? 'any' : 1} inputMode={l.row?.decimals ? 'decimal' : 'numeric'}
                              aria-invalid={!!l.problem}
                              className="w-20 rounded-sm border border-slate-400 px-2 py-1 text-right tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                            />
                            <button type="button" onClick={() => setQuantity(l.key, String(Math.min(l.row?.stock ?? 0, settings.max_quantity)))} disabled={!l.row || l.row.stock <= 0} title="Release all of it" className="text-slate-500 hover:text-blue-700 hover:underline disabled:no-underline">/ {l.row ? qty(l.row.stock) : '—'}</button>
                          </label>
                        )}
                      </td>
                      <td className={`${cell} text-right`}>
                        <button onClick={() => remove(l.key)} aria-label={`Remove ${l.row?.name ?? 'line'} ${l.row?.unit ?? ''}`} className="rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 hover:text-red-700">×</button>
                      </td>
                    </tr>
                  ))}
                  {!lines.length && <tr><td className="px-4 py-6 text-center text-slate-500">Nothing on the list yet. Choose a department, then click + Add on a product and type how many to release.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="border-t border-navy-100 p-3">
              <label className="mb-3 block text-sm font-semibold">
                Note <span className="font-normal text-slate-500">(optional)</span>
                <input value={draft.note} maxLength={settings.max_note_length} onChange={(e) => update({ note: e.target.value })} className={`${field} py-2 text-sm`} />
              </label>
              <button onClick={() => setConfirming('send')} disabled={!ready || busy} className={`w-full ${primaryButton}`}>
                {department ? `Release ${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'} to ${department.name}` : 'Choose a department to release to'}
              </button>
              {lines.some((l) => l.problem) && <p className="mt-2 text-sm text-red-600">Fix the lines marked in red first.</p>}
              {!lines.some((l) => l.problem) && lines.some((l) => l.blank) && <p className="mt-2 text-sm text-slate-500">Enter a quantity (or choose serial numbers) on every line.</p>}
              {serialGap && <p role="alert" className="mt-2 text-sm text-red-600">{department!.name} doesn’t track serial numbers. Remove the serial items from the list.</p>}
            </div>
          </div>
        </div>
      </div>

      <Modal open={confirming === 'send'} onClose={() => setConfirming(null)} title={`Release to ${department?.name ?? ''}?`}
        description={`${lines.length.toLocaleString('en-US')} line${lines.length === 1 ? '' : 's'}: ${summary}. Central’s stock goes down right away. A mistake is undone line by line with Reverse on Supply Out.`}>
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
