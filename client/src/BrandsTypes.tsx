import { useEffect, useState, type FormEvent } from 'react'
import { api, money, post, settings, type ListEntry, type MergeRow, useChanges } from './api'
import { distinct, FilterBar, inDateRange, matches, Pager, Tabs, useFilters, usePage } from './Filters'
import Modal, { ConfirmDelete, field, primaryButton, rowButton, secondaryButton, Toast } from './Modal'
import { qty } from './units'

type List = 'brands' | 'types'
const nouns = { brands: ['brand', 'brands'], types: ['type', 'types'] } as const

// Admins keep the brand and type lists clean: rename, merge duplicates, switch off names no longer carried, delete
// unused ones. Encoders add names by typing them in Add item; "Created" shows what's new so duplicates get merged.
export default function BrandsTypes() {
  const [tab, setTab] = useState<List>('brands')
  return (
    <section>
      <h1 className="mb-3 font-display text-2xl font-bold">Brands &amp; Types</h1>
      <div className="mb-3"><Tabs tabs={[['brands', 'Brands'], ['types', 'Types']]} active={tab} onChange={setTab} /></div>
      <Entries key={tab} list={tab} />
    </section>
  )
}

function Entries({ list }: { list: List }) {
  const [one, many] = nouns[list]
  const [rows, setRows] = useState<ListEntry[] | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [merging, setMerging] = useState<ListEntry | null>(null)
  const [deleting, setDeleting] = useState<ListEntry | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const filter = useFilters({ q: '', status: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter

  const changes = useChanges()
  useEffect(() => {
    api<ListEntry[]>(`/${list}`).then(setRows, (e) => setError(e.message))
  }, [list, changes])

  async function run(request: Promise<unknown>, message: string) {
    try {
      await request
      setDone(message)
      setError('')
      return true
    } catch (err) {
      setError((err as Error).message)
      return false
    }
  }

  async function rename(e: FormEvent) {
    e.preventDefault()
    const r = renaming!
    if (await run(api(`/${list}/${r.id}`, { method: 'PATCH', body: JSON.stringify({ name: r.name }) }), `Renamed to “${r.name.trim()}”. Its items show the new name.`)) setRenaming(null)
  }

  const shown = rows?.filter((r) =>
    matches(f.q, r.name)
    && (!f.status || (f.status === 'active') === r.active)
    && (!f.user || r.created_by === f.user)
    && inDateRange(r.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const action = 'font-semibold text-blue-700 hover:underline'
  const cols = 6

  return (
    <>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: `Search ${many}`, placeholder: `Search ${many}` }}
        fields={[
          { key: 'status', label: 'Status', options: [['active', 'Active'], ['inactive', 'Inactive']] },
          { key: 'user', label: 'Created by', options: distinct(rows?.map((r) => r.created_by) ?? []) },
          { from: 'from', to: 'to', label: 'Created' },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} text-right font-bold`}>Items</th>
              <th className={`${cell} font-bold`}>Status</th>
              <th className={`${cell} font-bold`}>Created by</th>
              <th className={`${cell} font-bold`}>Created</th>
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((r) => (
              <tr key={r.id} className={`border-t border-navy-100 even:bg-navy-50/60 ${r.active ? '' : 'text-slate-500'}`}>
                <td className={`${cell} font-bold`}>
                  {renaming?.id === r.id ? (
                    <form onSubmit={rename} className="-my-1 flex gap-2">
                      <input
                        aria-label={`New name for ${r.name}`}
                        value={renaming.name}
                        onChange={(e) => setRenaming({ id: r.id, name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null) }}
                        required autoFocus maxLength={settings.max_name_length}
                        className={`${field.replace('mt-1.5 ', '')} py-1.5`}
                      />
                      <button className={`${rowButton} text-blue-700`}>Save</button>
                      <button type="button" onClick={() => setRenaming(null)} className={rowButton}>Cancel</button>
                    </form>
                  ) : r.name}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{r.items.toLocaleString('en-US')}</td>
                <td className={cell}>
                  {r.active
                    ? <span className="rounded-sm border border-blue-700 bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-800">Active</span>
                    : <span className="rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">Inactive</span>}
                </td>
                <td className={cell}>{r.created_by ?? '—'}</td>
                <td className={`${cell} whitespace-nowrap tabular-nums`}>{new Date(r.created_at).toLocaleDateString('en-CA')}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  <div className="-my-2 flex justify-end gap-2">
                    <button onClick={() => setRenaming({ id: r.id, name: r.name })} className={`${rowButton} text-blue-700`}>Rename</button>
                    <button onClick={() => setMerging(r)} className={`${rowButton} text-blue-700`}>Merge</button>
                    <button
                      onClick={() => run(api(`/${list}/${r.id}`, { method: 'PATCH', body: JSON.stringify({ active: !r.active }) }), `${r.active ? 'Deactivated' : 'Reactivated'} “${r.name}”.`)}
                      className={`${rowButton} text-blue-700`}
                    >{r.active ? 'Deactivate' : 'Reactivate'}</button>
                    {r.items === 0 && <button onClick={() => setDeleting(r)} className={`${rowButton} text-red-700`}>Delete</button>}
                  </div>
                </td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={cols} className="px-4 py-6 text-center text-slate-500">
                  {rows?.length
                    ? <>No {many} match these filters. <button onClick={clear} className={action}>Clear filters</button></>
                    : <>No {many} yet. They appear here as items are added.</>}
                </td>
              </tr>
            )}
            {!rows && !error && <tr><td colSpan={cols} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {rows && <Pager pager={page} total={rows.length} noun={[one, many]} />}

      <Modal open={merging !== null} onClose={() => setMerging(null)} title={`Merge “${merging?.name}”`} wide
        description={`Moves every item of this ${one} onto another ${one} and removes this one. Items take the target group’s prices and pack contents.`}>
        {merging && <MergeForm list={list} source={merging} targets={(rows ?? []).filter((r) => r.active && r.id !== merging.id)}
          onCancel={() => setMerging(null)}
          onMerge={async (target) => {
            if (await run(post(`/${list}/${merging.id}/merge`, { into: target.id }), `Merged “${merging.name}” into “${target.name}”.`)) setMerging(null)
          }} />}
      </Modal>
      <ConfirmDelete name={deleting?.name} noun={one} onClose={() => setDeleting(null)}
        onConfirm={() => { const d = deleting!; setDeleting(null); void run(api(`/${list}/${d.id}`, { method: 'DELETE' }), `Deleted “${d.name}”.`) }} />
    </>
  )
}

const priceText = (p: number | null) => (p === null ? 'no price' : money(Number(p)))
const contentsText = (n: number | null, unit: string | null) => (n === null || !unit ? 'not set' : `${qty(Number(n))} ${unit}`)
const same = (a: number | null, b: number | null) => (a === null ? b === null : b !== null && Number(a) === Number(b))

// Pick the target, see each affected unit's price and pack contents before and after, then merge.
function MergeForm({ list, source, targets, onCancel, onMerge }: { list: List; source: ListEntry; targets: ListEntry[]; onCancel: () => void; onMerge: (target: ListEntry) => Promise<void> }) {
  const one = nouns[list][0]
  const [targetId, setTargetId] = useState('')
  // The preview belongs to the target it was loaded for; picking another target shows "Checking…" until its own arrives.
  const [loaded, setLoaded] = useState<{ id: string; rows?: MergeRow[]; error?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const target = targets.find((t) => t.id === targetId)
  const current = loaded?.id === targetId ? loaded : null
  const preview = current?.rows ?? null
  const error = current?.error ?? ''

  useEffect(() => {
    if (!targetId) return
    let live = true
    api<MergeRow[]>(`/${list}/${source.id}/merge-preview?into=${targetId}`).then(
      (rows) => live && setLoaded({ id: targetId, rows }),
      (e) => live && setLoaded({ id: targetId, error: e.message }))
    return () => { live = false }
  }, [list, source.id, targetId])

  const changed = preview?.filter((r) => !same(r.price, r.new_price) || !same(r.contains, r.new_contains) || r.inner_unit !== r.new_inner_unit) ?? []
  const cell = 'px-3 py-2'

  return (
    <>
      <label className="block text-sm font-semibold">
        Merge into
        <select value={targetId} onChange={(e) => setTargetId(e.target.value)} className={field}>
          <option value="">Choose a {one}…</option>
          {targets.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.items.toLocaleString('en-US')} items)</option>)}
        </select>
      </label>
      {targets.length === 0 && <p className="mt-2 text-sm text-slate-500">There is no other active {one} to merge into.</p>}

      {target && preview && (
        <div className="mt-4">
          <p className="mb-2 text-sm">
            <span className="font-bold">{source.items.toLocaleString('en-US')} {source.items === 1 ? 'item' : 'items'}</span> will move to {target.name}.{' '}
            {changed.length
              ? <>These prices and pack contents change:</>
              : <>No price or pack contents change.</>}
          </p>
          {changed.length > 0 && (
            <div className="max-h-72 overflow-auto rounded-sm border border-navy-100">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-navy-900 text-white">
                  <tr>
                    <th className={`${cell} font-bold`}>Item</th>
                    <th className={`${cell} font-bold`}>Unit</th>
                    <th className={`${cell} font-bold`}>Price now → after</th>
                    <th className={`${cell} font-bold`}>Contains now → after</th>
                  </tr>
                </thead>
                <tbody>
                  {changed.map((r) => (
                    <tr key={`${r.item_id}-${r.unit}`} className="border-t border-navy-100">
                      <td className={cell}>{r.item_name}{r.product_code && <span className="text-slate-500"> ({r.product_code})</span>}<span className="block text-xs text-slate-500">{r.type ?? r.brand}</span></td>
                      <td className={cell}>{r.unit}</td>
                      <td className={`${cell} tabular-nums`}>{same(r.price, r.new_price) ? <span className="text-slate-500">{priceText(r.price)} (same)</span> : <>{priceText(r.price)} → <b>{priceText(r.new_price)}</b></>}</td>
                      <td className={`${cell} tabular-nums`}>{same(r.contains, r.new_contains) && r.inner_unit === r.new_inner_unit ? <span className="text-slate-500">{contentsText(r.contains, r.inner_unit)} (same)</span> : <>{contentsText(r.contains, r.inner_unit)} → <b>{contentsText(r.new_contains, r.new_inner_unit)}</b></>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-sm text-slate-500">The audit log keeps the old prices and who merged.</p>
        </div>
      )}
      {targetId && !preview && !error && <p className="mt-4 text-sm text-slate-500">Checking what would change…</p>}

      {error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}

      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" autoFocus onClick={onCancel} className={secondaryButton}>Cancel</button>
        <button
          disabled={!target || !preview || busy}
          onClick={async () => { setBusy(true); await onMerge(target!); setBusy(false) }}
          className={primaryButton}
        >{busy ? 'Merging…' : target ? `Merge into ${target.name}` : 'Merge'}</button>
      </div>
    </>
  )
}
