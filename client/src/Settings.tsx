import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, type Department, type DepartmentSettings, loadSettings, money, settings, type Settings as SettingsType } from './api'
import { field, numberKeys, primaryButton, Toast } from './Modal'

type Row = { name: keyof SettingsType; label: string; hint?: string; input: (props: { defaultValue: string }) => ReactNode }

const range = (min: number, max: number) => `${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`
const numberInput = (name: string, min: number, max: number) => ({ defaultValue }: { defaultValue: string }) =>
  <input id={name} name={name} type="number" required min={min} max={max} step={1} inputMode="numeric" onKeyDown={numberKeys} defaultValue={defaultValue} className={`${field} sm:mt-0`} />
// Unit lists are comma-separated, so their box allows a full list of the longest unit names.
const textInput = (name: string, required = true) => ({ defaultValue }: { defaultValue: string }) =>
  <input id={name} name={name} required={required} maxLength={50 * (settings.max_unit_length + 2)} defaultValue={defaultValue} className={`${field} sm:mt-0`} />
// A number setting with its allowed range in the hint; the server checks the same range.
const numberRow = (name: keyof SettingsType, label: string, hint: string, min: number, max: number): Row =>
  ({ name, label, hint: `${hint} ${range(min, max)}`, input: numberInput(name, min, max) })
const lengthRow = (name: keyof SettingsType, label: string, min: number, max: number) =>
  numberRow(name, label, 'Characters.', min, max)
// Every time zone the browser knows, with the saved one kept even if it isn't listed.
const zoneInput = ({ defaultValue }: { defaultValue: string }) => (
  <select id="time_zone" name="time_zone" defaultValue={defaultValue} className={`${field} sm:mt-0`}>
    {[...new Set([defaultValue, ...Intl.supportedValuesOf('timeZone')])].sort().map((z) => <option key={z}>{z}</option>)}
  </select>
)
// Settings that are lists, typed as comma-separated text.
const lists = ['units', 'decimal_units']

