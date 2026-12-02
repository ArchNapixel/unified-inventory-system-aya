import { useEffect, useId, useState, type FormEvent } from 'react'
import { api, money, post, settings, useChanges } from '../../api'
import { distinct, FilterBar, matches, useFilters } from '../../Filters'
import Modal, { ConfirmDelete, field, primaryButton, rowButton, secondaryButton, Toast } from '../../Modal'
import { type Product, type Status, statusOf, statusStyle, totalText } from './SchoolSupplies'

// The product catalog: what the business sells, as categories ("Erasers") holding types ("Dust-Free Eraser"). A
// catalog item is a central type, so its card shows every brand of that type in this department's stock. Types in
// stock that aren't filed yet show under "Not in catalog". Staff and admins both manage it; stock is never touched.

type Category = { id: string; name: string }
type CatalogItem = { id: string; category_id: string; type: { id: string; name: string; active: boolean } }
type Data = { categories: Category[]; items: CatalogItem[]; types: { id: string; name: string }[] }
// One card: a catalog item, or (id null) a type in stock that isn't in the catalog.
type Card = { id: string | null; category_id: string | null; name: string; products: Product[] }

const NONE = 'none' // the Category filter's "Not in catalog"
const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold'
const toolButton = 'inline-flex shrink-0 items-center rounded-sm border border-slate-400 bg-white px-4 py-2 text-sm font-bold hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50'
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

