// The checks Add items runs on a line while it is typed, so every reason the delivery would be refused shows beside its
// box at once. They mirror cleanReceiveLine (server/src/validate.ts) and receive_stock (supabase/schema.sql); the server
// and database still check everything again on save. No React, so receive.check.ts can run it with plain Node.
import { qty } from './units.ts'

export const maxReceiveLines = 500 // technical cap on one delivery, the same as the server's

export type Limits = { max_quantity: number; max_contents: number; max_code_length: number }
export type LineInput = {
  code: string; name: string; brand: string; type: string; unit: string
  quantity: string // as typed; ignored for a serial item, whose quantity is its serial count
  decimals: boolean // the unit allows 2.5
  packAsked: boolean // the pack contents boxes are showing (otherwise the contents are already known)
  holds: string; inner: string // pack contents as typed: "1 box holds 20 pcs"
  loops: boolean // the smaller unit already holds this unit (box → pcs → box)
  serials: string[] | null // serial numbers typed, or null when the item isn't tracked by serial number
  queued: string[] // each line already on this delivery, as product code (uppercase) and unit (lowercase): "E1|box"
}
export type Problems = Partial<Record<'code' | 'name' | 'brand' | 'type' | 'unit' | 'quantity' | 'holds' | 'inner' | 'serials' | 'line', string>>

const places = (x: number) => Number(x.toFixed(3)) !== x
const num = (s: string) => (s.trim() === '' ? NaN : Number(s))

// What's wrong with the line, by box. Boxes left empty are only called out once `tried` (Add to list was pressed), so a
// fresh form doesn't start out red; everything typed wrong shows straight away.
export function lineProblems(i: LineInput, limits: Limits, tried: boolean, lines = 0): Problems {
  const p: Problems = {}
  const code = i.code.trim().toUpperCase()
  const unit = i.unit.trim()
  // The same code may come twice in different units (boxes and loose pieces), not twice in one unit.
  if (!code) { if (tried) p.code = 'Enter the product code.' }
  else if (i.queued.includes(`${code}|${unit.toLowerCase()}`)) p.code = `${code} in ${unit} is already on this delivery. Remove that line first to change it.`
  if (tried && !i.name.trim()) p.name = 'Enter the item name.'
  if (tried && !i.brand.trim()) p.brand = 'Enter the brand.'
  if (tried && !i.type.trim()) p.type = 'Enter the type.'
  if (tried && !unit) p.unit = 'Enter the unit.'

  if (i.serials) {
    const upper = i.serials.map((s) => s.toUpperCase())
    const twice = upper.find((s, n) => upper.indexOf(s) !== n)
    if (twice) p.serials = `Serial number ${twice} is listed twice.`
    else if (i.serials.some((s) => s.length > limits.max_code_length)) p.serials = `Keep a serial number to ${limits.max_code_length.toLocaleString('en-US')} characters or fewer.`
    else if (tried && !i.serials.length) p.serials = 'Enter at least one serial number.'
    if (i.serials.length > limits.max_quantity) p.quantity = `Enter a quantity up to ${qty(limits.max_quantity)}.`
  } else {
    const n = num(i.quantity)
    if (i.quantity.trim() === '') { if (tried) p.quantity = 'Enter a quantity.' }
    else if (!Number.isFinite(n) || n <= 0) p.quantity = 'Enter a quantity above 0.'
    else if (n > limits.max_quantity) p.quantity = `Enter a quantity up to ${qty(limits.max_quantity)}.`
    else if (!i.decimals && n !== Math.trunc(n)) p.quantity = `${unit || 'This unit'} can’t be split. Enter a whole number.`
    else if (places(n)) p.quantity = 'Use at most 3 decimal places.'
  }

  // Pack contents count only once how many a pack holds is typed.
  if (i.packAsked && i.holds.trim() !== '') {
    const n = num(i.holds)
    if (!Number.isFinite(n) || n <= 0) p.holds = `Enter how many are in 1 ${unit || 'unit'}, above 0.`
    else if (n > limits.max_contents) p.holds = `Enter up to ${qty(limits.max_contents)}.`
    else if (places(n)) p.holds = 'Use at most 3 decimal places.'
    const inner = i.inner.trim()
    if (!inner) { if (tried) p.inner = 'Enter the smaller unit.' }
    else if (inner.toLowerCase() === unit.toLowerCase()) p.inner = `A ${unit} can’t hold itself. Enter the smaller unit inside it.`
    else if (i.loops) p.inner = `A ${unit} can’t hold a ${inner}: a ${inner} already holds a ${unit}.`
  }

  if (lines >= maxReceiveLines) p.line = `A delivery can have up to ${qty(maxReceiveLines)} lines. Save this one and enter the rest after.`
  return p
}