// Each category is its own form; saving sends only that category's settings.
const categories: { id: string; title: string; rows: Row[] }[] = [
  {
    id: 'inventory',
    title: 'Inventory',
    rows: [
      { name: 'low_stock_level', label: 'Low stock level', hint: `The default reorder level: a department product gets a LOW tag when its largest unit is at or below this count, unless its item has its own level (Edit item). ${range(0, 1_000_000)}`, input: numberInput('low_stock_level', 0, 1_000_000) },
      { name: 'units', label: 'Unit suggestions', hint: 'Offered in the Add item and Edit item forms, separated by commas. Any other unit can still be typed.', input: textInput('units') },
      { name: 'default_unit', label: 'Default unit for new items', input: textInput('default_unit') },
      { name: 'default_inner_unit', label: 'Default smaller unit', hint: 'Filled in under Pack contents in Add items ("1 box holds 20 pcs").', input: textInput('default_inner_unit') },
      {
        name: 'decimal_units',
        label: 'Units that allow decimals',
        hint: 'A new unit with one of these names accepts quantities like 2.5, separated by commas. Units already added keep their setting; change it in Edit item.',
        input: textInput('decimal_units', false),
      },
      numberRow('max_quantity', 'Largest quantity per entry', 'The most one delivery, release, sale, use or opening can record, in any unit. Stops typos like 10000 for 100.', 1, 1_000_000_000),
      numberRow('max_contents', 'Most a pack can hold', 'The highest “1 box holds …” count.', 1, 1_000_000),
      numberRow('expiry_warn_days', 'Days before expiry to warn', 'Departments that track expiry dates tag stock “Expires soon” this many days before its date, and count it on the dashboard.', 1, 365),
      { name: 'time_zone', label: 'Time zone', hint: 'Where the business is: stock expires at midnight here, so expired stock stops selling then, whatever the device’s clock says.', input: zoneInput },
    ],
  },
  {
    id: 'selling',
    title: 'Departments',
    rows: [
      numberRow('staff_undo_minutes', 'Minutes staff can undo their own entries', 'Department staff can undo their own sales, uses, returns and opened packs this long after recording them (Undo on the message, or Reverse in History). After that, an admin reverses them. 0 turns it off.', 0, 1_440),
      numberRow('max_backdate_days', 'Days a sale can be dated back', 'For a tally typed in late: the Sell tab’s Date can go back this many days. 0 keeps every sale dated today.', 0, 31),
      numberRow('queue_wait_minutes', 'Minutes before a ticket is waiting long', 'Pharmacy queue: a customer waiting longer than this gets a “Waiting long” tag.', 1, 240),
    ],
  },
  {
    id: 'pricing',
    title: 'Pricing',
    rows: [
      { name: 'currency', label: 'Currency', input: () => null }, // rendered by CurrencyRow for the live preview
      numberRow('max_price', 'Highest price per unit', 'Prices above this are refused. Prices already saved stay as they are.', 1, 1_000_000_000),
    ],
  },
  {
    id: 'text',
    title: 'Text lengths',
    rows: [
      lengthRow('max_name_length', 'Item name, brand and type', 10, 500),
      lengthRow('max_code_length', 'Product code', 3, 100),
      lengthRow('max_unit_length', 'Unit name', 2, 50),
      lengthRow('max_supplier_length', 'Supplier', 10, 500),
      lengthRow('max_note_length', 'Notes and reasons', 50, 5_000),
      lengthRow('max_search_length', 'Search boxes', 10, 500),
    ],
  },
  {
    id: 'dashboard',
    title: 'Dashboard',
    rows: [
      numberRow('health_watch_pct', 'Amber card at (% of products LOW)', 'A department’s card on the Master Dashboard turns amber when this share of its products is LOW. Below it the card is green.', 1, 100),
      numberRow('health_warn_pct', 'Orange card at (% of products LOW)', 'Orange from here. Must be higher than the amber limit.', 1, 100),
      numberRow('health_critical_pct', 'Red card at (% of products LOW)', 'Red from here. Must be higher than the orange limit.', 1, 100),
      numberRow('cover_days', 'Days of sales for “days left”', 'Running low on the Master Dashboard estimates how many days a LOW product lasts from what was sold and used over this many days.', 7, 365),
    ],
  },
  {
    id: 'lists',
    title: 'Lists and history',
    rows: [
      { name: 'page_size', label: 'Rows per page', hint: `How many rows each table shows before the pager. ${range(5, 50)}`, input: numberInput('page_size', 5, 50) },
      { name: 'history_limit', label: 'Rows in history lists', hint: `The newest entries shown on Supply In, Supply Out, Central Inventory and the Audit Log. ${range(50, 5_000)}`, input: numberInput('history_limit', 50, 5_000) },
      { name: 'recent_deliveries', label: 'Recent deliveries on department pages', hint: `How many of the latest deliveries each department page lists. ${range(1, 500)}`, input: numberInput('recent_deliveries', 1, 500) },
    ],
  },
  {
    id: 'security',
    title: 'Security',
    rows: [
      { name: 'min_password_length', label: 'Minimum password length', hint: `Applies to new accounts and password changes. ${range(6, 72)}`, input: numberInput('min_password_length', 6, 72) },
      { name: 'session_hours', label: 'Stay signed in for (hours)', hint: `After this long since entering their password, people are asked to sign in again. What they’ve typed is kept. ${range(1, 168)}`, input: numberInput('session_hours', 1, 168) },
      numberRow('login_max_attempts', 'Sign-in tries before a wait', 'Wrong passwords and reset-link requests for one username or email. Then that login waits.', 1, 20),
      numberRow('login_lockout_minutes', 'Minutes to wait after too many tries', 'Tries older than this stop counting.', 1, 1_440),
    ],
  },
]

