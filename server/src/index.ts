import express from 'express'
import { createClient } from '@supabase/supabase-js'
import { departmentMayUse, encoderMayUse } from './access.ts'
import { amountError, cleanReceiveLine, isoDate, plainDate, maxListItems, maxLogin, maxPassword, num, text, tooLong, usernameError } from './validate.ts'

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
// Separate client for auth: signing in on `db` would swap its service-role key for the user's token.
// Implicit flow so reset links carry the token straight to the client (PKCE needs browser storage).
const auth = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false, flowType: 'implicit' },
}).auth
const clientUrl = process.env.CLIENT_URL ?? 'http://localhost:5173'
const app = express()
app.use(express.json())

type DbError = { message: string; code?: string; details?: string }

// Turns Postgres errors people can hit into plain language. 23505 = unique violation, 23503 = foreign key;
// deleting a row an `on delete restrict` key still points at fails with 23001 instead.
const stillUsed = (code?: string) => code === '23503' || code === '23001'
function friendly({ message, code, details }: DbError) {
  const duplicate = code === '23505' && details?.match(/\(product_code\)=\((.*)\)/)
  if (duplicate) return `Product code ${duplicate[1]} is already used by another item.`
  if (code === '23505' && details?.includes('(username)')) return 'That username is already taken.'
  if (stillUsed(code) && /referenced from table "stock_(lines|balances)"/.test(details ?? '')) return 'This item has stock history and can’t be deleted.'
  if (code === '23503' && details?.includes('not present in table "items"')) return 'That item no longer exists. Refresh the page and try again.'
  if (code === '23505' && details?.includes('(reverses)')) return 'This entry has already been reversed. Refresh the page to see it.'
  if (code === '23505' && details?.includes('(item_id, lower(name))')) return 'This item already has a unit with that name.'
  if (code === '23505' && details?.includes('(department_id, lower(name))')) return 'There’s already a category with that name.'
  // 22P02: an id that isn't a uuid (an edited URL or request); 22003: a number too large for its column.
  if (code === '22P02') return 'That record no longer exists. Refresh the page and try again.'
  if (code === '22003') return 'That number is too large. Check it and try again.'
  return message
}

type Settings = {
  low_stock_level: number
  units: string[]
  default_unit: string
  default_inner_unit: string
  decimal_units: string[]
  recent_deliveries: number
  history_limit: number
  page_size: number
  min_password_length: number
  session_hours: number
  currency: string
  max_quantity: number
  max_price: number
  max_contents: number
  max_name_length: number
  max_code_length: number
  max_unit_length: number
  max_supplier_length: number
  max_note_length: number
  max_search_length: number
  login_max_attempts: number
  login_lockout_minutes: number
  health_watch_pct: number
  health_warn_pct: number
  health_critical_pct: number
  expiry_warn_days: number
  staff_undo_minutes: number
  max_backdate_days: number
  cover_days: number
  queue_wait_minutes: number
  time_zone: string
}
const settingsColumns = 'low_stock_level, units, default_unit, default_inner_unit, decimal_units, recent_deliveries, history_limit, page_size, min_password_length, session_hours, currency, '
  + 'max_quantity, max_price, max_contents, max_name_length, max_code_length, max_unit_length, max_supplier_length, max_note_length, '
  + 'max_search_length, login_max_attempts, login_lockout_minutes, '
  + 'health_watch_pct, health_warn_pct, health_critical_pct, expiry_warn_days, staff_undo_minutes, max_backdate_days, cover_days, queue_wait_minutes, time_zone'
// The Settings a department can set for itself (department_settings; null = the global value).
const departmentOverrides = ['low_stock_level', 'max_quantity', 'staff_undo_minutes', 'max_backdate_days'] as const
// Read per request so a change on the Settings page applies right away. With `departmentId`: that department's own
// values replace the global ones (a department's routes pass it).
async function getSettings(departmentId?: string) {
  const { data, error } = await db.from('settings').select(settingsColumns).single()
  if (error) throw new Error(`Settings could not be loaded: ${error.message}`)
  const global = data as unknown as Settings // the column list is built from pieces, which supabase-js can't type
  if (!departmentId) return global
  // An unknown or malformed id has no row: the global values, and the route's own query then reports the bad id.
  const own = await db.from('department_settings').select(departmentOverrides.join(', ')).eq('department_id', departmentId).maybeSingle()
  const set = Object.entries((own.data ?? {}) as Record<string, number | null>).filter(([, v]) => v !== null)
  return { ...global, ...Object.fromEntries(set) } as Settings
}
const historyLimit = async () => (await getSettings()).history_limit
const n = (x: number) => x.toLocaleString('en-US')
const shortPassword = async (p: unknown) => {
  const min = (await getSettings()).min_password_length
  if (typeof p !== 'string' || p.length < min) return `Use a password of at least ${n(min)} characters.`
  return p.length > maxPassword ? `Use a password of ${n(maxPassword)} characters or fewer.` : null
}

const send = (res: express.Response, { data, error }: { data: unknown; error: DbError | null }) =>
  error ? res.status(400).json({ error: friendly(error) }) : res.json(data)

// Accepts a username or an email; returns the email Supabase Auth knows the user by.
async function emailFor(login: unknown) {
  if (typeof login !== 'string' || !login.trim() || login.length > maxLogin) return null
  if (login.includes('@')) return login.trim()
  const { data } = await db.from('profiles').select('id').eq('username', login.trim().toLowerCase()).maybeSingle()
  return data && ((await auth.admin.getUserById(data.id)).data.user?.email ?? null)
}

// Sign-in lockout: failed sign-ins and reset-link requests count per account (its email, so a username and its email
// share one count; an unknown login counts as typed). At `login_max_attempts` within `login_lockout_minutes`
// (Settings), that login waits. A successful sign-in clears its count.
// ponytail: a window that slides from the oldest counted attempt, not a fixed lock from the last one.
const attemptKey = (email: string | null, login: unknown) => (email ?? text(login)?.slice(0, maxLogin) ?? '').toLowerCase()
async function lockedOut(key: string) {
  const { login_max_attempts: max, login_lockout_minutes: minutes } = await getSettings()
  const since = new Date(Date.now() - minutes * 60_000).toISOString()
  // Older attempts no longer count for anyone.
  await db.from('login_attempts').delete().lt('at', since)
  const { count, error } = await db.from('login_attempts').select('id', { count: 'exact', head: true }).eq('login', key).gte('at', since)
  if (error) throw new Error(`Sign-in attempts could not be checked: ${error.message}`)
  return (count ?? 0) >= max ? `Too many tries. Wait ${n(minutes)} minutes, then try again.` : null
}
const countAttempt = (key: string) => db.from('login_attempts').insert({ login: key })
const mismatch = 'That username or email and password don’t match. Try again.'

async function userFor(token: unknown) {
  return typeof token === 'string' && token ? (await auth.getUser(token)).data.user : null
}

// What the client keeps after signing in. Users without a profile row count as active encoders.
// Department staff also get their department ({ id, name }); everyone else gets null.
async function session(token: string, user: { id: string; email?: string }) {
  const { data, error } = await db.from('profiles').select('username, role, active, department:departments!department_id(id, name)').eq('id', user.id).maybeSingle()
  // Fail loudly rather than treat everyone as an encoder (e.g. when migrate-department-logins.sql hasn't run yet).
  if (error) throw new Error(`Account could not be loaded: ${error.message}`)
  const department = (data?.department ?? null) as unknown as { id: string; name: string } | null
  return { token, username: data?.username ?? user.email ?? '', role: data?.role ?? 'encoder', active: data?.active ?? true, department }
}
const inactive = 'This account is deactivated. Ask an admin to reactivate it.'

