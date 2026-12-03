import { useEffect, useState, type FormEvent } from 'react'
import { api, post, settings, useChanges } from '../../api'
import { FilterBar, matches, NoMatches, Pager, useFilters, usePage } from '../../Filters'
import { field, primaryButton, rowButton, secondaryButton, Toast } from '../../Modal'

type Ticket = {
  id: string
  number: number
  customer: string | null
  status: 'waiting' | 'serving' | 'done' | 'skipped'
  created_at: string
  called_at: string | null
  closed_at: string | null
}

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const pill = 'rounded-sm border px-2 py-0.5 text-xs font-bold whitespace-nowrap'
const statusTag: Record<Ticket['status'], [string, string]> = {
  waiting: ['Waiting', `${pill} border-blue-700 bg-blue-50 text-blue-800`],
  serving: ['Serving', `${pill} border-green-700 bg-green-50 text-green-800`],
  done: ['Done', `${pill} border-slate-400 bg-slate-50 text-slate-600`],
  skipped: ['Skipped', `${pill} border-amber-700 bg-amber-50 text-amber-800`],
}
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
// Minutes from issue until called (or until now, while still waiting).
const waited = (t: Ticket) => Math.floor(((t.called_at ? new Date(t.called_at).getTime() : Date.now()) - new Date(t.created_at).getTime()) / 60_000)
const label = (t: Pick<Ticket, 'number' | 'customer'>) => `#${t.number.toLocaleString('en-US')}${t.customer ? ` (${t.customer})` : ''}`

