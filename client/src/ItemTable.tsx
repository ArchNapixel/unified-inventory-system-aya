import type { ReactNode } from 'react'
import { money, settings, type Item } from './api'
import { rowButton } from './Modal'

export function ActionLink({ href, icon, children }: { href: string; icon: string; children: ReactNode }) {
  return (
    <a href={href} className="inline-flex items-center gap-2 rounded-sm bg-blue-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d={icon} strokeLinecap="round" /></svg>
      {children}
    </a>
  )
}

export const NeedsPrice = () => (
  <span className="rounded-sm border border-amber-700 bg-amber-50 px-2 py-0.5 text-xs font-bold whitespace-nowrap text-amber-800">Needs price</span>
)

// "₱250.00 / ream" (currency from Settings), or the Needs price tag.
export const Price = ({ price, unit }: { price: number | null; unit: string }) =>
  price === null ? <NeedsPrice /> : <span className="whitespace-nowrap tabular-nums">{money(price)} <span className="text-slate-500">/ {unit}</span></span>

// Suggestions for unit inputs: <input list="units">.
export const UnitList = () => <datalist id="units">{settings.units.map((u) => <option key={u} value={u} />)}</datalist>

export const AddItemButton = () => <ActionLink href="#/supply-in/new" icon="M12 5v14M5 12h14">Add item</ActionLink>

type Props = {
  items: Item[] | null
  empty: ReactNode
  // Row actions, shown only when given (Edit and Delete for admins).
  onHistory?: (item: Item) => void
  onEdit?: (item: Item) => void
  onDelete?: (item: Item) => void
}

export default function ItemTable({ items, empty, onHistory, onEdit, onDelete }: Props) {
  const cell = 'px-3 py-2'
  const actions = !!(onHistory || onEdit || onDelete)
  const columns = 7 + (actions ? 1 : 0)

  return (
    <div className="overflow-x-auto border border-navy-900 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-navy-900 text-white">
          <tr>
            <th className={`${cell} font-bold`}>ID</th>
            <th className={`${cell} font-bold`}>Name</th>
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
            return (
              <tr key={i.id} className="border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-mono text-xs text-slate-500`} title={i.id}>{i.id.slice(0, 8)}</td>
                <td className={`${cell} font-bold`}>{i.name}</td>
                <td className={`${cell} font-mono text-[13px]`}>{i.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {i.quantity <= settings.low_stock_level && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{i.quantity.toLocaleString('en-US')}</span> <span className="text-slate-500">{i.unit}</span>
                </td>
                <td className={`${cell} text-right`}><Price price={i.price} unit={i.unit} /></td>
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
