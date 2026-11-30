import { useState, type FormEvent } from 'react'
import { api, money, settings, type Settings as SettingsType } from './api'
import { field, primaryButton } from './Modal'

const numberFields: { name: keyof SettingsType; label: string; hint: string; min: number; max: number }[] = [
  { name: 'low_stock_level', label: 'Low stock level', hint: 'Items at or below this count get a LOW tag.', min: 0, max: 1_000_000 },
  { name: 'recent_deliveries', label: 'Recent deliveries on department pages', hint: 'How many of the latest deliveries each department page lists.', min: 1, max: 500 },
  { name: 'history_limit', label: 'Rows in history lists', hint: 'The newest entries shown on Supply In, Supply Out, Overall Inventory and the Audit Log.', min: 50, max: 5_000 },
  { name: 'min_password_length', label: 'Minimum password length', hint: 'Applies to new accounts and password changes.', min: 6, max: 72 },
]

// Admin-only. Business values the app uses everywhere; saved values apply right away.
export default function Settings() {
  const [currency, setCurrency] = useState(settings.currency)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    setDone('')
    const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
    const body = { ...form, units: form.units.split(',').map((u) => u.trim()).filter(Boolean) }
    try {
      Object.assign(settings, await api<SettingsType>('/settings', { method: 'PATCH', body: JSON.stringify(body) }))
      setDone('Settings saved. They apply everywhere right away.')
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  // Shows what a price looks like in the typed currency; nothing until it's a valid code.
  let preview = ''
  try { if (/^[A-Za-z]{3}$/.test(currency)) preview = money(1250, currency.toUpperCase()) } catch { /* unknown code */ }
  const hint = 'mt-1 block text-sm font-normal text-slate-500'

  return (
    <section>
      <h1 className="font-display text-4xl font-bold">Settings</h1>
      <p className="mt-1 mb-7 text-sm text-slate-500">Values the whole app uses. Changes are recorded in the audit log.</p>

      <form onSubmit={save} className="max-w-xl border border-navy-100 bg-white p-6 sm:p-8">
        {numberFields.map((f) => (
          <label key={f.name} className="mb-5 block text-sm font-semibold">
            {f.label}
            <span className={hint}>{f.hint} {f.min.toLocaleString('en-US')} to {f.max.toLocaleString('en-US')}.</span>
            <input name={f.name} type="number" required min={f.min} max={f.max} step={1} inputMode="numeric" defaultValue={settings[f.name] as number} className={`${field} max-w-48`} />
          </label>
        ))}

        <label className="mb-5 block text-sm font-semibold">
          Unit suggestions
          <span className={hint}>Offered in the Add item and Edit item forms, separated by commas. Any other unit can still be typed.</span>
          <input name="units" required defaultValue={settings.units.join(', ')} className={field} />
        </label>

        <label className="mb-5 block text-sm font-semibold">
          Default unit for new items
          <input name="default_unit" required defaultValue={settings.default_unit} className={`${field} max-w-48`} />
        </label>

        <label className="mb-6 block text-sm font-semibold">
          Currency
          <span className={hint}>3-letter code, such as PHP or USD. {preview && <>Prices show as <span className="font-semibold text-navy-900">{preview}</span>.</>}</span>
          <input name="currency" required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} autoCapitalize="characters" className={`${field} max-w-28 uppercase`} />
        </label>

        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
        {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}

        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save settings'}</button>
      </form>
    </section>
  )
}
