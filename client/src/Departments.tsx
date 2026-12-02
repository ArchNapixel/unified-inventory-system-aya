import { useEffect, useState } from 'react'
import { api, type Department, useChanges } from './api'
import { distinct, FilterBar, inDateRange, matches, Pager, useFilters, usePage } from './Filters'

const releaseCount = (d: Department) => d.releases[0]?.count ?? 0

// Departments are fixed, coded modules (client/src/modules): this page only lists them.
export default function Departments() {
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const filter = useFilters({ q: '', status: '', user: '', from: '', to: '' })
  const { filters: f, clear } = filter
  const [error, setError] = useState('')

  const changes = useChanges()
  useEffect(() => {
    api<Department[]>('/departments').then(setDepartments, (e) => setError(e.message))
  }, [changes])

  const shown = departments?.filter((d) =>
    matches(f.q, d.name, d.code)
    && (!f.status || (f.status === 'active') === d.active)
    && (!f.user || d.added_by?.username === f.user)
    && inDateRange(d.created_at, f.from, f.to))
  const page = usePage(shown, f)
  const cell = 'px-3 py-2'
  const action = 'font-semibold text-blue-700 hover:underline'

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Departments</h1>
        </div>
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

      {error && <p role="alert" className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-navy-900 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-navy-900 text-white">
            <tr>
              <th className={`${cell} font-bold`}>Name</th>
              <th className={`${cell} font-bold`}>Code</th>
              <th className={`${cell} font-bold`}>Status</th>
              <th className={`${cell} text-right font-bold`}>Releases</th>
              <th className={`${cell} font-bold`}>Added by</th>
              <th className={`${cell} font-bold`}>Date added</th>
            </tr>
          </thead>
          <tbody>
            {page.rows?.map((d) => (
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
              </tr>
            ))}
            {shown?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                  {departments?.length
                    ? <>No departments match these filters. <button onClick={clear} className={action}>Clear filters</button></>
                    : 'No departments.'}
                </td>
              </tr>
            )}
            {!departments && !error && (
              <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {departments && <Pager pager={page} total={departments.length} noun={['department', 'departments']} />}

    </section>
  )
}
