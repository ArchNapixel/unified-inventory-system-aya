import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { settings } from './api'

// Shared search + filter row for every table (see CLAUDE.md): a search box, a Filters button that opens a panel,
// and chips for the active filters. Each page describes its filters once as `fields`.

const input = 'mt-1.5 w-full rounded-sm border border-slate-400 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-200'

type Filters = Record<string, string>
type Option = string | [value: string, label: string]

// A dropdown (first option is always "All"), or a from/to date range.
export type FilterField<T extends Filters> =
  | { key: keyof T & string; label: string; options: Option[] }
  | { from: keyof T & string; to: keyof T & string; label: string }

// Filter state: values are strings ('' = no filter). `set(key)` is an onChange handler.
export function useFilters<T extends Filters>(initial: T) {
  const [filters, setFilters] = useState(initial)
  const set = (key: keyof T) => (e: { target: { value: string } }) => setFilters((f) => ({ ...f, [key]: e.target.value }))
  const reset = (keys: (keyof T)[]) => setFilters((f) => ({ ...f, ...Object.fromEntries(keys.map((k) => [k, ''])) }))
  const clear = () => reset(Object.keys(initial))
  const active = Object.values(filters).some(Boolean)
  return { filters, setFilters, set, reset, clear, active }
}
type FilterState<T extends Filters> = ReturnType<typeof useFilters<T>>

const optionLabel = (options: Option[], value: string) => {
  const o = options.find((x) => (Array.isArray(x) ? x[0] : x) === value)
  return Array.isArray(o) ? o[1] : o ?? value
}

type BarProps<T extends Filters> = {
  filter: FilterState<T>
  search: { key: keyof T & string; label: string; placeholder: string }
  fields: FilterField<T>[]
  extra?: ReactNode // a page's own control, shown after the Filters button
}

