import { useEffect, useState } from 'react'
import { api, businessDay, hasConsideration, post, settings, type Department, useChanges } from '../../api'
import { distinct, FilterBar, matches, NoMatches, Pager, useFilters, usePage } from '../../Filters'
import Modal, { dangerButton, rowButton, secondaryButton, Toast } from '../../Modal'
import { qty } from '../../units'
import { ExpiryForm, expiryOf, expiryStyle, RowMenu, type StockRow } from '../school-supplies/SchoolSupplies'

// One row per product code (items of the same brand + type share a row on the Stock tab, but each has its own code).
// Its batches (expiry date + lot) stack inside the row, nearest expiry first; a batch holds the code's units of that
// date and lot, boxes and loose tablets together.
type Unit = { unit_id: string; unit: string; quantity: number; row: StockRow }
type Batch = { key: string; expires_on: string | null; lot_no: string | null; units: Unit[] }
type Group = { key: string; code: string | null; name: string; brand: string; type: string; category: string | null; batches: Batch[] }

type Status = 'expired' | 'soon' | 'ok' | 'none'
const statusOf = (b: Batch): Status => (b.expires_on ? expiryOf(b.expires_on) ?? 'ok' : 'none')
const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold'
const statusStyle: Record<Status, { label: string; badge: string; tint: string }> = {
  expired: { ...expiryStyle.expired, tint: 'bg-red-50' },
  soon: { ...expiryStyle.soon, tint: 'bg-amber-50' },
  ok: { label: 'OK', badge: `${pill} border-green-700 bg-green-50 text-green-800`, tint: '' },
  none: { label: 'Doesn’t expire', badge: `${pill} border-slate-500 bg-slate-50 text-slate-700`, tint: '' },
}
const statusRank: Record<Status, number> = { expired: 0, soon: 1, ok: 2, none: 3 }
const byExpiry = (a: Batch, b: Batch) => (a.expires_on ?? '9999-12-31').localeCompare(b.expires_on ?? '9999-12-31') || (a.lot_no ?? '').localeCompare(b.lot_no ?? '')

