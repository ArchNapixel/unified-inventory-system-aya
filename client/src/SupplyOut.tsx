import { useEffect, useState, type FormEvent } from 'react'
import { api, post, requestSummary, settings, type Movement, type StockRequest, useChanges } from './api'
import { fillFrom, loadDraft } from './releaseDraft'
import { distinct, FilterBar, inDateRange, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, secondaryButton, Toast } from './Modal'
import { ActionLink } from './ItemTable'
import ReleaseStock from './ReleaseStock'
import { canReverse, describe, ReversalTag, ReverseButton, ReverseDialog } from './Reversal'
import { qty } from './units'

// Every release from central, and where stock is released to a department (the Release stock popup, also on Overall
// Inventory). `open`: the address asks for the popup. Admins can reverse a release here.
export default function SupplyOut({ isAdmin, open }: { isAdmin: boolean; open: boolean }) {
  const [movements, setMovements] = useState<Movement[] | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [reversing, setReversing] = useState<Movement | null>(null)

  const changes = useChanges()
  useEffect(() => {
    api<Movement[]>('/supply-out').then(setMovements, (e) => setError(e.message))
  }, [changes])

  function onReversed(original: Movement) {
    setMovements((list) => list?.map((x) => (x.id === original.id ? original : x)) ?? null)
    setDone(`Reversed the ${describe(original)}. The stock is back in the central inventory.`)
    setReversing(null)
  }

  const filter = useFilters({ q: '', place: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const shown = movements?.filter((x) =>
    matches(f.q, x.item?.name, x.item?.product_code, x.item?.brand, x.item?.type)
    && (!f.place || x.department?.name === f.place)
    && (!f.user || x.recorded_by?.username === f.user)
    && inDateRange(x.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const columns = isAdmin ? 7 : 6

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Supply Out</h1>
        <ActionLink href="#/supply-out/release" icon="M5 12h14">Release stock</ActionLink>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search releases', placeholder: 'Item, brand, type or code' }}
        fields={[
          { key: 'place', label: 'Department', options: distinct(movements?.map((x) => x.department?.name) ?? []) },
          { key: 'user', label: 'Recorded by', options: distinct(movements?.map((x) => x.recorded_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Date' },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      {isAdmin && <OpenRequests onDone={setDone} />}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Date & time', 'Item', 'Product code', 'Qty out', 'Department', 'Recorded by'].map((h) => (
                <th key={h} className={`${cell} font-bold ${h === 'Qty out' ? 'text-right' : ''}`}>{h}</th>
              ))}
              {isAdmin && <th className={cell}><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((m) => {
              const at = new Date(m.created_at)
              return (
                <tr key={m.id} className="border-t border-navy-100 even:bg-navy-50/60">
                  <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>
                    {at.toLocaleDateString('en-CA')} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className={`${cell} font-bold`}>{m.item?.name ?? '—'}</td>
                  <td className={`${cell} font-mono text-[13px]`}>{m.item?.product_code ?? '—'}</td>
                  <td className={`${cell} text-right whitespace-nowrap`}><span className="font-bold tabular-nums">{qty(m.quantity)}</span> <span className="text-slate-500">{m.unit?.name}</span><ReversalTag m={m} /></td>
                  <td className={cell}>{m.department?.name ?? '—'}</td>
                  <td className={cell}>{m.recorded_by?.username ?? '—'}</td>
                  {isAdmin && <td className={`${cell} text-right`}>{canReverse(m) && <ReverseButton onClick={() => setReversing(m)} />}</td>}
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">{movements?.length ? <NoMatches onClear={clear} /> : 'No stock released yet. Choose Release stock to send some to a department.'}</td></tr>
            )}
            {!movements && !error && (
              <tr><td colSpan={columns} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {movements && <Pager pager={page} total={movements.length} noun={['release', 'releases']} />}

      <ReverseDialog movement={reversing} onClose={() => setReversing(null)} onReversed={onReversed} />
      <Modal open={open} onClose={() => { location.hash = '#/supply-out' }} wide title="Release stock" description="Choose the department, add the products, type how many of each, then release them all.">
        <ReleaseStock isAdmin={isAdmin} />
      </Modal>
    </section>
  )
}

// Departments' open stock requests, oldest first. Fill starts the Release stock list from one (asking first when another
// list is in progress); Decline closes it with a reason the department sees.
function OpenRequests({ onDone }: { onDone: (message: string) => void }) {
  const [requests, setRequests] = useState<StockRequest[] | null>(null)
  const [error, setError] = useState('')
  const [replacing, setReplacing] = useState<StockRequest | null>(null)
  const [declining, setDeclining] = useState<StockRequest | null>(null)
  const changes = useChanges()
  useEffect(() => {
    api<StockRequest[]>('/requests').then(setRequests, (e) => setError(e.message))
  }, [changes])

  function fill(r: StockRequest, sure = false) {
    const draft = loadDraft()
    if (!sure && draft.lines.length && draft.request_id !== r.id) return setReplacing(r)
    // Filling the same request again reloads it if its list was emptied.
    if (sure || draft.request_id !== r.id || !draft.lines.length) fillFrom(r)
    setReplacing(null)
    location.hash = '#/supply-out/release'
  }

  if (error) return <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>
  if (!requests?.length) return null
  return (
    <div className="mb-4 rounded-lg border border-blue-700 bg-blue-50/60">
      <h2 className="border-b border-blue-200 px-4 py-2 text-sm font-bold text-blue-900">
        {requests.length.toLocaleString('en-US')} stock request{requests.length === 1 ? '' : 's'} waiting
      </h2>
      <ul>
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-blue-100 px-4 py-2 text-sm first:border-t-0">
            <div className="min-w-0 flex-1">
              <span className="font-bold">{r.department?.name ?? 'A department'}</span>
              <span className="ml-2 text-slate-500 tabular-nums">{new Date(r.created_at).toLocaleDateString('en-CA')} · {r.requested_by?.username ?? '—'}</span>
              <span className="block">{requestSummary(r)}</span>
              {r.note && <span className="block text-slate-500">“{r.note}”</span>}
            </div>
            <div className="flex gap-2">
              <button onClick={() => fill(r)} className="rounded-sm bg-blue-700 px-4 py-1.5 font-bold text-white hover:bg-blue-800">Fill</button>
              <button onClick={() => setDeclining(r)} className="rounded-sm border border-slate-400 bg-white px-4 py-1.5 font-bold hover:bg-navy-50">Decline</button>
            </div>
          </li>
        ))}
      </ul>

      <Modal open={!!replacing} onClose={() => setReplacing(null)} title="Replace the list being released?" description={`Release stock already has ${loadDraft().lines.length.toLocaleString('en-US')} lines on it. Filling this request replaces them. Nothing has been released yet.`}>
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setReplacing(null)} className={secondaryButton}>Cancel</button>
          <button onClick={() => fill(replacing!, true)} className={primaryButton}>Replace and fill</button>
        </div>
      </Modal>
      <Modal open={!!declining} onClose={() => setDeclining(null)} title={`Decline ${declining?.department?.name ?? 'this'} request?`} description={declining ? requestSummary(declining) : ''}>
        {declining && <DeclineForm request={declining} onCancel={() => setDeclining(null)} onDone={() => { onDone(`Declined the request from ${declining.department?.name ?? 'the department'}.`); setDeclining(null) }} />}
      </Modal>
    </div>
  )
}

function DeclineForm({ request, onCancel, onDone }: { request: StockRequest; onCancel: () => void; onDone: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function decline(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post(`/requests/${request.id}/decline`, Object.fromEntries(new FormData(e.currentTarget)))
      onDone()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  return (
    <form onSubmit={decline}>
      <label className="mb-4 block text-sm font-semibold">
        Reason <span className="font-normal text-slate-500">(the department sees it)</span>
        <textarea name="reason" required rows={2} maxLength={settings.max_note_length} autoFocus placeholder="e.g. out of stock until next delivery" className={field} />
      </label>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Declining…' : 'Decline request'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
