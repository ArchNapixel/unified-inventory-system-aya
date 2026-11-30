import { useState, useSyncExternalStore } from 'react'
import { post, savedSession, type Session } from './api'
import Login from './Login'
import Dashboard from './Dashboard'
import SupplyIn from './SupplyIn'

// A password-reset email link lands here with Supabase's token (or an error) in the URL hash.
const hash = new URLSearchParams(location.hash.slice(1))
if (hash.has('access_token') || hash.has('error')) history.replaceState(null, '', location.pathname)

const pages = [
  { href: '#/', label: 'Master Dashboard' },
  { href: '#/supply-in', label: 'Supply In' },
  { href: '#/supply-out', label: 'Supply Out' },
]

const subscribe = (cb: () => void) => (addEventListener('hashchange', cb), () => removeEventListener('hashchange', cb))

export default function App() {
  const [session, setSession] = useState(savedSession)
  const [resetToken, setResetToken] = useState(hash.get('type') === 'recovery' ? hash.get('access_token') : null)

  function start(s: Session) {
    localStorage.setItem('session', JSON.stringify(s))
    setResetToken(null)
    setSession(s)
  }

  function logout() {
    localStorage.removeItem('session')
    setSession(null)
  }

  if (session) return <Shell session={session} onLogout={logout} />
  return (
    <Login
      reset={!!resetToken}
      notice={hash.get('error_description') ?? undefined}
      onLogin={async (login, password) => start(await post<Session>('/login', { login, password }))}
      onForgot={async (login) => void (await post('/forgot-password', { login }))}
      onReset={async (password) => start(await post<Session>('/reset-password', { token: resetToken, password }))}
    />
  )
}

function Shell({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const route = useSyncExternalStore(subscribe, () => location.hash || '#/')

  return (
    <div className="min-h-screen bg-sky-50 text-slate-800">
      <nav className="bg-sky-600 text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold">Inventory</span>
          <div className="flex flex-1 gap-1 overflow-x-auto">
            {pages.map((p) => (
              <a
                key={p.href}
                href={p.href}
                aria-current={route === p.href ? 'page' : undefined}
                className="rounded-md px-3 py-1.5 text-sm whitespace-nowrap text-sky-50 hover:bg-white/10 aria-[current=page]:bg-white/20 aria-[current=page]:font-medium aria-[current=page]:text-white"
              >
                {p.label}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-sky-100">{session.username} · <span className="capitalize">{session.role}</span></span>
            <button onClick={onLogout} className="rounded-md px-2 py-1 hover:bg-white/10">Sign out</button>
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-5xl p-4 sm:p-6">
        {route === '#/supply-in' ? <SupplyIn />
          : route === '#/supply-out' ? <Placeholder title="Supply Out" text="Record stock going out of the inventory. This page isn’t built yet." />
          : <Dashboard session={session} />}
      </main>
    </div>
  )
}

function Placeholder({ title, text }: { title: string; text: string }) {
  return (
    <section className="rounded-xl border border-sky-100 bg-white p-8 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-slate-500">{text}</p>
    </section>
  )
}