const fmt = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`
// Whole days from the business's today to `date`: negative once it has passed.
const daysLeft = (date: string) => Math.round((Date.parse(date) - Date.parse(businessDay())) / 86_400_000)
function daysText(date: string | null) {
  if (!date) return '—'
  const n = daysLeft(date)
  return n < 0 ? `Expired ${plural(-n, 'day', 'days')} ago` : n === 0 ? 'Expires today' : plural(n, 'day', 'days')
}
// ["4 bottle", "30 tablet"]: quantities added up per unit.
function totals(batches: Batch[]) {
  const sums = new Map<string, number>()
  for (const u of batches.flatMap((b) => b.units)) sums.set(u.unit, (sums.get(u.unit) ?? 0) + u.quantity)
  return [...sums].map(([unit, n]) => `${qty(n)} ${unit}`)
}
const and = (parts: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(parts)

// A row sorts by its nearest batch.
type SortKey = 'code' | 'medicine' | 'expiry' | 'lot' | 'status'
const sortValue: Record<SortKey, (g: Group) => string | number> = {
  code: (g) => g.code ?? '',
  medicine: (g) => `${g.type} ${g.brand}`,
  expiry: (g) => g.batches[0].expires_on ?? '9999-12-31', // no date last
  lot: (g) => g.batches[0].lot_no ?? '',
  status: (g) => statusRank[statusOf(g.batches[0])],
}

type Catalog = { categories: { id: string; name: string }[]; items: { category_id: string; type: { name: string } | null }[] }

function toGroups(stock: StockRow[], categoryOf: Map<string, string>): Group[] {
  const groups = new Map<string, Group>()
  for (const r of stock) for (const b of r.batches) {
    if (b.quantity <= 0) continue
    const key = b.code ?? r.name
    const g = groups.get(key) ?? {
      key, code: b.code, name: r.name, brand: r.item?.brand ?? '', type: r.item?.type ?? r.name,
      category: categoryOf.get((r.item?.type ?? '').toLowerCase()) ?? null, batches: [],
    }
    const batchKey = `${b.expires_on}|${b.lot_no}`
    let batch = g.batches.find((x) => x.key === batchKey)
    if (!batch) g.batches.push(batch = { key: batchKey, expires_on: b.expires_on, lot_no: b.lot_no, units: [] })
    batch.units.push({ unit_id: b.unit_id, unit: r.unit.name, quantity: b.quantity, row: r })
    groups.set(key, g)
  }
  for (const g of groups.values()) g.batches.sort(byExpiry)
  return [...groups.values()]
}

// Pharmacy's Expiry tracking: every batch on the shelf, soonest expiry first, so the top of the list is what to sell or
// pull next. Stock waiting in Receiving isn't dated yet: it shows up once it's received. `status`: the Status filter it
// opens with (the Expiring soon card opens it on 'expiring').
export default function ExpiryTracking({ departmentId, status = '' }: { departmentId: string; status?: string }) {
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [department, setDepartment] = useState<Department | null>(null)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [undoId, setUndoId] = useState<string | null>(null)
  const [dating, setDating] = useState<{ group: Group; batch: Batch } | null>(null)
  const [removing, setRemoving] = useState<{ group: Group; batch: Batch } | null>(null)
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'expiry', desc: false })
  const changes = useChanges()
  useEffect(() => {
    const fail = (e: Error) => setError(e.message)
    api<StockRow[]>(`/departments/${departmentId}/stock`).then(setStock, fail)
    api<Catalog>(`/departments/${departmentId}/catalog`).then(setCatalog, fail)
  }, [departmentId, changes])
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === departmentId) ?? null), (e) => setError(e.message))
  }, [departmentId])
  const lots = hasConsideration(department, 'lots')
  const departmentName = department?.name ?? 'this department'

  const categoryOf = new Map((catalog?.items ?? []).flatMap((i) => {
    const c = catalog!.categories.find((x) => x.id === i.category_id)
    return i.type && c ? [[i.type.name.toLowerCase(), c.name] as const] : []
  }))
  const groups = stock && toGroups(stock, categoryOf)
  const allBatches = groups?.flatMap((g) => g.batches) ?? []

  const filter = useFilters({ q: '', status, category: '', brand: '', unit: '', from: '', to: '' })
  const { filters: f, clear } = filter
  // Status, unit and expiry date pick batches; a row shows with the batches that match, and goes when none do.
  const batchShown = (b: Batch) =>
    (!f.status || (f.status === 'expiring' ? statusOf(b) === 'expired' || statusOf(b) === 'soon' : statusOf(b) === f.status))
    && (!f.unit || b.units.some((u) => u.unit === f.unit))
    && (!f.from || (!!b.expires_on && b.expires_on >= f.from))
    && (!f.to || (!!b.expires_on && b.expires_on <= f.to))
  const shown = groups
    ?.filter((g) => matches(f.q, g.code, g.name, g.brand, g.type, ...(lots ? g.batches.map((b) => b.lot_no) : []))
      && (!f.category || g.category === f.category)
      && (!f.brand || g.brand === f.brand))
    .map((g) => ({ ...g, batches: g.batches.filter(batchShown) }))
    .filter((g) => g.batches.length)
    .sort((a, b) => {
      const [x, y] = [sortValue[sort.key](a), sortValue[sort.key](b)]
      const c = typeof x === 'number' ? x - (y as number) : x.localeCompare(y as string)
      return (sort.desc ? -c : c) || String(sortValue.expiry(a)).localeCompare(String(sortValue.expiry(b))) || a.name.localeCompare(b.name)
    })
  const page = usePage(shown, { f, sort })

  async function undo() {
    const id = undoId!
    setUndoId(null)
    setDone('')
    try {
      await post(`/departments/${departmentId}/undo`, { entry_ids: [id], reason: 'Undone right after recording' })
      setDone('Undone. The stock is back as it was.')
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const finished = (message: string, id?: string) => { setDating(null); setRemoving(null); setError(''); setUndoId(id ?? null); setDone(message) }

  const cards: [label: string, view: string, batches: Batch[]][] = [
    ['Expired', 'expired', allBatches.filter((b) => statusOf(b) === 'expired')],
    ['Expires soon', 'soon', allBatches.filter((b) => statusOf(b) === 'soon')],
    ['Batches tracked', '', allBatches],
  ]
  const cell = 'px-3 py-2'
  const line = 'flex min-h-8 items-center' // one batch's line in a stacked cell; every column's lines line up
  const focus = 'focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'
  const sortHead = (key: SortKey, label: string) => (
    <th aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined} className={cell}>
      <button onClick={() => setSort((s) => ({ key, desc: s.key === key && !s.desc }))} className={`inline-flex items-center gap-1 rounded-sm font-bold hover:underline ${focus}`}>
        {label}
        <svg aria-hidden viewBox="0 0 24 24" className={`size-3.5 fill-none stroke-current stroke-2 ${sort.key === key ? '' : 'opacity-30'} ${sort.key === key && sort.desc ? 'rotate-180' : ''}`}><path d="m6 15 6-6 6 6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </th>
  )
  const cols = 6 + (lots ? 1 : 0)
  const removingWhat = removing ? and(totals([removing.batch])) : ''

  return (
    <>
      <Toast message={done} onClose={() => { setDone(''); setUndoId(null) }} action={undoId ? { label: 'Undo', onClick: () => void undo() } : undefined} />
      <p className="mb-3 text-sm text-slate-600">
        Every batch on the shelf, soonest expiry first. “Expires soon” is within {plural(settings.expiry_warn_days, 'day', 'days')} (Settings).
        Expired stock can’t be sold or used: remove it here. Stock waiting in Receiving shows up once it’s received.
      </p>

      <div role="group" aria-label="Expiry views" className="mb-3 grid gap-3 sm:grid-cols-3">
        {cards.map(([label, view, batches]) => (
          <button
            key={label}
            onClick={() => filter.setFilters((x) => ({ ...x, status: view }))}
            aria-pressed={f.status === view}
            className={`rounded-lg border border-navy-100 bg-white px-4 py-2 text-left hover:border-slate-400 aria-pressed:border-navy-900 ${focus}`}
          >
            <span className="block text-sm text-slate-500">{label}</span>
            <span className={`block font-display text-2xl font-bold tabular-nums ${view === 'expired' && batches.length ? 'text-red-700' : ''}`}>{groups ? plural(batches.length, 'batch', 'batches') : '…'}</span>
            <span className="block text-sm text-slate-600 tabular-nums">{groups ? totals(batches).join(' · ') || 'None' : ''}</span>
          </button>
        ))}
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search batches', placeholder: lots ? 'Code, name, brand, type or lot' : 'Code, name, brand or type' }}
        fields={[
          { key: 'status', label: 'Status', options: [['expiring', 'Expired or expiring soon'], ['expired', 'Expired'], ['soon', 'Expires soon'], ['ok', 'OK'], ['none', 'Doesn’t expire']] },
          { key: 'category', label: 'Category', options: distinct(groups?.map((g) => g.category) ?? []) },
          { key: 'brand', label: 'Brand', options: distinct(groups?.map((g) => g.brand) ?? []) },
          { key: 'unit', label: 'Unit', options: distinct(allBatches.flatMap((b) => b.units.map((u) => u.unit))) },
          { from: 'from', to: 'to', label: 'Expiry date' },
        ]}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr className="h-9">
              {sortHead('code', 'Product code')}
              {sortHead('medicine', 'Medicine')}
              {sortHead('expiry', 'Expiry date')}
              <th className={`${cell} font-bold`}>Days left</th>
              {lots && sortHead('lot', 'Lot')}
              {sortHead('status', 'Status')}
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((g) => (
              <tr key={g.key} className={`border-t border-navy-100 align-top ${statusStyle[statusOf(g.batches[0])].tint}`}>
                <td className={`${cell} font-mono text-xs whitespace-nowrap`}><div className={line}>{g.code ?? '—'}</div></td>
                <td className={cell}>
                  <div className={`${line} font-bold`}>{g.type}</div>
                  {g.brand && <div className="text-slate-500">{g.brand}</div>}
                </td>
                <td className={`${cell} whitespace-nowrap tabular-nums`}>{g.batches.map((b) => <div key={b.key} className={line}>{b.expires_on ?? '—'}</div>)}</td>
                <td className={`${cell} whitespace-nowrap tabular-nums`}>
                  {g.batches.map((b) => <div key={b.key} className={`${line} ${statusOf(b) === 'expired' ? 'font-semibold text-red-700' : ''}`}>{daysText(b.expires_on)}</div>)}
                </td>
                {lots && <td className={`${cell} whitespace-nowrap`}>{g.batches.map((b) => <div key={b.key} className={line}>{b.lot_no ?? '—'}</div>)}</td>}
                <td className={`${cell} whitespace-nowrap`}>
                  {g.batches.map((b) => { const s = statusStyle[statusOf(b)]; return <div key={b.key} className={line}><span className={s.badge}>{s.label}</span></div> })}
                </td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {/* Every batch is dated in Receiving, so correcting a date is rare: it sits behind ⋮. */}
                  {g.batches.map((b) => (
                    <div key={b.key} className={`${line} justify-end gap-1`}>
                      {statusOf(b) === 'expired' && <button onClick={() => setRemoving({ group: g, batch: b })} className={`${rowButton} py-1 text-red-700`}>Remove expired</button>}
                      <RowMenu
                        label={`${g.name}, ${b.expires_on ?? 'no expiry date'}${b.lot_no ? `, lot ${b.lot_no}` : ''}`}
                        items={[{ text: 'Correct expiry', onClick: () => setDating({ group: g, batch: b }), title: 'Correct this batch’s expiry date or lot, or date part of it' }]}
                      />
                    </div>
                  ))}
                </td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr><td colSpan={cols} className="px-4 py-6 text-center text-slate-500">{groups?.length ? <NoMatches onClear={clear} /> : 'Nothing on the shelf yet. Stock shows up here once it’s received.'}</td></tr>
            )}
            {!groups && !error && <tr><td colSpan={cols} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {groups && <Pager pager={page} total={groups.length} noun={['product code', 'product codes']} />}

      <Modal open={!!dating} onClose={() => setDating(null)} title={`Correct expiry: ${dating?.group.name ?? ''}`} description="Correct this batch’s expiry date or lot. Date part of it to split it.">
        {dating && (
          <ExpiryForm
            departmentId={departmentId} departmentName={departmentName} lots={lots}
            rows={[...new Set(dating.batch.units.map((u) => u.row))]}
            start={{ unit_id: dating.batch.units[0].unit_id, expires_on: dating.batch.expires_on, lot_no: dating.batch.lot_no }}
            onDone={(message, ids) => finished(message, ids?.[0])} onCancel={() => setDating(null)}
          />
        )}
      </Modal>
      <Modal
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Remove expired ${removing?.group.name ?? ''}`}
        description={removing ? `${removingWhat}${removing.group.code ? ` of ${removing.group.code}` : ''}, expired ${removing.batch.expires_on}${removing.batch.lot_no ? `, lot ${removing.batch.lot_no}` : ''}.` : ''}
      >
        {removing && (
          <RemoveForm
            departmentId={departmentId} batch={removing.batch} onCancel={() => setRemoving(null)}
            onDone={(id) => finished(`Removed ${removingWhat} of expired ${removing.group.name} from ${departmentName}.`, id)}
            note={`All of it is recorded as Used with the note “Expired, removed from shelf” and leaves ${departmentName}. It shows in History, where it can be undone.`}
          />
        )}
      </Modal>
    </>
  )
}

// Confirms taking an expired batch off the shelf. Cancel is focused first, so Enter never removes by accident.
function RemoveForm({ departmentId, batch, note, onDone, onCancel }: { departmentId: string; batch: Batch; note: string; onDone: (id: string) => void; onCancel: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const { id } = await post<{ id: string }>(`/departments/${departmentId}/expired`, { unit_ids: batch.units.map((u) => u.unit_id), expires_on: batch.expires_on, lot_no: batch.lot_no })
      onDone(id)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <>
      <p className="mb-5 text-sm text-slate-600">{note}</p>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onCancel} autoFocus className={secondaryButton}>Cancel</button>
        <button type="button" onClick={() => void remove()} disabled={busy} className={dangerButton}>{busy ? 'Removing…' : 'Remove expired stock'}</button>
      </div>
    </>
  )
}
