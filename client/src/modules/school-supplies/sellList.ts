// The Sell tab's list maths. No React, so sellList.check.ts can run it with plain Node. The server and database check
// every line again on save (record_sales_many).
import { qty } from '../../units.ts'

// The unit as a tag beside a product's name (Sell, Request stock), so box and pcs can't be mixed up.
export const unitTag = 'ml-2 inline-block rounded-sm border border-navy-900 bg-navy-50 px-2 py-0.5 align-middle text-xs font-bold text-navy-900'

// return: a customer brings stock back (no stock limit; refunded at today's price)
export type Kind = 'sale' | 'use' | 'return'
// `stock`: what can be sold here, loose pieces plus those still in unopened packs (see inReach).
export type SellRow = { key: string; unit: string; stock: number; price: number | null; decimals: boolean }
export type SellLine = { key: string; quantity: string } // the quantity as typed, so a half-typed number isn't lost

// Loose stock plus what the packs here hold: a sale of pieces opens packs as needed (record_sale_fifo).
export const inReach = (quantity: number, packs: { contains: number; quantity: number } | null) =>
  quantity + (packs ? packs.contains * packs.quantity : 0)

// Why a line can't be recorded, or null when it's fine (a blank quantity only keeps Record disabled).
export function lineProblem(row: SellRow | undefined, typed: string, kind: Kind, max: number) {
  if (!row) return 'No longer listed here. Remove it.'
  if (kind !== 'return' && row.stock <= 0) return 'No longer in stock here. Remove it.'
  if (kind === 'sale' && row.price === null) return 'No price yet, so it can’t be sold. Remove it.'
  if (typed.trim() === '') return null
  const n = Number(typed)
  if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
  if (!row.decimals && n !== Math.trunc(n)) return `${row.unit} can’t be split. Enter a whole number.`
  if (kind !== 'return' && n > row.stock) return `Only ${qty(row.stock)} ${row.unit} here.`
  if (n > max) return `Up to ${qty(max)} at a time (Settings).`
  if (Number(n.toFixed(3)) !== n) return 'Use at most 3 decimal places.'
  return null
}

// The list's amount: each line's quantity × its unit's price (unpriced or blank lines add nothing).
export const listTotal = (lines: SellLine[], rows: Map<string, SellRow>) =>
  lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (rows.get(l.key)?.price ?? 0), 0)

// Ticking a product or scanning its code: adds it with 1, or 1 more when it's already on the list.
export const addOne = (lines: SellLine[], key: string): SellLine[] =>
  lines.some((l) => l.key === key)
    ? lines.map((l) => (l.key === key ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l))
    : [...lines, { key, quantity: '1' }]
