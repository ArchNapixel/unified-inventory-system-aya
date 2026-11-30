import { useEffect, useState, type FormEvent } from 'react'
import { api, post, type Department } from './api'
import { distinct, FilterBar, inDateRange, matches, Showing, useFilters } from './Filters'
import Modal, { ConfirmDelete, field, primaryButton, rowButton, secondaryButton } from './Modal'

const releaseCount = (d: Department) => d.releases[0]?.count ?? 0

// `adding` is true at #/departments/new, so other pages (the dashboard) can open the Add department modal.
export default function Departments({ adding }: { adding: boolean }) {
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const [editing, setEditing] = useState<Department | 'new' | null>(null)
  const current = adding ? 'new' : editing

  function closeModal() {
    setEditing(null)
    if (adding) location.hash = '#/departments'
  }
  const [deleting, setDeleting] = useState<Department | null>(null)
  const filter = useFilters({ q: '', status: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  useEffect(() => {
    api<Department[]>('/departments').then(setDepartments, (e) => setError(e.message))
  }, [])

  function saved(d: Department, message: string) {
    setDepartments((list) => {
      const rest = (list ?? []).filter((x) => x.id !== d.id)
      return [...rest, d].sort((a, b) => a.name.localeCompare(b.name))
    })
    setDone(message)
    setError('')
    closeModal()
    dispatchEvent(new Event('departments-changed'))
  }

  async function setActive(d: Department, active: boolean) {
    try {
      saved(await api<Department>(`/departments/${d.id}`, { method: 'PATCH', body: JSON.stringify({ active }) }), `${active ? 'Reactivated' : 'Deactivated'} “${d.name}”.`)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  async function remove(d: Department) {
    setDeleting(null)
    try {
      await api(`/departments/${d.id}`, { method: 'DELETE' })
      setDepartments((list) => list?.filter((x) => x.id !== d.id) ?? null)
      setDone(`Deleted “${d.name}”.`)
      dispatchEvent(new Event('departments-changed'))
      setError('')
    } catch (err) {
      setError((err as Error).message)
    }
  }

  const shown = departments?.filter((d) =>
    matches(f.q, d.name, d.code)
    && (!f.status || (f.status === 'active') === d.active)
    && (!f.user || d.added_by?.username === f.user)
    && inDateRange(d.created_at, f.from, f.to))
  const cell = 'px-4 py-3.5'
  const action = 'font-semibold text-blue-700 hover:underline'

  return (
    <section>
      <div className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold">Departments</h1>
          <p className="mt-1 text-sm text-slate-500">Where stock is released to. Deactivate a department to hide it from Supply Out.</p>
        </div>
        <button onClick={() => setEditing('new')} className={`mt-2 inline-flex items-center gap-2 ${primaryButton}`}>
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 fill-none stroke-current stroke-2"><path d="M12 5v14M5 12h14" strokeLinecap="round" /></svg>
          Add department
        </button>
      </div>

      <FilterBar
        filter={filter}
        search={{ key: 'q', label: 'Search departments', placeholder: 'Name or code' }}
        fields={[
          { key: 'status', label: 'Status', options: [['active', 'Active'], ['inactive', 'Inactive']] },
          { key: 'user', label: 'Added by', options: distinct(departments?.map((d) => d.added_by?.username) ?? []) },
          { from: 'from', to: 'to', label: 'Added' },
        ]}
      />

      {done && <p role="status" className="mb-4 text-sm font-semibold text-blue-800">{done}</p>}
      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} font-bold`}>Code</th>
              <th className={`${cell} font-bold`}>Status</th>
              <th className={`${cell} text-right font-bold`}>Releases</th>
              <th className={`${cell} font-bold`}>Added by</th>
              <th className={`${cell} font-bold`}>Date added</th>
              <th className={cell}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {shown?.map((d) => (
              <tr key={d.id} className={`border-t border-navy-100 even:bg-navy-50/60 ${d.active ? '' : 'text-slate-500'}`}>
                <td className={`${cell} font-bold`}><a href={`#/departments/${d.id}`} className="hover:underline">{d.name}</a></td>
                <td className={`${cell} font-mono text-[13px]`}>{d.code ?? '—'}</td>
                <td className={cell}>
                  {d.active
                    ? <span className="rounded-sm border border-blue-700 bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-800">Active</span>
                    : <span className="rounded-sm border border-slate-400 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-600">Inactive</span>}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{releaseCount(d).toLocaleString('en-US')}</td>
                <td className={cell}>{d.added_by?.username ?? '—'}</td>
                <td className={`${cell} whitespace-nowrap tabular-nums`}>{new Date(d.created_at).toLocaleDateString('en-CA')}</td>
                <td className={`${cell} text-right whitespace-nowrap`}>
                  <div className="-my-2 flex justify-end gap-2">
                    <button onClick={() => setEditing(d)} className={`${rowButton} text-blue-700`}>Edit</button>
                    <button onClick={() => setActive(d, !d.active)} className={`${rowButton} text-blue-700`}>{d.active ? 'Deactivate' : 'Reactivate'}</button>
                    {releaseCount(d) === 0 && <button onClick={() => setDeleting(d)} className={`${rowButton} text-red-700`}>Delete</button>}
                  </div>
                </td>
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-slate-500">
                  {departments?.length
                    ? <>No departments match these filters. <button onClick={clear} className={action}>Clear filters</button></>
                    : <>No departments yet. <button onClick={() => setEditing('new')} className={action}>Add your first department</button> so stock can be released to it.</>}
                </td>
              </tr>
            )}
            {!departments && !error && (
              <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {departments && departments.length > 0 && <Showing shown={shown!.length} total={departments.length} noun={['department', 'departments']} />}

      <Modal
        open={current !== null}
        onClose={closeModal}
        title={current === 'new' ? 'Add department' : 'Edit department'}
        description={current === 'new' ? 'Add a department that stock can be released to.' : 'Past releases show the new name too.'}
      >
        {current && <DepartmentForm department={current === 'new' ? null : current} onSaved={saved} onCancel={closeModal} />}
      </Modal>
      <ConfirmDelete name={deleting?.name} noun="department" onConfirm={() => remove(deleting!)} onClose={() => setDeleting(null)} />
    </section>
  )
}

type FormProps = { department: Department | null; onSaved: (d: Department, message: string) => void; onCancel: () => void }

function DepartmentForm({ department, onSaved, onCancel }: FormProps) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const body = Object.fromEntries(new FormData(e.currentTarget))
    try {
      const d = department
        ? await api<Department>(`/departments/${department.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await post<Department>('/departments', body)
      onSaved(d, department ? `Saved “${d.name}”.` : `Added “${d.name}”.`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={save}>
      <div className="mb-6 grid gap-4 sm:grid-cols-[1fr_8rem]">
        <label className="block text-sm font-semibold">
          Name
          <input name="name" required autoFocus defaultValue={department?.name} placeholder="e.g. Maintenance" className={`${field} placeholder:text-slate-400`} />
        </label>
        <label className="block text-sm font-semibold">
          Code <span className="font-normal text-slate-400">(optional)</span>
          <input name="code" defaultValue={department?.code ?? ''} placeholder="MNT" className={`${field} font-mono placeholder:text-slate-400`} />
        </label>
      </div>

      {error && <p role="alert" className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="flex flex-wrap gap-3">
        <button disabled={busy} className={primaryButton}>{busy ? 'Saving…' : department ? 'Save changes' : 'Add department'}</button>
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  )
}
