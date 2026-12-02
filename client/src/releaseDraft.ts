import { savedSession } from './api'

// The Release stock list being built, kept in this browser per user, so a reload or a closed tab doesn't lose it.
// A line: its row's key, the quantity as typed (so a half-typed number isn't lost), and for a serial item the serial
// numbers chosen (its quantity is their count).
export type Line = { key: string; quantity: string; serial_ids?: string[] }
export type Draft = { department_id: string; note: string; lines: Line[] }
export const empty: Draft = { department_id: '', note: '', lines: [] }

export const draftKey = () => `release-list-v2:${savedSession()?.username ?? ''}`
export const loadDraft = (): Draft => ({ ...empty, ...JSON.parse(localStorage.getItem(draftKey()) ?? 'null') })
