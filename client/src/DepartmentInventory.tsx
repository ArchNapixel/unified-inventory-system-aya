import { useEffect, useState, type FormEvent } from 'react'
import { api, currencySymbol, money, plural, post, settings, type Department } from './api'
import { Price } from './ItemTable'
import { canReverse, MovementNote, ReverseButton, ReverseEntryDialog } from './Reversal'
import { qty } from './units'
import { FilterBar, inDateRange, matches, NoMatches, Pager, Tabs, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, rowButton, secondaryButton, Toast } from './Modal'

// One row per item and unit: a department can hold boxes and loose pieces of the same item.
type StockRow = {
  item_id: string
  unit_id: string
  quantity: number
  deliveries: number
  last_received_at: string | null // null: the stock came from opening packs, not a delivery
  item: { id: string; name: string; product_code: string | null; units: { id: string; name: string; decimals: boolean }[] } | null
  unit: {
    name: string
    price: number | null // what applies here: the department price, else the normal price
    normal_price: number | null
    department_price: number | null
    contains: number | null // "1 box = 50 pc"; null = not known until the first opening
    contains_unit_id: string | null
    decimals: boolean
  }
}

// Something that changed this department's stock, with only its lines here.
type HistoryEntry = {
  id: string
  kind: 'release' | 'open' | 'reverse' | 'receive' | 'sale' | 'use'
  note: string | null
  reverses: string | null
  created_at: string
  recorded_by: { username: string } | null
  lines: { id: number; quantity: number; price: number | null; unit_id: string; item: { name: string; product_code: string | null } | null; unit: { name: string } | null }[]
  reversal: { note: string | null; created_at: string; recorded_by: { username: string } | null } | null
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA')
const what = { release: 'Delivery from central', open: 'Opened', reverse: 'Reversal', receive: 'Delivery', sale: 'Sold', use: 'Used' }
// What the Reverse dialog calls each kind, and what reversing it does (anything else goes back to central).
const noun = { release: 'delivery', receive: 'delivery', open: 'opening', sale: 'sale', use: 'use', reverse: 'reversal' }
const undoes: Partial<Record<HistoryEntry['kind'], string>> = {
  open: 'The packs come back and the pieces are taken away, if they’re all still here.',
  sale: 'The stock comes back to this department.',
  use: 'The stock comes back to this department.',
}
// "−1 box · +50 pc"; a sale adds its amount: "−3 pc · ₱30.00"
const changes = (e: HistoryEntry) => e.lines.map((l) =>
  `${l.quantity < 0 ? '−' : '+'}${qty(Math.abs(l.quantity))} ${l.unit?.name ?? ''}${l.price === null ? '' : ` · ${money(Math.abs(l.quantity) * l.price)}`}`).join(' · ')

// `staff`: shown to the department's own staff, without links and actions only admins have. Admins and staff
// can both open packs and record sales and use; only admins set department prices and reverse entries.
export default function DepartmentInventory({ id, staff = false }: { id: string; staff?: boolean }) {
  const isAdmin = !staff
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [stock, setStock] = useState<StockRow[] | null>(null)
  const [history, setHistory] = useState<HistoryEntry[] | null>(null)
  const [opening, setOpening] = useState<StockRow | null>(null)
  const [pricing, setPricing] = useState<StockRow | null>(null)
  const [selling, setSelling] = useState<{ row: StockRow; kind: 'sale' | 'use' } | null>(null)
  const [reversing, setReversing] = useState<HistoryEntry | null>(null)
  const filter = useFilters({ q: '', stock: '', price: '', from: '', to: '' })
  const historyFilter = useFilters({ q: '', kind: '', from: '', to: '' })
  const hf = historyFilter.filters
  const { filters: f, clear } = filter
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  // Stock and history change together (an opening touches both), so they're always reloaded together.
  function load() {
    const fail = (e: Error) => setError(e.message)
    api<StockRow[]>(`/departments/${id}/stock`).then(
      (rows) => setStock(rows.sort((a, b) => (a.item?.name ?? '').localeCompare(b.item?.name ?? '') || a.unit.name.localeCompare(b.unit.name))),
      fail,
    )
    api<HistoryEntry[]>(`/departments/${id}/history`).then(setHistory, fail)
  }
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === id) ?? null), (e) => setError(e.message))
    load()
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  function changed(message: string) {
    setOpening(null)
    setPricing(null)
    setSelling(null)
    setReversing(null)
    setError('')
    setDone(message)
    load()
  }

  const low = settings.low_stock_level
  const shown = stock?.filter((r) =>
    matches(f.q, r.item?.name, r.item?.product_code)
    && (!f.stock || (f.stock === 'low' ? r.quantity <= low : r.quantity > low))
    && (!f.price || (f.price === 'none') === (r.unit.price === null))
    && inDateRange(r.last_received_at ?? '', f.from, f.to))
  const itemCount = new Set(stock?.map((r) => r.item_id)).size
  const lowCount = stock?.filter((r) => r.quantity <= low).length ?? 0
  const lastDelivery = stock?.reduce<string | null>((max, r) => (r.last_received_at && (!max || r.last_received_at > max) ? r.last_received_at : max), null)
  const page = usePage(shown, f)
  const historyShown = history?.filter((e) =>
    e.lines.some((l) => matches(hf.q, l.item?.name, l.item?.product_code, e.note))
    && (!hf.kind || (hf.kind === 'reverse' ? !!e.reverses : !e.reverses && e.kind === hf.kind))
    && inDateRange(e.created_at, hf.from, hf.to))
  const historyPage = usePage(historyShown, hf)
  const [tab, setTab] = useState<'stock' | 'history'>('stock')
  const cell = 'px-3 py-2'

  if (department === null) {
    return <p className="text-sm text-slate-500">That department doesn’t exist. <a href="#/departments" className="font-semibold text-blue-700 hover:underline">See all departments</a></p>
  }
  const name = department?.name ?? '…'

  return (
    <section>
      <div className="mb-3">
        {!staff && <a href="#/departments" className="text-sm font-semibold text-blue-700 hover:underline">← Departments</a>}
        <h1 className="mt-1 font-display text-2xl font-bold">
          {name}
          {department?.code && <span className="ml-3 align-middle font-mono text-base font-normal text-slate-500">{department.code}</span>}
          {department && !department.active && <span className="ml-3 rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 align-middle font-sans text-xs font-bold text-slate-600">Inactive</span>}
        </h1>
      </div>

      <dl className="mb-3 grid gap-3 sm:grid-cols-3">
        {[
          ['Items', stock ? plural(itemCount) : '…'],
          [`Low stock (${low.toLocaleString('en-US')} or fewer)`, stock ? lowCount.toLocaleString('en-US') : '…'],
          ['Last delivery', stock ? (lastDelivery ? day(lastDelivery) : '—') : '…'],
        ].map(([label, value]) => (
          <div key={label} className="border border-navy-100 bg-white px-4 py-2">
            <dt className="text-sm text-slate-500">{label}</dt>
            <dd className="font-display text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <div className="mb-3">
        <Tabs tabs={[['stock', 'Stock'], ['history', 'History']]} active={tab} onChange={setTab} />
      </div>

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      {tab === 'stock' && (<>
      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search this department’s items', placeholder: 'Name or code' }}
        fields={[
          { key: 'stock', label: 'Stock', options: [['low', `Low (${low.toLocaleString('en-US')} or fewer)`], ['ok', `Above ${low.toLocaleString('en-US')}`]] },
          { key: 'price', label: 'Price', options: [['priced', 'Priced'], ['none', 'Needs price']] },
          { from: 'from', to: 'to', label: 'Last received' },
        ]}
      />

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} font-bold`}>Product code</th>
              <th className={`${cell} text-right font-bold`}>Qty</th>
              <th className={`${cell} text-right font-bold`}>Price</th>
              <th className={`${cell} text-right font-bold`}>Deliveries</th>
              <th className={`${cell} font-bold`}>Last received</th>
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((r) => (
              <tr key={r.unit_id} className="border-t border-navy-100 even:bg-navy-50/60">
                <td className={`${cell} font-bold`}>{r.item?.name ?? '—'}</td>
                <td className={`${cell} font-mono text-[13px]`}>{r.item?.product_code ?? '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  {r.quantity <= settings.low_stock_level && (
                    <span className="mr-2.5 rounded-sm border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">LOW</span>
                  )}
                  <span className="font-bold tabular-nums">{qty(r.quantity)}</span> <span className="text-slate-500">{r.unit.name}</span>
                </td>
                {/* Always the current price, so the owner's changes show here right away. Admins see when it's this department's own. */}
                <td className={`${cell} text-right`}>
                  <Price price={r.unit.price} unit={r.unit.name} />
                  {isAdmin && r.unit.department_price !== null && <span className="mt-0.5 block text-xs text-slate-500">{name} price</span>}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{r.deliveries.toLocaleString('en-US')}</td>
                <td className={`${cell} whitespace-nowrap text-slate-500 tabular-nums`}>{r.last_received_at ? day(r.last_received_at) : '—'}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  <div className="-my-2 flex justify-end gap-2">
                    <button
                      onClick={() => setSelling({ row: r, kind: 'sale' })}
                      disabled={r.unit.price === null}
                      title={r.unit.price === null ? 'Needs a price before it can be sold' : undefined}
                      className={`${rowButton} text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400`}
                    >Sell</button>
                    <button onClick={() => setSelling({ row: r, kind: 'use' })} className={`${rowButton} text-blue-700`}>Use</button>
                    <button onClick={() => setOpening(r)} className={`${rowButton} text-blue-700`}>Open</button>
                    {isAdmin && <button onClick={() => setPricing(r)} className={`${rowButton} text-blue-700`}>Set price</button>}
                  </div>
                </td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                  {stock?.length
                    ? <NoMatches onClear={clear} />
                    : staff ? `No stock has been released to ${name} yet.`
                    : <>No stock released to {name} yet. <a href="#/supply-out/new" className="font-semibold text-blue-700 hover:underline">Release stock</a> to send items here.</>}
                </td>
              </tr>
            )}
            {!stock && !error && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>}
          </tbody>
        </table>
      </div>
      {stock && <Pager pager={page} total={stock.length} noun={['row', 'rows']} />}
      </>)}

      {tab === 'history' && (<>
      {history?.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing yet. Deliveries from central, opened packs, sales and use show up here.</p>
      ) : (<>
        <FilterBar
          filter={historyFilter}
          search={{ key: 'q', label: 'Search this department’s history', placeholder: 'Item, code or note' }}
          fields={[
            { key: 'kind', label: 'What', options: [['release', 'Delivery from central'], ['sale', 'Sold'], ['use', 'Used'], ['open', 'Opened'], ['reverse', 'Reversal']] },
            { from: 'from', to: 'to', label: 'Date' },
          ]}
        />
        <div className="overflow-x-auto border border-navy-100 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-slate-600">
              <tr>
                {['Date & time', 'What', 'Item', 'Change', 'Note', 'By'].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
                {isAdmin && <th className="px-3 py-2"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {historyPage.rows?.map((e) => {
                const at = new Date(e.created_at)
                return (
                  <tr key={e.id} className="border-t border-navy-50">
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500 tabular-nums">{day(e.created_at)} {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{what[e.kind]}</td>
                    <td className="px-3 py-2 font-semibold">{e.lines[0]?.item?.name ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">{changes(e)}</td>
                    <td className="px-3 py-2 text-slate-600"><MovementNote m={e} /></td>
                    <td className="px-3 py-2">{e.recorded_by?.username ?? '—'}</td>
                    {isAdmin && <td className="px-3 py-2 text-right">{canReverse(e) && <ReverseButton onClick={() => setReversing(e)} />}</td>}
                  </tr>
                )
              })}
              {historyShown?.length === 0 && (
                <tr><td colSpan={isAdmin ? 7 : 6} className="px-4 py-6 text-center text-slate-500"><NoMatches onClear={historyFilter.clear} /></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </>)}
      {history && <Pager pager={historyPage} total={history.length} noun={['entry', 'entries']} />}
      {history?.length === settings.history_limit && <p className="text-sm text-slate-500">The latest {settings.history_limit.toLocaleString('en-US')} are shown.</p>}
      </>)}

      <Modal open={!!opening} onClose={() => setOpening(null)} title={`Open ${opening?.unit.name ?? ''}`} description={`${opening?.item?.name ?? ''} · ${qty(opening?.quantity ?? 0)} ${opening?.unit.name ?? ''} at ${name}`}>
        {opening && <OpenForm departmentId={id} departmentName={name} row={opening} onDone={changed} onCancel={() => setOpening(null)} />}
      </Modal>
      <Modal
        open={!!selling}
        onClose={() => setSelling(null)}
        title={`${selling?.kind === 'use' ? 'Use' : 'Sell'} ${selling?.row.item?.name ?? ''}`}
        description={`${qty(selling?.row.quantity ?? 0)} ${selling?.row.unit.name ?? ''} at ${name}${selling?.kind === 'use' ? '. For supplies the business uses up itself: no money is recorded.' : ''}`}
      >
        {selling && <SaleForm departmentId={id} departmentName={name} row={selling.row} kind={selling.kind} onDone={changed} onCancel={() => setSelling(null)} />}
      </Modal>
      <Modal open={!!pricing} onClose={() => setPricing(null)} title={`Price per ${pricing?.unit.name ?? ''} at ${name}`} description={`${pricing?.item?.name ?? ''}. Applies only here; other departments keep the normal price.`}>
        {pricing && <PriceForm departmentId={id} departmentName={name} row={pricing} onDone={changed} onCancel={() => setPricing(null)} />}
      </Modal>
      <ReverseEntryDialog
        entry={reversing && { id: reversing.id, created_at: reversing.created_at, noun: noun[reversing.kind], summary: `${what[reversing.kind].toLowerCase()} of ${reversing.lines[0]?.item?.name ?? 'an item'} (${changes(reversing)})` }}
        description={`${(reversing && undoes[reversing.kind]) ?? 'The stock returns to the central inventory.'} Both entries stay in the history.`}
        onClose={() => setReversing(null)}
        onReversed={() => changed(`Reversed the ${reversing ? noun[reversing.kind] : 'entry'}.`)}
      />
    </section>
  )
}

type FormProps = { departmentId: string; departmentName: string; row: StockRow; onDone: (message: string) => void; onCancel: () => void }

// Opening packs. The first time a unit is opened it asks what 1 holds; afterwards it uses the saved contents and asks
// only how many to open, with the count actually found for a short box (a note is then required).
function OpenForm({ departmentId, departmentName, row, onDone, onCancel }: FormProps) {
  const { unit, item } = row
  const known = unit.contains_unit_id !== null
  const savedInner = item?.units.find((u) => u.id === unit.contains_unit_id)?.name
  const [count, setCount] = useState('1')
  const [contains, setContains] = useState('')
  const [inner, setInner] = useState('pc')
  const [actual, setActual] = useState<string | null>(null) // null until typed: then the expected count shows
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const holds = known ? unit.contains ?? 0 : Number(contains) || 0
  const innerName = known ? savedInner ?? '' : inner.trim()
  const expected = (Number(count) || 0) * holds
  const found = actual === null ? expected : Number(actual) || 0
  const differs = actual !== null && found !== expected
  // Decimals for the pieces: the existing unit's setting, or Settings' list for a new unit.
  const innerUnit = item?.units.find((u) => u.name.toLowerCase() === innerName.toLowerCase())
  const innerDecimals = innerUnit ? innerUnit.decimals : settings.decimal_units.some((u) => u.toLowerCase() === innerName.toLowerCase())

  async function open(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const form = Object.fromEntries(new FormData(e.currentTarget))
    try {
      await post(`/departments/${departmentId}/open`, { ...form, unit_id: row.unit_id, actual: actual === null ? '' : actual })
      onDone(`Opened ${qty(Number(count))} ${unit.name} of ${item?.name ?? 'the item'}: +${qty(found)} ${innerName} at ${departmentName}.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={open}>
      {known ? (
        <p className="mb-4 text-sm">1 {unit.name} = <span className="font-bold tabular-nums">{qty(holds)}</span> {innerName}</p>
      ) : (
        <div className="mb-4">
          <p className="mb-2 text-sm text-slate-600">First time opening this {unit.name}. What does 1 {unit.name} hold?</p>
          <div className="grid grid-cols-2 gap-4">
            <label className="block text-sm font-semibold">
              How many
              <input name="contains" type="number" required min={0.001} step="any" inputMode="decimal" value={contains} onChange={(e) => setContains(e.target.value)} autoFocus className={field} />
            </label>
            <label className="block text-sm font-semibold">
              Of what unit
              <input name="inner_unit" required list="inner-units" autoComplete="off" value={inner} onChange={(e) => setInner(e.target.value)} className={field} />
              <datalist id="inner-units">
                {[...new Set([...(item?.units.filter((u) => u.id !== row.unit_id).map((u) => u.name) ?? []), ...settings.units])].map((u) => <option key={u} value={u} />)}
              </datalist>
            </label>
          </div>
        </div>
      )}
      <div className="mb-4 grid grid-cols-2 gap-4">
        <label className="block text-sm font-semibold">
          {unit.name} to open
          <input name="count" type="number" required min={unit.decimals ? 0.001 : 1} max={row.quantity} step={unit.decimals ? 'any' : 1} value={count} onChange={(e) => setCount(e.target.value)} autoFocus={known} className={field} />
        </label>
        <label className="block text-sm font-semibold">
          {innerName || 'Pieces'} actually inside
          <input type="number" min={0} step={innerDecimals ? 'any' : 1} value={actual ?? (holds ? String(expected) : '')} onChange={(e) => setActual(e.target.value)} className={field} />
        </label>
      </div>
      <label className="mb-4 block text-sm font-semibold">
        Note {differs ? <span className="font-normal text-amber-800">(required: the count differs from {qty(expected)})</span> : <span className="font-normal text-slate-400">(optional)</span>}
        <input name="note" required={differs} placeholder={differs ? 'e.g. two pens missing' : undefined} className={field} />
      </label>
      {holds > 0 && innerName && <p className="mb-5 text-sm text-slate-600">{departmentName} gets <span className="font-bold tabular-nums">{qty(found)}</span> {innerName}.</p>}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Opening…' : `Open ${qty(Number(count) || 0)} ${unit.name}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

// Selling (at the price that applies here, which staff can't change) or using up stock. The server records the price.
function SaleForm({ departmentId, departmentName, row, kind, onDone, onCancel }: FormProps & { kind: 'sale' | 'use' }) {
  const { unit, item } = row
  const [quantity, setQuantity] = useState('1')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(quantity) || 0

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post(`/departments/${departmentId}/sales`, { ...Object.fromEntries(new FormData(e.currentTarget)), unit_id: row.unit_id, kind })
      onDone(`${kind === 'sale' ? 'Sold' : 'Used'} ${qty(n)} ${unit.name} of ${item?.name ?? 'the item'} at ${departmentName}${kind === 'sale' && unit.price !== null ? ` for ${money(n * unit.price)}` : ''}.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <label className="mb-4 block text-sm font-semibold">
        {unit.name} {kind === 'sale' ? 'sold' : 'used'}
        <input name="quantity" type="number" required min={unit.decimals ? 0.001 : 1} max={row.quantity} step={unit.decimals ? 'any' : 1} inputMode={unit.decimals ? 'decimal' : 'numeric'} value={quantity} onChange={(e) => setQuantity(e.target.value)} autoFocus className={field} />
      </label>
      <label className="mb-4 block text-sm font-semibold">
        Note <span className="font-normal text-slate-400">(optional)</span>
        <input name="note" placeholder={kind === 'use' ? 'e.g. for the front desk' : undefined} className={field} />
      </label>
      {kind === 'sale' && unit.price !== null && (
        <p className="mb-5 text-sm text-slate-600">
          {qty(n)} {unit.name} × {money(unit.price)} = <span className="font-bold tabular-nums">{money(n * unit.price)}</span>
        </p>
      )}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : `${kind === 'sale' ? 'Sell' : 'Use'} ${qty(n)} ${unit.name}`}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}

// Admins set this unit's price at this department; empty goes back to the normal price.
function PriceForm({ departmentId, departmentName, row, onDone, onCancel }: FormProps) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const price = new FormData(e.currentTarget).get('price')
    try {
      await api(`/departments/${departmentId}/prices/${row.unit_id}`, { method: 'PUT', body: JSON.stringify({ price }) })
      onDone(price ? `Set ${row.item?.name ?? 'the item'} to ${money(Number(price))} per ${row.unit.name} at ${departmentName}.` : `${row.item?.name ?? 'The item'} uses the normal price at ${departmentName} again.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <label className="mb-2 block text-sm font-semibold">
        Price per {row.unit.name} ({currencySymbol()})
        <input name="price" type="number" min={0} step="0.01" inputMode="decimal" defaultValue={row.unit.department_price ?? ''} autoFocus className={field} />
      </label>
      <p className="mb-6 text-sm text-slate-500">
        Normal price: {row.unit.normal_price === null ? 'not set yet' : money(row.unit.normal_price)}. Leave empty to use it.
      </p>
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save price'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
