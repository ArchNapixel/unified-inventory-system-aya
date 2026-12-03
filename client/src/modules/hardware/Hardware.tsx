import { useEffect, useState } from 'react'
import { api, type Department } from '../../api'
import Modal from '../../Modal'
import SchoolSupplies, { type Product, totalText } from '../school-supplies/SchoolSupplies'
import HardwareSell from './HardwareSell'
import { DefectsTab, MarkDefective } from './Defects'

// Hardware (HARDWAREMODULEROADMAP.md): the shared department page (stock, catalog, requests, history) with Hardware's
// own Sell, its Defects tab and Mark defective in each stock row's ⋮ menu. Set lot and For pick-up screens come next
// (their server routes are ready).
export default function Hardware({ id, staff = false }: { id: string; staff?: boolean }) {
  // Its defect reasons (department_settings), offered on defective returns and Mark defective.
  const [reasons, setReasons] = useState<string[]>([])
  useEffect(() => {
    api<Department[]>('/departments').then((list) => setReasons(list.find((d) => d.id === id)?.settings?.defect_reasons ?? []), () => {})
  }, [id])
  const [marking, setMarking] = useState<Product | null>(null)
  return (
    <SchoolSupplies id={id} staff={staff} parts={{
      sell: (ctx) => <HardwareSell departmentId={id} ctx={ctx} reasons={reasons} />,
      tabs: [['Defects', (ctx) => <DefectsTab departmentId={id} ctx={ctx} />]],
      rowActions: (p) => [{ text: 'Mark defective', onClick: () => setMarking(p) }],
      forms: (ctx) => (
        <Modal open={!!marking} onClose={() => setMarking(null)} title={`Mark defective: ${marking?.name ?? ''}`} description={`${marking ? totalText(marking.rows) : ''} at ${ctx.departmentName}. It leaves the shelf and waits in Defects.`}>
          {marking && (
            <MarkDefective
              departmentId={id} departmentName={ctx.departmentName} product={marking} reasons={reasons}
              onDone={(message, undo) => { setMarking(null); ctx.onDone(message, undo) }} onCancel={() => setMarking(null)}
            />
          )}
        </Modal>
      ),
    }} />
  )
}
