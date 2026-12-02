import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { api, maxPassword, post, saveSession, savedSession, settings, signedInAgain, signInPrompt, type Department, type Session, type Settings as SettingsType, useChanges } from './api'
import Login from './Login'
import Modal, { field, primaryButton, secondaryButton } from './Modal'
import Dashboard from './Dashboard'
import OverallInventory from './OverallInventory'
import SupplyIn from './SupplyIn'
import ItemRecord from './ItemRecord'
import AuditLog from './AuditLog'
import Accounts from './Accounts'
import Settings from './Settings'
import SupplyOut from './SupplyOut'
import Departments from './Departments'
import BrandsTypes from './BrandsTypes'
import Reports from './Reports'
import DepartmentInventory from './DepartmentInventory'

// A password-reset email link lands here with Supabase's token (or an error) in the URL hash.
const hash = new URLSearchParams(location.hash.slice(1))
if (hash.has('access_token') || hash.has('error')) history.replaceState(null, '', location.pathname)

const departmentIcon = 'M4 20V6l6-3v17M10 20h10V9l-6-2M7 8h.01M7 12h.01M7 16h.01M14 12h2M14 16h2'

const pages = [
  { href: '#/', label: 'Master Dashboard', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z' },
  { href: '#/inventory', label: 'Overall Inventory', icon: 'M3 7l9-4 9 4-9 4-9-4zM3 12l9 4 9-4M3 17l9 4 9-4' },
  { href: '#/item-record', label: 'Item Record', icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M9 12h6M9 16h4' },
  { href: '#/supply-in', label: 'Supply In', icon: 'M12 4v11m0 0-4-4m4 4 4-4M5 20h14' },
  { href: '#/supply-out', label: 'Supply Out', icon: 'M12 15V4m0 0L8 8m4-4 4 4M5 20h14' },
  { href: '#/departments', label: 'Departments', icon: departmentIcon },
  { href: '#/brands-types', label: 'Brands & Types', icon: 'M20 12l-8 8-9-9V3h8l9 9zM7.5 7.5h.01' },
  { href: '#/reports', label: 'Reports', icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2' },
  { href: '#/audit-log', label: 'Audit Log', icon: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z' },
  { href: '#/accounts', label: 'Accounts', icon: 'M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM21 19v-1a4 4 0 0 0-3-3.87M15 3.13a3.5 3.5 0 0 1 0 6.75' },
  { href: '#/settings', label: 'Settings', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' },
]

const subscribe = (cb: () => void) => (addEventListener('hashchange', cb), () => removeEventListener('hashchange', cb))

export default function App() {
  const [session, setSession] = useState(savedSession)
  const [resetToken, setResetToken] = useState(hash.get('type') === 'recovery' ? hash.get('access_token') : null)

  function start(s: Session) {
    saveSession(s)
    setResetToken(null)
    setSession(s)
  }

  // Reloads so nothing from this account stays in memory (loaded lists, a waiting "Sign in again").
  async function logout() {
    await signOut(savedSession()?.token)
    location.reload()
  }

  // Another tab signed out or signed in as someone else: start over rather than act as the wrong user.
  // (A renewal in another tab keeps the same user and changes nothing here.)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'session' && session && JSON.parse(e.newValue ?? 'null')?.username !== session.username) location.reload()
    }
    addEventListener('storage', onStorage)
    return () => removeEventListener('storage', onStorage)
  }, [session])

  if (session) return (
    <>
      <Shell session={session} onLogout={logout} />
      <SignInAgain username={session.username} onLogout={logout} />
    </>
  )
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

// Ends the session on the server too (so its refresh token stops working) and clears this browser.
async function signOut(token?: string) {
  await fetch('/api/auth/logout', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => {})
  localStorage.removeItem('session')
}

// Opens over the page when the sign-in can't be renewed. The page underneath stays as it is, typed forms included,
// and the refused requests go through once the same user signs in. It can't be dismissed: sign in or sign out.
function SignInAgain({ username, onLogout }: { username: string; onLogout: () => void }) {
  const open = useSyncExternalStore(signInPrompt.subscribe, signInPrompt.isOpen)
  const [, reopen] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const s = await post<Session>('/login', { login: username, password: new FormData(e.currentTarget).get('password') })
      // Never let waiting saves go through as someone else.
      if (s.username !== username) {
        await signOut(s.token)
        return location.reload()
      }
      signedInAgain(s)
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  return (
    <Modal open={open} onClose={() => reopen((n) => n + 1)} title="Sign in again" description="Your sign-in has ended. Sign in to carry on: what you’ve typed is kept.">
      <form onSubmit={submit}>
        <label className="mb-4 block text-sm font-semibold">
          Username
          <input name="login" value={username} readOnly autoComplete="username" className={`${field} bg-navy-50`} />
        </label>
        <label className="mb-4 block text-sm font-semibold">
          Password
          <input name="password" type="password" required maxLength={maxPassword} autoFocus autoComplete="current-password" className={field} />
        </label>
        {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <button disabled={busy} className={primaryButton}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <button type="button" onClick={onLogout} className={secondaryButton}>Sign out</button>
        </div>
      </form>
    </Modal>
  )
}

const linkClass =
  'flex items-center gap-3 border-b-3 border-transparent px-6 py-3 text-sm whitespace-nowrap text-navy-100 hover:bg-white/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white aria-[current=page]:border-white aria-[current=page]:bg-navy-700 aria-[current=page]:font-bold aria-[current=page]:text-white md:border-b-0 md:border-l-4'

// Active departments for the sidebar dropdown, reloaded after any change (useChanges).
function useActiveDepartments(enabled: boolean) {
  const [departments, setDepartments] = useState<Department[]>([])
  const changes = useChanges()
  useEffect(() => {
    if (enabled) api<Department[]>('/departments').then((d) => setDepartments(d.filter((x) => x.active)), () => {})
  }, [enabled, changes])
  return departments
}

// Pages read business values from `settings`, so nothing renders until they've loaded.
function useSettings() {
  const [state, setState] = useState<'loading' | 'ready' | string>('loading')
  useEffect(() => {
    api<SettingsType>('/settings').then((s) => { Object.assign(settings, s); setState('ready') }, (e) => setState(e.message))
  }, [])
  return state
}

function Shell({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const settingsState = useSettings()
  const isAdmin = session.role === 'admin'
  // Department staff see only their own department's page, whatever the address says (the server enforces it too).
  const staff = session.role === 'department'
  const own = staff ? session.department ?? null : null
  const hashRoute = useSyncExternalStore(subscribe, () => location.hash || '#/')
  // Encoders see only Supply In, whatever the address says.
  const route = isAdmin ? hashRoute : '#/supply-in'
  const departments = useActiveDepartments(isAdmin)
  const inDepartment = route.startsWith('#/departments/') && route !== '#/departments/new'
  // null = follow the route (open while viewing a department); the toggle overrides it.
  const [deptOpen, setDeptOpen] = useState<boolean | null>(null)
  const expanded = deptOpen ?? inDepartment

  return (
    <div className="min-h-screen bg-navy-50 text-navy-900 md:flex">
      {/* Sidebar on desktop; a compact top bar on phones. */}
      <aside className="flex flex-wrap items-center bg-navy-900 text-white md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch">
        <div className="px-6 py-4 font-display text-2xl font-bold md:border-b md:border-white/10 md:py-7 md:text-3xl">Inventory</div>
        <nav className="order-last flex w-full overflow-x-auto md:order-none md:mt-4 md:flex-col">
          {staff && own && (
            <a href={`#/departments/${own.id}`} aria-current="page" className={linkClass}>
              <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0 fill-none stroke-current stroke-[1.6]"><path d={departmentIcon} strokeLinecap="round" strokeLinejoin="round" /></svg>
              <span className="truncate">{own.name}</span>
            </a>
          )}
          {!staff && pages.filter((p) => isAdmin || p.href === '#/supply-in').map((p) => {
            const isDepartments = p.href === '#/departments'
            const link = (
              <a
                href={p.href}
                // Departments highlights only on its own page; a department's page highlights its sub-link instead.
                aria-current={route === p.href || (isDepartments ? route === '#/departments/new' : route.startsWith(`${p.href}/`)) ? 'page' : undefined}
                className={`${linkClass} ${isDepartments ? 'flex-1 md:pr-2' : ''}`}
              >
                <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0 fill-none stroke-current stroke-[1.6]"><path d={p.icon} strokeLinecap="round" strokeLinejoin="round" /></svg>
                {p.label}
              </a>
            )
            if (!isDepartments) return <div key={p.href}>{link}</div>
            return (
              <div key={p.href} className="flex md:block">
                <div className="flex">
                  {link}
                  <button
                    onClick={() => setDeptOpen(!expanded)}
                    aria-expanded={expanded}
                    aria-controls="department-links"
                    aria-label={expanded ? 'Hide departments' : 'Show departments'}
                    className="px-4 text-navy-100 hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
                  >
                    <svg aria-hidden viewBox="0 0 24 24" className={`size-4 fill-none stroke-current stroke-2 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}><path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                </div>
                {expanded && (
                  <ul id="department-links" className="flex md:block md:pb-2">
                    {departments.map((d) => (
                      <li key={d.id}>
                        <a
                          href={`#/departments/${d.id}`}
                          aria-current={route === `#/departments/${d.id}` ? 'page' : undefined}
                          className={`${linkClass} py-2 md:pl-14`}
                        >
                          <span className="truncate">{d.name}</span>
                        </a>
                      </li>
                    ))}
                    {departments.length === 0 && <li className="px-6 py-2 text-sm whitespace-nowrap text-navy-100/70 md:pl-14">No active departments</li>}
                  </ul>
                )}
              </div>
            )
          })}
        </nav>
        <div className="ml-auto flex items-center gap-4 px-6 py-4 text-sm md:mt-auto md:ml-0 md:block md:border-t md:border-white/10 md:py-6">
          <p className="text-navy-100">{session.username} · {staff ? `${own?.name ?? 'Department'} staff` : <span className="capitalize">{session.role}</span>}</p>
          <button onClick={onLogout} className="font-semibold underline underline-offset-2 hover:text-navy-100 md:mt-2">Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 py-5 sm:px-8">
        <div className="mx-auto max-w-5xl">
          {settingsState === 'loading' ? <p className="text-sm text-slate-500">Loading…</p>
            : settingsState !== 'ready' ? <p role="alert" className="text-sm text-red-600">Settings couldn’t be loaded: {settingsState}. Refresh the page to try again.</p>
            : staff ? (own
              ? <DepartmentInventory id={own.id} staff />
              : <p role="alert" className="text-sm text-red-600">Your account isn’t linked to a department. Ask an admin to set it on the Accounts page, then sign in again.</p>)
            : route === '#/supply-in' ? <SupplyIn isAdmin={isAdmin} />
            : route === '#/item-record' ? <ItemRecord isAdmin={isAdmin} />
            : route === '#/audit-log' && session.role === 'admin' ? <AuditLog />
            : route === '#/reports' && session.role === 'admin' ? <Reports />
            : route === '#/brands-types' && isAdmin ? <BrandsTypes />
            : route === '#/accounts' && isAdmin ? <Accounts me={session.username} />
            : route === '#/settings' && isAdmin ? <Settings />
            : route === '#/supply-out' || route === '#/supply-out/release' ? <SupplyOut isAdmin={isAdmin} open={route === '#/supply-out/release'} />
            : (route === '#/departments' || route === '#/departments/new') && isAdmin ? <Departments adding={route === '#/departments/new'} />
            : inDepartment && isAdmin ? <DepartmentInventory key={route} id={route.slice('#/departments/'.length)} />
            : route.startsWith('#/inventory') ? <OverallInventory isAdmin={isAdmin} open={route === '#/inventory/add' ? 'add' : route === '#/inventory/release' ? 'release' : null} />
            : isAdmin ? <Dashboard />
            : <OverallInventory isAdmin={false} open={null} />}
        </div>
      </main>
    </div>
  )
}