// `products`: the department's stock as the Stock tab groups it (null while loading).
export default function Catalog({ departmentId, products }: { departmentId: string; products: Product[] | null }) {
  const base = `/departments/${departmentId}/catalog`
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [editingCategory, setEditingCategory] = useState<{ id?: string; name: string } | null>(null)
  const [editingItem, setEditingItem] = useState<{ id?: string; category_id: string; type: string } | null>(null)
  const [deleting, setDeleting] = useState<{ kind: 'category' | 'item'; id: string; name: string; items?: number } | null>(null)
  const filter = useFilters({ q: '', category: '', brand: '', stock: '' })
  const { filters: f, clear } = filter

  const changes = useChanges()
  useEffect(() => {
    api<Data>(base).then(setData, (e) => setError(e.message))
  }, [base, changes])

  // Stock grouped by type (any brand), matched to catalog items by type name.
  const byType = new Map<string, Product[]>()
  for (const p of products ?? []) byType.set(p.type.toLowerCase(), [...(byType.get(p.type.toLowerCase()) ?? []), p])
  const listed = new Set(data?.items.map((i) => i.type.name.toLowerCase()))
  const cards: Card[] = [
    ...(data?.items ?? []).map((i) => ({ id: i.id, category_id: i.category_id, name: i.type.name, products: byType.get(i.type.name.toLowerCase()) ?? [] })),
    ...[...byType].filter(([k]) => !listed.has(k)).map(([, ps]) => ({ id: null, category_id: null, name: ps[0].type, products: ps })),
  ].sort((a, b) => a.name.localeCompare(b.name))
  const categoryName = (id: string | null) => data?.categories.find((c) => c.id === id)?.name ?? 'Not in catalog'

  const shown = cards.filter((c) =>
    matches(f.q, c.name, categoryName(c.category_id), ...c.products.map((p) => p.brand))
    && (!f.category || (f.category === NONE ? c.id === null : c.category_id === f.category))
    && (!f.brand || c.products.some((p) => p.brand === f.brand))
    && (!f.stock || (f.stock === NONE ? c.products.length === 0 : c.products.some((p) => statusOf(p) === f.stock))))
  const unfiled = cards.filter((c) => c.id === null)
  // With only the Category filter on, empty categories still show (so items can be added to them); other filters hide them.
  const narrowing = !!(f.q || f.brand || f.stock)
  const sections = [
    ...(data?.categories ?? []).filter((c) => !f.category || f.category === c.id).map((c) => ({ category: c, cards: shown.filter((x) => x.category_id === c.id) })),
    ...(!f.category || f.category === NONE ? [{ category: null, cards: shown.filter((x) => x.id === null) }] : []),
  ].filter((s) => s.cards.length > 0 || (s.category && !narrowing))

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

  const railButton = 'flex w-full items-center justify-between gap-2 rounded-sm px-3 py-1.5 text-left text-sm hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-pressed:bg-navy-900 aria-pressed:font-semibold aria-pressed:text-white'
  const rail = (value: string, label: string, n: number) => (
    <li key={value}>
      <button onClick={() => filter.setFilters((x) => ({ ...x, category: value }))} aria-pressed={f.category === value} className={railButton}>
        <span className="truncate">{label}</span>
        <span className="tabular-nums opacity-75">{n.toLocaleString('en-US')}</span>
      </button>
    </li>
  )
  const hasCategories = !!data?.categories.length

  return (
    <>
      <Toast message={done} onClose={() => setDone('')} />
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search the catalog', placeholder: 'Type, brand or category' }}
        fields={[
          { key: 'category', label: 'Category', options: [...(data?.categories ?? []).map((c): [string, string] => [c.id, c.name]), [NONE, 'Not in catalog']] },
          { key: 'brand', label: 'Brand', options: distinct(products?.map((p) => p.brand) ?? []) },
          { key: 'stock', label: 'Stock', options: [['ok', 'Available'], ['low', 'Low'], ['out', 'No Stock'], [NONE, 'Not stocked']] },
        ]}
        extra={<>
          <button onClick={() => setEditingCategory({ name: '' })} className={toolButton}>Add category</button>
          <button
            onClick={() => setEditingItem({ category_id: f.category && f.category !== NONE ? f.category : data!.categories[0].id, type: '' })}
            disabled={!hasCategories}
            title={hasCategories ? undefined : 'Add a category first'}
            className={toolButton}
          >Add item</button>
        </>}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {!data && !error && <p className="text-sm text-slate-500">Loading…</p>}
      {data && (
        <div className="grid gap-4 lg:grid-cols-[14rem_1fr]">
          <nav aria-label="Categories" className="self-start rounded-lg border border-navy-100 bg-white p-2 lg:sticky lg:top-2">
            <ul className="space-y-0.5">
              {rail('', 'All', cards.length)}
              {data.categories.map((c) => rail(c.id, c.name, cards.filter((x) => x.category_id === c.id).length))}
              {unfiled.length > 0 && rail(NONE, 'Not in catalog', unfiled.length)}
            </ul>
          </nav>

          <div className="min-w-0">
            {!hasCategories && !unfiled.length && (
              <div className="rounded-lg border border-dashed border-slate-400 bg-white px-6 py-10 text-center">
                <p className="font-bold">The catalog is empty</p>
                <p className="mt-1 text-sm text-slate-500">Start with a category such as Erasers or Notebooks, then add the types sold under it.</p>
                <button onClick={() => setEditingCategory({ name: '' })} className={`${primaryButton} mt-4`}>Add category</button>
              </div>
            )}
            {sections.map(({ category, cards: list }) => (
              <section key={category?.id ?? NONE} aria-label={category?.name ?? 'Not in catalog'} className="mb-6">
                <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-navy-100 pb-1.5">
                  <h2 className="font-display text-lg font-bold">{category?.name ?? 'Not in catalog'}</h2>
                  <span className="text-sm text-slate-500">{count(list.length, 'type')}</span>
                  {category ? (
                    <div className="ml-auto flex gap-1 text-sm">
                      <button onClick={() => setEditingItem({ category_id: category.id, type: '' })} className={`${rowButton} py-1 text-blue-700`}>Add item</button>
                      <button onClick={() => setEditingCategory(category)} className={`${rowButton} py-1 text-blue-700`}>Rename</button>
                      <button onClick={() => setDeleting({ kind: 'category', id: category.id, name: category.name, items: cards.filter((x) => x.category_id === category.id).length })} className={`${rowButton} py-1 text-red-700`}>Delete</button>
                    </div>
                  ) : <span className="text-sm text-slate-500">In stock here but not filed under a category yet.</span>}
                </div>
                {list.length === 0
                  ? <p className="py-3 text-sm text-slate-500">No items yet. <button onClick={() => setEditingItem({ category_id: category!.id, type: '' })} className="font-semibold text-blue-700 hover:underline">Add one</button></p>
                  : (
                    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {list.map((c) => (
                        <ItemCard
                          key={c.id ?? c.name}
                          card={c}
                          onEdit={() => setEditingItem({ id: c.id ?? undefined, category_id: c.category_id ?? data.categories[0]?.id ?? '', type: c.name })}
                          onDelete={c.id ? () => setDeleting({ kind: 'item', id: c.id!, name: c.name }) : undefined}
                          canFile={hasCategories}
                        />
                      ))}
                    </ul>
                  )}
              </section>
            ))}
            {(hasCategories || unfiled.length > 0) && sections.length === 0 && (
              <p className="py-6 text-center text-sm text-slate-500">Nothing in the catalog matches these filters. <button onClick={clear} className="font-semibold text-blue-700 hover:underline">Clear filters</button></p>
            )}
            {cards.length > 0 && <p className="text-sm text-slate-500">Showing {shown.length.toLocaleString('en-US')} of {count(cards.length, 'type')}</p>}
          </div>
        </div>
      )}

      <Modal open={!!editingCategory} onClose={() => setEditingCategory(null)} title={editingCategory?.id ? `Rename “${editingCategory.name}”` : 'Add category'}>
        {editingCategory && (
          <CategoryForm
            initial={editingCategory.name}
            onCancel={() => setEditingCategory(null)}
            onSave={async (name) => {
              const { id } = editingCategory
              const request = id ? api(`${base}/categories/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }) : post(`${base}/categories`, { name })
              await request
              setEditingCategory(null)
              setDone(id ? `Renamed the category to “${name}”.` : `Added the category “${name}”.`)
            }}
          />
        )}
      </Modal>
      <Modal open={!!editingItem} onClose={() => setEditingItem(null)} title={editingItem?.id ? `Edit “${editingItem.type}”` : editingItem?.type ? `File “${editingItem.type}”` : 'Add item'}
        description="An item is a type, like Dust-Free Eraser. Every brand of it in stock shows on its card.">
        {editingItem && data && (
          <ItemForm
            initial={editingItem}
            categories={data.categories}
            types={data.types.map((t) => t.name)}
            onCancel={() => setEditingItem(null)}
            onSave={async (body) => {
              const { id } = editingItem
              await (id ? api(`${base}/items/${id}`, { method: 'PATCH', body: JSON.stringify(body) }) : post(`${base}/items`, body))
              setEditingItem(null)
              setDone(`${id ? 'Saved' : 'Added'} “${body.type}” under ${categoryName(body.category_id)}.`)
            }}
          />
        )}
      </Modal>
      <ConfirmDelete
        name={deleting?.name}
        noun={deleting?.kind === 'category' ? 'category' : 'catalog item'}
        also={deleting?.kind === 'category'
          ? `with the ${count(deleting.items ?? 0, 'item')} filed under it. Stock isn’t touched`
          : 'but its stock stays. The type shows under Not in catalog while it’s in stock'}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const d = deleting!
          setDeleting(null)
          void run(api(`${base}/${d.kind === 'category' ? 'categories' : 'items'}/${d.id}`, { method: 'DELETE' }), `Deleted “${d.name}”.`)
        }}
      />
    </>
  )
}

// A type's card: each brand in stock with its quantity, price and a tag when it's low or out.
function ItemCard({ card, onEdit, onDelete, canFile }: { card: Card; onEdit: () => void; onDelete?: () => void; canFile: boolean }) {
  const [menu, setMenu] = useState(false)
  const menuItem = 'block w-full px-3 py-1.5 text-left text-sm font-semibold hover:bg-navy-50 focus-visible:bg-navy-50 focus-visible:outline-none'
  return (
    <li className="flex flex-col rounded-lg border border-navy-100 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-bold">{card.name}</h3>
        <span className="flex shrink-0 items-start gap-1">
          <span className="text-xs text-slate-500">{card.products.length ? count(card.products.length, 'brand') : ''}</span>
          {onDelete && (
            // Closes when focus leaves the menu (click outside, Tab away) or on Escape.
            <span
              className="relative -mt-1 -mr-2"
              onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false) }}
              onKeyDown={(e) => { if (e.key === 'Escape') setMenu(false) }}
            >
              <button
                onClick={() => setMenu((m) => !m)}
                aria-haspopup="menu"
                aria-expanded={menu}
                aria-label={`Actions for ${card.name}`}
                className="rounded-sm px-2 py-0.5 text-lg leading-none font-bold text-slate-600 hover:bg-navy-50 hover:text-navy-900 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none"
              >
                ⋮
              </button>
              {menu && (
                <span role="menu" className="absolute top-full right-0 z-20 mt-1 w-28 overflow-hidden rounded-md border border-navy-100 bg-white py-1 shadow-md">
                  <button role="menuitem" onClick={() => { setMenu(false); onEdit() }} className={`${menuItem} text-blue-700`}>Edit</button>
                  <button role="menuitem" onClick={() => { setMenu(false); onDelete() }} className={`${menuItem} text-red-700`}>Remove</button>
                </span>
              )}
            </span>
          )}
        </span>
      </div>
      {card.products.length === 0
        ? <p className="mt-2"><span className={`${pill} border-slate-400 bg-slate-50 text-slate-600`}>Not stocked</span></p>
        : (
          <ul className="mt-2 space-y-1.5 text-sm">
            {card.products.map((p) => {
              const status: Status = statusOf(p)
              const prices = p.rows.filter((r) => r.unit.price !== null).map((r) => `${money(r.unit.price!)}/${r.unit.name}`)
              return (
                <li key={p.key} className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    <span className="font-semibold">{p.brand}</span>
                    <span className="block text-xs text-slate-500 tabular-nums">{totalText(p.rows)}{prices.length ? ` · ${prices.join(' · ')}` : ''}</span>
                  </span>
                  {status !== 'ok' && <span className={`shrink-0 ${statusStyle[status].badge}`}>{statusStyle[status].label}</span>}
                </li>
              )
            })}
          </ul>
        )}
      {!onDelete && (
        <div className="mt-auto flex justify-end gap-1 pt-3 text-sm">
          <button onClick={onEdit} disabled={!canFile} title={canFile ? undefined : 'Add a category first'} className={`${rowButton} py-1 text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400`}>File under a category</button>
        </div>
      )}
    </li>
  )
}

// Save handlers throw on failure; the forms show the message and stay open.
function useSave() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(e: FormEvent, action: () => Promise<void>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  return { error, busy, save }
}

const formButtons = (busy: boolean, label: string, onCancel: () => void) => (
  <div className="flex flex-wrap gap-3">
    <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : label}</button>
    <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
  </div>
)

function CategoryForm({ initial, onSave, onCancel }: { initial: string; onSave: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(initial)
  const { error, busy, save } = useSave()
  return (
    <form onSubmit={(e) => save(e, () => onSave(name.trim()))}>
      <label className="mb-4 block text-sm font-semibold">
        Category name
        <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={settings.max_name_length} placeholder="e.g. Erasers" className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      {formButtons(busy, initial ? 'Save name' : 'Add category', onCancel)}
    </form>
  )
}

type ItemBody = { category_id: string; type: string }
function ItemForm({ initial, categories, types, onSave, onCancel }: { initial: ItemBody & { id?: string }; categories: Category[]; types: string[]; onSave: (body: ItemBody) => Promise<void>; onCancel: () => void }) {
  const [body, setBody] = useState<ItemBody>({ category_id: initial.category_id, type: initial.type })
  const { error, busy, save } = useSave()
  const listId = useId()
  const isNew = !!body.type.trim() && !types.some((t) => t.toLowerCase() === body.type.trim().toLowerCase())
  return (
    <form onSubmit={(e) => save(e, () => onSave({ ...body, type: body.type.trim() }))}>
      <label className="mb-4 block text-sm font-semibold">
        Category
        <select value={body.category_id} onChange={(e) => setBody({ ...body, category_id: e.target.value })} required className={field}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="mb-4 block text-sm font-semibold">
        Type
        <input list={listId} value={body.type} onChange={(e) => setBody({ ...body, type: e.target.value })} required autoFocus={!initial.type} maxLength={settings.max_name_length} placeholder="e.g. Dust-Free Eraser" className={field} />
        <datalist id={listId}>{types.map((t) => <option key={t} value={t} />)}</datalist>
        {isNew && <span className="mt-1 block text-xs font-normal text-amber-800">A new type: it’s added to central’s type list too.</span>}
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      {formButtons(busy, initial.id ? 'Save item' : 'Add item', onCancel)}
    </form>
  )
}
