import SchoolSupplies from '../school-supplies/SchoolSupplies'
import Queue from './Queue'

// Pharmacy: the shared department page (stock, catalog, sell, requests, history) with expiry dates, lot numbers and
// restricted items switched on by its departments row, plus the customer queue as its first tab.
// ponytail: borrows School Supplies' page; move it to a shared folder once a module needs to change it.
export default function Pharmacy({ id, staff = false }: { id: string; staff?: boolean }) {
  return <SchoolSupplies id={id} staff={staff} extraTab={['Queue', <Queue departmentId={id} />]} />
}
