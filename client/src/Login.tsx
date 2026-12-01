import { useState, type FormEvent } from 'react'
import { maxLogin, maxPassword } from './api'
import { field, primaryButton } from './Modal'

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
    const value = (name: string) => String(f.get(name))
    setBusy(true)
    setError('')
    try {
      if (mode === 'login') await onLogin(value('login'), value('password'))
      if (mode === 'forgot') await onForgot(value('login')).then(() => setMode('sent'))
      if (mode === 'reset') await onReset(value('password'))
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  const label = 'mb-4 block text-sm font-semibold'
  const link = 'rounded-sm px-2 py-1 text-sm font-semibold text-blue-700 hover:underline focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:outline-none'

  // Same navy frame as the app's sidebar and table headers, so sign-in looks like the same product.
  return (
    <main className="flex min-h-screen items-center justify-center bg-navy-50 p-6 text-navy-900">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-t-4 border-navy-100 border-t-navy-900 bg-white p-8">
        <h1 className="font-display text-4xl font-bold">Inventory</h1>
        <p className="mb-6 text-sm text-slate-500">{subtitle[mode]}</p>

        {mode === 'sent' ? (
          <p className="mb-6 text-sm text-slate-700">If that account exists, a reset link is on its way. It may take a minute to arrive.</p>
        ) : (
          <>
            {mode !== 'reset' && (
              <label className={label}>
                Username or email
                <input key={mode} name="login" autoComplete="username" required maxLength={maxLogin} autoFocus className={field} />
              </label>
            )}
            {mode !== 'forgot' && (
              <label className={label}>
                {mode === 'reset' ? 'New password' : 'Password'}
                <input
                  name="password"
                  type="password"
                  required
                  maxLength={maxPassword}
                  autoFocus={mode === 'reset'}
                  autoComplete={mode === 'reset' ? 'new-password' : 'current-password'}
                  className={field}
                />
              </label>
            )}
          </>
        )}

        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

        {mode !== 'sent' && (
          <button disabled={busy} className={`w-full ${primaryButton}`}>
            {(busy ? { login: 'Signing in…', forgot: 'Sending link…', reset: 'Saving…' } : { login: 'Sign in', forgot: 'Send reset link', reset: 'Save password' })[mode]}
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
