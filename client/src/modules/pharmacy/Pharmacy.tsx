import SchoolSupplies from '../school-supplies/SchoolSupplies'
import Queue from './Queue'
import Receiving from './Receiving'
import ExpiryTracking from './ExpiryTracking'

// Pharmacy: the shared department page (stock, catalog, sell, requests, history) with expiry dates, lot numbers,
// restricted items and Receiving switched on by its departments row, plus the customer queue as its first tab and
// Receiving, where stock waits to be dated before it reaches the shelf, and Expiry tracking, every batch by expiry date.
// ponytail: borrows School Supplies' page; move it to a shared folder once a module needs to change it.
export default function Pharmacy({ id, staff = false }: { id: string; staff?: boolean }) {
  return <SchoolSupplies id={id} staff={staff} extraTabs={[['Queue', <Queue key="queue" departmentId={id} />], ['Receiving', <Receiving key="receiving" departmentId={id} />]]} expiryTab={ExpiryTracking} />
}