// Staying signed in: Supabase's refresh token lives in an httpOnly cookie that page scripts can't read, sent only to
// /api/auth and never cross-site. The 1-hour access token is renewed with it until the "Stay signed in for" limit
// (Settings) runs out, counted from the password sign-in.
const refreshCookie = 'refresh'
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: !clientUrl.startsWith('http://localhost'), path: '/api/auth' } as const
const readRefresh = (req: express.Request) =>
  req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${refreshCookie}=`))?.slice(refreshCookie.length + 1)

// When the password was entered, from the token's `amr` claim, which Supabase keeps through every renewal.
// No claim counts as long ago, so a token without one can't be renewed.
function signedInAt(accessToken: string) {
  const { amr } = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString())
  const times = Array.isArray(amr) ? amr.map((a: { timestamp?: number }) => Number(a.timestamp)).filter(Number.isFinite) : []
  return times.length ? Math.min(...times) * 1000 : 0
}

// Saves the refresh token in the cookie, expiring when the time limit does. False when the limit has passed.
async function keepSignedIn(res: express.Response, s: { access_token: string; refresh_token: string }) {
  const left = signedInAt(s.access_token) + (await getSettings()).session_hours * 3_600_000 - Date.now()
  if (left <= 0) return false
  res.cookie(refreshCookie, s.refresh_token, { ...cookieOptions, maxAge: left })
  return true
}

// `key` (attemptKey): a failure counts toward the lockout and a success clears it.
async function signIn(res: express.Response, email: string, password: string, key: string) {
  const result = await auth.signInWithPassword({ email, password })
  if (result.error) {
    await countAttempt(key)
    return res.status(400).json({ error: mismatch })
  }
  await db.from('login_attempts').delete().eq('login', key)
  const { active, ...s } = await session(result.data.session.access_token, result.data.user)
  if (!active) {
    await auth.admin.signOut(result.data.session.access_token, 'local')
    return res.status(403).json({ error: inactive })
  }
  await keepSignedIn(res, result.data.session)
  res.json(s)
}

app.post('/api/login', async (req, res) => {
  const { login, password } = req.body ?? {}
  const email = await emailFor(login)
  const key = attemptKey(email, login)
  if (!key || typeof password !== 'string' || password.length > maxPassword) return res.status(400).json({ error: mismatch })
  const locked = await lockedOut(key)
  if (locked) return res.status(429).json({ error: locked })
  if (!email) {
    await countAttempt(key)
    return res.status(400).json({ error: mismatch })
  }
  await signIn(res, email, password, key)
})

// A new access token from the cookie's refresh token. Supabase swaps the refresh token for a new one each time,
// so an old copy stops working. A deactivated account or one past the time limit is signed out instead.
app.post('/api/auth/refresh', async (req, res) => {
  const end = (error: string) => (res.clearCookie(refreshCookie, cookieOptions), res.status(401).json({ error }))
  const token = readRefresh(req)
  if (!token) return end('Please sign in')
  const { data, error } = await auth.refreshSession({ refresh_token: decodeURIComponent(token) })
  if (error || !data.session || !data.user) return end('Please sign in')
  const { active, ...s } = await session(data.session.access_token, data.user)
  if (active && (await keepSignedIn(res, data.session))) return res.json(s)
  await auth.admin.signOut(data.session.access_token, 'local')
  end(active ? 'Your sign-in time is up. Sign in again to continue.' : inactive)
})

// Ends the session on the server too (its refresh tokens stop working), not just in this browser.
// An expired access token can't sign out, so the cookie's refresh token is used for one in that case.
app.post('/api/auth/logout', async (req, res) => {
  const bearer = req.headers.authorization?.replace(/^Bearer /, '')
  const signedOut = bearer && !(await auth.admin.signOut(bearer, 'local')).error
  const token = readRefresh(req)
  if (!signedOut && token) {
    const { data } = await auth.refreshSession({ refresh_token: decodeURIComponent(token) })
    if (data.session) await auth.admin.signOut(data.session.access_token, 'local')
  }
  res.clearCookie(refreshCookie, cookieOptions)
  res.json({ ok: true })
})

// Always answers the same way, so the form can't be used to find out which accounts exist. Each request counts toward
// the sign-in lockout, so it can't flood an inbox; a locked login is told to wait (unknown logins lock the same way).
app.post('/api/forgot-password', async (req, res) => {
  const email = await emailFor(req.body?.login)
  const key = attemptKey(email, req.body?.login)
  if (key) {
    const locked = await lockedOut(key)
    if (locked) return res.status(429).json({ error: locked })
    await countAttempt(key)
  }
  if (email) {
    const { error } = await auth.resetPasswordForEmail(email, { redirectTo: clientUrl })
    if (error) console.error('reset email failed:', error.message)
  }
  res.json({ ok: true })
})

// `token` is the one-time access token from the reset email link.
app.post('/api/reset-password', async (req, res) => {
  const { token, password } = req.body ?? {}
  const tooShort = await shortPassword(password)
  if (tooShort) return res.status(400).json({ error: tooShort })
  const user = await userFor(token)
  if (!user) return res.status(400).json({ error: 'This reset link has expired. Request a new one from the sign-in screen.' })
  const { error } = await auth.admin.updateUserById(user.id, { password })
  if (error) return res.status(400).json({ error: error.message })
  // Other signed-in browsers end; this one signs in with the new password, so it stays signed in like any other.
  await endSessions(user.id)
  await signIn(res, user.email!, password, user.email!.toLowerCase())
})

// Signs the user out everywhere: their refresh tokens stop working and so do their current access tokens.
async function endSessions(userId: string) {
  const { error } = await db.rpc('end_sessions', { p_user: userId })
  if (error) throw new Error(`Sessions could not be ended: ${error.message}`)
}

// Every route below needs a signed-in, active user. A deactivated account's open session ends on its next request.
app.use('/api', async (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /, '')
  const user = await userFor(token)
  if (!user) return res.status(401).json({ error: 'Please sign in' })
  const { role, active, department } = await session(token!, user)
  if (!active) return res.status(401).json({ error: inactive })
  res.locals.userId = user.id
  res.locals.role = role
  res.locals.department = department?.id ?? null
  // Department staff reach only the allow-list in access.ts, for their own department.
  if (role === 'department' && !(department && departmentMayUse(req.method, req.baseUrl + req.path, department.id)))
    return res.status(403).json({ error: 'Your account can only see your own department.' })
  // Encoders reach only the Supply In allow-list in access.ts.
  if (role === 'encoder' && !encoderMayUse(req.method, req.baseUrl + req.path))
    return res.status(403).json({ error: 'Your account can only use Supply In.' })
  next()
})

// The brand for items that have none (manila paper, loose pens), offered in the Brand pickers; product names leave it
// out ("Manila Paper", not "No Brand Manila Paper"). Same as noBrand in client/src/api.ts.
const productName = (brand: string, type: string) => (brand.trim().toLowerCase() === 'no brand' ? type : `${brand} ${type}`)

// Every write carries the signed-in user so the audit trigger can record who made the change.
const actor = (res: express.Response) => ['x-user-id', res.locals.userId] as const

// Items come with their units; each unit carries its price and its stock at the central inventory.
const itemColumns = '*, added_by:profiles(username), units:item_units(id, name, contains, contains_unit_id, decimals, price, created_at, stock:stock_balances(quantity, department_id))'
type UnitRow = { id: string; price: number | null; contains: number | null; stock: { quantity: number; department_id: string | null }[] }

const toItem = ({ units, ...item }: { units: UnitRow[] }) => ({
  ...item,
  units: units.map(({ stock, ...u }) => ({
    ...u,
    price: u.price === null ? null : Number(u.price),
    contains: u.contains === null ? null : Number(u.contains),
    stock: stock.filter((b) => b.department_id === null).reduce((sum, b) => sum + Number(b.quantity), 0),  // sum of its expiry batches
  })),
})
const item = async (id: string) => {
  const result = await db.from('items').select(itemColumns).eq('id', id).single()
  return result.error ? result : { data: toItem(result.data), error: null }
}

app.get('/api/items', async (_req, res) => {
  const result = await db.from('items').select(itemColumns).order('created_at', { ascending: false })
  send(res, result.error ? result : { data: result.data.map(toItem), error: null })
})

// A price from a form: '' or null = not priced yet; otherwise 0 up to `max` (Settings), rounded to cents.
function priceField(raw: unknown, max: number) {
  if (raw === null || raw === undefined || raw === '') return { price: null }
  const typed = num(raw)
  const price = typed === null ? null : Math.round(typed * 100) / 100
  const error = amountError(price, max, { what: 'a price', zero: true, places: 2 })
  return error ? { error } : { price }
}

type UnitChange = { id: string; price?: unknown; contains?: unknown; contains_unit_id?: unknown; decimals?: unknown }

// Admins (the owner) edit an item's name, product code, brand and type, and each unit's price, contents
// ("1 box = 50 pc") and whether it allows decimals. Everything is checked before anything is saved. Stock never
// changes here. Only what actually changed is saved: a unit change reaches every item with the same brand + type
// (share_with_group), so resending an unchanged price must not overwrite the group's.
app.patch('/api/items/:id', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can edit items and set prices.' })
  const body = req.body ?? {}
  const limits = await getSettings()
  const fields: { name?: string; product_code?: string; brand?: string; type?: string; low_stock_level?: number | null; has_expiry?: boolean; restricted?: boolean; has_serials?: boolean } = {}
  if ('has_serials' in body) fields.has_serials = body.has_serials === true
  if ('has_expiry' in body) fields.has_expiry = body.has_expiry === true
  if ('restricted' in body) fields.restricted = body.restricted === true
  // Reorder level: blank = use the low stock level from Settings.
  if ('low_stock_level' in body) {
    const raw = typeof body.low_stock_level === 'number' ? String(body.low_stock_level) : text(body.low_stock_level) // text() drops numbers
    const [label, min, max] = settingRanges.low_stock_level
    if (!raw) fields.low_stock_level = null
    else {
      const level = Number(raw)
      if (!Number.isInteger(level) || level < min || level > max) {
        return res.status(400).json({ error: `Reorder level must be a whole number from ${min.toLocaleString('en-US')} to ${max.toLocaleString('en-US')}, or blank to use the ${label.toLowerCase()} in Settings.` })
      }
      fields.low_stock_level = level
    }
  }
  if ('name' in body) {
    const name = text(body.name)
    if (!name) return res.status(400).json({ error: 'Enter the item name.' })
    fields.name = name
  }
  if ('product_code' in body) {
    const code = text(body.product_code)
    if (!code) return res.status(400).json({ error: 'Enter the product code.' })
    fields.product_code = code
  }
  for (const key of ['brand', 'type'] as const) {
    if (!(key in body)) continue
    const value = text(body[key])
    if (!value) return res.status(400).json({ error: 'Enter the brand and type.' })
    fields[key] = value
  }
  const long = tooLong(['the name', fields.name, limits.max_name_length], ['the brand', fields.brand, limits.max_name_length],
    ['the type', fields.type, limits.max_name_length], ['the product code', fields.product_code, limits.max_code_length])
  if (long) return res.status(400).json({ error: long })

  const { data: units, error } = await db.from('item_units').select('id, name, price, contains, contains_unit_id, decimals').eq('item_id', req.params.id)
  if (error) return send(res, { data: null, error })
  const byId = new Map(units.map((u) => [u.id, u]))
  const saved = new Map(units.map((u) => [u.id, u as Record<string, unknown>]))

  // `new_unit` ({ name, price }) adds a unit, usually the smaller one a pack holds; a unit change can point its
  // contents at it with contains_unit_id 'new' in the same save. Decimals follow Settings, as on Supply In.
  let newUnit: { name: string; price: number | null; decimals: boolean } | null = null
  if (body.new_unit) {
    const name = text(body.new_unit.name)
    if (name) {
      const long = tooLong(['the unit name', name, limits.max_unit_length])
      if (long) return res.status(400).json({ error: long })
      if (units.some((u) => u.name.toLowerCase() === name.toLowerCase())) return res.status(400).json({ error: 'This item already has a unit with that name.' })
      const p = priceField(body.new_unit.price, limits.max_price)
      if (p.error) return res.status(400).json({ error: `${name}: ${p.error}` })
      const decimals = limits.decimal_units.some((u) => u.toLowerCase() === name.toLowerCase())
      newUnit = { name, price: p.price ?? null, decimals }
      byId.set('new', { id: 'new', name, price: null, contains: null, contains_unit_id: null, decimals })
    }
  }
  // Numbers come back from the database as strings or numbers.
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || (a != null && b != null && Number(a) === Number(b))
  const changes: [string, Record<string, unknown>][] = []
  for (const change of (Array.isArray(body.units) ? body.units : []) as UnitChange[]) {
    const unit = change.id === 'new' ? undefined : byId.get(change.id)
    if (!unit) return res.status(400).json({ error: 'That unit no longer exists. Refresh the page and try again.' })
    const update: Record<string, unknown> = {}
    // The maximums in Settings apply to new values only: a price saved before a lower maximum doesn't block the form.
    if ('price' in change) {
      const p = priceField(change.price, limits.max_price)
      if (p.error && !same(num(change.price), unit.price)) return res.status(400).json({ error: `${unit.name}: ${p.error}` })
      if (!p.error) update.price = p.price
    }
    if ('contains_unit_id' in change) {
      const inner = text(change.contains_unit_id)
      if (!inner) Object.assign(update, { contains: null, contains_unit_id: null })
      else {
        const contains = num(change.contains)
        if (!byId.has(inner)) return res.status(400).json({ error: 'Choose one of this item’s units.' })
        const bad = amountError(contains, limits.max_contents, { what: `how many are in 1 ${unit.name}` })
        if (bad && !(same(contains, unit.contains) && inner === unit.contains_unit_id)) return res.status(400).json({ error: bad })
        // Following "contains" from the inner unit must never lead back here (box → pc → box).
        const next = (id: string) => (id === change.id ? inner : byId.get(id)?.contains_unit_id ?? null)
        for (let at: string | null = inner, steps = 0; at; at = next(at), steps++) {
          if (at === change.id || steps > byId.size) return res.status(400).json({ error: `${unit.name} can’t contain itself, even through another unit.` })
        }
        Object.assign(update, { contains, contains_unit_id: inner })
        byId.set(change.id, { ...unit, contains_unit_id: inner })
      }
    }
    if ('decimals' in change) update.decimals = change.decimals === true
    // Drop what's unchanged.
    for (const key of Object.keys(update)) if (same(update[key], saved.get(change.id)?.[key])) delete update[key]
    if (Object.keys(update).length) changes.push([change.id, update])
  }

  if (Object.keys(fields).length) {
    const result = await db.from('items').update(fields).setHeader(...actor(res)).eq('id', req.params.id).select('id').single()
    if (result.error) return send(res, result)
  }
  if (newUnit) {
    const added = await db.from('item_units').insert({ item_id: req.params.id, ...newUnit }).setHeader(...actor(res)).select('id').single()
    if (added.error) return send(res, added)
    for (const [, update] of changes) if (update.contains_unit_id === 'new') update.contains_unit_id = added.data.id
  }
  // ponytail: one request per changed unit, not one transaction; validation above catches what a person can get wrong.
  for (const [id, update] of changes) {
    const result = await db.from('item_units').update(update).setHeader(...actor(res)).eq('id', id).select('id').single()
    if (result.error) return send(res, result)
  }
  send(res, await item(req.params.id))
})

// Deletes the item with its whole stock history and its stock at central and every department (delete_item).
app.delete('/api/items/:id', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can delete items.' })
  const { error } = await db.rpc('delete_item', { p_item_id: req.params.id }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: req.params.id }, error })
})

// Stock ledger entries, shaped like the movements the pages show: one item, one unit, a direction and quantity
// as seen from the central inventory (a release is "out", its reversal "in"), plus the department if any.
const entryColumns = 'id, kind, department_id, supplier, note, reverses, created_at, department:departments(name, code), recorded_by:profiles(username), '
  + 'lines:stock_lines!inner(item_id, unit_id, department_id, quantity, item:items(name, product_code, brand, type), unit:item_units(name, price))'
type Line = { item_id: string; unit_id: string; department_id: string | null; quantity: number; item: unknown; unit: { name: string; price: number | null } | null }

type Entry = { id: string; lines: Line[] }
type Movement = ReturnType<typeof toMovement> & { reversal: unknown }

function toMovement({ lines, ...entry }: Entry) {
  const line = lines.find((l) => l.department_id === null) ?? lines[0]
  // A release or adjustment that spans expiry batches has one line per batch: add up this unit's lines at the place.
  const quantity = lines.filter((l) => l.department_id === line.department_id && l.unit_id === line.unit_id).reduce((sum, l) => sum + Number(l.quantity), 0)
  return {
    ...entry,
    item_id: line.item_id,
    unit_id: line.unit_id,
    direction: quantity > 0 ? 'in' : 'out',
    quantity: Math.abs(quantity),
    item: line.item,
    unit: line.unit && { name: line.unit.name, price: line.unit.price === null ? null : Number(line.unit.price) },
  }
}

// Who undid each of `ids`, when and why, by the id of the entry undone. Only those entries' reversals are read, so the
// database's 1,000-row cap never cuts the list short: 150 ids a request keeps each URL short.
// ponytail: one request per 150 ids, all at once; a long release report sends dozens. Move it to SQL if that's slow.
async function reversalsById(ids: string[]) {
  const chunks = Array.from({ length: Math.ceil(ids.length / 150) }, (_, i) => ids.slice(i * 150, i * 150 + 150))
  const results = await Promise.all(chunks.map((chunk) =>
    db.from('stock_entries').select('reverses, note, created_at, recorded_by:profiles(username)').in('reverses', chunk)))
  const failed = results.find((r) => r.error)
  if (failed) return { data: null, error: failed.error! }
  return { data: new Map(results.flatMap((r) => r.data!.map(({ reverses, ...rest }) => [reverses, rest] as const))), error: null }
}

// Shapes entries as movements and adds `reversal` to each (null = not reversed).
async function movements(result: { data: unknown; error: DbError | null }): Promise<{ data: Movement[] | null; error: DbError | null }> {
  if (result.error) return { data: null, error: result.error }
  const byId = await reversalsById((result.data as Entry[]).map((e) => e.id))
  if (byId.error) return { data: null, error: byId.error }
  return { data: (result.data as Entry[]).map((e) => ({ ...toMovement(e), reversal: byId.data.get(e.id) ?? null })), error: null }
}
const entries = () => db.from('stock_entries').select(entryColumns)
const movement = async (id: string) => {
  const result = await movements(await entries().eq('id', id))
  return result.error ? { data: null, error: result.error } : { data: result.data![0], error: null }
}

// The central inventory's own activity: entries with a line there (and only those lines). Openings and other
// changes inside a department show on that department's History instead.
const centralEntries = () => entries().is('lines.department_id', null)

// Every central entry, reversals included, for Central Inventory.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
app.get('/api/movements', async (_req, res) => {
  send(res, await movements(await centralEntries().order('created_at', { ascending: false }).limit(await historyLimit())))
})

// One item's full central history, newest first, for its History view. No limit, so the running balance is always right.
app.get('/api/items/:id/movements', async (req, res) => {
  send(res, await movements(await centralEntries().eq('lines.item_id', req.params.id).order('created_at', { ascending: false })))
})

// Admins undo a delivery or release with a reversal (reverse_entry flips the original's lines); `reason` is required.
// Returns the reversal.
app.post('/api/movements/:id/reverse', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can reverse entries.' })
  const reason = text(req.body?.reason)
  const long = tooLong(['the reason', reason, (await getSettings()).max_note_length])
  if (long) return res.status(400).json({ error: long })
  const { data, error } = await db.rpc('reverse_entry', { p_entry_id: req.params.id, p_reason: reason, p_user: res.locals.userId }).setHeader(...actor(res))
  if (error) return send(res, { data, error })
  send(res, await movement(data))
})

// Admins record a physical count at the central inventory: `counted` is what was found for one unit, `reason` is required.
// adjust_stock saves the difference from the stock on record as an entry (undone with a reversal). Returns the movement.
app.post('/api/items/:id/adjust', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can adjust stock counts.' })
  const { unit_id, counted, reason } = req.body ?? {}
  if (!text(unit_id)) return res.status(400).json({ error: 'Choose the unit that was counted.' })
  const limits = await getSettings()
  const found = num(counted)
  const bad = amountError(found, limits.max_quantity, { what: 'the count found', zero: true }) ?? tooLong(['the reason', text(reason), limits.max_note_length])
  if (bad) return res.status(400).json({ error: bad })
  // The unit must belong to the item in the URL.
  const unit = await db.from('item_units').select('id').eq('id', unit_id).eq('item_id', req.params.id).maybeSingle()
  if (unit.error) return send(res, unit)
  if (!unit.data) return res.status(400).json({ error: 'That unit no longer exists. Refresh the page and try again.' })
  const { data, error } = await db.rpc('adjust_stock', { p_unit_id: unit_id, p_counted: found, p_reason: text(reason), p_user: res.locals.userId }).setHeader(...actor(res))
  if (error) return send(res, { data, error })
  send(res, await movement(data))
})

// Deliveries only; reversals show as a tag on the delivery they undo.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
app.get('/api/supply-in', async (_req, res) => {
  send(res, await movements(await entries().eq('kind', 'receive').order('created_at', { ascending: false }).limit(await historyLimit())))
})

// A delivery arriving at the central inventory: `lines` of one item each, in the bulk unit it came in (box, case, sack),
// with one `supplier` and `note` for the whole delivery. A line's `item_id` restocks an existing item, otherwise `name`,
// `brand`, `type` and `product_code` create one (cleanReceiveLine). A unit the item doesn't have yet is added; it allows
// decimals when its name is in Settings' decimal units. `contains` + `inner_unit` say what 1 of the unit holds
// ("1 box holds 20 pcs"). Prices are never set here: admins set them in Edit item. All lines save together or none
// (receive_many); an error names its line. Returns { count }.
const maxReceiveLines = 500 // technical cap on one request's size, not a business rule
app.post('/api/supply-in', async (req, res) => {
  const { lines, supplier, note } = req.body ?? {}
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'Add at least one item to receive.' })
  if (lines.length > maxReceiveLines) return res.status(400).json({ error: `Receive up to ${n(maxReceiveLines)} lines at a time. Save this delivery and enter the rest after.` })
  const limits = await getSettings()
  const long = tooLong(['the supplier', text(supplier), limits.max_supplier_length], ['the note', text(note), limits.max_note_length])
  if (long) return res.status(400).json({ error: long })
  const clean: Record<string, unknown>[] = []
  for (const [i, raw] of lines.entries()) {
    const result = cleanReceiveLine(raw, limits)
    if ('error' in result) return res.status(400).json({ error: `Line ${n(i + 1)}: ${result.error}` })
    clean.push(result.line)
  }
  const { data, error } = await db.rpc('receive_many', { p_lines: clean, p_supplier: text(supplier), p_note: text(note), p_user: res.locals.userId }).setHeader(...actor(res))
  send(res, { data: error ? null : { count: (data as string[]).length }, error })
})

// Releases only; reversals show as a tag on the release they undo.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
// Optional ?department=<id> narrows to one department's deliveries; department staff always get only their own.
app.get('/api/supply-out', async (req, res) => {
  let query = entries().eq('kind', 'release')
  const department = res.locals.role === 'department' ? res.locals.department : req.query.department
  if (typeof department === 'string') query = query.eq('department_id', department)
  send(res, await movements(await query.order('created_at', { ascending: false }).limit(await historyLimit())))
})

// Release report (admins): every release in the range, one department or all, with reversed releases left out. Unlike
// Supply Out it has no `history_limit`, so totals are complete: the rows are read in pages of 1,000 (the most the
// database returns at once). `from` / `to` are ISO timestamps, `to` exclusive, as on the audit log.
app.get('/api/reports/releases', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can see reports.' })
  const { department, from, to } = req.query
  if ((from && !isoDate(from)) || (to && !isoDate(to))) return res.status(400).json({ error: 'Enter a valid date.' })
  if (typeof from === 'string' && typeof to === 'string' && from && to && to < from) return res.status(400).json({ error: 'The end date can’t be before the start date.' })
  const pageSize = 1000
  const rows: Entry[] = []
  for (let start = 0; ; start += pageSize) {
    let query = entries().eq('kind', 'release')
    if (typeof department === 'string' && department) query = query.eq('department_id', department)
    if (typeof from === 'string' && from) query = query.gte('created_at', from)
    if (typeof to === 'string' && to) query = query.lt('created_at', to)
    const page = await query.order('created_at', { ascending: false }).order('id').range(start, start + pageSize - 1)
    if (page.error) return send(res, page)
    rows.push(...(page.data as unknown as Entry[]))
    if (page.data.length < pageSize) break
  }
  const result = await movements({ data: rows, error: null })
  send(res, result.error ? result : { data: result.data!.filter((m) => !m.reversal), error: null })
})

// Central inventory → a department: Release stock's list. A line is { unit_ids, quantity } for a product (the same unit of
// every item of one brand + type, drawn oldest item first), { unit_id, quantity } for one unit, or { serial_ids } for a serial
// item. All save together or none (release_many); release_stock checks each item's price and stock and the department.
// Returns { count } of the release entries made (a product line can make several).
const maxReleaseLines = 1000 // technical cap on one request's size, not a business rule
app.post('/api/supply-out', async (req, res) => {
  const { lines, department_id, note } = req.body ?? {}
  if (!text(department_id)) return res.status(400).json({ error: 'Choose the department receiving the stock.' })
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'Add at least one item to release.' })
  if (lines.length > maxReleaseLines) return res.status(400).json({ error: `Release up to ${n(maxReleaseLines)} lines at a time. Split the list and send the rest after.` })
  const limits = await getSettings()
  const long = tooLong(['the note', text(note), limits.max_note_length])
  if (long) return res.status(400).json({ error: long })
  // A serial item's line is { serial_ids: [...] }: the serial numbers chosen, not a quantity.
  const isSerial = (l: { serial_ids?: unknown } | null) => Array.isArray(l?.serial_ids)
  const serialIds = lines.filter(isSerial).flatMap((l) => (l.serial_ids as unknown[]).map(text))
  if (serialIds.some((id) => !id)) return res.status(400).json({ error: 'A serial number on the list no longer exists. Refresh the page and try again.' })
  const isProduct = (l: { unit_ids?: unknown } | null) => Array.isArray(l?.unit_ids)
  const single = lines.filter((l) => !isSerial(l) && !isProduct(l)).map((l) => ({ unit_id: text(l?.unit_id), quantity: num(l?.quantity) }))
  const products = lines.filter(isProduct).map((l) => ({ unit_ids: (l.unit_ids as unknown[]).map(text), quantity: num(l.quantity) }))
  const gone = 'An item on the list no longer exists. Refresh the page and try again.'
  if (single.some((l) => !l.unit_id) || products.some((l) => !l.unit_ids.length || l.unit_ids.length > maxReleaseLines || l.unit_ids.some((id) => !id))) return res.status(400).json({ error: gone })
  const clean = [...single, ...products]
  const bad = clean.map((l) => amountError(l.quantity, limits.max_quantity, { what: 'a quantity' })).find(Boolean)
  if (bad) return res.status(400).json({ error: `On every line: ${bad}` })
  const unitIds = [...single.map((l) => l.unit_id), ...products.flatMap((l) => l.unit_ids)]
  if (new Set(unitIds).size < unitIds.length) return res.status(400).json({ error: 'An item’s unit is on the list twice. Refresh the page and try again.' })
  const { data, error } = await db.rpc('release_many', {
    p_department_id: department_id, p_lines: [...clean, ...(serialIds.length ? [{ serial_ids: serialIds }] : [])], p_note: text(note), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  if (error) return send(res, { data: null, error })
  send(res, { data: { count: (data as string[]).length }, error: null })
})

// A department opens packs of one unit into the smaller unit they hold (−1 box, +50 pc): admins for any department,
// its own staff for theirs. What a pack holds and the smaller unit's price are set by the admin in Edit item; until
// then open_pack refuses. `actual` is the count found in a short box, with a `note`. open_pack checks the rest.
// Registered before the admin-only guard on /api/departments below.
app.post('/api/departments/:id/open', async (req, res) => {
  const { role, department } = res.locals
  if (role !== 'admin' && !(role === 'department' && department === req.params.id))
    return res.status(403).json({ error: 'Only admins and the department’s own staff can open packs.' })
  const { unit_id, count, actual, note } = req.body ?? {}
  if (!text(unit_id)) return res.status(400).json({ error: 'Choose what to open.' })
  const limits = await getSettings(req.params.id)
  const n = num(count)
  const bad = amountError(n, limits.max_quantity, { what: 'how many to open' })
  if (bad) return res.status(400).json({ error: bad })
  // At most the expected count: open_pack checks that, since it knows what a pack holds.
  const blank = actual === '' || actual === null || actual === undefined
  const found = blank ? null : num(actual)
  const badFound = !blank && amountError(found, Number.MAX_SAFE_INTEGER, { what: 'the count found', zero: true })
  if (badFound) return res.status(400).json({ error: badFound })
  const long = tooLong(['the note', text(note), limits.max_note_length])
  if (long) return res.status(400).json({ error: long })
  const { data, error } = await db.rpc('open_pack', {
    p_department_id: req.params.id, p_unit_id: unit_id, p_count: n, p_actual: found, p_note: text(note), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// A department sells stock (`kind` 'sale') or uses it up itself ('use'): admins for any department, its own staff for
// theirs. The price is never taken from the request: record_sale saves the one that applies there and checks the stock.
// Registered before the admin-only guard on /api/departments below.
app.post('/api/departments/:id/sales', async (req, res) => {
  const { role, department } = res.locals
  if (role !== 'admin' && !(role === 'department' && department === req.params.id))
    return res.status(403).json({ error: 'Only admins and the department’s own staff can record sales.' })
  // `unit_ids`: a merged row's units, oldest item first; record_sale_fifo takes from them in that order.
  const { unit_ids, quantity, kind, note, serial_ids } = req.body ?? {}
  // Serial items are sold by choosing serial numbers (record_sale_serials), not by quantity.
  if (Array.isArray(serial_ids)) {
    const ids = serial_ids.map(text)
    if (!ids.length || ids.length > 1000 || ids.some((id) => !id)) return res.status(400).json({ error: 'Choose the serial numbers that were sold or used.' })
    if (kind !== 'sale' && kind !== 'use') return res.status(400).json({ error: 'Choose whether this was sold or used.' })
    const tooLongNote = tooLong(['the note', text(note), (await getSettings(req.params.id)).max_note_length])
    if (tooLongNote) return res.status(400).json({ error: tooLongNote })
    const sold = await db.rpc('record_sale_serials', { p_department_id: req.params.id, p_serial_ids: ids, p_kind: kind, p_note: text(note), p_user: res.locals.userId }).setHeader(...actor(res))
    return send(res, { data: sold.error ? null : { id: sold.data }, error: sold.error })
  }
  // At most 1,000 units: a technical cap on the request, far above any brand + type group's size.
  if (!Array.isArray(unit_ids) || !unit_ids.length || unit_ids.length > 1000 || !unit_ids.every((u) => text(u))) return res.status(400).json({ error: 'Choose what was sold or used.' })
  if (kind !== 'sale' && kind !== 'use') return res.status(400).json({ error: 'Choose whether this was sold or used.' })
  const limits = await getSettings(req.params.id)
  const n = num(quantity)
  const bad = amountError(n, limits.max_quantity, { what: 'a quantity' }) ?? tooLong(['the note', text(note), limits.max_note_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('record_sale_fifo', {
    p_department_id: req.params.id, p_unit_ids: unit_ids, p_quantity: n, p_kind: kind, p_note: text(note), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// The Sell tab's list: several products sold, used or returned by customers at once, a line { unit_ids, quantity } per
// merged row. One entry per line, all saved together or none (record_sales_many). Same access as a single sale.
// `at` (optional) dates it earlier, up to Settings' max_backdate_days. Returns { count, ids } (ids for Undo).
app.post('/api/departments/:id/sales/many', async (req, res) => {
  const { role, department } = res.locals
  if (role !== 'admin' && !(role === 'department' && department === req.params.id))
    return res.status(403).json({ error: 'Only admins and the department’s own staff can record sales.' })
  const { lines, kind, note } = req.body ?? {}
  if (kind !== 'sale' && kind !== 'use' && kind !== 'return') return res.status(400).json({ error: 'Choose whether this was sold, used or returned.' })
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'Add at least one item to the list.' })
  const limits = await getSettings(req.params.id)
  const at = backdated(req.body.at, limits)
  if (at && typeof at === 'object') return res.status(400).json(at)
  if (lines.length > maxReleaseLines) return res.status(400).json({ error: `Record up to ${n(maxReleaseLines)} lines at a time. Split the list and record the rest after.` })
  const clean = lines.map((l) => ({ unit_ids: Array.isArray(l?.unit_ids) ? (l.unit_ids as unknown[]).map(text) : [], quantity: num(l?.quantity) }))
  if (clean.some((l) => !l.unit_ids.length || l.unit_ids.length > maxReleaseLines || l.unit_ids.some((id) => !id)))
    return res.status(400).json({ error: 'An item on the list no longer exists. Refresh the page and try again.' })
  const unitIds = clean.flatMap((l) => l.unit_ids)
  if (new Set(unitIds).size < unitIds.length) return res.status(400).json({ error: 'An item is on the list twice. Refresh the page and try again.' })
  const bad = clean.map((l) => amountError(l.quantity, limits.max_quantity, { what: 'a quantity' })).find(Boolean) ?? tooLong(['the note', text(note), limits.max_note_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('record_sales_many', {
    p_department_id: req.params.id, p_lines: clean, p_kind: kind, p_note: text(note), p_user: res.locals.userId, p_at: at,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { count: clean.length, ids: data }, error })
})

// A sell list's optional `at` (it's dated earlier): an ISO time within Settings' max_backdate_days, null when not sent,
// or { error } to send back.
function backdated(raw: unknown, limits: Settings): string | null | { error: string } {
  if (!raw) return null
  const when = new Date(String(raw)).getTime()
  const oldest = Date.now() - (limits.max_backdate_days + 1) * 86_400_000
  if (!Number.isFinite(when) || when > Date.now() + 60_000 || when < oldest)
    return { error: limits.max_backdate_days ? `Choose a date from the last ${n(limits.max_backdate_days)} day${limits.max_backdate_days === 1 ? '' : 's'}, not in the future.` : 'Dating a sale back is off (Settings).' }
  return new Date(when).toISOString()
}

// Undo: reverses entries of one department, last first, all or none (reverse_entries), with a required `reason`.
// Admins undo any. Staff undo only their own sales, uses, returns and openings, within Settings' staff_undo_minutes of
// typing them in (a backdated tally counts from when it was typed).
const staffUndoable = ['sale', 'use', 'return', 'open', 'date', 'accept', 'defect', 'repair', 'lot']
app.post('/api/departments/:id/undo', async (req, res) => {
  const { role, department, userId } = res.locals
  if (role !== 'admin' && !(role === 'department' && department === req.params.id))
    return res.status(403).json({ error: 'Only admins and the department’s own staff can undo entries.' })
  const ids = Array.isArray(req.body?.entry_ids) ? (req.body.entry_ids as unknown[]).map(text) : []
  if (!ids.length || ids.length > maxReleaseLines * 2 || ids.some((id) => !id)) return res.status(400).json({ error: 'Choose what to undo.' })
  const limits = await getSettings(req.params.id)
  const reason = text(req.body?.reason)
  if (!reason) return res.status(400).json({ error: 'Enter the reason for undoing it.' })
  const long = tooLong(['the reason', reason, limits.max_note_length])
  if (long) return res.status(400).json({ error: long })
  const found = await db.from('stock_entries').select('id, kind, department_id, created_by, created_at, recorded_at').in('id', ids)
  if (found.error) return send(res, found)
  if (found.data.length !== new Set(ids).size || found.data.some((e) => e.department_id !== req.params.id))
    return res.status(400).json({ error: 'That entry no longer exists. Refresh the page and try again.' })
  const since = Date.now() - limits.staff_undo_minutes * 60_000
  if (role !== 'admin' && found.data.some((e) => e.created_by !== userId || !staffUndoable.includes(e.kind) || new Date(e.recorded_at ?? e.created_at).getTime() < since))
    return res.status(403).json({ error: limits.staff_undo_minutes
      ? `You can undo your own sales, uses and returns for ${n(limits.staff_undo_minutes)} minutes after recording them. Ask an admin to reverse this one.`
      : 'Ask an admin to reverse this one.' })
  const { error } = await db.rpc('reverse_entries', { p_ids: ids, p_reason: reason, p_user: userId }).setHeader(...actor(res))
  send(res, { data: error ? null : { count: ids.length }, error })
})

// Stock requests: a department tells central what it needs (staff and admins); the owner sees it as a notification on the
// Master Dashboard and marks it read. Requests never change stock.
const requestColumns = 'id, department_id, note, status, created_at, closed_at, closed_note, department:departments(name), '
  + 'requested_by:profiles!stock_requests_created_by_fkey(username), closed_by_user:profiles!stock_requests_closed_by_fkey(username), '
  + 'lines:stock_request_lines(id, brand, type, unit, quantity)'
type RequestRow = { lines: { id: number; quantity: number | null }[] }
const requestList = (result: { data: unknown; error: DbError | null }) => result.error ? result : {
  data: (result.data as RequestRow[]).map((r) => ({ ...r, lines: r.lines.sort((a, b) => a.id - b.id).map((l) => ({ ...l, quantity: l.quantity == null ? null : Number(l.quantity) })) })),
  error: null,
}
const ownDepartment = (res: express.Response, id: string) =>
  res.locals.role === 'admin' || (res.locals.role === 'department' && res.locals.department === id)

// A department's own requests, newest first (the latest `history_limit`).
app.get('/api/departments/:id/requests', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can see its requests.' })
  send(res, requestList(await db.from('stock_requests').select(requestColumns).eq('department_id', req.params.id).order('created_at', { ascending: false }).limit(await historyLimit())))
})

// Sends a request: `lines` [{ brand, type, unit }], one per product (what's needed, not how many), and an optional `note`.
app.post('/api/departments/:id/requests', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can request stock for it.' })
  const { lines, note } = req.body ?? {}
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'Add at least one product to the request.' })
  if (lines.length > maxReleaseLines) return res.status(400).json({ error: `Request up to ${n(maxReleaseLines)} products at a time.` })
  const limits = await getSettings()
  const clean = lines.map((l) => ({ brand: text(l?.brand), type: text(l?.type), unit: text(l?.unit) }))
  if (clean.some((l) => !l.brand || !l.type || !l.unit)) return res.status(400).json({ error: 'A product on the request no longer exists. Refresh the page and try again.' })
  const keys = clean.map((l) => `${l.brand}|${l.type}|${l.unit}`.toLowerCase())
  if (new Set(keys).size < keys.length) return res.status(400).json({ error: 'A product is on the request twice. Refresh the page and try again.' })
  const bad = tooLong(['the note', text(note), limits.max_note_length], ...clean.flatMap((l) => [['the brand', l.brand, limits.max_name_length], ['the type', l.type, limits.max_name_length], ['the unit', l.unit, limits.max_unit_length]] as [string, string, number][]))
  if (bad) return res.status(400).json({ error: bad })
  const made = await db.from('stock_requests').insert({ department_id: req.params.id, note: text(note), created_by: res.locals.userId }).select('id').single()
  if (made.error) return send(res, made)
  const added = await db.from('stock_request_lines').insert(clean.map((l) => ({ ...l, request_id: made.data.id })))
  if (added.error) {
    await db.from('stock_requests').delete().eq('id', made.data.id) // no half-saved request
    return send(res, added)
  }
  send(res, { data: { id: made.data.id }, error: null })
})

// The department takes back an open request.
app.post('/api/departments/:id/requests/:rid/cancel', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can cancel its requests.' })
  const result = await db.from('stock_requests').update({ status: 'cancelled', closed_by: res.locals.userId, closed_at: new Date().toISOString() })
    .eq('id', req.params.rid).eq('department_id', req.params.id).eq('status', 'open').select('id')
  if (result.error) return send(res, result)
  if (!result.data.length) return res.status(400).json({ error: 'That request isn’t open any more. Refresh the page to see it.' })
  send(res, { data: { id: req.params.rid }, error: null })
})

// Pharmacy's customer queue (staff and admins). `tz` is the browser's time zone: numbers start from 1 each day there.
const today = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()) // yyyy-mm-dd
const badZone = 'Your device’s time zone wasn’t recognised. Check its date and time settings.'
const queueOnly = 'Only admins and the department’s own staff can use its queue.'

// Today's tickets, by number.
app.get('/api/departments/:id/queue', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: queueOnly })
  if (!validZone(req.query.tz)) return res.status(400).json({ error: badZone })
  send(res, await db.from('queue_tickets').select('id, number, customer, status, created_at, called_at, closed_at')
    .eq('department_id', req.params.id).eq('day', today(req.query.tz)).order('number'))
})

// Issues the next ticket, with an optional `customer` name. Returns { number }.
app.post('/api/departments/:id/queue', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: queueOnly })
  const { customer, tz } = req.body ?? {}
  if (!validZone(tz)) return res.status(400).json({ error: badZone })
  const long = tooLong(['the customer’s name', text(customer), (await getSettings()).max_name_length])
  if (long) return res.status(400).json({ error: long })
  const { data, error } = await db.rpc('issue_ticket', { p_department_id: req.params.id, p_customer: text(customer), p_tz: tz, p_user: res.locals.userId })
  send(res, { data: { number: data }, error })
})

// Finishes the ticket being served and calls the next one waiting. Returns { number }, null when no one is waiting.
app.post('/api/departments/:id/queue/next', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: queueOnly })
  if (!validZone(req.body?.tz)) return res.status(400).json({ error: badZone })
  const { data, error } = await db.rpc('call_next_ticket', { p_department_id: req.params.id, p_tz: req.body.tz })
  send(res, { data: { number: data }, error })
})

// Done: the customer being served is finished. Skip: a waiting or called customer isn't there.
const closeTicket = (done: boolean) => async (req: express.Request<{ id: string; tid: string }>, res: express.Response) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: queueOnly })
  const result = await db.from('queue_tickets').update({ status: done ? 'done' : 'skipped', closed_at: new Date().toISOString() })
    .eq('id', req.params.tid).eq('department_id', req.params.id).in('status', done ? ['serving'] : ['waiting', 'serving']).select('id')
  if (result.error) return send(res, result)
  if (!result.data.length) return res.status(400).json({ error: 'That ticket has already moved on. Refresh the page to see it.' })
  send(res, { data: { id: req.params.tid }, error: null })
}
app.post('/api/departments/:id/queue/:tid/done', closeTicket(true))
app.post('/api/departments/:id/queue/:tid/skip', closeTicket(false))

// A skipped customer came back: the ticket waits again. Call next takes the lowest number, so it's usually called next.
app.post('/api/departments/:id/queue/:tid/return', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: queueOnly })
  const result = await db.from('queue_tickets').update({ status: 'waiting', called_at: null, closed_at: null })
    .eq('id', req.params.tid).eq('department_id', req.params.id).eq('status', 'skipped').select('id')
  if (result.error) return send(res, result)
  if (!result.data.length) return res.status(400).json({ error: 'That ticket has already moved on. Refresh the page to see it.' })
  send(res, { data: { id: req.params.tid }, error: null })
})

// Admins: every open request, oldest first (the first asked is filled first).
app.get('/api/requests', async (_req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can see stock requests.' })
  send(res, requestList(await db.from('stock_requests').select(requestColumns).eq('status', 'open').order('created_at')))
})

// Admins mark open requests read (the department sees them as seen): `ids`, a department's requests on the dashboard.
// Only those ids, so a request that came in after the page loaded stays unread. 150 ids an update keeps each URL short.
app.post('/api/requests/seen', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can mark stock requests read.' })
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(text) : []
  if (!ids.length || ids.length > 1000 || ids.some((id) => !id)) return res.status(400).json({ error: 'Choose the requests to mark read.' })
  const marked: string[] = []
  for (let i = 0; i < ids.length; i += 150) {
    const result = await db.from('stock_requests').update({ status: 'seen', closed_by: res.locals.userId, closed_at: new Date().toISOString() })
      .in('id', ids.slice(i, i + 150)).eq('status', 'open').select('id')
    if (result.error) return send(res, result)
    marked.push(...result.data.map((r) => r.id as string))
  }
  if (!marked.length) return res.status(400).json({ error: 'Those requests aren’t open any more. Refresh the page to see them.' })
  send(res, { data: { ids: marked }, error: null })
})

// A physical count of one product's unit at a department (staff and admins): `unit_ids` is the merged row, `counted`
// what was found, `reason` required. count_department_stock saves the difference as an 'adjust' entry.
app.post('/api/departments/:id/count', async (req, res) => {
  const { role, department } = res.locals
  if (role !== 'admin' && !(role === 'department' && department === req.params.id))
    return res.status(403).json({ error: 'Only admins and the department’s own staff can count its stock.' })
  const { unit_ids, counted, reason } = req.body ?? {}
  if (!Array.isArray(unit_ids) || !unit_ids.length || unit_ids.length > maxReleaseLines || !unit_ids.every((u) => text(u)))
    return res.status(400).json({ error: 'Choose what was counted.' })
  if (!text(reason)) return res.status(400).json({ error: 'Enter the reason for the count.' })
  const limits = await getSettings(req.params.id)
  const found = num(counted)
  const bad = amountError(found, limits.max_quantity, { what: 'the count found', zero: true }) ?? tooLong(['the reason', text(reason), limits.max_note_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('count_department_stock', {
    p_department_id: req.params.id, p_unit_ids: (unit_ids as unknown[]).map(text), p_counted: found, p_reason: text(reason), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// Dates stock at a department that tracks expiry dates (staff and admins): `quantity` of `unit_id` moves from the batch
// `from_expires` + `from_lot` (null = no date or lot) to `expires_on` + `lot_no`. set_expiry checks the rest.
app.post('/api/departments/:id/expiry', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can set its expiry dates.' })
  const { unit_id, from_expires, from_lot, quantity, expires_on, lot_no } = req.body ?? {}
  if (!text(unit_id)) return res.status(400).json({ error: 'Choose the stock to date.' })
  if (typeof expires_on !== 'string' || !plainDate(expires_on)) return res.status(400).json({ error: 'Enter the expiry date.' })
  if (from_expires != null && (typeof from_expires !== 'string' || !plainDate(from_expires))) return res.status(400).json({ error: 'Choose the stock to date.' })
  const limits = await getSettings()
  const amount = num(quantity)
  // No Settings cap: it's stock already here, and set_expiry refuses more than the batch holds.
  const bad = amountError(amount, Number.MAX_SAFE_INTEGER, { what: 'the quantity' }) ?? tooLong(['the lot number', text(lot_no), limits.max_code_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('set_expiry', {
    p_department_id: req.params.id, p_unit_id: text(unit_id), p_from_expires: from_expires ?? null, p_from_lot: text(from_lot),
    p_quantity: amount, p_expires_on: expires_on, p_lot_no: text(lot_no), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// Expiry tracking's Remove expired (staff and admins): everything left of the expired batch `expires_on` + `lot_no` in
// `unit_ids` (a product code's units) leaves as a use. remove_expired checks the rest.
app.post('/api/departments/:id/expired', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can remove its expired stock.' })
  const { unit_ids, expires_on, lot_no } = req.body ?? {}
  const units = Array.isArray(unit_ids) ? (unit_ids as unknown[]).map(text) : []
  // At most 1,000 units: a technical cap on the request, far above one product code's units.
  if (!units.length || units.length > 1000 || units.some((u) => !u) || typeof expires_on !== 'string' || !plainDate(expires_on))
    return res.status(400).json({ error: 'Choose the expired stock to remove.' })
  const { data, error } = await db.rpc('remove_expired', {
    p_department_id: req.params.id, p_unit_ids: units, p_expires_on: expires_on, p_lot_no: text(lot_no), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// Accepts stock waiting in Receiving into the shelf (staff and admins): `unit_id` and `batches` [{ quantity,
// expires_on, lot_no, no_expiry }], each its own batch. accept_stock checks the rest.
app.post('/api/departments/:id/receive', async (req, res) => {
  if (!ownDepartment(res, req.params.id)) return res.status(403).json({ error: 'Only admins and the department’s own staff can receive its stock.' })
  const { unit_id, batches } = req.body ?? {}
  if (!text(unit_id)) return res.status(400).json({ error: 'Choose the stock to receive.' })
  if (!Array.isArray(batches) || !batches.length || batches.length > maxReleaseLines) return res.status(400).json({ error: 'Add at least one batch.' })
  const limits = await getSettings(req.params.id)
  const clean = []
  for (const b of batches as { quantity?: unknown; expires_on?: unknown; lot_no?: unknown; no_expiry?: unknown }[]) {
    const quantity = num(b?.quantity)
    const noExpiry = b?.no_expiry === true
    const date = noExpiry || b?.expires_on == null || b.expires_on === '' ? null : b.expires_on
    if (date !== null && (typeof date !== 'string' || !plainDate(date))) return res.status(400).json({ error: 'Enter a valid expiry date on every batch.' })
    const bad = amountError(quantity, limits.max_quantity, { what: 'the quantity' }) ?? tooLong(['the lot number', text(b?.lot_no), limits.max_code_length])
    if (bad) return res.status(400).json({ error: bad })
    clean.push({ quantity, expires_on: date, lot_no: text(b?.lot_no), no_expiry: noExpiry })
  }
  const { data, error } = await db.rpc('accept_stock', {
    p_department_id: req.params.id, p_unit_id: text(unit_id), p_batches: clean, p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// The in-stock serial numbers of a place (null = central), all of them: read in pages of 1,000, the most the database returns.
async function serialsAt(department: string | null) {
  const rows: { id: string; serial: string; unit_id: string; item_id: string }[] = []
  for (let start = 0; ; start += 1000) {
    const base = db.from('unit_serials').select('id, serial, unit_id, item_id').eq('state', 'stock')
    const page = await (department ? base.eq('department_id', department) : base.is('department_id', null)).order('serial').order('id').range(start, start + 999)
    if (page.error) return { data: null, error: page.error }
    rows.push(...page.data)
    if (page.data.length < 1000) return { data: rows, error: null }
  }
}

// Central's serial numbers (admins): the Release stock list picks from them.
app.get('/api/serials', async (_req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can see the central inventory’s serial numbers.' })
  send(res, await serialsAt(null))
})

// `releases` counts releases only (every query adds `releasesOnly`), not openings, sales or use.
const departmentColumns = '*, releases:stock_entries(count), settings:department_settings(low_stock_level, max_quantity, staff_undo_minutes, max_backdate_days, defect_reasons, pickup_wait_days)'
const releasesOnly = ['releases.kind', 'release'] as const

// Departments are fixed modules (client/src/modules): read-only here. Encoders pick from the list.
// Department staff get only their own department.
app.get('/api/departments', async (_req, res) => {
  let query = db.from('departments').select(departmentColumns).eq(...releasesOnly)
  if (res.locals.role === 'department') query = query.eq('id', res.locals.department)
  send(res, await query.order('name'))
})

// One department's mini inventory, one row per product: items with the same brand + type are merged per unit name
// ("Faber-Castell Dust-Free Eraser · pcs"), stock summed; an item without brand/type is its own row. Each row has the
// unit's central price (shared across the group), what it opens into (`opens_into`: the smaller unit and its price;
// null until contents are set), how many releases brought it (reversed ones left out) and when the last one arrived.
// `unit_ids` lists the merged units oldest item first (sales take from them in that order); `unit_id` / `open_max`
// are the oldest one, which Open opens from.
// A department's in-stock serial numbers, for Sell and Use. Department staff reach only their own (access.ts).
app.get('/api/departments/:id/serials', async (req, res) => send(res, await serialsAt(req.params.id)))

// /stock is what's on the shelf; /receiving (same rows) is what waits in Receiving, held until accepted.
app.get(['/api/departments/:id/stock', '/api/departments/:id/receiving'], async (req, res) => {
  const stock = await db.from('stock_balances')
    .select('item_id, unit_id, quantity, expires_on, lot_no, item:items(id, name, product_code, brand, type, low_stock_level, has_expiry, restricted, has_serials, created_at, units:item_units(id, name, decimals, price, contains, contains_unit_id)), unit:item_units(name, price, contains, contains_unit_id, decimals)')
    .eq('department_id', req.params.id).gt('quantity', 0).eq('held', req.path.endsWith('/receiving'))
  if (stock.error) return send(res, stock)
  const released = await db.from('stock_lines').select('unit_id, entry:stock_entries!inner(id, kind, created_at)')
    .eq('department_id', req.params.id).eq('entry.kind', 'release')
  if (released.error) return send(res, released)
  const reversed = await db.from('stock_entries').select('reverses').eq('department_id', req.params.id).not('reverses', 'is', null)
  if (reversed.error) return send(res, reversed)
  const undone = new Set(reversed.data.map((r) => r.reverses))
  const deliveries = new Map<string, { deliveries: number; last_received_at: string | null }>()
  const counted = new Set<string>() // a release spanning expiry batches has several lines for one unit: count it once
  for (const { unit_id, entry } of released.data as unknown as { unit_id: string; entry: { id: string; created_at: string } }[]) {
    if (undone.has(entry.id) || counted.has(unit_id + entry.id)) continue
    counted.add(unit_id + entry.id)
    const d = deliveries.get(unit_id) ?? { deliveries: 0, last_received_at: null }
    deliveries.set(unit_id, {
      deliveries: d.deliveries + 1,
      last_received_at: !d.last_received_at || entry.created_at > d.last_received_at ? entry.created_at : d.last_received_at,
    })
  }
  type Batch = { unit_id: string; code: string | null; expires_on: string | null; lot_no: string | null; quantity: number }
  type Row = {
    item_id: string; unit_id: string; quantity: number; expires_on: string | null; lot_no: string | null; batches: Batch[]
    item: { name: string; product_code: string | null; brand: string | null; type: string | null; low_stock_level: number | null; has_expiry: boolean; restricted: boolean; has_serials: boolean; created_at: string; units: { id: string; name: string; price: number | null; decimals: boolean; contains: number | null; contains_unit_id: string | null }[] } | null
    unit: { name: string; price: number | null; contains: number | null; contains_unit_id: string | null; decimals: boolean }
  }
  const price = (p: number | null) => (p === null ? null : Number(p))
  // One row per unit: its batches (one balance row each, by expiry date) added up.
  const perUnit = new Map<string, Row>()
  for (const b of stock.data as unknown as Row[]) {
    // code: its item's product code, so Expiry tracking tells apart the items a merged row holds
    const batch = { unit_id: b.unit_id, code: b.item?.product_code ?? null, expires_on: b.expires_on, lot_no: b.lot_no, quantity: Number(b.quantity) }
    const have = perUnit.get(b.unit_id)
    if (!have) perUnit.set(b.unit_id, { ...b, quantity: batch.quantity, batches: [batch] })
    else { have.quantity += batch.quantity; have.batches.push(batch) }
  }
  const rows = [...perUnit.values()].sort((a, b) => (a.item?.created_at ?? '').localeCompare(b.item?.created_at ?? ''))
  const merged = new Map<string, ReturnType<typeof toRow>>()
  function toRow({ unit, ...r }: Row) {
    const inner = r.item?.units.find((u) => u.id === unit.contains_unit_id)
    const grouped = r.item?.brand && r.item.type
    return {
      ...r,
      name: grouped ? productName(r.item!.brand!, r.item!.type!) : r.item?.name ?? '—',
      codes: r.item?.product_code ? [r.item.product_code] : [] as string[],
      unit_ids: [r.unit_id],
      low_level: r.item?.low_stock_level ?? null, // the lowest of the merged items' reorder levels
      open_max: Number(r.quantity),
      // unit_ids: the smaller unit of each merged item, which a sale of pieces opens these packs into
      opens_into: inner ? { name: inner.name, price: price(inner.price), unit_ids: [inner.id] } : null,
      packs: null as { name: string; contains: number; quantity: number } | null,
      quantity: Number(r.quantity),
      ...(deliveries.get(r.unit_id) ?? { deliveries: 0, last_received_at: null as string | null }),
      unit: { ...unit, contains: unit.contains === null ? null : Number(unit.contains), price: price(unit.price) },
    }
  }
  for (const r of rows) {
    const key = r.item?.brand && r.item.type ? `${r.item.brand}|${r.item.type}|${r.unit.name}`.toLowerCase() : r.unit_id
    const row = toRow(r)
    const into = merged.get(key)
    if (!into) { merged.set(key, row); continue }
    into.quantity += row.quantity
    into.batches.push(...row.batches)
    into.deliveries += row.deliveries
    into.unit_ids.push(...row.unit_ids)
    into.codes.push(...row.codes)
    if (into.opens_into && row.opens_into) into.opens_into.unit_ids.push(...row.opens_into.unit_ids)
    if (row.low_level !== null) into.low_level = into.low_level === null ? row.low_level : Math.min(into.low_level, row.low_level)
    if (row.last_received_at && (!into.last_received_at || row.last_received_at > into.last_received_at)) into.last_received_at = row.last_received_at
  }
  // Pieces sell straight from unopened packs (record_sale_fifo opens them as needed): each smaller unit's row learns the
  // packs here that open into it (`packs`) and takes their pieces' units into its unit_ids; a smaller unit with no loose
  // stock here yet gets a row with quantity 0. The Stock tab hides those; the Sell tab lists them.
  for (const pack of [...merged.values()]) {
    const into = pack.opens_into
    if (!into || !pack.item || pack.item.has_serials || !pack.unit.contains) continue
    const key = `${pack.item.brand}|${pack.item.type}|${into.name}`.toLowerCase()
    let loose = merged.get(key)
    if (!loose) {
      const u = pack.item.units.find((x) => x.id === into.unit_ids[0])!
      loose = toRow({
        item_id: pack.item_id, unit_id: u.id, quantity: 0, expires_on: null, lot_no: null, batches: [], item: pack.item,
        unit: { name: u.name, price: u.price, contains: u.contains, contains_unit_id: u.contains_unit_id, decimals: u.decimals },
      })
      merged.set(key, loose)
    }
    for (const id of into.unit_ids) if (!loose.unit_ids.includes(id)) loose.unit_ids.push(id)
    loose.packs = { name: pack.unit.name, contains: pack.unit.contains, quantity: (loose.packs?.quantity ?? 0) + pack.quantity }
  }
  // expires_on: the nearest date among the batches in stock (null = none has a date); has_expiry: the item's mark.
  res.json([...merged.entries()].map(([key, row]) => ({
    key, ...row,
    expires_on: row.batches.map((b) => b.expires_on).filter((d): d is string => !!d).sort()[0] ?? null,
    has_expiry: row.item?.has_expiry ?? false,
    restricted: row.item?.restricted ?? false,
    has_serials: row.item?.has_serials ?? false,
    // lot numbers in stock, nearest expiry first
    lots: [...new Set(row.batches.slice().sort((a, b) => (a.expires_on ?? '9999').localeCompare(b.expires_on ?? '9999') || (a.lot_no ?? '').localeCompare(b.lot_no ?? '')).flatMap((b) => (b.lot_no ? [b.lot_no] : [])))],
  })))
})

// Everything that changed one department's stock, newest first: deliveries from central, openings, sales, uses and reversals,
// each with only its lines at this department.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
app.get('/api/departments/:id/history', async (req, res) => {
  const result = await db.from('stock_entries')
    .select('id, kind, note, reverses, created_at, recorded_at, recorded_by:profiles(username), lines:stock_lines!inner(id, quantity, price, unit_id, expires_on, lot_no, item:items(name, product_code, brand, type), unit:item_units(name))')
    .eq('lines.department_id', req.params.id)
    .order('created_at', { ascending: false }).order('id', { referencedTable: 'lines' }).limit(await historyLimit())
  if (result.error) return send(res, result)
  const byId = await reversalsById(result.data.map((e) => e.id))
  if (byId.error) return send(res, byId)
  res.json(result.data.map((e) => ({ ...e, lines: e.lines.map((l) => ({ ...l, quantity: Number(l.quantity), price: l.price === null ? null : Number(l.price) })), reversal: byId.data!.get(e.id) ?? null })))
})

// A department's product catalog: its categories, the types filed under them (a catalog item is a central type), and
// the active types to pick from (department staff can't read /api/types). Staff and admins both manage it; every
// query is scoped to the department in the URL, which access.ts pins to the staff member's own.
app.get('/api/departments/:id/catalog', async (req, res) => {
  const [categories, items, types] = await Promise.all([
    db.from('catalog_categories').select('id, name').eq('department_id', req.params.id).order('name'),
    db.from('catalog_items').select('id, category_id, type:types(id, name, active)').eq('department_id', req.params.id),
    db.from('types').select('id, name').eq('active', true).order('name'),
  ])
  const failed = categories.error ?? items.error ?? types.error
  if (failed) return send(res, { data: null, error: failed })
  res.json({ categories: categories.data, items: items.data, types: types.data })
})

const categoryName = async (body: unknown) => {
  const name = text((body as { name?: unknown } | undefined)?.name)
  if (!name) return { error: 'Enter a category name.' }
  return { name, error: tooLong(['the category name', name, (await getSettings()).max_name_length]) }
}

app.post('/api/departments/:id/catalog/categories', async (req, res) => {
  const { name, error } = await categoryName(req.body)
  if (error) return res.status(400).json({ error })
  send(res, await db.from('catalog_categories').insert({ department_id: req.params.id, name, created_by: res.locals.userId }).setHeader(...actor(res)).select('id').single())
})

app.patch('/api/departments/:id/catalog/categories/:cid', async (req, res) => {
  const { name, error } = await categoryName(req.body)
  if (error) return res.status(400).json({ error })
  send(res, await db.from('catalog_categories').update({ name }).eq('id', req.params.cid).eq('department_id', req.params.id).setHeader(...actor(res)).select('id'))
})

// Its catalog items go with it (on delete cascade); stock is never touched.
app.delete('/api/departments/:id/catalog/categories/:cid', async (req, res) => {
  send(res, await db.from('catalog_categories').delete().eq('id', req.params.cid).eq('department_id', req.params.id).setHeader(...actor(res)).select('id'))
})

// Add (POST) or change (PATCH) a catalog item: { category_id, type } where type is a type name, new or existing.
async function saveCatalogItem(req: express.Request, res: express.Response, id: string | null) {
  const type = text(req.body?.type)
  if (!type) return res.status(400).json({ error: 'Enter a type.' })
  const long = tooLong(['the type', type, (await getSettings()).max_name_length])
  if (long) return res.status(400).json({ error: long })
  send(res, await db.rpc('catalog_save_item', { p_department: req.params.id, p_id: id, p_category: req.body?.category_id, p_type: type }).setHeader(...actor(res)))
}
app.post('/api/departments/:id/catalog/items', (req, res) => saveCatalogItem(req, res, null))
app.patch('/api/departments/:id/catalog/items/:iid', (req, res) => saveCatalogItem(req, res, req.params.iid))

app.delete('/api/departments/:id/catalog/items/:iid', async (req, res) => {
  send(res, await db.from('catalog_items').delete().eq('id', req.params.iid).eq('department_id', req.params.id).setHeader(...actor(res)).select('id'))
})

// Brand and type lists. Everyone who may open Add item reads the active names; admins read all of them and change them.
// Names live as text on items (the group triggers match on it), so rename and merge are database functions that
// update the items in the same transaction (see schema.sql).
const lists = { brands: 'brand', types: 'type' } as const
for (const [list, one] of Object.entries(lists)) {
  const base = `/api/${list}`
  const admin = (res: express.Response) => res.locals.role === 'admin' || !res.status(403).json({ error: `Only admins can change ${list}.` })

  app.get(base, async (_req, res) => {
    const result = await db.rpc(`list_${list}`)
    if (result.error) return send(res, result)
    let rows = (result.data as { id: string; active: boolean }[]).filter((x) => x.active || res.locals.role === 'admin')
    // Types carry the catalog category they're filed under, so the Type pickers can group by it (null = in no catalog).
    // ponytail: a type filed in several departments' catalogs gets the first category name A–Z; list each if that matters.
    if (list === 'types') {
      const filed = await db.from('catalog_items').select('type_id, category:catalog_categories(name)')
      if (filed.error) return send(res, filed)
      const category = new Map<string, string>()
      for (const f of filed.data as unknown as { type_id: string; category: { name: string } }[]) {
        const have = category.get(f.type_id)
        if (!have || f.category.name.localeCompare(have) < 0) category.set(f.type_id, f.category.name)
      }
      rows = rows.map((r) => ({ ...r, category: category.get(r.id) ?? null }))
    }
    res.json(rows)
  })

  // Rename (name) and/or switch on or off (active).
  app.patch(`${base}/:id`, async (req, res) => {
    if (!admin(res)) return
    const name = 'name' in (req.body ?? {}) ? text(req.body.name) : undefined
    if (name === null) return res.status(400).json({ error: `Enter a ${one} name.` })
    const long = tooLong([`the ${one}`, name, (await getSettings()).max_name_length])
    if (long) return res.status(400).json({ error: long })
    if (name !== undefined) {
      const { error } = await db.rpc(`rename_${one}`, { p_id: req.params.id, p_name: name }).setHeader(...actor(res))
      if (error) return send(res, { data: null, error })
    }
    if (typeof req.body?.active === 'boolean') {
      const { error } = await db.from(list).update({ active: req.body.active }).eq('id', req.params.id).setHeader(...actor(res))
      if (error) return send(res, { data: null, error })
    }
    res.json({ id: req.params.id })
  })

  // What merging would change in prices and pack contents, per unit. Changes nothing.
  app.get(`${base}/:id/merge-preview`, async (req, res) => {
    if (!admin(res)) return
    send(res, await db.rpc(`merge_preview_${one}`, { p_source: req.params.id, p_target: req.query.into }))
  })

  app.post(`${base}/:id/merge`, async (req, res) => {
    if (!admin(res)) return
    const { error } = await db.rpc(`merge_${one}`, { p_source: req.params.id, p_target: req.body?.into }).setHeader(...actor(res))
    send(res, { data: error ? null : { id: req.params.id }, error })
  })

  app.delete(`${base}/:id`, async (req, res) => {
    if (!admin(res)) return
    const { error } = await db.rpc(`delete_${one}`, { p_id: req.params.id }).setHeader(...actor(res))
    send(res, { data: error ? null : { id: req.params.id }, error })
  })
}

app.use('/api/audit-log', (_req, res, next) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can view the audit log.' })
  next()
})

// Filters: from/to (ISO timestamps, `to` exclusive), user (username), q (item name or product code),
// table (one audited table), action (insert/update/delete, or in/out/reverse/open/sale/use for stock entries; insert excludes them,
// as the page shows them as Stock in / Released / Reversal). stock_movements holds entries from before the ledger.
const auditTables = ['items', 'item_units', 'stock_entries', 'stock_movements', 'departments', 'settings', 'brands', 'types', 'catalog_categories', 'catalog_items']
const stockTables = ['stock_entries', 'stock_movements']
const entryKinds = { in: 'receive', out: 'release' } as const

// Adds each stock entry's lines (item, unit, place, signed quantity), which its audit row doesn't hold.
async function withLines(result: { data: unknown; error: DbError | null }) {
  if (result.error) return result
  const rows = result.data as { table_name: string; record_id: string }[]
  const ids = rows.filter((e) => e.table_name === 'stock_entries').map((e) => e.record_id)
  const lines: { entry_id: string }[] = []
  // In chunks of 100 ids, so the request URL stays short.
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = await db.from('stock_lines').select('entry_id, quantity, department_id, item:items(name, product_code), unit:item_units(name)')
      .in('entry_id', ids.slice(i, i + 100)).order('id')
    if (chunk.error) return chunk
    lines.push(...chunk.data)
  }
  return { data: rows.map((e) => (e.table_name === 'stock_entries' ? { ...e, lines: lines.filter((l) => l.entry_id === e.record_id) } : e)), error: null }
}
// ponytail: newest `history_limit` rows only (Settings); add paging when the log outgrows that.
app.get('/api/audit-log', async (req, res) => {
  const { from, to, user, q, table, action } = req.query
  // Dates are exact ISO timestamps (the client sends toISOString); `to` can't be before `from`.
  if ((from && !isoDate(from)) || (to && !isoDate(to))) return res.status(400).json({ error: 'Enter a valid date.' })
  if (typeof from === 'string' && typeof to === 'string' && from && to && to < from) return res.status(400).json({ error: 'The end date can’t be before the start date.' })
  const limits = await getSettings()
  const long = tooLong(['the search', typeof q === 'string' ? q : null, limits.max_search_length], ['the user', typeof user === 'string' ? user : null, limits.max_search_length])
  if (long) return res.status(400).json({ error: long })
  const columns: string = `*, user:profiles${user ? '!inner' : ''}(username)`
  let query = db.from('audit_log').select(columns).order('at', { ascending: false }).limit(limits.history_limit)
  if (typeof from === 'string' && from) query = query.gte('at', from)
  if (typeof to === 'string' && to) query = query.lt('at', to)
  if (typeof user === 'string' && user) query = query.eq('user.username', user)
  if (typeof table === 'string' && auditTables.includes(table)) query = query.eq('table_name', table)
  if (action === 'in' || action === 'out') {
    // Old movements store a direction, ledger entries a kind; reversals are left out of both.
    query = query.in('table_name', stockTables).eq('action', 'insert').is('after->>reverses', null)
      .or(`after->>direction.eq.${action},after->>kind.eq.${entryKinds[action]}`)
  } else if (action === 'reverse') query = query.in('table_name', stockTables).eq('action', 'insert').not('after->>reverses', 'is', null)
  else if (action === 'open' || action === 'sale' || action === 'use' || action === 'return' || action === 'adjust' || action === 'date' || action === 'accept') query = query.eq('table_name', 'stock_entries').eq('action', 'insert').eq('after->>kind', action)
  else if (action === 'insert') query = query.eq('action', 'insert').not('table_name', 'in', `(${stockTables.join(',')})`)
  else if (action === 'update' || action === 'delete') query = query.eq('action', action)
  const term = typeof q === 'string' ? q.replace(/[,()*"\\]/g, '').trim() : ''
  if (term) query = query.or(['name', 'product_code'].flatMap((f) => [`after->>${f}.ilike.*${term}*`, `before->>${f}.ilike.*${term}*`]).join(','))
  send(res, await withLines(await query))
})

app.get('/api/audit-log/users', async (_req, res) => {
  send(res, await db.from('profiles').select('username').order('username'))
})

// Accounts (admins only). Accounts are deactivated, never deleted: their names stay on the audit history.
app.use('/api/accounts', (_req, res, next) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can manage accounts.' })
  next()
})

const accountColumns = 'id, username, role, active, department_id, department:departments!department_id(name)'

// Usernames sign in in place of an email (usernameError). `current` is the account's username now: an older one that
// doesn't fit today's rule can still be kept.
// Department staff need a department (`department_id`); setting any other role clears it.
async function accountFields(body: Record<string, unknown>, current?: string) {
  const fields: { username?: string; role?: string; active?: boolean; department_id?: string | null } = {}
  if ('username' in body) {
    const username = text(body.username)?.toLowerCase()
    if (!username) return 'Enter a username.'
    const bad = username === current ? null : usernameError(username)
    if (bad) return bad
    fields.username = username
  }
  if ('role' in body) {
    if (body.role !== 'admin' && body.role !== 'encoder' && body.role !== 'department') return 'Choose a role.'
    fields.role = body.role
    fields.department_id = null
    if (body.role === 'department') {
      const id = text(body.department_id)
      const { data } = id ? await db.from('departments').select('id').eq('id', id).maybeSingle() : { data: null }
      if (!data) return 'Choose the department this person works in.'
      fields.department_id = id
    }
  }
  if ('active' in body) fields.active = body.active === true
  return fields
}

app.get('/api/accounts', async (_req, res) => {
  send(res, await db.from('profiles').select(accountColumns).order('username'))
})

// Same as `npm run create-user`: the login email is <username>@inventory.local.
app.post('/api/accounts', async (req, res) => {
  const fields = await accountFields({ role: 'encoder', ...req.body, active: true })
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  if (!fields.username) return res.status(400).json({ error: 'Enter a username.' })
  const tooShort = await shortPassword(req.body?.password)
  if (tooShort) return res.status(400).json({ error: tooShort })
  const taken = await db.from('profiles').select('id').eq('username', fields.username).maybeSingle()
  if (taken.data) return res.status(400).json({ error: 'That username is already taken.' })
  const created = await auth.admin.createUser({ email: `${fields.username}@inventory.local`, password: req.body.password, email_confirm: true })
  if (created.error) return res.status(400).json({ error: created.error.message })
  const profile = await db.from('profiles').insert({ id: created.data.user.id, ...fields }).select(accountColumns).single()
  if (profile.error) await auth.admin.deleteUser(created.data.user.id)
  send(res, profile)
})

// Change username, role, active and/or (when `password` is non-empty) the password.
app.patch('/api/accounts/:id', async (req, res) => {
  const { password, ...rest } = req.body ?? {}
  const current = await db.from('profiles').select('username').eq('id', req.params.id).maybeSingle()
  if (current.error) return send(res, current)
  if (!current.data) return res.status(404).json({ error: 'That account no longer exists. Refresh the page and try again.' })
  const fields = await accountFields(rest, current.data.username)
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  const tooShort = password ? await shortPassword(password) : null
  if (tooShort) return res.status(400).json({ error: tooShort })
  if (req.params.id === res.locals.userId && (fields.active === false || (fields.role && fields.role !== 'admin')))
    return res.status(400).json({ error: 'You can’t deactivate your own account or remove your own admin role.' })
  if (password) {
    const { error } = await auth.admin.updateUserById(req.params.id, { password })
    if (error) return res.status(400).json({ error: error.message })
    // Whoever knew the old password is signed out now, not when their sign-in time runs out.
    await endSessions(req.params.id)
  }
  send(res, await db.from('profiles').update(fields).eq('id', req.params.id).select(accountColumns).single())
})

// Master Dashboard (admins only): central stock value and a summary per active department. `since` is the start of
// the chosen period as an ISO timestamp; the client picks it so "Today" follows the admin's own clock.
// An IANA time zone name such as Asia/Manila (Intl rejects unknown ones, so Postgres never sees a bad one).
function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}
app.get('/api/dashboard', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can see the Master Dashboard.' })
  // since: the period's start; prev: the previous period's start; tz: the browser's time zone, for sales by day.
  const { since, prev, tz } = req.query
  if (!isoDate(since) || !isoDate(prev)) return res.status(400).json({ error: 'Choose a valid period.' })
  if (!validZone(tz)) return res.status(400).json({ error: 'Your device’s time zone wasn’t recognised. Check its date and time settings.' })
  const { low_stock_level, expiry_warn_days, cover_days } = await getSettings()
  send(res, await db.rpc('dashboard', { p_since: since, p_prev: prev, p_tz: tz, p_low: low_stock_level, p_expiry_days: expiry_warn_days, p_cover_days: cover_days }))
})

// The considerations some active department has switched on: Add item and Edit item show a consideration's fields
// (expiry date, lot number, restricted) only while it is in use. Encoders may call it.
app.get('/api/considerations-in-use', async (_req, res) => {
  const { data, error } = await db.from('departments').select('considerations').eq('active', true)
  send(res, error ? { data: null, error } : { data: [...new Set(data.flatMap((d) => d.considerations as string[]))], error: null })
})

// Settings: every signed-in user reads them (their screens use them); only admins change them.
app.get('/api/settings', async (_req, res) => {
  send(res, await db.from('settings').select(settingsColumns).single())
})

const settingRanges = {
  low_stock_level: ['Low stock level', 0, 1_000_000],
  recent_deliveries: ['Recent deliveries', 1, 500],
  history_limit: ['Rows in history lists', 50, 5_000],
  page_size: ['Rows per page', 5, 50],
  min_password_length: ['Minimum password length', 6, 72],
  session_hours: ['Hours to stay signed in', 1, 168],
  max_quantity: ['Largest quantity per entry', 1, 1_000_000_000],
  max_price: ['Highest price', 1, 1_000_000_000],
  max_contents: ['Most a pack can hold', 1, 1_000_000],
  max_name_length: ['Item name, brand and type length', 10, 500],
  max_code_length: ['Product code length', 3, 100],
  max_unit_length: ['Unit name length', 2, 50],
  max_supplier_length: ['Supplier length', 10, 500],
  max_note_length: ['Note and reason length', 50, 5_000],
  max_search_length: ['Search length', 10, 500],
  login_max_attempts: ['Sign-in tries before a wait', 1, 20],
  login_lockout_minutes: ['Minutes to wait after too many tries', 1, 1_440],
  health_watch_pct: ['Amber at', 1, 100],
  health_warn_pct: ['Orange at', 1, 100],
  health_critical_pct: ['Red at', 1, 100],
  expiry_warn_days: ['Days before expiry to warn', 1, 365],
  staff_undo_minutes: ['Minutes staff can undo their own entries', 0, 1_440],
  max_backdate_days: ['Days a sale can be dated back', 0, 31],
  cover_days: ['Days of sales for days left', 7, 365],
  queue_wait_minutes: ['Minutes before a ticket is waiting long', 1, 240],
} as const

// Validates the settings sent in `body` against the `current` ones; returns only the sent fields, or an error message.
function settingsFields(body: Record<string, unknown>, current: Settings) {
  const fields: Partial<Settings> = {}
  for (const [key, [label, min, max]] of Object.entries(settingRanges)) {
    if (!(key in body)) continue
    const value = num(body[key])
    if (value === null || !Number.isInteger(value) || value < min || value > max) return `${label} must be a whole number from ${n(min)} to ${n(max)}.`
    fields[key as keyof typeof settingRanges] = value
  }
  // The three dashboard colour limits must rise: amber < orange < red (checked on the values as they'll be saved).
  const [watch, warn, critical] = (['health_watch_pct', 'health_warn_pct', 'health_critical_pct'] as const).map((k) => fields[k] ?? current[k])
  if (!(watch < warn && warn < critical)) return 'The dashboard colour limits must rise: amber, then orange, then red.'
  const unitLength = fields.max_unit_length ?? current.max_unit_length
  const unitList = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(text).filter((u): u is string => !!u))] : [])
  const listError = (label: string, list: string[]) => list.length > maxListItems
    ? `List up to ${n(maxListItems)} ${label}.`
    : tooLong(...list.map((u) => [`each unit`, u, unitLength] as [string, string, number]))
  if ('units' in body) {
    const units = unitList(body.units)
    if (!units.length) return 'Add at least one unit.'
    const bad = listError('unit suggestions', units)
    if (bad) return bad
    fields.units = units
  }
  // May be empty: then no new unit allows decimals.
  if ('decimal_units' in body) {
    const units = unitList(body.decimal_units)
    const bad = listError('units that allow decimals', units)
    if (bad) return bad
    fields.decimal_units = units
  }
  if ('default_unit' in body) {
    const unit = text(body.default_unit)
    if (!unit) return 'Enter the default unit.'
    const bad = tooLong(['the default unit', unit, unitLength])
    if (bad) return bad
    fields.default_unit = unit
  }
  if ('default_inner_unit' in body) {
    const unit = text(body.default_inner_unit)
    if (!unit) return 'Enter the default smaller unit.'
    const bad = tooLong(['the default smaller unit', unit, unitLength])
    if (bad) return bad
    fields.default_inner_unit = unit
  }
  if ('currency' in body) {
    const currency = text(body.currency)?.toUpperCase()
    if (!currency || !Intl.supportedValuesOf('currency').includes(currency)) return 'Enter a 3-letter currency code, such as PHP or USD.'
    fields.currency = currency
  }
  if ('time_zone' in body) {
    const zone = text(body.time_zone)
    if (!validZone(zone)) return 'Choose a time zone from the list.'
    fields.time_zone = zone
  }
  return fields
}

app.patch('/api/settings', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can change settings.' })
  const fields = settingsFields(req.body ?? {}, await getSettings())
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  send(res, await db.from('settings').update(fields).setHeader(...actor(res)).eq('singleton', true).select(settingsColumns).single())
})

// A department's own settings (admins): any of departmentOverrides (a whole number in the global setting's range, or
// '' / null to use the global value again), and Hardware's defect_reasons (a list) and pickup_wait_days.
app.patch('/api/departments/:id/settings', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can change settings.' })
  const body = (req.body ?? {}) as Record<string, unknown>
  const limits = await getSettings()
  const fields: Record<string, number | string[] | null> = {}
  const ranges: Record<string, readonly [string, number, number]> = {
    ...Object.fromEntries(departmentOverrides.map((k) => [k, settingRanges[k]])),
    pickup_wait_days: ['Days before a pick-up is waiting long', 1, 365],
  }
  for (const [key, [label, min, max]] of Object.entries(ranges)) {
    if (!(key in body)) continue
    if (body[key] === '' || body[key] === null) { fields[key] = null; continue }
    const value = num(body[key])
    if (value === null || !Number.isInteger(value) || value < min || value > max) return res.status(400).json({ error: `${label} must be a whole number from ${n(min)} to ${n(max)}, or empty.` })
    fields[key] = value
  }
  if ('defect_reasons' in body) {
    const reasons = Array.isArray(body.defect_reasons) ? [...new Set((body.defect_reasons as unknown[]).map(text).filter((r): r is string => !!r))] : []
    if (reasons.length > maxListItems) return res.status(400).json({ error: `List up to ${n(maxListItems)} defect reasons.` })
    const long = tooLong(...reasons.map((r) => ['each reason', r, limits.max_name_length] as [string, string, number]))
    if (long) return res.status(400).json({ error: long })
    fields.defect_reasons = reasons
  }
  send(res, await db.from('department_settings').upsert({ department_id: req.params.id, ...fields }, { onConflict: 'department_id' })
    .setHeader(...actor(res)).select('low_stock_level, max_quantity, staff_undo_minutes, max_backdate_days, defect_reasons, pickup_wait_days').single())
})

// Hardware (client/src/modules/hardware, HARDWAREMODULEROADMAP.md): its sell list, lots, Defects and For pick-up. Admins
// and Hardware's own staff, on the Hardware department only.
async function hardwareOnly(req: express.Request<{ id: string }>, res: express.Response) {
  if (!ownDepartment(res, req.params.id)) { res.status(403).json({ error: 'Only admins and the department’s own staff can do this.' }); return false }
  const { data } = await db.from('departments').select('code').eq('id', req.params.id).maybeSingle()
  if (data?.code !== 'hardware') { res.status(404).json({ error: 'This is only for the Hardware department.' }); return false }
  return true
}
const textList = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(text) : [])

// The sell list: `kind` sale, use or return; `lines` [{ unit_ids, quantity, lot? or no_lot?, serial_ids?, serials?, defective?,
// reason? }]; `customer` (+ `phone`) on a sale the customer picks up later; `at` dates it back. hw_sell checks the
// stock. Returns { count, ids } (ids for Undo).
app.post('/api/departments/:id/hw/sell', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const { lines, kind, note, customer, phone } = req.body ?? {}
  if (kind !== 'sale' && kind !== 'use' && kind !== 'return') return res.status(400).json({ error: 'Choose whether this was sold, used or returned.' })
  if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'Add at least one item to the list.' })
  if (lines.length > maxReleaseLines) return res.status(400).json({ error: `Record up to ${n(maxReleaseLines)} lines at a time. Split the list and record the rest after.` })
  const limits = await getSettings(req.params.id)
  const at = backdated(req.body.at, limits)
  if (at && typeof at === 'object') return res.status(400).json(at)
  const clean = []
  for (const l of lines as Record<string, unknown>[]) {
    const line = {
      unit_ids: textList(l?.unit_ids), quantity: num(l?.quantity), lot: text(l?.lot), no_lot: l?.no_lot === true, serial_ids: textList(l?.serial_ids),
      serials: textList(l?.serials).filter(Boolean), defective: kind === 'return' && l?.defective === true, reason: text(l?.reason),
    }
    if (!line.unit_ids.length || line.unit_ids.length > maxReleaseLines || line.unit_ids.some((id) => !id) || line.serial_ids.some((id) => !id) || line.serial_ids.length > maxReleaseLines || line.serials.length > maxReleaseLines)
      return res.status(400).json({ error: 'An item on the list no longer exists. Refresh the page and try again.' })
    const bySerial = line.serial_ids.length > 0 || line.serials.length > 0
    const bad = (bySerial ? null : amountError(line.quantity, limits.max_quantity, { what: 'a quantity' }))
      ?? tooLong(['the lot', line.lot, limits.max_code_length], ['the reason', line.reason, limits.max_note_length], ...line.serials.map((s) => ['a serial number', s, limits.max_code_length] as [string, string | null, number]))
    if (bad) return res.status(400).json({ error: bad })
    if (line.defective && !line.reason) return res.status(400).json({ error: 'Choose the reason each defective return is defective.' })
    clean.push(line)
  }
  const bad = tooLong(['the note', text(note), limits.max_note_length], ['the customer’s name', text(customer), limits.max_name_length], ['the phone number', text(phone), limits.max_code_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('hw_sell', {
    p_dept: req.params.id, p_kind: kind, p_lines: clean, p_note: text(note), p_customer: text(customer), p_phone: text(phone), p_user: res.locals.userId, p_at: at,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { count: clean.length, ids: data }, error })
})

// Set lot: `quantity` of `unit_id` in lot `from_lot` (null = none) gets lot `lot` (empty = none). hw_set_lot checks the stock.
app.post('/api/departments/:id/hw/lot', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const { unit_id, from_lot, quantity, lot } = req.body ?? {}
  if (!text(unit_id)) return res.status(400).json({ error: 'Choose the stock to set a lot on.' })
  const limits = await getSettings(req.params.id)
  // No Settings cap: it's stock already here, and hw_set_lot refuses more than there is.
  const bad = amountError(num(quantity), Number.MAX_SAFE_INTEGER, { what: 'the quantity' }) ?? tooLong(['the lot', text(lot), limits.max_code_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('hw_set_lot', {
    p_dept: req.params.id, p_unit_id: text(unit_id), p_from_lot: text(from_lot), p_quantity: num(quantity), p_lot: text(lot), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// Defects: newest first, without undone ones. Each with what was taken (its defect entry's lines and serial numbers).
type DefectRow = {
  entry: { lines: { quantity: number; unit_id: string; lot_no: string | null; item: { name: string; brand: string; type: string; product_code: string | null } | null; unit: { name: string; price: number | null } | null }[]; moves: { serial: { serial: string } | null }[] } | null
}
app.get('/api/departments/:id/hw/defects', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const result = await db.from('hw_defects')
    .select('id, source, reason, status, closed_note, closed_at, created_at, repair_entry_id, '
      + 'recorded_by:profiles!hw_defects_created_by_fkey(username), closed_by_user:profiles!hw_defects_closed_by_fkey(username), '
      + 'entry:stock_entries!hw_defects_entry_id_fkey(lines:stock_lines(quantity, unit_id, lot_no, item:items(name, brand, type, product_code), unit:item_units(name, price)), moves:serial_moves(serial:unit_serials(serial)))')
    .eq('department_id', req.params.id).neq('status', 'undone').order('created_at', { ascending: false }).limit(await historyLimit())
  if (result.error) return send(res, result)
  res.json((result.data as unknown as DefectRow[]).map(({ entry, ...d }) => {
    const lines = entry?.lines ?? []
    const first = lines[0]
    return {
      ...d,
      name: first?.item ? productName(first.item.brand, first.item.type) : '—',
      code: first?.item?.product_code ?? null,
      unit: first?.unit?.name ?? '',
      unit_ids: [...new Set(lines.map((l) => l.unit_id))],
      quantity: lines.reduce((sum, l) => sum - Number(l.quantity), 0),
      value: lines.reduce((sum, l) => sum - Number(l.quantity) * Number(l.unit?.price ?? 0), 0),
      lots: [...new Set(lines.flatMap((l) => (l.lot_no ? [l.lot_no] : [])))],
      serials: (entry?.moves ?? []).flatMap((m) => (m.serial ? [m.serial.serial] : [])),
    }
  }))
})

// Mark defective: `quantity` of a merged row (`unit_ids`, from `lot` when given, or the stock with no lot when `no_lot`)
// or `serial_ids`, with a `reason`.
app.post('/api/departments/:id/hw/defects', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const { unit_ids, quantity, serial_ids, lot, no_lot, reason } = req.body ?? {}
  const units = textList(unit_ids)
  const serials = textList(serial_ids)
  if ((!units.length && !serials.length) || units.length > maxReleaseLines || serials.length > maxReleaseLines || units.some((u) => !u) || serials.some((s) => !s))
    return res.status(400).json({ error: 'Choose what is defective.' })
  if (!text(reason)) return res.status(400).json({ error: 'Choose the reason it’s defective.' })
  const limits = await getSettings(req.params.id)
  const bad = (serials.length ? null : amountError(num(quantity), limits.max_quantity, { what: 'the quantity' }))
    ?? tooLong(['the reason', text(reason), limits.max_note_length], ['the lot', text(lot), limits.max_code_length])
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('hw_mark_defective', {
    p_dept: req.params.id, p_unit_ids: units, p_quantity: serials.length ? null : num(quantity), p_serial_ids: serials, p_lot: no_lot === true ? '' : text(lot),
    p_reason: text(reason), p_source: 'stock', p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { id: data }, error })
})

// A defect of this department, or a 404 already sent.
async function ownDefect(req: express.Request<{ id: string; did: string }>, res: express.Response) {
  const { data } = await db.from('hw_defects').select('department_id').eq('id', req.params.did).maybeSingle()
  if (data?.department_id === req.params.id) return true
  res.status(404).json({ error: 'That defect no longer exists. Refresh the page and try again.' })
  return false
}

// Closes a waiting defect: `status` written_off, supplier or repaired (back on the shelf), with an optional `note`.
app.post('/api/departments/:id/hw/defects/:did/close', async (req, res) => {
  if (!(await hardwareOnly(req, res)) || !(await ownDefect(req, res))) return
  const { status, note } = req.body ?? {}
  if (!['written_off', 'supplier', 'repaired'].includes(status)) return res.status(400).json({ error: 'Choose how this defect ended.' })
  const long = tooLong(['the note', text(note), (await getSettings(req.params.id)).max_note_length])
  if (long) return res.status(400).json({ error: long })
  const { data, error } = await db.rpc('hw_close_defect', { p_defect: req.params.did, p_status: status, p_note: text(note), p_user: res.locals.userId }).setHeader(...actor(res))
  send(res, { data: error ? null : { repair_entry_id: data }, error })
})

// Reopens a closed defect (a repaired one leaves the shelf again).
app.post('/api/departments/:id/hw/defects/:did/reopen', async (req, res) => {
  if (!(await hardwareOnly(req, res)) || !(await ownDefect(req, res))) return
  const { error } = await db.rpc('hw_reopen_defect', { p_defect: req.params.did, p_user: res.locals.userId }).setHeader(...actor(res))
  send(res, { data: error ? null : { ok: true }, error })
})

// For pick-up: newest first, each with its lines (without undone sales) and when each line was last picked up.
type PickupRow = { lines: { cancelled: boolean; quantity: number; picked: number; moves: { created_at: string }[]; item: { brand: string; type: string; product_code: string | null } | null }[] }
app.get('/api/departments/:id/hw/pickups', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const result = await db.from('hw_pickups')
    .select('id, customer, phone, created_at, recorded_by:profiles(username), '
      + 'lines:hw_pickup_lines(id, unit_id, quantity, picked, cancelled, item:items(brand, type, product_code), unit:item_units(name), moves:hw_pickup_moves(created_at))')
    .eq('department_id', req.params.id).order('created_at', { ascending: false }).limit(await historyLimit())
  if (result.error) return send(res, result)
  res.json((result.data as unknown as PickupRow[]).map((p) => ({
    ...p,
    lines: p.lines.filter((l) => !l.cancelled).map(({ moves, item, ...l }) => ({
      ...l, quantity: Number(l.quantity), picked: Number(l.picked),
      name: item ? productName(item.brand, item.type) : '—', code: item?.product_code ?? null,
      last_picked_at: moves.map((m) => m.created_at).sort().at(-1) ?? null,
    })),
  })).filter((p) => p.lines.length))
})

// A pick-up trip: `quantity` (empty = all that's left) of line `line_id`, or everything left of pick-up `pickup_id`.
// Returns { ids } of the trips, for Undo.
app.post('/api/departments/:id/hw/pickups/pick', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const { line_id, pickup_id, quantity } = req.body ?? {}
  if (!text(line_id) && !text(pickup_id)) return res.status(400).json({ error: 'Choose what was picked up.' })
  const all = quantity === undefined || quantity === null || quantity === ''
  const bad = all ? null : amountError(num(quantity), (await getSettings(req.params.id)).max_quantity, { what: 'the quantity' })
  if (bad) return res.status(400).json({ error: bad })
  const { data, error } = await db.rpc('hw_pick_up', {
    p_dept: req.params.id, p_line: text(line_id), p_pickup: text(pickup_id), p_quantity: all ? null : num(quantity), p_user: res.locals.userId,
  }).setHeader(...actor(res))
  send(res, { data: error ? null : { ids: data }, error })
})

// Undoes pick-up trips (`move_ids`), from the message's Undo right after a wrong tap.
app.post('/api/departments/:id/hw/pickups/undo', async (req, res) => {
  if (!(await hardwareOnly(req, res))) return
  const ids = textList(req.body?.move_ids)
  if (!ids.length || ids.length > maxReleaseLines || ids.some((id) => !id)) return res.status(400).json({ error: 'Choose what to undo.' })
  const { error } = await db.rpc('hw_undo_pick_up', { p_dept: req.params.id, p_moves: ids }).setHeader(...actor(res))
  send(res, { data: error ? null : { ok: true }, error })
})

// On Vercel the app runs as a serverless function (api/index.ts) instead of listening on a port.
export default app

const port = process.env.PORT ?? 3000
// Express 5 passes listen errors (e.g. port already in use) to this callback instead of throwing.
if (!process.env.VERCEL) app.listen(port, (err?: Error) => {
  if (err) {
    console.error(`API could not start on port ${port}: ${err.message}`)
    process.exit(1)
  }
  console.log(`API on http://localhost:${port}`)
})
