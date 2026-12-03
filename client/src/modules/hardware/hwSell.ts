// Hardware's sell list maths. No React, so hwSell.check.ts can run it with plain Node. The server and database check
// every line again on save (hw_sell).
import { qty } from '../../units.ts'

export type Kind = 'sale' | 'use' | 'return'
// `stock`: what a line can take, loose plus unopened packs (a sale of pieces opens them).
export type HwRow = { key: string; unit: string; stock: number; price: number | null; decimals: boolean; serial: boolean }
// One line as typed. `serials`: chosen serial ids
// (sale, use); `typed`: the serial numbers typed for a return, as typed. `defective` + `reason`: a return that goes to Defects.
export type HwLine = { key: string; quantity: string; serials: string[]; typed: string; defective: boolean; reason: string }

// Typed serial numbers ("sn-1, SN-2  sn-3") as the server reads them: split on commas and spaces, upper case, no repeats.
export const typedSerials = (text: string) => [...new Set(text.split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))]
// A serial line's serial numbers: chosen ones, or for a return the typed ones.
const serialsOf = (line: HwLine, kind: Kind) => (kind === 'return' ? typedSerials(line.typed) : line.serials)

// The line's quantity: serial numbers count one each.
export const lineQuantity = (row: HwRow | undefined, line: HwLine, kind: Kind) => (row?.serial ? serialsOf(line, kind).length : Number(line.quantity) || 0)

// Why a line can't be recorded, or null when it's fine. Blanks (no quantity, no serials) only keep Record off:
// see lineReady.
export function lineProblem(row: HwRow | undefined, line: HwLine, kind: Kind, max: number) {
  if (!row) return 'No longer listed here. Remove it.'
  if (kind !== 'return' && row.stock <= 0) return 'No longer in stock here. Remove it.'
  if (kind === 'sale' && row.price === null) return 'No price yet, so it can’t be sold. Remove it.'
  if (row.serial) {
    if (serialsOf(line, kind).length > max) return `Up to ${qty(max)} at a time (Settings).`
  } else if (line.quantity.trim() !== '') {
    const n = Number(line.quantity)
    if (!Number.isFinite(n) || n <= 0) return 'Enter a quantity above 0.'
    if (!row.decimals && n !== Math.trunc(n)) return `${row.unit} can’t be split. Enter a whole number.`
    if (kind !== 'return' && n > row.stock) return `Only ${qty(row.stock)} ${row.unit} here.`
    if (n > max) return `Up to ${qty(max)} at a time (Settings).`
    if (Number(n.toFixed(3)) !== n) return 'Use at most 3 decimal places.'
  }
  return null
}

// Everything a line needs is filled in.
export function lineReady(row: HwRow | undefined, line: HwLine, kind: Kind) {
  if (!row) return false
  if (row.serial ? !serialsOf(line, kind).length : line.quantity.trim() === '') return false
  if (kind === 'return' && line.defective && !line.reason.trim()) return false
  return true
}

// What still has to be filled in, for the hint under Record.
export function missing(row: HwRow | undefined, line: HwLine, kind: Kind) {
  if (!row) return null
  if (row.serial && !serialsOf(line, kind).length) return kind === 'return' ? 'type the serial numbers brought back' : 'choose the serial numbers'
  if (!row.serial && line.quantity.trim() === '') return 'enter a quantity'
  if (kind === 'return' && line.defective && !line.reason.trim()) return 'choose why it’s defective'
  return null
}

// The list's amount: each line's quantity × its unit's price (unpriced lines add nothing).
export const listTotal = (lines: HwLine[], rows: Map<string, HwRow>, kind: Kind) =>
  lines.reduce((sum, l) => sum + lineQuantity(rows.get(l.key), l, kind) * (rows.get(l.key)?.price ?? 0), 0)

export const newLine = (key: string, serial: boolean): HwLine => ({ key, quantity: serial ? '' : '1', serials: [], typed: '', defective: false, reason: '' })

// Ticking a product or scanning its code: adds it with 1, or 1 more when it's already on the list (a serial item stays
// as it is: its serial numbers are chosen on the line).
export const addOne = (lines: HwLine[], key: string, serial: boolean): HwLine[] =>
  lines.some((l) => l.key === key)
    ? lines.map((l) => (l.key === key && !serial ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l))
    : [...lines, newLine(key, serial)]

// What the server gets for a line.
export function toRequest(row: { unit_ids: string[] }, hw: HwRow, line: HwLine, kind: Kind) {
  return {
    unit_ids: row.unit_ids,
    ...(hw.serial
      ? kind === 'return' ? { serials: typedSerials(line.typed) } : { serial_ids: line.serials }
      : { quantity: Number(line.quantity) }),
    ...(kind === 'return' && line.defective ? { defective: true, reason: line.reason.trim() } : {}),
  }
}
