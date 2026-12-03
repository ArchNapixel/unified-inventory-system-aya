import { useEffect, useState } from 'react'

export type Role = 'admin' | 'encoder' | 'department'
// Department staff carry their department; everyone else has none.
export type Session = { token: string; username: string; role: Role; department?: { id: string; name: string } | null }
// One unit an item comes in (box, pc, kg), with its own price and its stock at the central inventory.
export type Unit = {
  id: string
  name: string
  contains: number | null // "1 box = 50 pc": 50; null = not linked to a smaller unit yet
  contains_unit_id: string | null
  decimals: boolean // quantities like 2.5 allowed
  price: number | null // selling price per unit, set by admins; null = needs a price
  stock: number
  created_at: string
}

export type Item = {
  id: string
  name: string
  product_code: string | null
  // Items with the same brand + type are one product to departments and share unit prices and pack contents.
  brand: string // required, like type
  type: string
  low_stock_level: number | null // reorder level; null = use the low stock level in Settings
  has_expiry: boolean // its stock comes with expiry dates (shared by the brand + type group)
  has_serials: boolean // each unit is tracked by serial number (shared by the group; can't change while it has stock)
  restricted: boolean // a Restricted tag in departments with that consideration (shared by the group); a label only
  units: Unit[]
  created_at: string
  added_by: { username: string } | null
}

// A stock ledger entry seen from the central inventory: a delivery is "in", a release "out", a reversal the opposite
// of what it undoes. One item and one unit per entry.
export type Movement = {
  id: string
  kind: 'receive' | 'release' | 'reverse' | 'adjust' // adjust: a physical count; its note is the reason
  item_id: string
  unit_id: string
  direction: 'in' | 'out'
  quantity: number
  department_id: string | null
  note: string | null
  supplier: string | null
  reverses: string | null // set on a reversal: the entry it undoes; its note is the reason
  created_at: string
  item: { name: string; product_code: string | null; brand: string | null; type: string | null } | null
  unit: { name: string; price: number | null } | null
  department: { name: string; code: string | null } | null
  recorded_by: { username: string } | null
  // Who undid this movement, when and why (null = not reversed). Missing on a just-created reversal.
  reversal?: { note: string | null; created_at: string; recorded_by: { username: string } | null } | null
}

// What a department module can opt into (departments.considerations, set by migration). Keep in step with schema.sql.
export type Consideration = 'expiry' | 'lots' | 'serials' | 'restricted' | 'receiving'
// The considerations some active department has switched on. Add item and Edit item offer a consideration's fields only
// while it is in use somewhere.
export function useConsiderationsInUse() {
  const [keys, setKeys] = useState<string[]>([])
  useEffect(() => { api<string[]>('/considerations-in-use').then(setKeys, () => {}) }, [])
  return keys
}
export const hasConsideration = (d: { considerations: string[] } | null | undefined, key: Consideration) => !!d?.considerations.includes(key)

export type Department = {
  id: string
  name: string
  code: string | null
  active: boolean
  considerations: Consideration[]
  created_at: string
  releases: { count: number }[]
  settings: DepartmentSettings | null // its own values for some Settings (null = none set)
}

// A department's own settings (department_settings): each replaces the global value; null = use the global one.
// defect_reasons and pickup_wait_days are Hardware's.
export type DepartmentSettings = {
  low_stock_level: number | null
  max_quantity: number | null
  staff_undo_minutes: number | null
  max_backdate_days: number | null
  defect_reasons: string[] | null
  pickup_wait_days: number | null
}
export const departmentOverrides = ['low_stock_level', 'max_quantity', 'staff_undo_minutes', 'max_backdate_days'] as const

export type Account = { id: string; username: string; role: Role; active: boolean; department_id: string | null; department: { name: string } | null }

export type AuditEntry = {
  id: number
  at: string
  action: 'insert' | 'update' | 'delete'
  table_name: string
  record_id: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  user: { username: string } | null
  // Stock entries only: what the entry changed (quantity is signed; department_id null = central).
  lines?: { quantity: number; department_id: string | null; item: { name: string; product_code: string | null } | null; unit: { name: string } | null }[]
}

export const savedSession = (): Session | null => JSON.parse(localStorage.getItem('session') ?? 'null')
export const saveSession = (s: Session) => localStorage.setItem('session', JSON.stringify(s))

// A new access token from the refresh cookie. Requests refused at the same time share one renewal.
let renewing: Promise<boolean> | null = null
const renew = () => (renewing ??= fetch('/api/auth/refresh', { method: 'POST' })
  .then(async (r) => (r.ok && saveSession(await r.json()), r.ok), () => false)
  .finally(() => { renewing = null }))

