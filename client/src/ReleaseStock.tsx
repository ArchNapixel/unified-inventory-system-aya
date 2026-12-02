import { useEffect, useState } from 'react'
import { api, hasConsideration, post, savedSession, settings, type Department, type Item, type Unit, useChanges } from './api'
import SerialPicker, { type SerialRow } from './SerialPicker'
import { distinct, FilterBar, matches, useFilters } from './Filters'
import Modal, { field, numberKeys, primaryButton, secondaryButton, Toast } from './Modal'
import { inStock, missingSetup, ordered, qty, stockText } from './units'

// One unit of one item on the list. `quantity` is what's typed, so a half-typed number isn't lost.
// A serial item's line carries the serial numbers chosen (`serial_ids`); its quantity is their count.
type Line = { item_id: string; unit_id: string; quantity: string; serial_ids?: string[] }
type Draft = { department_id: string; note: string; lines: Line[] }
const empty: Draft = { department_id: '', note: '', lines: [] }

// The list is kept in this browser per user, so a reload or a closed tab doesn't lose hundreds of picked lines.
// Quantities are checked against stock again here and by the server when sent.
const draftKey = () => `release-list:${savedSession()?.username ?? ''}`
const loadDraft = (): Draft => ({ ...empty, ...JSON.parse(localStorage.getItem(draftKey()) ?? 'null') })

