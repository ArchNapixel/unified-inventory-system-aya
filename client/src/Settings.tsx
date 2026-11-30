import { useState, type FormEvent, type ReactNode } from 'react'
import { api, money, settings, type Settings as SettingsType } from './api'
import { field, primaryButton } from './Modal'

type Row = { name: keyof SettingsType; label: string; hint?: string; input: (props: { defaultValue: string }) => ReactNode }

const range = (min: number, max: number) => `${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}.`
const numberInput = (name: string, min: number, max: number) => ({ defaultValue }: { defaultValue: string }) =>
  <input id={name} name={name} type="number" required min={min} max={max} step={1} inputMode="numeric" defaultValue={defaultValue} className={`${field} sm:mt-0`} />
const textInput = (name: string) => ({ defaultValue }: { defaultValue: string }) =>
  <input id={name} name={name} required defaultValue={defaultValue} className={`${field} sm:mt-0`} />

// Each category is its own form; saving sends only that category's settings.
const categories: { id: string; title: string; description: string; rows: Row[] }[] = [
  {
    id: 'inventory',
    title: 'Inventory',
    description: 'How stock is counted and labelled.',
    rows: [
      { name: 'low_stock_level', label: 'Low stock level', hint: `Items at or below this count get a LOW tag. ${range(0, 1_000_000)}`, input: numberInput('low_stock_level', 0, 1_000_000) },
      { name: 'units', label: 'Unit suggestions', hint: 'Offered in the Add item and Edit item forms, separated by commas. Any other unit can still be typed.', input: textInput('units') },
      { name: 'default_unit', label: 'Default unit for new items', input: textInput('default_unit') },
    ],
  },
  {
    id: 'pricing',
    title: 'Pricing',
    description: 'How prices are shown.',
    rows: [{ name: 'currency', label: 'Currency', input: () => null }], // rendered by CurrencyRow for the live preview
  },
  {
    id: 'lists',
    title: 'Lists and history',
    description: 'How much each page shows.',
    rows: [
      { name: 'history_limit', label: 'Rows in history lists', hint: `The newest entries shown on Supply In, Supply Out, Overall Inventory and the Audit Log. ${range(50, 5_000)}`, input: numberInput('history_limit', 50, 5_000) },
      { name: 'recent_deliveries', label: 'Recent deliveries on department pages', hint: `How many of the latest deliveries each department page lists. ${range(1, 500)}`, input: numberInput('recent_deliveries', 1, 500) },
    ],
  },
  {
    id: 'security',
    title: 'Security',
    description: 'Sign-in rules.',
    rows: [
      { name: 'min_password_length', label: 'Minimum password length', hint: `Applies to new accounts and password changes. ${range(6, 72)}`, input: numberInput('min_password_length', 6, 72) },
    ],
  },
]

const rowClass = 'grid gap-x-8 gap-y-2 border-t border-navy-100 px-6 py-5 sm:grid-cols-[1fr_16rem] sm:items-center'
const labelClass = 'text-sm font-semibold'
const hintClass = 'mt-1 block text-sm font-normal text-slate-500'

// Admin-only. Business values the app uses everywhere; saved values apply right away.
export default function Settings() {
  const [active, setActive] = useState(categories[0].id)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  const category = categories.find((c) => c.id === active)!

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
    if (typeof body.units === 'string') body.units = body.units.split(',').map((u) => u.trim()).filter(Boolean)
    try {
      Object.assign(settings, await api<SettingsType>('/settings', { method: 'PATCH', body: JSON.stringify(body) }))
      setDone(`${category.title} settings saved. They apply everywhere right away.`)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <section>
      <h1 className="font-display text-4xl font-bold">Settings</h1>
      <p className="mt-1 mb-7 text-sm text-slate-500">Values the whole app uses. Changes are recorded in the audit log.</p>

      <div className="grid gap-6 md:grid-cols-[12rem_1fr] md:items-start">
        {/* Side menu on desktop; a scrolling row of categories on phones. */}
        <nav aria-label="Settings categories" className="-mx-4 flex overflow-x-auto px-4 md:mx-0 md:flex-col md:border-l md:border-navy-100 md:px-0">
          {categories.map((c) => (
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

        {/* Keyed by category so each form starts from the saved values. */}
        <form key={category.id} onSubmit={save} className="min-w-0 border border-navy-100 bg-white">
          <div className="px-6 py-5">
            <h2 className="font-display text-2xl font-bold">{category.title}</h2>
            <p className="mt-1 text-sm text-slate-500">{category.description}</p>
          </div>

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
            {done && <p role="status" className="mr-auto text-sm font-semibold text-blue-800">{done}</p>}
            <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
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
