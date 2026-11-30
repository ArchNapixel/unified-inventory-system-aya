import { useState, type ReactNode } from 'react'
import { money, settings, type Item } from './api'
import { rowButton } from './Modal'
import { missingSetup, ordered, qty } from './units'
import { correct, titleCase, type Change } from './spelling'

export function ActionLink({ href, icon, children }: { href: string; icon: string; children: ReactNode }) {
  return (
    <a href={href} className="inline-flex items-center gap-2 rounded-sm bg-blue-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d={icon} strokeLinecap="round" /></svg>
      {children}
    </a>
  )
}

// The Needs price tag; with `onClick` (admins on Overall Inventory) it's a button that opens the price to set.
export function NeedsPrice({ onClick }: { onClick?: () => void }) {
  const style = 'rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold whitespace-nowrap text-amber-800'
  return onClick
    ? <button onClick={onClick} className={`${style} hover:bg-amber-100`}>Needs price</button>
    : <span className={style}>Needs price</span>
}

// "₱250.00 / ream" (currency from Settings), or the Needs price tag.
export const Price = ({ price, unit }: { price: number | null; unit: string }) =>
  price === null ? <NeedsPrice /> : <span className="whitespace-nowrap tabular-nums">{money(price)} <span className="text-slate-500">/ {unit}</span></span>

// "12 box · 35 pc": bold quantities, grey unit names; units with no stock are left out (all empty: "0 box").
export function Stock({ item }: { item: Item }) {
  const units = ordered(item.units)
  const shown = units.filter((u) => u.stock > 0)
  return (
    <>
      {(shown.length ? shown : units.slice(0, 1)).map((u, n) => (
        <span key={u.id}>
          {n > 0 && <span className="text-slate-400"> · </span>}
          <span className="font-bold tabular-nums">{qty(u.stock)}</span> <span className="text-slate-500">{u.name}</span>
        </span>
      ))}
    </>
  )
}

// Suggestions for unit inputs: <input list="units">.
export const UnitList = () => <datalist id="units">{settings.units.map((u) => <option key={u} value={u} />)}</datalist>

// A name, brand or type box (Add item, Edit item): on leaving it, typos are fixed against `names`, the values already
// saved (spelling.ts), and the text is title-cased. `note` says what changed, with Undo to put back exactly what was
// typed. onBlur returns the final text; `set` fills the box (a suggested brand or type).
export function useItemName(initial: string, names: string[]) {
  const [name, setName] = useState(initial)
  const [fix, setFix] = useState<{ typed: string; changes: Change[] } | null>(null)
  const [kept, setKept] = useState<string | null>(null) // what Undo restored: not corrected again
  const onBlur = () => {
    if (name === kept || !name.trim()) return name
    const { text, changes } = correct(name, names)
    const final = titleCase(text)
    setName(final)
    setFix(changes.length ? { typed: name, changes } : null)
    return final
  }
  const undo = () => {
    setName(fix!.typed)
    setKept(fix!.typed)
    setFix(null)
  }
  const note = fix && (
    <span className="mt-1 block text-xs font-normal text-slate-500" role="status">
      Corrected: {fix.changes.map((c) => `${c.from} → ${titleCase(c.to)}`).join(', ')} ·{' '}
      <button type="button" onClick={undo} className="font-semibold text-blue-700 hover:underline">Undo</button>
    </span>
  )
  return { name, set: setName, onChange: (e: { target: { value: string } }) => { setName(e.target.value); setFix(null) }, onBlur, note }
}

// Under an item's name while a pack's contents are missing (missing prices show as Needs price tags instead).
// Admins click it to open Edit item.
function NotReady({ item, onEdit }: { item: Item; onEdit?: (item: Item) => void }) {
  const missing = missingSetup(item).filter((m) => !m.startsWith('the price of'))
  if (!missing.length) return null
  const text = `Not ready: set ${missing.join(', ')}`
  const style = 'mt-1 block rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-left text-xs font-bold text-amber-800'
  return onEdit
    ? <button onClick={() => onEdit(item)} className={`${style} hover:bg-amber-100`}>{text}</button>
    : <span className={`${style} w-fit`}>{text}</span>
}

export const AddItemButton = () => <ActionLink href="#/inventory/add" icon="M12 5v14M5 12h14">Add item</ActionLink>

type Props = {
  items: Item[] | null
  empty: ReactNode
  // Row actions, shown only when given (Edit and Delete for admins).
  onHistory?: (item: Item) => void
  onEdit?: (item: Item, priceUnitId?: string) => void // priceUnitId: the unit whose price box gets the cursor
  onDelete?: (item: Item) => void
}

export default function ItemTable({ items, empty, onHistory, onEdit, onDelete }: Props) {
  const cell = 'px-3 py-2'
  const actions = !!(onHistory || onEdit || onDelete)
  const columns = 9 + (actions ? 1 : 0)

  return (
    <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-navy-900 text-white">
          <tr>
            <th className={`${cell} font-bold`}>ID</th>
            <th className={`${cell} font-bold`}>Name</th>
            <th className={`${cell} font-bold`}>Brand</th>
            <th className={`${cell} font-bold`}>Type</th>
            <th className={`${cell} font-bold`}>Product code</th>
            <th className={`${cell} text-right font-bold`}>Qty</th>
            <th className={`${cell} text-right font-bold`}>Price</th>
            <th className={`${cell} font-bold`}>Added by</th>
            <th className={`${cell} font-bold`}>Date added</th>
            {actions && <th className={cell}><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {items?.map((i) => {
            const at = new Date(i.created_at)
            const unpriced = ordered(i.units).find((u) => u.price === null)
            return (
              // h-16: room for two price lines (or a name and its Not ready tag), so rows don't jump as prices change.
              <tr key={i.id} className="h-16 border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-mono text-xs text-slate-500`} title={i.id}>{i.id.slice(0, 8)}</td>
                <td className={`${cell} font-bold`}>
                  {i.name}
                  <NotReady item={i} onEdit={onEdit} />
                </td>
                <td className={cell}>{i.brand ?? '—'}</td>
                <td className={cell}>{i.type ?? '—'}</td>
                <td className={`${cell} font-mono text-[13px]`}>{i.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}><Stock item={i} /></td>
                {/* One line per unit, largest first. */}
                <td className={`${cell} text-right`}>
                  {/* Every unit's price, or only a Needs price tag while any is missing; admins click it to price the first one. */}
                  <div className="flex flex-col items-end gap-1">
                    {unpriced
                      ? <NeedsPrice onClick={onEdit && (() => onEdit(i, unpriced.id))} />
                      : ordered(i.units).map((u) => <Price key={u.id} price={u.price} unit={u.name} />)}
                  </div>
                </td>
                <td className={cell}>{i.added_by?.username ?? '—'}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                  {at.toLocaleDateString('en-CA')}
                </td>
                {actions && (
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <div className="-my-2 flex justify-end gap-2">
                      {onHistory && <button onClick={() => onHistory(i)} className={`${rowButton} text-blue-700`}>History</button>}
                      {onEdit && <button onClick={() => onEdit(i)} className={`${rowButton} text-blue-700`}>Edit</button>}
                      {onDelete && <button onClick={() => onDelete(i)} className={`${rowButton} text-red-700`}>Delete</button>}
                    </div>
                  </td>
                )}
              </tr>
            )
          })}
          {items?.length === 0 && (
            <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{empty}</td></tr>
          )}
          {!items && (
            <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
