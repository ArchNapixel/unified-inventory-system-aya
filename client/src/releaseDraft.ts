import { productKey, savedSession, type StockRequest } from './api'

// The Release stock list being built, kept in this browser per user, so a reload or a closed tab doesn't lose it.
// A line: its row's key, the quantity as typed (so a half-typed number isn't lost), and for a serial item the serial
// numbers chosen (its quantity is their count). `request_id`: the stock request this list fills, if any.
export type Line = { key: string; quantity: string; serial_ids?: string[] }
export type Draft = { department_id: string; note: string; lines: Line[]; request_id?: string }
export const empty: Draft = { department_id: '', note: '', lines: [] }

export const draftKey = () => `release-list-v2:${savedSession()?.username ?? ''}`
export const loadDraft = (): Draft => ({ ...empty, ...JSON.parse(localStorage.getItem(draftKey()) ?? 'null') })

// Starts the list from a department's request: its department, products and quantities (Release stock then checks
// them against central's stock; lines central can't send wait aside). Replaces whatever list was there.
export function fillFrom(r: StockRequest) {
  const draft: Draft = {
    department_id: r.department_id,
    note: r.note ?? '',
    lines: r.lines.map((l) => ({ key: productKey(l.brand, l.type, l.unit), quantity: String(l.quantity) })),
    request_id: r.id,
  }
  localStorage.setItem(draftKey(), JSON.stringify(draft))
}
