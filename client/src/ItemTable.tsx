import type { ReactNode } from 'react'
import type { Item } from './api'

export const LOW_STOCK = 10

export function ActionLink({ href, icon, children }: { href: string; icon: string; children: ReactNode }) {
  return (
    <a href={href} className="mt-2 inline-flex items-center gap-2 rounded-sm bg-blue-700 px-6 py-3 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">
      <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d={icon} strokeLinecap="round" /></svg>
      {children}
    </a>
  )
}

export const AddItemButton = () => <ActionLink href="#/supply-in/new" icon="M12 5v14M5 12h14">Add item</ActionLink>

type Props = {
  items: Item[] | null
  empty: ReactNode
  showTime?: boolean
  onDelete?: (item: Item) => void // shown only when given (admins)
}

export default function ItemTable({ items, empty, showTime, onDelete }: Props) {
  const cell = 'px-4 py-3.5'
  const columns = 6 + (onDelete ? 1 : 0)

  return (
    <div className="overflow-x-auto border border-navy-900 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-navy-900 text-white">
          <tr>
            <th className={`${cell} font-bold`}>ID</th>
            <th className={`${cell} font-bold`}>Name</th>
            <th className={`${cell} font-bold`}>Product code</th>
            <th className={`${cell} text-right font-bold`}>Qty</th>
            <th className={`${cell} font-bold`}>Added by</th>
            <th className={`${cell} font-bold`}>{showTime ? 'Date & time added' : 'Date added'}</th>
            {onDelete && <th className={cell}><span className="sr-only">Actions</span></th>}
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
                  {i.quantity <= LOW_STOCK && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{i.quantity.toLocaleString()}</span>
                </td>
                <td className={cell}>{i.added_by?.username ?? '—'}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                  {at.toLocaleDateString('en-CA')}
                  {showTime && ` ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
                </td>
                {onDelete && (
                  <td className={`${cell} text-right`}>
                    <button onClick={() => onDelete(i)} className="text-red-700 hover:underline">Delete</button>
                  </td>
                )}
              </tr>
            )
          })}
          {items?.length === 0 && (
            <tr><td colSpan={columns} className="px-4 py-12 text-center text-slate-500">{empty}</td></tr>
          )}
          {!items && (
            <tr><td colSpan={columns} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