// The pharmacy's customer queue: issue a numbered ticket (numbers start again from 1 each day), call the next one, and
// mark the one being served done or skipped. One customer is served at a time. Refreshes every few seconds, so every
// counter sees the same queue.
export default function Queue({ departmentId }: { departmentId: string }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null)
  const [customer, setCustomer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const changes = useChanges()
  const base = `/departments/${departmentId}/queue`

  function load() {
    api<Ticket[]>(`${base}?tz=${encodeURIComponent(timeZone)}`).then(setTickets, (e) => setError(e.message))
  }
  useEffect(() => {
    load()
    // Not while the tab is hidden: coming back focuses the window, which reloads it (useChanges).
    const t = setInterval(() => { if (!document.hidden) load() }, 5000) // ponytail: polling; switch to Supabase Realtime if many counters share it
    return () => clearInterval(t)
  }, [departmentId, changes]) // eslint-disable-line react-hooks/exhaustive-deps

  // Every action: one request, a message, a reload of the queue only (the rest of the page doesn't show tickets).
  async function act(path: string, body: object, message: (data: { number?: number | null }) => string) {
    setBusy(true)
    setError('')
    try {
      setDone(message(await post<{ number?: number | null }>(path, body, false)))
      load()
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }
  function issue(e: FormEvent) {
    e.preventDefault()
    const name = customer.trim()
    void act(base, { customer: name, tz: timeZone }, ({ number }) => `Issued ticket ${label({ number: number!, customer: name || null })}.`)
    setCustomer('')
  }

  const filter = useFilters({ q: '', status: '' })
  const { filters: f, clear } = filter
  // Done tickets leave the table; Status → Done shows them again.
  const inQueue = tickets?.filter((t) => t.status !== 'done')
  const shown = tickets?.filter((t) => matches(f.q, String(t.number), t.customer) && (f.status ? t.status === f.status : t.status !== 'done'))
  const page = usePage(shown, f)
  const serving = tickets?.find((t) => t.status === 'serving')
  const waiting = tickets?.filter((t) => t.status === 'waiting') ?? []
  const cell = 'px-3 py-2'
  const card = 'flex flex-col rounded-lg border border-navy-100 bg-white px-4 py-3'

  return (
    <>
      <Toast message={done} onClose={() => setDone('')} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <div className={card}>
          <span className="block text-sm text-slate-500">Now serving</span>
          <span aria-live="polite" className="block font-display text-5xl font-bold tabular-nums">{serving ? `#${serving.number.toLocaleString('en-US')}` : '—'}</span>
          {serving?.customer && <span className="block text-slate-600">{serving.customer}</span>}
          <div className="mt-auto flex flex-wrap gap-2 pt-3">
            <button disabled={busy || !waiting.length} onClick={() => void act(`${base}/next`, { tz: timeZone }, ({ number }) => `Now serving #${number!.toLocaleString('en-US')}.`)} className={primaryButton}>
              Call next{waiting.length ? ` (#${waiting[0].number.toLocaleString('en-US')})` : ''}
            </button>
            {serving && <button disabled={busy} onClick={() => void act(`${base}/${serving.id}/done`, {}, () => `Finished ${label(serving)}.`)} className={secondaryButton}>Mark done</button>}
            {serving && <button disabled={busy} onClick={() => void act(`${base}/${serving.id}/skip`, {}, () => `Skipped ${label(serving)}.`)} className={secondaryButton}>Skip</button>}
          </div>
        </div>
        <div className={card}>
          <span className="block text-sm text-slate-500">Waiting</span>
          <span className="block font-display text-5xl font-bold tabular-nums">{tickets ? waiting.length.toLocaleString('en-US') : '…'}</span>
          <form onSubmit={issue} className="mt-auto flex items-end gap-2 pt-3">
            <label className="min-w-0 flex-1 text-sm font-semibold">
              Customer name <span className="font-normal text-slate-500">(optional)</span>
              <input value={customer} onChange={(e) => setCustomer(e.target.value)} maxLength={settings.max_name_length} className={field} />
            </label>
            <button disabled={busy} className={`${primaryButton} shrink-0`}>Issue ticket</button>
          </form>
        </div>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search today’s tickets', placeholder: 'Number or name' }}
        fields={[{ key: 'status', label: 'Status', options: Object.entries(statusTag).map(([k, [text]]): [string, string] => [k, text]) }]}
      />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-100 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
            <tr>
              {['No.', 'Customer', 'Status', 'Issued', 'Waited'].map((h) => <th key={h} className={`${cell} font-semibold`}>{h}</th>)}
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((t) => {
              const [text, style] = statusTag[t.status]
              const mins = waited(t)
              return (
                <tr key={t.id} className="border-t border-navy-50">
                  <td className={`${cell} font-bold tabular-nums`}>#{t.number.toLocaleString('en-US')}</td>
                  <td className={cell}>{t.customer ?? '—'}</td>
                  <td className={cell}>
                    <span className={style}>{text}</span>
                    {t.status === 'waiting' && mins >= settings.queue_wait_minutes && <span className={`${pill} ml-2 border-red-700 bg-red-50 text-red-700`}>Waiting long</span>}
                  </td>
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{time(t.created_at)}</td>
                  <td className={`${cell} whitespace-nowrap tabular-nums`}>{t.status === 'skipped' && !t.called_at ? '—' : `${mins.toLocaleString('en-US')} min`}</td>
                  <td className={`${cell} text-right`}>
                    {t.status === 'waiting' && <button disabled={busy} onClick={() => void act(`${base}/${t.id}/skip`, {}, () => `Skipped ${label(t)}.`)} className={`${rowButton} -my-2`}>Skip</button>}
                    {t.status === 'skipped' && <button disabled={busy} onClick={() => void act(`${base}/${t.id}/return`, {}, () => `${label(t)} is back in the queue.`)} className={`${rowButton} -my-2 whitespace-nowrap`}>Return to queue</button>}
                  </td>
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{filter.active ? <NoMatches onClear={clear} /> : tickets?.length ? 'No one in the queue.' : 'No tickets yet today. Issue one when a customer arrives.'}</td></tr>
            )}
            {!tickets && !error && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {tickets && <Pager pager={page} total={f.status === 'done' ? tickets.length : inQueue!.length} noun={['ticket', 'tickets']} />}
    </>
  )
}