// When renewal fails (time limit, deactivated, signed out elsewhere), App shows a "Sign in again" box over the page
// instead of reloading it, so typed forms survive. Refused requests wait here until the same user signs in again.
let waiting: { promise: Promise<void>; resolve: () => void } | null = null
const listeners = new Set<() => void>()
export const signInPrompt = {
  subscribe: (cb: () => void) => (listeners.add(cb), () => void listeners.delete(cb)),
  isOpen: () => waiting !== null,
}
function askToSignIn() {
  if (!waiting) {
    let resolve = () => {}
    waiting = { promise: new Promise<void>((r) => (resolve = r)), resolve: () => resolve() }
    listeners.forEach((l) => l())
  }
  return waiting.promise
}
export function signedInAgain(s: Session) {
  saveSession(s)
  const w = waiting
  waiting = null
  listeners.forEach((l) => l())
  w?.resolve()
}

// `notify` false: a save no other page shows (the pharmacy queue), so pages don't reload for it (see useChanges).
export async function api<T>(path: string, init?: RequestInit, notify = true): Promise<T> {
  // null = no answer from the API: it's stopped or restarting, or the connection dropped (the dev proxy then sends an empty reply).
  const send = async () => {
    const token = savedSession()?.token
    try {
      const res = await fetch(`/api${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      })
      return { res, body: await res.json() }
    } catch {
      return null
    }
  }
  const read = (init?.method ?? 'GET') === 'GET'
  let r = await send()
  // Loading is tried once more a second later. A save never is: it may have gone through before the answer was lost.
  if (!r && read) {
    await new Promise((ok) => setTimeout(ok, 1000))
    r = await send()
  }
  // The server checks the sign-in before any route runs, so a refused request changed nothing and is safe to send again.
  if (r?.res.status === 401 && savedSession()) {
    if (!(await renew())) await askToSignIn()
    r = await send()
  }
  if (!r) throw new Error(read
    ? 'The server didn’t answer. Check your connection and try again.'
    : 'The server didn’t answer, so this may or may not have gone through. Check the list before trying again.')
  if (!r.res.ok) throw new Error(r.body.error ?? 'Request failed')
  // A save can change more than the page shows (a price shared by a brand + type group, stock on other pages),
  // so every page reloads its data (see useChanges).
  if (!read && notify) dispatchEvent(new Event('data-changed'))
  return r.body
}

// Goes up by 1 after any save in this app and whenever the window gets focus again (picking up changes made by others
// or in another tab). Pages list it in the dependencies of the effect that loads their data, so they reload.
export function useChanges() {
  const [n, setN] = useState(0)
  useEffect(() => {
    const bump = () => setN((x) => x + 1)
    addEventListener('data-changed', bump)
    addEventListener('focus', bump)
    return () => {
      removeEventListener('data-changed', bump)
      removeEventListener('focus', bump)
    }
  }, [])
  return n
}

export const post = <T,>(path: string, body: object, notify = true) => api<T>(path, { method: 'POST', body: JSON.stringify(body) }, notify)

// The managed brand and type lists (Brands & Types page). `items` counts the items using the name.
// `category`: types only, the catalog category the type is filed under (null = in no catalog).
export type ListEntry = { id: string; name: string; active: boolean; created_at: string; created_by: string | null; items: number; category?: string | null }
// One unit of one item a merge would change: its price and pack contents now (price, contains, inner_unit) and after (new_*).
// `type` on a brand merge, `brand` on a type merge: the other half of the item's group.
export type MergeRow = {
  item_id: string; item_name: string; product_code: string | null; brand?: string; type?: string; unit: string
  price: number | null; new_price: number | null
  contains: number | null; new_contains: number | null; inner_unit: string | null; new_inner_unit: string | null
}

// The active names of a list, for the Brand and Type pickers (Add item, Edit item). Reloads after any save.
// `group`: for Suggest, each name's catalog category (types; brands have none).
export function useNames(list: 'brands' | 'types') {
  const [entries, setEntries] = useState<ListEntry[]>([])
  const changes = useChanges()
  useEffect(() => {
    api<ListEntry[]>(`/${list}`).then((r) => setEntries(r.filter((x) => x.active)), () => {})
  }, [list, changes])
  const category = new Map(entries.map((x) => [x.name, x.category ?? null]))
  const names = entries.map((x) => x.name)
  // "No Brand" is always offered, so unbranded goods never need a made-up brand.
  if (list === 'brands' && !names.some((x) => x.toLowerCase() === noBrand.toLowerCase())) names.unshift(noBrand)
  return { names, group: { of: (name: string) => category.get(name) ?? null, rest: 'Not in a catalog' } }
}

// A department telling central what stock it needs: one line per product (brand + type + unit). The owner sees it as a
// notification on the Master Dashboard and marks it read ('seen'). 'done' and 'declined' are from before that.
export type StockRequest = {
  id: string
  department_id: string
  note: string | null
  status: 'open' | 'seen' | 'done' | 'declined' | 'cancelled'
  created_at: string
  closed_at: string | null
  closed_note: string | null // why an old request was declined
  department: { name: string } | null
  requested_by: { username: string } | null
  closed_by_user: { username: string } | null
  lines: { id: number; brand: string; type: string; unit: string; quantity: number | null }[] // quantity: old requests only
}
// A product + unit as Release stock keys its rows ("faber-castell|dust-free eraser|box").
export const productKey = (brand: string, type: string, unit: string) => `${brand}|${type}|${unit}`.toLowerCase()
// The products asked for, by name only, each once ("Faber-Castell Dust-Free Eraser", "Bond Paper").
export const requestedProducts = (r: StockRequest) => [...new Set(r.lines.map((l) => productName(l.brand, l.type)))]
// "Faber-Castell Dust-Free Eraser (box) · Bond Paper (ream)"
export const requestSummary = (r: StockRequest) => r.lines.map((l) => `${productName(l.brand, l.type)} (${l.unit})`).join(' · ')

// The brand for items that have none (manila paper, loose pens). Product names leave it out ("Manila Paper", not
// "No Brand Manila Paper"); the server's productName does the same.
export const noBrand = 'No Brand'
export const productName = (brand: string, type: string) => (brand.trim().toLowerCase() === noBrand.toLowerCase() ? type : `${brand} ${type}`)

export const plural = (n: number) => `${n.toLocaleString('en-US')} item${n === 1 ? '' : 's'}`

export type Settings = {
  low_stock_level: number
  units: string[]
  default_unit: string
  default_inner_unit: string
  decimal_units: string[]
  recent_deliveries: number
  history_limit: number
  page_size: number
  min_password_length: number
  session_hours: number
  currency: string
  // Largest amounts one entry accepts.
  max_quantity: number
  max_price: number
  max_contents: number
  // Longest text each field accepts (maxLength on the inputs; the server checks the same).
  max_name_length: number // item name, brand, type
  max_code_length: number // product code
  max_unit_length: number
  max_supplier_length: number
  max_note_length: number // notes and reversal reasons
  max_search_length: number
  // Sign-in lockout (server only; shown on the Settings page).
  login_max_attempts: number
  login_lockout_minutes: number
  health_watch_pct: number // % of a department's products that are LOW: the card turns amber at this,
  health_warn_pct: number // orange at this,
  health_critical_pct: number // and red at this
  expiry_warn_days: number // departments that track expiry tag stock expiring within this many days
  staff_undo_minutes: number // department staff undo their own sales, uses, returns and openings for this long (0 = never)
  max_backdate_days: number // a department's sale, use or return can be dated this many days back (0 = today only)
  cover_days: number // Master Dashboard: days of sales and uses that estimate how long a LOW product lasts
  queue_wait_minutes: number // Pharmacy queue: a ticket waiting longer than this is tagged "Waiting long"
  time_zone: string // the business's time zone (IANA): its day decides when stock expires
}

// Fixed by Supabase Auth and email, not settings: the sign-in screen shows before settings load.
export const maxPassword = 72
export const maxLogin = 254

// Business values from the Settings page. App loads them right after sign-in, before any page renders,
// and the Settings page updates this object when an admin saves (loadSettings). On a department's page it also holds that
// department's own values (applyDepartmentSettings), so every page reads `settings` and gets the right ones.
export const settings = {} as Settings
const globalSettings = {} as Settings
export function loadSettings(s: Settings) {
  Object.assign(globalSettings, s)
  Object.assign(settings, s)
}
// Called while rendering, where the page is chosen: App with null (global values) before every page, ModulePage with
// its department's own values before its module. Synchronous, so the page rendering next reads the right values.
// ponytail: one shared object switched per page; a React context if a screen ever shows two departments at once.
export function applyDepartmentSettings(own: DepartmentSettings | null | undefined) {
  Object.assign(settings, globalSettings)
  for (const key of departmentOverrides) if (own?.[key] != null) settings[key] = own[key]
}

// "2026-12-03": the business's date (Settings' time zone, the one the database uses for expiry), `days` from today.
// One formatter per time zone: building one each call cost ~0.1 ms, and expiry checks call this per batch per render.
const dayFormats = new Map<string, Intl.DateTimeFormat>()
export function businessDay(days = 0) {
  const tz = settings.time_zone
  let format = dayFormats.get(tz)
  if (!format) dayFormats.set(tz, format = new Intl.DateTimeFormat('en-CA', { timeZone: tz }))
  return format.format(Date.now() + days * 86_400_000)
}

// "₱1,250.00": en-US grouping (commas) and the currency's own symbol.
export const money = (n: number, currency = settings.currency) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(n)

// "₱", for labels such as "Price per unit (₱)".
export const currencySymbol = () => new Intl.NumberFormat('en-US', { style: 'currency', currency: settings.currency, currencyDisplay: 'narrowSymbol' })
  .formatToParts(0).find((p) => p.type === 'currency')?.value ?? settings.currency
