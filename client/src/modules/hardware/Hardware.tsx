import { useEffect, useState } from 'react'
import { api, type Department } from '../../api'
import SchoolSupplies from '../school-supplies/SchoolSupplies'
import HardwareSell from './HardwareSell'

// Hardware (HARDWAREMODULEROADMAP.md): the shared department page (stock, catalog, requests, history) with Hardware's
// own Sell. Defects, Set lot and For pick-up screens come next (their server routes are ready).
export default function Hardware({ id, staff = false }: { id: string; staff?: boolean }) {
  // Its defect reasons (department_settings), offered on defective returns.
  const [reasons, setReasons] = useState<string[]>([])
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setReasons(list.find((d) => d.id === id)?.settings?.defect_reasons ?? []), () => {})
  }, [id])
  return <SchoolSupplies id={id} staff={staff} parts={{ sell: (ctx) => <HardwareSell departmentId={id} ctx={ctx} reasons={reasons} /> }} />
}
