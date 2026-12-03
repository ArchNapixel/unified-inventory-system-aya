// Self-check for access.ts. Run: node src/access.check.ts (in server/)
import { departmentMayUse, encoderMayUse } from './access.ts'

const own = 'd1'
const cases: [method: string, path: string, allowed: boolean][] = [
  ['GET', '/api/settings', true],
  ['GET', '/api/departments', true],
  ['GET', '/api/departments/d1/stock', true],
  ['GET', '/api/departments/d1/history', true],
  ['POST', '/api/departments/d1/open', true],
  ['POST', '/api/departments/d1/sales', true],
  ['GET', '/api/departments/d1/serials', true],
  ['GET', '/api/departments/d2/serials', false],
  ['GET', '/api/serials', false], // central's serial numbers
  ['GET', '/api/departments/d2/stock', false], // another department
  ['GET', '/api/departments/d2/history', false],
  ['POST', '/api/departments/d2/open', false],
  ['POST', '/api/departments/d2/sales', false],
  ['POST', '/api/departments/d1/sales/many', true],
  ['POST', '/api/departments/d2/sales/many', false],
  ['POST', '/api/departments/d1/count', true],
  ['POST', '/api/departments/d2/count', false],
  ['POST', '/api/departments/d1/undo', true],
  ['POST', '/api/departments/d1/expiry', true],
  ['POST', '/api/departments/d2/expiry', false],
  ['GET', '/api/departments/d1/receiving', true],
  ['GET', '/api/departments/d2/receiving', false],
  ['POST', '/api/departments/d1/receive', true],
  ['POST', '/api/departments/d2/receive', false],
  ['POST', '/api/departments/d1/expired', true],
  ['POST', '/api/departments/d2/expired', false],
  ['POST', '/api/departments/d2/undo', false],
  ['GET', '/api/departments/d1/requests', true],
  ['POST', '/api/departments/d1/requests', true],
  ['POST', '/api/departments/d1/requests/r1/cancel', true],
  ['GET', '/api/departments/d2/requests', false],
  ['POST', '/api/departments/d2/requests', false],
  ['POST', '/api/departments/d2/requests/r1/cancel', false],
  ['POST', '/api/departments/d1/requests/r1/cancel/x', false],
  ['GET', '/api/requests', false], // every department's requests: admins
  // Hardware's own routes (index.ts also refuses them for a department that isn't Hardware)
  ['POST', '/api/departments/d1/hw/sell', true],
  ['POST', '/api/departments/d2/hw/sell', false],
  ['POST', '/api/departments/d1/hw/lot', true],
  ['GET', '/api/departments/d1/hw/defects', true],
  ['POST', '/api/departments/d1/hw/defects', true],
  ['POST', '/api/departments/d1/hw/defects/x1/close', true],
  ['POST', '/api/departments/d1/hw/defects/x1/reopen', true],
  ['POST', '/api/departments/d2/hw/defects/x1/close', false],
  ['POST', '/api/departments/d1/hw/defects/x1/close/y', false],
  ['GET', '/api/departments/d1/hw/pickups', true],
  ['GET', '/api/departments/d2/hw/pickups', false],
  ['POST', '/api/departments/d1/hw/pickups/pick', true],
  ['POST', '/api/departments/d1/hw/pickups/undo', true],
  ['PATCH', '/api/departments/d1/settings', false], // its own settings: admins
  ['POST', '/api/requests/seen', false],
  ['GET', '/api/supply-out', false], // central releases
  ['GET', '/api/departments/d1', false],
  ['GET', '/api/items', false], // central inventory
  ['GET', '/api/movements', false],
  ['GET', '/api/supply-in', false],
  ['GET', '/api/items/x/movements', false],
  ['GET', '/api/audit-log', false],
  ['GET', '/api/considerations-in-use', false],
  ['GET', '/api/accounts', false],
  ['POST', '/api/supply-out', false], // read-only
  ['PATCH', '/api/settings', false],
  ['POST', '/api/movements/x/reverse', false],
  ['GET', '/api/brands', false],
  ['GET', '/api/departments/d1/catalog', true],
  ['POST', '/api/departments/d1/catalog/categories', true],
  ['PATCH', '/api/departments/d1/catalog/categories/c1', true],
  ['DELETE', '/api/departments/d1/catalog/items/i1', true],
  ['GET', '/api/departments/d2/catalog', false], // another department's catalog
  ['POST', '/api/departments/d2/catalog/items', false],
  ['DELETE', '/api/departments/d2/catalog/categories/c1', false],
  ['DELETE', '/api/departments/d1/catalog/categories/c1/x', false],
  ['PATCH', '/api/departments/d1', false],
  ['GET', '/api/something-new', false], // routes added later stay closed
]

let failed = 0
for (const [method, path, allowed] of cases) {
  if (departmentMayUse(method, path, own) !== allowed) {
    failed++
    console.error(`FAIL ${method} ${path}: should be ${allowed ? 'allowed' : 'refused'}`)
  }
}

// Encoders: Supply In only.
const encoderCases: [method: string, path: string, allowed: boolean][] = [
  ['GET', '/api/settings', true],
  ['GET', '/api/items', true], // the Add item form looks items up
  ['GET', '/api/supply-in', true],
  ['GET', '/api/considerations-in-use', true], // Add item shows a consideration's fields only while a department uses it
  ['POST', '/api/supply-in', true],
  ['GET', '/api/brands', true], // pickers in Add item
  ['GET', '/api/types', true],
  ['PATCH', '/api/brands/x', false], // renaming, merging and deleting are admin only
  ['POST', '/api/types/x/merge', false],
  ['DELETE', '/api/brands/x', false],
  ['GET', '/api/movements', false],
  ['GET', '/api/items/x/movements', false], // Item Record
  ['GET', '/api/supply-out', false],
  ['POST', '/api/supply-out', false], // releasing stock
  ['GET', '/api/departments', false],
  ['GET', '/api/dashboard', false],
  ['PATCH', '/api/items/x', false],
  ['POST', '/api/movements/x/reverse', false],
  ['GET', '/api/something-new', false],
]
for (const [method, path, allowed] of encoderCases) {
  if (encoderMayUse(method, path) !== allowed) {
    failed++
    console.error(`FAIL encoder ${method} ${path}: should be ${allowed ? 'allowed' : 'refused'}`)
  }
}

const total = cases.length + encoderCases.length
if (failed) throw new Error(`${failed} of ${total} access cases failed`)
console.log(`All ${total} access cases pass.`)