const rowClass = 'grid gap-x-8 gap-y-2 border-t border-navy-100 px-6 py-3 sm:grid-cols-[1fr_16rem] sm:items-center'
const labelClass = 'text-sm font-semibold'
const hintClass = 'mt-1 block text-sm font-normal text-slate-500'

// Admin-only. Business values the app uses everywhere; saved values apply right away.
export default function Settings() {
  const [active, setActive] = useState(categories[0].id)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  // Each department also gets a section for its own values (department_settings).
  const [departments, setDepartments] = useState<Department[]>([])
  useEffect(() => { api<Department[]>('/departments').then(setDepartments, (e) => setError(e.message)) }, [])
  const department = departments.find((d) => `dept:${d.id}` === active)
  const category = categories.find((c) => c.id === active) ?? categories[0]

  function open(id: string) {
    setActive(id)
    setError('')
    setDone('')
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setDone('')
    const body: Record<string, unknown> = Object.fromEntries(new FormData(e.currentTarget))
    for (const key of lists) {
      if (typeof body[key] === 'string') body[key] = body[key].split(',').map((u) => u.trim()).filter(Boolean)
    }
    try {
      loadSettings(await api<SettingsType>('/settings', { method: 'PATCH', body: JSON.stringify(body) }))
      setDone(`${category.title} settings saved. They apply everywhere right away.`)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <section>
      <h1 className="mb-3 font-display text-2xl font-bold">Settings</h1>

      <div className="grid gap-6 md:grid-cols-[12rem_1fr] md:items-start">
        {/* Side menu on desktop; a scrolling row of categories on phones. */}
        <nav aria-label="Settings categories" className="-mx-4 flex overflow-x-auto px-4 md:mx-0 md:flex-col md:border-l md:border-navy-100 md:px-0">
          {[...categories, ...departments.map((d) => ({ id: `dept:${d.id}`, title: d.name }))].map((c) => (
            <button
              key={c.id}
              onClick={() => open(c.id)}
              aria-current={c.id === active ? 'true' : undefined}
              className="border-b-2 border-transparent px-4 py-2.5 text-left text-sm whitespace-nowrap text-slate-600 hover:text-navy-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 aria-[current=true]:border-blue-700 aria-[current=true]:font-bold aria-[current=true]:text-navy-900 md:-ml-px md:border-b-0 md:border-l-2"
            >
              {c.title}
            </button>
          ))}
        </nav>

        {department && (
          <DepartmentForm
            key={department.id}
            department={department}
            onSaved={(own) => setDepartments((list) => list.map((d) => (d.id === department.id ? { ...d, settings: own } : d)))}
          />
        )}
        {/* Keyed by category so each form starts from the saved values. */}
        {!department && <form key={category.id} onSubmit={save} className="min-w-0 rounded-lg border border-navy-100 bg-white">
          <h2 className="px-6 py-3 font-display text-xl font-bold">{category.title}</h2>

          {category.rows.map((r) => r.name === 'currency' ? <CurrencyRow key={r.name} /> : (
            <div key={r.name} className={rowClass}>
              <label htmlFor={r.name} className={labelClass}>
                {r.label}
                {r.hint && <span className={hintClass}>{r.hint}</span>}
              </label>
              {r.input({ defaultValue: Array.isArray(settings[r.name]) ? (settings[r.name] as string[]).join(', ') : String(settings[r.name]) })}
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-navy-100 bg-navy-50/60 px-6 py-4">
            {error && <p role="alert" className="mr-auto text-sm text-red-600">{error}</p>}
            <Toast message={done} onClose={() => setDone('')} />
            <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>}
      </div>
    </section>
  )
}

// Shows what a price looks like in the typed currency; no preview until it's a valid code.
function CurrencyRow() {
  const [currency, setCurrency] = useState(settings.currency)
  let preview = ''
  try { if (/^[A-Z]{3}$/.test(currency)) preview = money(1250, currency) } catch { /* unknown code */ }
  return (
    <div className={rowClass}>
      <label htmlFor="currency" className={labelClass}>
        Currency
        <span className={hintClass}>3-letter code, such as PHP or USD. {preview && <>Prices show as <span className="font-semibold text-navy-900">{preview}</span>.</>}</span>
      </label>
      <input id="currency" name="currency" required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} autoCapitalize="characters" className={`${field} uppercase sm:mt-0`} />
    </div>
  )
}

// A department's own values: each one left empty uses the global setting (shown as its placeholder). Hardware also sets
// its defect reasons and when a pick-up is waiting long.
const departmentRows: [key: keyof DepartmentSettings & keyof SettingsType, label: string, hint: string, min: number, max: number][] = [
  ['low_stock_level', 'Low stock level', 'Its products get a LOW tag at or below this count, unless an item has its own level.', 0, 1_000_000],
  ['max_quantity', 'Largest quantity per entry', 'The most one sale, use, opening or count here can record.', 1, 1_000_000_000],
  ['staff_undo_minutes', 'Minutes staff can undo their own entries', '0 turns it off.', 0, 1_440],
  ['max_backdate_days', 'Days a sale can be dated back', '0 keeps every sale dated today.', 0, 31],
]
function DepartmentForm({ department, onSaved }: { department: Department; onSaved: (own: DepartmentSettings) => void }) {
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  const own = department.settings
  const hardware = department.code === 'hardware'

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setDone('')
    const body: Record<string, unknown> = Object.fromEntries(new FormData(e.currentTarget))
    if (typeof body.defect_reasons === 'string') body.defect_reasons = body.defect_reasons.split(',').map((r) => r.trim()).filter(Boolean)
    try {
      onSaved(await api<DepartmentSettings>(`/departments/${department.id}/settings`, { method: 'PATCH', body: JSON.stringify(body) }))
      setDone(`${department.name} settings saved.`)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <form onSubmit={save} className="min-w-0 rounded-lg border border-navy-100 bg-white">
      <h2 className="px-6 pt-3 font-display text-xl font-bold">{department.name}</h2>
      <p className="px-6 pb-3 text-sm text-slate-500">Only for {department.name}. Leave a field empty to use the global setting.</p>
      {departmentRows.map(([key, label, hint, min, max]) => (
        <div key={key} className={rowClass}>
          <label htmlFor={key} className={labelClass}>
            {label}
            <span className={hintClass}>{hint} {range(min, max)}</span>
          </label>
          <input id={key} name={key} type="number" min={min} max={max} step={1} inputMode="numeric" onKeyDown={numberKeys}
            defaultValue={own?.[key] ?? ''} placeholder={`Global: ${(settings[key] as number).toLocaleString('en-US')}`} className={`${field} sm:mt-0`} />
        </div>
      ))}
      {hardware && (<>
        <div className={rowClass}>
          <label htmlFor="defect_reasons" className={labelClass}>
            Defect reasons
            <span className={hintClass}>Offered when stock is marked defective, separated by commas. Empty: staff type the reason.</span>
          </label>
          <input id="defect_reasons" name="defect_reasons" maxLength={50 * (settings.max_name_length + 2)} defaultValue={own?.defect_reasons?.join(', ') ?? ''} className={`${field} sm:mt-0`} />
        </div>
        <div className={rowClass}>
          <label htmlFor="pickup_wait_days" className={labelClass}>
            Days before a pick-up is waiting long
            <span className={hintClass}>For pick-up tags a customer’s goods still here after this many days. {range(1, 365)}</span>
          </label>
          <input id="pickup_wait_days" name="pickup_wait_days" type="number" min={1} max={365} step={1} inputMode="numeric" onKeyDown={numberKeys}
            defaultValue={own?.pickup_wait_days ?? ''} placeholder="Not set: no tag" className={`${field} sm:mt-0`} />
        </div>
      </>)}
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-navy-100 bg-navy-50/60 px-6 py-4">
        {error && <p role="alert" className="mr-auto text-sm text-red-600">{error}</p>}
        <Toast message={done} onClose={() => setDone('')} />
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  )
}
