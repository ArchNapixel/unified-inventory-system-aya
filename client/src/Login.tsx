import { useState, type FormEvent } from 'react'

export default function Login({ onLogin }: { onLogin: (email: string, password: string) => Promise<void> }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setBusy(true)
    try {
      await onLogin(String(f.get('email')), String(f.get('password')))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  const input = 'mt-1 w-full rounded-lg border border-sky-200 px-3 py-2 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200'

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-sky-50 p-6">
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        <polygon points="0,0 28,0 0,38" className="fill-sky-200/60" />
        <polygon points="0,0 14,0 0,62" className="fill-sky-300/30" />
        <polygon points="100,100 66,100 100,58" className="fill-sky-200/60" />
        <polygon points="100,100 100,30 84,100" className="fill-blue-300/25" />
        <polygon points="100,0 88,0 100,14" className="fill-sky-300/40" />
        <polygon points="0,100 10,86 20,100" className="fill-blue-200/50" />
      </svg>

      <form onSubmit={submit} className="relative w-full max-w-sm rounded-2xl border border-sky-100 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-800">Inventory</h1>
        <p className="mb-6 text-sm text-slate-500">Sign in to continue</p>

        <label className="mb-4 block text-sm font-medium text-slate-700">
          Email
          <input name="email" type="email" autoComplete="email" required autoFocus className={input} />
        </label>
        <label className="mb-6 block text-sm font-medium text-slate-700">
          Password
          <input name="password" type="password" autoComplete="current-password" required className={input} />
        </label>

        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

        <button disabled={busy} className="w-full rounded-lg bg-sky-500 py-2 font-medium text-white hover:bg-sky-600 focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:outline-none disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  )
}
