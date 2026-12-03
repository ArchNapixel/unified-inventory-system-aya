// What department staff may call: their own department only. Every other route is refused, including routes
// added later, unless it's listed here on purpose. `departmentId` comes from their account, never from the request.
// Routes listed here must scope themselves to that department too (see index.ts).
export function departmentMayUse(method: string, path: string, departmentId: string) {
  const own = `/api/departments/${departmentId}`
  // Its product catalog: categories and items, added, changed and deleted by id.
  const catalogRow = new RegExp(`^${own}/catalog/(categories|items)/[^/]+$`)
  if (method === 'PATCH' || method === 'DELETE') return catalogRow.test(path)
  if (method === 'POST') return path === `${own}/open` || path === `${own}/sales` || path === `${own}/sales/many` // opening packs, sales, use, returns
    || path === `${own}/count` || path === `${own}/undo` // counting stock; undoing their own recent entries (index.ts checks which)
    || path === `${own}/expiry` || path === `${own}/receive` // dating stock; accepting what waits in Receiving
    || path === `${own}/expired` // Expiry tracking's Remove expired
    || path === `${own}/requests` || new RegExp(`^${own}/requests/[^/]+/cancel$`).test(path) // asking central for stock
    || path === `${own}/catalog/categories` || path === `${own}/catalog/items`
    // Hardware's own (index.ts refuses them for any other department): its sell list, lots, Defects and For pick-up
    || path === `${own}/hw/sell` || path === `${own}/hw/lot` || path === `${own}/hw/defects`
    || new RegExp(`^${own}/hw/defects/[^/]+/(close|reopen)$`).test(path)
    || path === `${own}/hw/pickups/pick` || path === `${own}/hw/pickups/undo`
  if (method !== 'GET') return false
  return path === '/api/settings'
    || path === '/api/departments' // narrowed to their own department
    || path === `${own}/stock`
    || path === `${own}/receiving` // what waits in Receiving
    || path === `${own}/serials` // its own in-stock serial numbers, for Sell and Use
    || path === `${own}/history`
    || path === `${own}/requests`
    || path === `${own}/catalog`
    || path === `${own}/hw/defects` || path === `${own}/hw/pickups`
}

// What encoders may call: the Supply In page only (its list, the items its Add item form looks up, and recording a
// delivery) and the brand and type lists its pickers offer. Every other route is refused, including routes added later.
export function encoderMayUse(method: string, path: string) {
  if (method === 'POST') return path === '/api/supply-in'
  if (method !== 'GET') return false
  return path === '/api/settings' || path === '/api/items' || path === '/api/supply-in' || path === '/api/considerations-in-use'
    || path === '/api/brands' || path === '/api/types' // pickers in Add item: active names only (index.ts)
}