export function FilterBar<T extends Filters>({ filter, search, fields, extra }: BarProps<T>) {
  const { filters: f, set, reset } = filter
  const [open, setOpen] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()

  // One chip per active filter; removing it resets just that filter.
  const chips = fields.flatMap((field) => {
    if ('key' in field) return f[field.key] ? [{ id: field.key, text: `${field.label}: ${optionLabel(field.options, f[field.key])}`, keys: [field.key] }] : []
    const [from, to] = [f[field.from], f[field.to]]
    if (!from && !to) return []
    const text = from && to ? `${from} – ${to}` : from ? `from ${from}` : `until ${to}`
    return [{ id: field.from, text: `${field.label}: ${text}`, keys: [field.from, field.to] }]
  })
  const allKeys = fields.flatMap((field) => ('key' in field ? [field.key] : [field.from, field.to]))

  function close() {
    setOpen(false)
    button.current?.focus()
  }

  // Focus the first filter on open; Esc or a click outside closes the panel.
  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLElement>('select, input')?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    const onDown = (e: PointerEvent) => { if (!wrapper.current?.contains(e.target as Node)) setOpen(false) }
    addEventListener('keydown', onKey)
    addEventListener('pointerdown', onDown)
    return () => { removeEventListener('keydown', onKey); removeEventListener('pointerdown', onDown) }
  }, [open])

  return (
    <div ref={wrapper} className="relative mb-3">
      <div className="flex items-end gap-3">
        {/* The label is for screen readers; the placeholder says what the box searches. */}
        <label className="min-w-0 flex-1">
          <span className="sr-only">{search.label}</span>
          <input type="search" maxLength={settings.max_search_length} value={f[search.key]} onChange={set(search.key)} placeholder={search.placeholder} className={`${input.replace('mt-1.5 ', '')} placeholder:text-slate-400`} />
        </label>
        {fields.length > 0 && <button
          ref={button}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={panelId}
          className="inline-flex shrink-0 items-center gap-2 rounded-sm border border-slate-400 bg-white px-4 py-2 text-sm font-bold hover:bg-navy-50 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-expanded:border-navy-900"
        >
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z" strokeLinejoin="round" /></svg>
          Filters
          {chips.length > 0 && <span className="rounded-full bg-navy-900 px-1.5 text-xs leading-5 text-white tabular-nums">{chips.length}<span className="sr-only"> active</span></span>}
        </button>}
        {extra}
      </div>

      {open && (
        <div
          ref={panel}
          id={panelId}
          role="group"
          aria-label="Filters"
          className="absolute top-full right-0 z-20 mt-2 w-full rounded-lg border border-navy-100 bg-white shadow-lg sm:w-[32rem]"
        >
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            {fields.map((field) => 'key' in field ? (
              <label key={field.key} className="text-sm font-semibold">
                {field.label}
                <select value={f[field.key]} onChange={set(field.key)} className={input}>
                  <option value="">All</option>
                  {field.options.map((o) => {
                    const [v, l] = Array.isArray(o) ? o : [o, o]
                    return <option key={v} value={v}>{l}</option>
                  })}
                </select>
              </label>
            ) : (
              <div key={field.from} className="contents">
                <label className="text-sm font-semibold">{field.label} from<input type="date" value={f[field.from]} onChange={set(field.from)} max={f[field.to] || undefined} className={input} /></label>
                <label className="text-sm font-semibold">{field.label} to<input type="date" value={f[field.to]} onChange={set(field.to)} min={f[field.from] || undefined} className={input} /></label>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-navy-100 bg-navy-50/60 px-5 py-3">
            <button onClick={() => reset(allKeys)} disabled={!chips.length} className="text-sm font-semibold text-blue-700 hover:underline disabled:invisible">Clear filters</button>
            <button onClick={close} className="rounded-sm bg-blue-700 px-5 py-2 text-sm font-bold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none">Done</button>
          </div>
        </div>
      )}

      {chips.length > 0 && (
        <ul aria-label="Active filters" className="mt-2 flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => reset(c.keys)}
                aria-label={`Remove filter ${c.text}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-navy-100 bg-white py-0.5 pr-2 pl-3 text-sm hover:border-slate-400 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none"
              >
                {c.text}
                <svg aria-hidden viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current stroke-2 text-slate-500"><path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" /></svg>
              </button>
            </li>
          ))}
          {chips.length > 1 && <li><button onClick={() => reset(allKeys)} className="px-1 text-sm font-semibold text-blue-700 hover:underline">Clear all</button></li>}
        </ul>
      )}
    </div>
  )
}

// Start of a local day (yyyy-mm-dd) as an ISO timestamp, optionally a few days later.
export function dayStart(date: string, addDays = 0) {
  const d = new Date(`${date}T00:00`)
  d.setDate(d.getDate() + addDays)
  return d.toISOString()
}

// True when `iso` falls between the `from` and `to` days (both inclusive, local time).
export const inDateRange = (iso: string, from: string, to: string) =>
  (!from || new Date(iso) >= new Date(dayStart(from))) && (!to || new Date(iso) < new Date(dayStart(to, 1)))

// Case-insensitive "contains" across several fields.
export const matches = (q: string, ...fields: (string | null | undefined)[]) => {
  const term = q.trim().toLowerCase()
  return !term || fields.some((f) => f?.toLowerCase().includes(term))
}

// Sorted distinct non-empty values, for filter dropdowns.
export const distinct = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b))

// Pages through `rows`, `settings.page_size` at a time. Back to page 1 whenever `resetOn` (the filters) changes.
export function usePage<T>(rows: T[] | null | undefined, resetOn: unknown) {
  const size = settings.page_size
  const [page, setPage] = useState(1)
  const key = JSON.stringify(resetOn)
  const [lastKey, setLastKey] = useState(key)
  if (key !== lastKey) {
    setLastKey(key)
    setPage(1)
  }
  const count = rows?.length ?? 0
  const pages = Math.max(1, Math.ceil(count / size))
  const current = Math.min(page, pages)
  const start = (current - 1) * size
  return { rows: rows?.slice(start, start + size), page: current, pages, setPage, start, end: Math.min(start + size, count), count }
}

// Page numbers to show: first, last, and the current page with its neighbours; null = a gap (…).
function pageList(page: number, pages: number) {
  const keep = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)
  return keep.flatMap((n, i) => (i > 0 && n - keep[i - 1] > 1 ? [null, n] : [n]))
}

const fmt = (n: number) => n.toLocaleString('en-US')
const pageButton = 'min-w-8 rounded-sm px-2 py-1 font-semibold hover:bg-navy-100 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none disabled:text-slate-400 disabled:hover:bg-transparent'

// "Showing 11–20 of 57 items" and the page buttons. `total` is the unfiltered count.
export function Pager({ pager, total, noun }: { pager: ReturnType<typeof usePage>; total: number; noun: [string, string] }) {
  const { page, pages, setPage, start, end, count } = pager
  if (!total) return null
  return (
    <nav aria-label="Pages" className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
      <p className="text-slate-500">
        {count ? `Showing ${fmt(start + 1)}–${fmt(end)} of ${fmt(count)} ${count === 1 ? noun[0] : noun[1]}` : `No ${noun[1]} shown`}
        {count < total && ` (filtered from ${fmt(total)})`}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <button onClick={() => setPage(page - 1)} disabled={page === 1} className={pageButton}>‹ Prev</button>
          {pageList(page, pages).map((n, i) => n === null
            ? <span key={`gap${i}`} aria-hidden className="px-1 text-slate-400">…</span>
            : <button key={n} onClick={() => setPage(n)} aria-current={n === page ? 'page' : undefined} aria-label={`Page ${n}`} className={`${pageButton} tabular-nums aria-[current=page]:bg-navy-900 aria-[current=page]:text-white`}>{fmt(n)}</button>)}
          <button onClick={() => setPage(page + 1)} disabled={page === pages} className={pageButton}>Next ›</button>
        </div>
      )}
    </nav>
  )
}

// Underlined tabs for pages with more than one table.
export function Tabs<K extends string>({ tabs, active, onChange }: { tabs: [K, string][]; active: K; onChange: (k: K) => void }) {
  return (
    <div role="tablist" className="flex gap-1 border-b border-navy-100">
      {tabs.map(([k, label]) => (
        <button
          key={k}
          role="tab"
          aria-selected={k === active}
          onClick={() => onChange(k)}
          className="-mb-px border-b-2 border-transparent px-3 py-1.5 text-sm font-semibold text-slate-600 hover:text-navy-900 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-selected:border-blue-700 aria-selected:text-navy-900"
        >
          {label}
        </button>
      ))}
    </div>
  )
}

// Department modules: tabs hang off the page's right edge like book bookmarks.
// The parent must be `relative`; the page shows them only where the right margin has room.
export function BookmarkTabs<K extends string>({ tabs, active, onChange }: { tabs: [K, string][]; active: K; onChange: (k: K) => void }) {
  return (
    <div className="absolute top-6 left-[calc(100%+2px)] h-[calc(100%-1.5rem)]">
      <div role="tablist" aria-orientation="vertical" className="sticky top-6 flex flex-col items-start gap-1.5">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={k === active}
            onClick={() => onChange(k)}
            className="rounded-r-md border-2 border-l-0 border-navy-900 bg-white px-1.5 py-4 font-display text-sm font-bold text-navy-900 [writing-mode:vertical-rl] transition-transform hover:translate-x-0.5 focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none aria-selected:-ml-0.5 aria-selected:bg-navy-900 aria-selected:px-2.5 aria-selected:text-white aria-selected:hover:translate-x-0"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

export const NoMatches =({ onClear }: { onClear: () => void }) => (
  <>No rows match these filters. <button onClick={onClear} className="font-semibold text-blue-700 hover:underline">Clear filters</button></>
)
