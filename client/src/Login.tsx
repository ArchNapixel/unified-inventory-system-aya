import { useState, type FormEvent } from 'react'

type Mode = 'login' | 'forgot' | 'sent' | 'reset'

type Props = {
  reset: boolean
  notice?: string
  onLogin: (login: string, password: string) => Promise<void>
  onForgot: (login: string) => Promise<void>
  onReset: (password: string) => Promise<void>
}

const subtitle: Record<Mode, string> = {
  login: 'Sign in to continue',
  forgot: 'We’ll email you a link to reset your password',
  sent: 'Check your email',
  reset: 'Set a new password',
}

export default function Login({ reset, notice = '', onLogin, onForgot, onReset }: Props) {
  const [mode, setMode] = useState<Mode>(reset ? 'reset' : 'login')
  const [error, setError] = useState(notice)
  const [busy, setBusy] = useState(false)

  function go(next: Mode) {
    setError('')
    setMode(next)
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    const field = (name: string) => String(f.get(name))
    setBusy(true)
    setError('')
    try {
      if (mode === 'login') await onLogin(field('login'), field('password'))
      if (mode === 'forgot') await onForgot(field('login')).then(() => setMode('sent'))
      if (mode === 'reset') await onReset(field('password'))
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const input = 'mt-1 w-full rounded-lg border border-sky-200 px-3 py-2 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-200'
  const label = 'mb-4 block text-sm font-medium text-slate-700'
  const link = 'text-sm text-sky-600 hover:underline focus-visible:outline-2 focus-visible:outline-sky-400'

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
        <p className="mb-6 text-sm text-slate-500">{subtitle[mode]}</p>

        {mode === 'sent' ? (
          <p className="mb-6 text-sm text-slate-700">If that account exists, a reset link is on its way. It may take a minute to arrive.</p>
        ) : (
          <>
            {mode !== 'reset' && (
              <label className={label}>
                Username or email
                <input key={mode} name="login" autoComplete="username" required autoFocus className={input} />
              </label>
            )}
            {mode !== 'forgot' && (
              <label className={label}>
                {mode === 'reset' ? 'New password' : 'Password'}
                <input
                  name="password"
                  type="password"
                  required
                  minLength={mode === 'reset' ? 6 : undefined}
                  autoFocus={mode === 'reset'}
                  autoComplete={mode === 'reset' ? 'new-password' : 'current-password'}
                  className={input}
                />
              </label>
            )}
          </>
        )}

        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

        {mode !== 'sent' && (
          <button disabled={busy} className="w-full rounded-lg bg-sky-500 py-2 font-medium text-white hover:bg-sky-600 focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:outline-none disabled:opacity-60">
            {busy ? 'Please wait…' : { login: 'Sign in', forgot: 'Send reset link', reset: 'Save password' }[mode]}
          </button>
        )}

        <div className="mt-4 text-center">
          {mode === 'login' && <button type="button" onClick={() => go('forgot')} className={link}>Forgot password?</button>}
          {(mode === 'forgot' || mode === 'sent') && <button type="button" onClick={() => go('login')} className={link}>Back to sign in</button>}
        </div>
      </form>
    </main>
  )
}
