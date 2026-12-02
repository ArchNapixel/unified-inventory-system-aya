// Input checks shared by every route. Limits that are business values (maximums, text lengths) come from Settings
// and are passed in; the fixed ones here are technical (bcrypt, email length, username shape).

const n = (x: number) => x.toLocaleString('en-US')

export const maxPassword = 72 // bcrypt, which Supabase Auth uses, ignores anything past 72 bytes
export const maxLogin = 254 // longest email address
export const maxListItems = 50 // unit lists in Settings
export const considerationKeys = ['expiry', 'sales', 'lots', 'restricted', 'serials'] // department considerations the code supports; keep in step with schema.sql and client/src/api.ts

// Text from a form or JSON body: invisible format characters (zero-width spaces, direction marks) removed, other
// control characters (tabs, bells) turned into spaces except line breaks, then trimmed. Empty or not a string = null.
// Without this, "Faber​Castell" looks like "Faber-Castell" but starts its own brand + type group.
export function text(v: unknown) {
  if (typeof v !== 'string') return null
  return v.replace(/\p{Cf}/gu, '').replace(/[^\P{Cc}\n]/gu, ' ').trim() || null
}

// The first [label, value, max] whose value is longer than max, as a message; null when all fit.
export function tooLong(...checks: [label: string, value: string | null | undefined, max: number][]) {
  const over = checks.find(([, v, max]) => v && v.length > max)
  return over ? `Keep ${over[0]} to ${n(over[2])} characters or fewer.` : null
}

// A number from a form or JSON body: a finite number, or a plain decimal string ("12", "2.5", ".5").
// Rejects what Number() would let through: true, [5], "0x10", "1e5", "" and " ".
export function num(v: unknown) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string' || !/^-?(\d+\.?\d*|\.\d+)$/.test(v.trim())) return null
  return Number(v)
}

// Checks an amount; `what` names it in the message ("a quantity"). 0 is allowed only with `zero`.
// `places` limits the decimals (stock columns keep 3, so 0.0004 would be saved as 0). Null when it's fine.
export function amountError(x: number | null, max: number, { what, zero = false, places = 3 }: { what: string; zero?: boolean; places?: number }) {
  if (x === null || x < 0 || (!zero && x === 0)) return `Enter ${what} ${zero ? 'of 0 or more' : 'above 0'}.`
  if (x > max) return `Enter ${what} up to ${n(max)}.`
  if (Number(x.toFixed(places)) !== x) return `Enter ${what} with at most ${places} decimal places.`
  return null
}

// Sign-in names: lowercase letters, digits, . _ and -, 3 to 30 long. They become <username>@inventory.local.
export const usernameError = (u: string) => /^[a-z0-9._-]{3,30}$/.test(u) ? null : 'Use 3 to 30 characters: lowercase letters, numbers, dots, dashes or underscores.'

// A calendar date as an <input type="date"> sends it ("2027-03-31"). Feb 30 is refused, not turned into Mar 2.
export function plainDate(v: string) {
  const d = new Date(`${v}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

// An exact ISO timestamp as the client sends it (toISOString). Date.parse alone would turn Feb 30 into Mar 2.
export function isoDate(v: unknown) {
  if (typeof v !== 'string') return null
  const d = new Date(v)
  return !Number.isNaN(d.getTime()) && d.toISOString() === v ? v : null
}

type ReceiveLimits = { max_name_length: number; max_code_length: number; max_unit_length: number; max_quantity: number; max_contents: number; decimal_units: string[] }

// One line of a delivery (Supply In), checked and shaped for receive_many. `item_id` restocks an item; otherwise the
// name, brand, type and product code create one. Returns { line } or { error } worded for the person who typed it.
export function cleanReceiveLine(raw: unknown, limits: ReceiveLimits): { line: Record<string, unknown> } | { error: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const itemId = text(r.item_id), name = text(r.name), code = text(r.product_code), brand = text(r.brand), type = text(r.type)
  if (!itemId && !name) return { error: 'Enter the item name.' }
  if (!itemId && !(brand && type)) return { error: 'Enter the brand and type.' }
  if (!itemId && !code) return { error: 'Enter the product code.' }
  const unit = text(r.unit)
  if (!unit) return { error: 'Enter the unit.' }
  const inner = text(r.inner_unit), lot = text(r.lot_no), expires = text(r.expires_on)
  // Serial numbers, one per line (or an array): blanks dropped; the database checks the count and duplicates.
  const serials = (Array.isArray(r.serials) ? r.serials : typeof r.serials === 'string' ? r.serials.split('\n') : []).map(text).filter((x): x is string => !!x)
  const long = tooLong(['the name', name, limits.max_name_length], ['the brand', brand, limits.max_name_length], ['the type', type, limits.max_name_length],
    ['the product code', code, limits.max_code_length], ['the lot number', lot, limits.max_code_length], ['the unit', unit, limits.max_unit_length],
    ['the smaller unit', inner, limits.max_unit_length], ...serials.map((x) => ['a serial number', x, limits.max_code_length] as [string, string, number]))
  if (long) return { error: long }
  const quantity = num(r.quantity)
  const badQty = amountError(quantity, limits.max_quantity, { what: 'a quantity' })
  if (badQty) return { error: badQty }
  const holds = inner ? num(r.contains) : null
  const badHolds = inner && amountError(holds, limits.max_contents, { what: `how many ${inner} are in 1 ${unit}` })
  if (badHolds) return { error: badHolds }
  if (expires && !plainDate(expires)) return { error: 'Enter a valid expiry date.' }
  const decimal = (u: string) => limits.decimal_units.some((d) => d.toLowerCase() === u.toLowerCase())
  return { line: {
    item_id: itemId, name, product_code: code, brand, type, unit, decimals: decimal(unit), contains: holds, inner_unit: inner, inner_decimals: !!inner && decimal(inner),
    quantity, has_expiry: r.has_expiry === true, expires_on: expires, lot_no: lot, has_serials: r.has_serials === true, serials,
  } }
}
