// Self-check for access.ts. Run: node src/access.check.ts (in server/)
import { departmentMayUse } from './access.ts'

const own = 'd1'
const cases: [method: string, path: string, allowed: boolean][] = [
  ['GET', '/api/settings', true],
  ['GET', '/api/departments', true],
  ['GET', '/api/departments/d1/stock', true],
  ['GET', '/api/departments/d1/history', true],
  ['POST', '/api/departments/d1/open', true],
  ['POST', '/api/departments/d1/sales', true],
  ['GET', '/api/departments/d2/stock', false], // another department
  ['GET', '/api/departments/d2/history', false],
  ['POST', '/api/departments/d2/open', false],
  ['POST', '/api/departments/d2/sales', false],
  ['PUT', '/api/departments/d1/prices/u1', false], // department prices are admin-only
  ['GET', '/api/supply-out', false], // central releases
  ['GET', '/api/departments/d1', false],
  ['GET', '/api/items', false], // central inventory
  ['GET', '/api/movements', false],
  ['GET', '/api/supply-in', false],
  ['GET', '/api/items/x/movements', false],
  ['GET', '/api/audit-log', false],
  ['GET', '/api/accounts', false],
  ['POST', '/api/supply-out', false], // read-only
  ['PATCH', '/api/settings', false],
  ['POST', '/api/movements/x/reverse', false],
  ['GET', '/api/something-new', false], // routes added later stay closed
]

let failed = 0
for (const [method, path, allowed] of cases) {
  if (departmentMayUse(method, path, own) !== allowed) {
    failed++
    console.error(`FAIL ${method} ${path}: should be ${allowed ? 'allowed' : 'refused'}`)
  }
}
if (failed) throw new Error(`${failed} of ${cases.length} access cases failed`)
console.log(`All ${cases.length} access cases pass.`)
