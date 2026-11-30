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
    || path === `${own}/history`
}
