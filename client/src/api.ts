export type Session = { token: string; username: string; role: 'admin' | 'encoder' }
export type Item = {
  id: string
  name: string
  product_code: string | null
  quantity: number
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
  reference: string | null
  created_at: string
  item: { name: string; product_code: string | null } | null
  department: { name: string; code: string | null } | null
  recorded_by: { username: string } | null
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

export const plural = (n: number) => `${n.toLocaleString()} item${n === 1 ? '' : 's'}`
