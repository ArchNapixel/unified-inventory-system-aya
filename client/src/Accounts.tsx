import { useEffect, useState, type FormEvent } from 'react'
import { api, maxPassword, post, settings, type Account, type Department, type Role, useChanges } from './api'

const roleLabels: Record<Role, string> = { admin: 'Admin', encoder: 'Encoder', department: 'Department staff' }
import { FilterBar, matches, NoMatches, Pager, useFilters, usePage } from './Filters'
import Modal, { field, primaryButton, rowButton, secondaryButton, Toast } from './Modal'

// Admins add, edit, deactivate and reactivate accounts. Accounts are never deleted: their names stay on the audit history.
export default function Accounts({ me }: { me: string }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [departments, setDepartments] = useState<Department[]>([])
  const [editing, setEditing] = useState<Account | 'new' | null>(null)
  const [deactivating, setDeactivating] = useState<Account | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const changes = useChanges()
  useEffect(() => {
    api<Account[]>('/accounts').then(setAccounts, (e) => setError(e.message))
    api<Department[]>('/departments').then(setDepartments, (e) => setError(e.message))
  }, [changes])

  function saved(a: Account, message: string) {
    setAccounts((list) => [...(list ?? []).filter((x) => x.id !== a.id), a].sort((x, y) => x.username.localeCompare(y.username)))
    setDone(message)
    setError('')
    setEditing(null)
  }

  async function setActive(a: Account, active: boolean) {
    setDeactivating(null)
    try {
      saved(await api<Account>(`/accounts/${a.id}`, { method: 'PATCH', body: JSON.stringify({ active }) }), `${active ? 'Reactivated' : 'Deactivated'} “${a.username}”.`)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const filter = useFilters({ q: '', role: '', status: '' })
  const { filters: f, clear } = filter
  const shown = accounts?.filter((a) =>
    matches(f.q, a.username, a.department?.name) && (!f.role || a.role === f.role) && (!f.status || (f.status === 'active') === a.active))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Accounts</h1>
        </div>
        <button onClick={() => setEditing('new')} className={`inline-flex items-center gap-2 ${primaryButton}`}>
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
          Add account
        </button>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search accounts', placeholder: 'Username or department' }}
        fields={[
          { key: 'role', label: 'Role', options: Object.entries(roleLabels) },
          { key: 'status', label: 'Status', options: [['active', 'Active'], ['inactive', 'Inactive']] },
        ]}
      />

      <Toast message={done} onClose={() => setDone('')} />
      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              {['Username', 'Role', 'Status'].map((h) => <th key={h} className={`${cell} font-bold`}>{h}</th>)}
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((a) => {
              const isMe = a.username === me
              return (
                <tr key={a.id} className={`border-t border-navy-100 even:bg-navy-50/60 ${a.active ? '' : 'text-slate-500'}`}>
                  <td className={`${cell} font-bold`}>{a.username}{isMe && <span className="ml-2 font-normal text-slate-500">(you)</span>}</td>
                  <td className={cell}>{roleLabels[a.role]}{a.department && <span className="text-slate-500"> · {a.department.name}</span>}</td>
                  <td className={cell}>
                    {a.active
                      ? <span className="rounded-sm border border-blue-700 bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-800">Active</span>
                      : <span className="rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">Inactive</span>}
                  </td>
                  <td className={`${cell} text-right whitespace-nowrap`}>
                    <div className="-my-2 flex justify-end gap-2">
                      <button onClick={() => setEditing(a)} className={`${rowButton} text-blue-700`}>Edit</button>
                      {/* You can't deactivate yourself; the server enforces this too. */}
                      {!isMe && (a.active
                        ? <button onClick={() => setDeactivating(a)} className={`${rowButton} text-red-700`}>Deactivate</button>
                        : <button onClick={() => setActive(a, true)} className={`${rowButton} text-blue-700`}>Reactivate</button>)}
                    </div>
                  </td>
                </tr>
              )
            })}
            {shown?.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500"><NoMatches onClear={clear} /></td></tr>
            )}
            {!accounts && !error && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {accounts && <Pager pager={page} total={accounts.length} noun={['account', 'accounts']} />}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add account' : 'Edit account'}
        description={editing === 'new' ? 'The person signs in with this username and password.' : 'Change the username or role, or set a new password.'}
      >
        {editing && <AccountForm account={editing === 'new' ? null : editing} departments={departments} isMe={editing !== 'new' && editing.username === me} onSaved={saved} onCancel={() => setEditing(null)} />}
      </Modal>

      <Modal open={!!deactivating} onClose={() => setDeactivating(null)} title={`Deactivate “${deactivating?.username}”?`} description="They’re signed out and can’t sign in until an admin reactivates the account. Their history stays.">
        <div className="flex flex-wrap gap-3">
          <button onClick={() => setDeactivating(null)} className={secondaryButton}>Cancel</button>
          <button onClick={() => setActive(deactivating!, false)} className="rounded-sm bg-red-700 px-6 py-3 text-sm font-bold text-white hover:bg-red-800 focus-visible:ring-2 focus-visible:ring-red-300 focus-visible:outline-none">Deactivate account</button>
        </div>
      </Modal>
    </section>
  )
}

type FormProps = { account: Account | null; departments: Department[]; isMe: boolean; onSaved: (a: Account, message: string) => void; onCancel: () => void }

function AccountForm({ account, departments, isMe, onSaved, onCancel }: FormProps) {
  const [role, setRole] = useState<Role>(account?.role ?? 'encoder')
  // Active departments, plus the account's current one in case its row was set inactive by migration.
  const choices = departments.filter((d) => d.active || d.id === account?.department_id)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const body = Object.fromEntries(new FormData(e.currentTarget))
    try {
      if (account) onSaved(await api<Account>(`/accounts/${account.id}`, { method: 'PATCH', body: JSON.stringify(body) }), `Saved “${body.username}”.`)
      else onSaved(await post<Account>('/accounts', body), `Added “${body.username}”.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <label className="mb-4 block text-sm font-semibold">
        Username <span className="font-normal text-slate-400">(3 to 30 lowercase letters, numbers, . _ or -)</span>
        <input name="username" required maxLength={30} autoComplete="off" autoCapitalize="none" defaultValue={account?.username} autoFocus className={field} />
      </label>
      <label className="mb-4 block text-sm font-semibold">
        {account ? 'New password' : 'Password'} <span className="font-normal text-slate-400">({account ? 'leave empty to keep the current one; ' : ''}at least {settings.min_password_length.toLocaleString('en-US')} characters)</span>
        <input name="password" type="password" required={!account} minLength={settings.min_password_length} maxLength={maxPassword} autoComplete="new-password" className={field} />
      </label>
      <label className="mb-6 block text-sm font-semibold">
        Role
        {/* Your own role is locked so you can't remove your own admin access. */}
        <select name="role" value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={isMe} className={field}>
          <option value="encoder">Encoder: records stock arriving at the central inventory (Supply In only)</option>
          <option value="admin">Admin: also prices, edits and manages everything</option>
          <option value="department">Department staff: sees only their own department</option>
        </select>
      </label>
      {role === 'department' && (
        <label className="-mt-2 mb-6 block text-sm font-semibold">
          Department
          <select name="department_id" required defaultValue={account?.department_id ?? ''} className={field}>
            <option value="" disabled>Choose a department</option>
            {choices.map((d) => <option key={d.id} value={d.id}>{d.code ? `${d.name} (${d.code})` : d.name}{d.active ? '' : ' (inactive)'}</option>)}
          </select>
        </label>
      )}

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : account ? 'Save changes' : 'Add account'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
