import { useEffect, useState, type ComponentType } from 'react'
import { api, applyDepartmentSettings, type Department } from '../api'
import SchoolSupplies from './school-supplies/SchoolSupplies'
import Pharmacy from './pharmacy/Pharmacy'
import Hardware from './hardware/Hardware'

// Every module has a folder here and a row in `departments` with the same code, seeded by a migration.
// To add one: a folder, a line below, and a seed migration.
const modules: Record<string, ComponentType<{ id: string; staff?: boolean }>> = {
  'school-supplies': SchoolSupplies,
  pharmacy: Pharmacy,
  hardware: Hardware,
}

export default function ModulePage({ id, staff = false }: { id: string; staff?: boolean }) {
  const [department, setDepartment] = useState<Department | null | undefined>(undefined)
  const [error, setError] = useState('')
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setDepartment(list.find((d) => d.id === id) ?? null), (e) => setError(e.message))
  }, [id])

  if (error) return <p role="alert" className="text-sm text-red-600">{error}</p>
  if (department === undefined) return <p className="text-sm text-slate-500">Loading…</p>
  const Page = department?.code ? modules[department.code] : undefined
  if (!Page) return <p role="alert" className="text-sm text-red-600">This module has no page yet.</p>
  // Its own Settings values (department_settings) replace the global ones for everything on its page.
  applyDepartmentSettings(department?.settings)
  return <Page id={id} staff={staff} />
}
