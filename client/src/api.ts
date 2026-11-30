export type Session = { token: string; username: string; role: 'admin' | 'encoder' }
export type Item = {
  id: string
  name: string
  product_code: string | null
  quantity: number
  unit: string
  price: number | null // selling price per unit, set by admins; null = needs a price
  created_at: string
  added_by: { username: string } | null
}

export type Movement = {
  id: string
  item_id: string
  direction: 'in' | 'out'
  quantity: number
  department_id: string | null
  note: string | null
  supplier: string | null
  reverses: string | null // set on a reversal: the movement it undoes; its note is the reason
  created_at: string
  item: { name: string; product_code: string | null; unit: string; price: number | null } | null
  department: { name: string; code: string | null } | null
  recorded_by: { username: string } | null
  // Who undid this movement, when and why (null = not reversed). Missing on a just-created reversal.
  reversal?: { note: string | null; created_at: string; recorded_by: { username: string } | null } | null
}

export type Department = {
  id: string
  name: string
  code: string | null
  active: boolean
  created_at: string
  added_by: { username: string } | null
  releases: { count: number }[]
}

export type Account = { id: string; username: string; role: 'admin' | 'encoder'; active: boolean }

export type AuditEntry = {
  id: number
  at: string
  action: 'insert' | 'update' | 'delete'
  table_name: string
  record_id: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  user: { username: string } | null
}

export const savedSession = (): Session | null => JSON.parse(localStorage.getItem('session') ?? 'null')

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = savedSession()?.token
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
  })
  if (res.status === 401) {
    localStorage.removeItem('session')
    location.reload()
  }
  const body = await res.json()
  if (!res.ok) throw new Error(body.error ?? 'Request failed')
  return body
}

export const post = <T,>(path: string, body: object) => api<T>(path, { method: 'POST', body: JSON.stringify(body) })

export const plural = (n: number) => `${n.toLocaleString('en-US')} item${n === 1 ? '' : 's'}`

export type Settings = {
  low_stock_level: number
  units: string[]
  default_unit: string
  recent_deliveries: number
  history_limit: number
  page_size: number
  min_password_length: number
  currency: string
}

// Business values from the Settings page. App loads them right after sign-in, before any page renders,
// and the Settings page updates this object when an admin saves.
export const settings = {} as Settings

// "₱1,250.00": en-US grouping (commas) and the currency's own symbol.
export const money = (n: number, currency = settings.currency) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(n)

// "₱", for labels such as "Price per unit (₱)".
export const currencySymbol = () => new Intl.NumberFormat('en-US', { style: 'currency', currency: settings.currency, currencyDisplay: 'narrowSymbol' })
  .formatToParts(0).find((p) => p.type === 'currency')?.value ?? settings.currency
