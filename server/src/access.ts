// What department staff may call: read-only, and only their own department. Every other route is refused,
// including routes added later, unless it's listed here on purpose. `departmentId` comes from their account,
// never from the request. Routes listed here must scope themselves to that department too (see index.ts).
export function departmentMayUse(method: string, path: string, departmentId: string) {
  if (method !== 'GET') return false
  return path === '/api/settings'
    || path === '/api/departments' // narrowed to their own department
    || path === '/api/supply-out' // narrowed to deliveries to their own department
    || path === `/api/departments/${departmentId}/stock`
}
