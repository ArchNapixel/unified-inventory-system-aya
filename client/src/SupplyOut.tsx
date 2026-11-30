import { useEffect, useState, type FormEvent } from 'react'
import { api, money, post, type Department, type Item, type Movement, type Unit } from './api'
import { ActionLink } from './ItemTable'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, secondaryButton, Toast } from './Modal'
import { canReverse, describe, MovementNote, ReverseButton, ReverseDialog } from './Reversal'
import { adjust, ordered, qty, stockText } from './units'

const close = () => { if (location.hash === '#/supply-out/new') location.hash = '#/supply-out' }

export default function SupplyOut({ releasing, isAdmin }: { releasing: boolean; isAdmin: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [items, setItems] = useState<Item[] | null>(null)
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [reversing, setReversing] = useState<Movement | null>(null)

  useEffect(() => {
    api<Movement[]>('/supply-out').then(setMovements, (e) => setError(e.message))
    api<Item[]>('/items').then(setItems, (e) => setError(e.message))
    api<Department[]>('/departments').then((d) => setDepartments(d.filter((x) => x.active)), (e) => setError(e.message))
  }, [])

  function onReleased(m: Movement) {
    setMovements((list) => [m, ...(list ?? [])])
    setItems((list) => list?.map((i) => (i.id === m.item_id ? adjust(i, m.unit_id, -m.quantity) : i)) ?? null)
    setDone(`Released ${qty(m.quantity)} ${m.unit?.name ?? ''} of ${m.item?.name ?? 'item'} to ${m.department?.name ?? 'department'}.`)
    close()
  }

  function onReversed(original: Movement) {
    setMovements((list) => list?.map((x) => (x.id === original.id ? original : x)) ?? null)
    setItems((list) => list?.map((i) => (i.id === original.item_id ? adjust(i, original.unit_id, original.quantity) : i)) ?? null)
    setDone(`Reversed the ${describe(original)}. The stock is back in the central inventory.`)
    setReversing(null)
  }

  const filter = useFilters({ q: '', place: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = movements?.filter((x) =>
    matches(f.q, x.item?.name, x.item?.product_code, x.note)
    && (!f.place || x.department?.name === f.place)
    && (!f.user || x.recorded_by?.username === f.user)
    && inDateRange(x.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 8 : 7

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Supply Out</h1>
        </div>
        <ActionLink href="#/supply-out/new" icon="M5 12h14">Release stock</ActionLink>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search releases', placeholder: 'Item, code or note' }}
        fields={[
          { key: 'place', label: 'Department', options: distinct(movements?.map((x) => x.department?.name) ?? []) },
          { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty out', 'Department', 'Note', 'Recorded by'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty out' ? 'text-right' : ''}`}>{h}</th>
              ))}
              {isAdmin && <th className={cell}><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((m) => {
              const at = new Date(m.created_at)
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={`${cell} font-bold`}>{m.item?.name ?? '—'}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{m.item?.product_code ?? '—'}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span></td>
                  <td className={cell}>{m.department?.name ?? '—'}</td>
                  <td className={`${cell} text-slate-600`}><MovementNote m={m} /></td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  {isAdmin && <td className={`${cell} text-right`}>{canReverse(m) && <ReverseButton onClick={() => setReversing(m)} />}</td>}
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : <>No stock released yet. <a href="#/supply-out/new" className="font-semibold text-blue-700 hover:underline">Release stock</a> when items go out to a department.</>}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['release', 'releases']} />}

      <Modal open={releasing} onClose={close} title="Release stock" description="Record stock going out. The item’s quantity goes down right away.">
        <ReleaseForm items={items} departments={departments} isAdmin={isAdmin} onReleased={onReleased} />
      </Modal>
      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
    </section>
  )
}

type FormProps = { items: Item[] | null; departments: Department[] | null; isAdmin: boolean; onReleased: (m: Movement) => void }

function ReleaseForm({ items, departments, isAdmin, onReleased }: FormProps) {
  const [itemId, setItemId] = useState('')
  const [unitId, setUnitId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = items?.find((i) => i.id === itemId)
  // A unit can be released when it has stock and a price (the server checks too).
  const releasable = (u: Unit) => u.stock > 0 && u.price !== null
  const unit = selected?.units.find((u) => u.id === unitId)

  function pickItem(id: string) {
    setItemId(id)
    // Preselect the unit when only one can be released.
    const choices = items?.find((i) => i.id === id)?.units.filter(releasable) ?? []
    setUnitId(choices.length === 1 ? choices[0].id : '')
  }

  async function release(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      onReleased(await post<Movement>('/supply-out', Object.fromEntries(new FormData(e.currentTarget))))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const missing = items?.length === 0
    ? <>There are no items to release yet. <a href="#/supply-in/new" className="font-semibold text-blue-700 hover:underline">Add an item</a> first.</>
    : departments?.length === 0
      ? isAdmin
        ? <>No departments yet. <a href="#/departments" className="font-semibold text-blue-700 hover:underline">Add a department</a> to release stock to.</>
        : <>No departments yet. Ask an admin to add the departments stock is released to.</>
      : null
  if (missing) {
    return (
      <div>
        <p className="mb-6 text-sm">{missing}</p>
        <button type="button" onClick={close} className={secondaryButton}>Close</button>
      </div>
    )
  }

  return (
    <form onSubmit={release}>
      <label className="mb-4 block text-sm font-semibold">
        Item
        <select required value={itemId} onChange={(e) => pickItem(e.target.value)} autoFocus className={field}>
          <option value="" disabled>{items ? 'Choose an item' : 'Loading items…'}</option>
          {items?.map((i) => (
            <option key={i.id} value={i.id} disabled={!i.units.some(releasable)}>
              {[i.name, i.product_code, `${stockText(i)} in stock`].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      </label>
      <div className="mb-4 grid gap-4 sm:grid-cols-[1fr_8rem]">
        <label className="block text-sm font-semibold">
          Unit
          <select name="unit_id" required value={unitId} onChange={(e) => setUnitId(e.target.value)} disabled={!selected} className={field}>
            <option value="" disabled>{selected ? 'Choose a unit' : 'Choose an item first'}</option>
            {selected && ordered(selected.units).map((u) => (
              <option key={u.id} value={u.id} disabled={!releasable(u)}>
                {[`${u.name}`, `${qty(u.stock)} in stock`, u.price === null ? 'needs price' : `${money(u.price)} each`].join(' · ')}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-semibold">
          Quantity
          <input name="quantity" type="number" min={unit?.decimals ? 0.001 : 1} max={unit?.stock} step={unit?.decimals ? 'any' : 1} inputMode={unit?.decimals ? 'decimal' : 'numeric'} required className={field} />
        </label>
      </div>
      <div className="mb-4">
        <label className="block text-sm font-semibold">
          Department
          <select name="department_id" required defaultValue="" className={field}>
            <option value="" disabled>{departments ? 'Choose a department' : 'Loading departments…'}</option>
            {departments?.map((d) => <option key={d.id} value={d.id}>{d.code ? `${d.name} (${d.code})` : d.name}</option>)}
          </select>
        </label>
      </div>
      <label className="mb-6 block text-sm font-semibold">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <textarea name="note" rows={2} className={field} />
      </label>

      {selected && <p className="-mt-3 mb-5 text-sm text-slate-500">{stockText(selected)} of {selected.name} in stock.{selected.units.some((u) => u.price === null) && ' Units without a price can’t be released yet.'}</p>}
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy || !items || !departments} className={primaryButton}>{busy ? 'Releasing…' : 'Release stock'}</button>
        <button type="button" onClick={close} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
