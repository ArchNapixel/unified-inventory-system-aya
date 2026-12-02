// What department staff may call: their own department only. Every other route is refused, including routes
// added later, unless it's listed here on purpose. `departmentId` comes from their account, never from the request.
// Routes listed here must scope themselves to that department too (see index.ts).
export function departmentMayUse(method: string, path: string, departmentId: string) {
  const own = `/api/departments/${departmentId}`
  if (method === 'POST') return path === `${own}/open` || path === `${own}/sales` // opening packs, sales and use
  if (method !== 'GET') return false
  return path === '/api/settings'
    || path === '/api/departments' // narrowed to their own department
    || path === `${own}/stock`
    || path === `${own}/serials` // its own in-stock serial numbers, for Sell and Use
    || path === `${own}/history`
}

// What encoders may call: the Supply In page only (its list, the items its Add item form looks up, and recording a
// delivery) and the brand and type lists its pickers offer. Every other route is refused, including routes added later.
export function encoderMayUse(method: string, path: string) {
  if (method === 'POST') return path === '/api/supply-in'
  if (method !== 'GET') return false
  return path === '/api/settings' || path === '/api/items' || path === '/api/supply-in' || path === '/api/considerations-in-use'
    || path === '/api/brands' || path === '/api/types' // pickers in Add item: active names only (index.ts)
}