// Why a line can't be sent yet, or null when it's fine.
function lineProblem(unit: Unit | undefined, typed: string) {
  if (!unit || unit.stock <= 0) return 'No longer in stock. Remove it.'
  const n = Number(typed)
  if (typed.trim() === '' || !Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
  if (!unit.decimals && n !== Math.trunc(n)) return `${unit.name} can’t be split. Enter a whole number.`
  if (n > unit.stock) return `Only ${qty(unit.stock)} ${unit.name} in stock.`
  if (n > settings.max_quantity) return `Release up to ${qty(settings.max_quantity)} at a time (Settings).`
  if (Number(n.toFixed(3)) !== n) return 'Use at most 3 decimal places.'
  return null
}

// "215 box · 40 ream": the list's total per unit name.
function totals(lines: { unit?: Unit; quantity: string }[]) {
  const sums = new Map<string, number>()
  for (const l of lines) if (l.unit) sums.set(l.unit.name, (sums.get(l.unit.name) ?? 0) + (Number(l.quantity) || 0))
  return [...sums].map(([name, n]) => `${qty(n)} ${name}`).join(' · ')
}

// Central → a department, many items at once: pick items on the left (each comes in with all its stock), adjust
// quantities on the right, then send the whole list in one go. Everything saves together or nothing does.
// Shown in Overall Inventory's Release stock popup; closing it keeps the list (saved in the browser).
export default function ReleaseStock({ isAdmin }: { isAdmin: boolean }) {
  const [items, setItems] = useState<Item[] | null>(null)
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const [draft, setDraft] = useState(loadDraft)
  const [confirming, setConfirming] = useState<'send' | 'clear' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [serials, setSerials] = useState<SerialRow[] | null>(null) // central's in-stock serial numbers
  const [picking, setPicking] = useState<string | null>(null) // the unit whose serial numbers are being chosen
  const filter = useFilters({ q: '', brand: '', type: '', ready: '' })
  const f = filter.filters

  const changes = useChanges()
  useEffect(() => {
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<SerialRow[]>('/serials').then(setSerials, (e) => setError(e.message))
    api<Department[]>('/departments').then((d) => setDepartments(d.filter((x) => x.active)), (e) => setError(e.message))
  }, [changes])
  useEffect(() => { localStorage.setItem(draftKey(), JSON.stringify(draft)) }, [draft])

  const byItem = new Map(items?.map((i) => [i.id, i]))
  // Lines whose item was deleted meanwhile are dropped; the rest carry their unit as it is now.
  const lines = draft.lines.filter((l) => !items || byItem.has(l.item_id)).map((l) => {
    const item = byItem.get(l.item_id)
    const unit = item?.units.find((u) => u.id === l.unit_id)
    const here = new Set((serials ?? []).filter((x) => x.unit_id === l.unit_id).map((x) => x.id))
    const problem = !items ? null
      : item?.has_serials ? (!l.serial_ids?.length ? 'Choose at least one serial number.'
        : serials && l.serial_ids.some((id) => !here.has(id)) ? 'Some serial numbers are no longer in stock. Choose again.' : null)
      : lineProblem(unit, l.quantity)
    return { ...l, item, unit, problem, tracked: !!item?.has_serials }
  })
  const picked = new Set(draft.lines.map((l) => l.unit_id))
  const department = departments?.find((d) => d.id === draft.department_id)

  const stocked = items?.filter(inStock) ?? []
  const shown = stocked.filter((i) =>
    matches(f.q, i.product_code, i.name)
    && (!f.brand || i.brand === f.brand)
    && (!f.type || i.type === f.type)
    && (!f.ready || (f.ready === 'ready') === !missingSetup(i).length))
  const fullyAdded = (i: Item) => i.units.every((u) => u.stock <= 0 || picked.has(u.id))
  const addable = (i: Item) => !missingSetup(i).length && !fullyAdded(i)

  const update = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }))
  // Adds every unit of the items that has stock, at its full stock (up to the largest quantity per entry in Settings);
  // units already on the list stay as they are.
  function add(list: Item[]) {
    setDone('')
    setDraft((d) => {
      const have = new Set(d.lines.map((l) => l.unit_id))
      const extra = list.filter((i) => !missingSetup(i).length && (!i.has_serials || serials)).flatMap((i) =>
        ordered(i.units).filter((u) => u.stock > 0 && !have.has(u.id)).map((u) => {
          if (!i.has_serials) return { item_id: i.id, unit_id: u.id, quantity: String(Math.min(u.stock, settings.max_quantity)) }
          const ids = serials!.filter((x) => x.unit_id === u.id).map((x) => x.id) // every serial, to lower by choosing
          return { item_id: i.id, unit_id: u.id, quantity: String(ids.length), serial_ids: ids }
        }))
      return { ...d, lines: [...d.lines, ...extra] }
    })
  }
  const setQuantity = (unitId: string, quantity: string) => update({ lines: draft.lines.map((l) => (l.unit_id === unitId ? { ...l, quantity } : l)) })
  const remove = (unitId: string) => update({ lines: draft.lines.filter((l) => l.unit_id !== unitId) })

  // Serial items can go only to a department that tracks serial numbers (the database refuses otherwise).
  const serialGap = !!department && lines.some((l) => l.tracked) && !hasConsideration(department, 'serials')
  const setSerials_ = (unitId: string, ids: string[]) => update({ lines: draft.lines.map((l) => (l.unit_id === unitId ? { ...l, serial_ids: ids, quantity: String(ids.length) } : l)) })
  const ready = lines.length > 0 && !!department && !serialGap && lines.every((l) => !l.problem)
  const summary = totals(lines)

  async function send() {
    setBusy(true)
    setError('')
    try {
      const { count } = await post<{ count: number }>('/supply-out', {
        department_id: draft.department_id,
        note: draft.note,
        lines: lines.map((l) => (l.tracked ? { serial_ids: l.serial_ids } : { unit_id: l.unit_id, quantity: Number(l.quantity) })),
      })
      setDone(`Released ${count.toLocaleString('en-US')} line${count === 1 ? '' : 's'} (${summary}) to ${department!.name}.`)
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

  return (
    <>
      <p className="-mt-5 mb-4 text-sm"><a href="#/supply-out" className="font-semibold text-blue-700 hover:underline">See past releases on Supply Out</a></p>
      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Items at central */}
        <div className="min-w-0">
          <FilterBar
            filter={filter}
            search={{ key: 'q', label: 'Search items', placeholder: 'Product code or name' }}
            fields={[
              { key: 'brand', label: 'Brand', options: distinct(stocked.map((i) => i.brand)) },
              { key: 'type', label: 'Type', options: distinct(stocked.map((i) => i.type)) },
              { key: 'ready', label: 'Ready', options: [['ready', 'Ready to release'], ['not', 'Not ready']] },
            ]}
          />
          <div className={panel}>
            <div className="flex items-center justify-between gap-3 border-b border-navy-100 px-3 py-2 text-sm">
              <span className="text-slate-500">Showing {shown.length.toLocaleString('en-US')} of {stocked.length.toLocaleString('en-US')} items in stock</span>
              <button onClick={() => add(shown)} disabled={!shown.some(addable)} className="font-semibold text-blue-700 hover:underline disabled:text-slate-400 disabled:no-underline">
                Add all shown ({shown.filter(addable).length.toLocaleString('en-US')})
              </button>
            </div>
            <ul className="flex-1 overflow-y-auto text-sm">
              {shown.map((i) => {
                const missing = missingSetup(i)
                return (
                  <li key={i.id} className="flex items-center gap-3 border-t border-navy-100 px-3 py-2 first:border-t-0">
                    <div className="min-w-0 flex-1">
                      <span className="mr-2 font-mono text-[13px] text-slate-500">{i.product_code ?? '—'}</span>
                      <span className="font-bold">{i.name}</span>
                      <span className="block text-slate-500">{stockText(i)}</span>
                    </div>
                    {missing.length
                      ? <span title={`Set ${missing.join(', ')} first`} className="rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold whitespace-nowrap text-amber-800">Not ready</span>
                      : fullyAdded(i)
                        ? <span className="px-3 text-sm font-semibold whitespace-nowrap text-green-700">Added ✓</span>
                        : <button onClick={() => add([i])} className="rounded-sm border border-blue-700 px-3 py-1.5 text-sm font-bold whitespace-nowrap text-blue-700 hover:bg-blue-50">+ Add</button>}
                  </li>
                )
              })}
              {items && !shown.length && <li className="px-4 py-6 text-center text-slate-500">{stocked.length ? 'No items match these filters.' : 'Nothing is in stock at central.'}</li>}
              {!items && !error && <li className="px-4 py-6 text-center text-slate-500">Loading…</li>}
            </ul>
          </div>
          {isAdmin && stocked.some((i) => missingSetup(i).length) && (
            <p className="mt-2 text-sm text-slate-500">Not ready items need every unit’s price and what each pack holds. <a href="#/inventory" className="font-semibold text-blue-700 hover:underline">Set them in Overall Inventory</a>.</p>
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
                    <tr key={l.unit_id} className="border-t border-navy-100 align-top first:border-t-0">
                      <td className={cell}>
                        <span className="mr-2 font-mono text-[13px] text-slate-500">{l.item?.product_code ?? '—'}</span>
                        <span className="font-bold">{l.item?.name ?? '…'}</span>
                        {l.problem && <span role="alert" className="block text-xs text-red-600">{l.problem}</span>}
                      </td>
                      <td className={`${cell} whitespace-nowrap`}>
                        {l.tracked ? (
                          <button onClick={() => setPicking(l.unit_id)} className="rounded-sm border border-blue-700 px-3 py-1 font-bold text-blue-700 hover:bg-blue-50">
                            {qty(l.serial_ids?.length ?? 0)} of {qty((serials ?? []).filter((x) => x.unit_id === l.unit_id).length)} serials · Choose
                          </button>
                        ) : (
                        <label className="flex items-center gap-2">
                          <span className="sr-only">Quantity of {l.item?.name} in {l.unit?.name}</span>
                          <input
                            type="number" value={l.quantity} onChange={(e) => setQuantity(l.unit_id, e.target.value)}
                            min={l.unit?.decimals ? 0.001 : 1} max={Math.min(l.unit?.stock ?? Infinity, settings.max_quantity)} onKeyDown={numberKeys} step={l.unit?.decimals ? 'any' : 1} inputMode={l.unit?.decimals ? 'decimal' : 'numeric'}
                            aria-invalid={!!l.problem}
                            className="w-20 rounded-sm border border-slate-400 px-2 py-1 text-right tabular-nums outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200 aria-invalid:border-red-600"
                          />
                          <span className="text-slate-500">/ {l.unit ? `${qty(l.unit.stock)} ${l.unit.name}` : '—'}</span>
                        </label>
                        )}
                      </td>
                      <td className={`${cell} text-right`}>
                        <button onClick={() => remove(l.unit_id)} aria-label={`Remove ${l.item?.name ?? 'line'} ${l.unit?.name ?? ''}`} className="rounded-sm px-2 text-lg leading-none text-slate-500 hover:bg-navy-50 hover:text-red-700">×</button>
                      </td>
                    </tr>
                  ))}
                  {!lines.length && <tr><td className="px-4 py-6 text-center text-slate-500">Nothing on the list yet. Click + Add on an item: it comes in with all of its stock, and you can lower the quantity here.</td></tr>}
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
              {serialGap && <p role="alert" className="mt-2 text-sm text-red-600">{department!.name} doesn’t track serial numbers. Turn on “Serial numbers” for it in Edit department, or remove the serial items from the list.</p>}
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
      <Modal open={!!picking} onClose={() => setPicking(null)} title="Choose serial numbers" description={`${lines.find((l) => l.unit_id === picking)?.item?.name ?? ''}: only the ones you tick are released.`}>
        {picking && (
          <SerialPicker
            available={(serials ?? []).filter((x) => x.unit_id === picking)}
            selected={draft.lines.find((l) => l.unit_id === picking)?.serial_ids ?? []}
            onChange={(ids) => setSerials_(picking, ids)}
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
