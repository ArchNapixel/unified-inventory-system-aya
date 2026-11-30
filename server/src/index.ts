import express from 'express'
import { createClient } from '@supabase/supabase-js'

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

// Turns Postgres errors people can hit into plain language. 23505 = unique violation, 23503 = foreign key.
function friendly({ message, code, details }: DbError) {
  const duplicate = code === '23505' && details?.match(/\(product_code\)=\((.*)\)/)
  if (duplicate) return `Product code ${duplicate[1]} is already used by another item.`
  if (code === '23505' && details?.includes('(username)')) return 'That username is already taken.'
  if (code === '23505' && details?.includes('(lower(name))')) return 'A department with that name already exists.'
  const deptCode = code === '23505' && details?.match(/^Key \(code\)=\((.*)\)/)
  if (deptCode) return `Department code ${deptCode[1]} is already used.`
  if (code === '23503' && details?.includes('referenced from table "stock_movements"')) return 'This item has stock history and can’t be deleted.'
  if (code === '23503' && details?.includes('not present in table "items"')) return 'That item no longer exists. Refresh the page and try again.'
  if (code === '23505' && details?.includes('(reverses)')) return 'This entry has already been reversed. Refresh the page to see it.'
  return message
}

type Settings = {
  low_stock_level: number
  units: string[]
  default_unit: string
  recent_deliveries: number
  history_limit: number
  page_size: number
  min_password_length: number
  currency: string
}
const settingsColumns = 'low_stock_level, units, default_unit, recent_deliveries, history_limit, page_size, min_password_length, currency'
// Read per request so a change on the Settings page applies right away.
async function getSettings() {
  const { data, error } = await db.from('settings').select(settingsColumns).single()
  if (error) throw new Error(`Settings could not be loaded: ${error.message}`)
  return data as Settings
}
const historyLimit = async () => (await getSettings()).history_limit
const n = (x: number) => x.toLocaleString('en-US')
const shortPassword = async (p: unknown) => {
  const min = (await getSettings()).min_password_length
  return typeof p !== 'string' || p.length < min ? `Use a password of at least ${n(min)} characters.` : null
}

const send = (res: express.Response, { data, error }: { data: unknown; error: DbError | null }) =>
  error ? res.status(400).json({ error: friendly(error) }) : res.json(data)

// Accepts a username or an email; returns the email Supabase Auth knows the user by.
async function emailFor(login: unknown) {
  if (typeof login !== 'string' || !login.trim()) return null
  if (login.includes('@')) return login.trim()
  const { data } = await db.from('profiles').select('id').eq('username', login.trim().toLowerCase()).maybeSingle()
  return data && ((await auth.admin.getUserById(data.id)).data.user?.email ?? null)
}

async function userFor(token: unknown) {
  return typeof token === 'string' && token ? (await auth.getUser(token)).data.user : null
}

// What the client keeps after signing in. Users without a profile row count as active encoders.
async function session(token: string, user: { id: string; email?: string }) {
  const { data } = await db.from('profiles').select('username, role, active').eq('id', user.id).maybeSingle()
  return { token, username: data?.username ?? user.email ?? '', role: data?.role ?? 'encoder', active: data?.active ?? true }
}
const inactive = 'This account is deactivated. Ask an admin to reactivate it.'

app.post('/api/login', async (req, res) => {
  const { login, password } = req.body ?? {}
  const email = await emailFor(login)
  const result = email && typeof password === 'string' && (await auth.signInWithPassword({ email, password }))
  if (!result || result.error) return res.status(400).json({ error: 'That username or email and password don’t match. Try again.' })
  const { active, ...s } = await session(result.data.session.access_token, result.data.user)
  if (!active) return res.status(403).json({ error: inactive })
  res.json(s)
})

// Always answers the same way, so the form can't be used to find out which accounts exist.
app.post('/api/forgot-password', async (req, res) => {
  const email = await emailFor(req.body?.login)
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
  const { active, ...s } = await session(token, user)
  if (!active) return res.status(403).json({ error: inactive })
  res.json(s)
})

// Every route below needs a signed-in, active user. A deactivated account's open session ends on its next request.
app.use('/api', async (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /, '')
  const user = await userFor(token)
  if (!user) return res.status(401).json({ error: 'Please sign in' })
  const { role, active } = await session(token!, user)
  if (!active) return res.status(401).json({ error: inactive })
  res.locals.userId = user.id
  res.locals.role = role
  next()
})

const itemColumns = '*, added_by:profiles(username)'
// Every write carries the signed-in user so the audit trigger can record who made the change.
const actor = (res: express.Response) => ['x-user-id', res.locals.userId] as const

app.get('/api/items', async (_req, res) => {
  send(res, await db.from('items').select(itemColumns).order('created_at', { ascending: false }))
})

const text = (v: unknown) => (typeof v === 'string' && v.trim()) || null

// Validates the editable item details sent in `body`; returns only those fields, or an error message.
// Quantity is never editable here: stock changes only through movements.
function itemFields(body: Record<string, unknown>) {
  const fields: { name?: string; product_code?: string | null; unit?: string; price?: number | null } = {}
  if ('name' in body) {
    const name = text(body.name)
    if (!name) return 'Enter the item name.'
    fields.name = name
  }
  if ('product_code' in body) fields.product_code = text(body.product_code)
  if ('unit' in body) {
    const unit = text(body.unit)
    if (!unit) return 'Enter the unit.'
    fields.unit = unit
  }
  if ('price' in body) {
    const raw = body.price
    const price = raw === null || raw === '' ? null : Number(raw)
    if (price !== null && !(Number.isFinite(price) && price >= 0)) return 'Enter a price of 0 or more.'
    fields.price = price === null ? null : Math.round(price * 100) / 100
  }
  return fields
}

// Admins (the owner) edit an item's name, product code, unit and price.
app.patch('/api/items/:id', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can edit items and set prices.' })
  const fields = itemFields(req.body ?? {})
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  send(res, await db.from('items').update(fields).setHeader(...actor(res)).eq('id', req.params.id).select(itemColumns).single())
})

app.delete('/api/items/:id', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can delete items.' })
  send(res, await db.from('items').delete().setHeader(...actor(res)).eq('id', req.params.id).select().single())
})

const movementColumns = '*, item:items(name, product_code, unit, price), department:departments(name, code), recorded_by:profiles(username)'

// Adds `reversal` to each movement: who undid it, when and why (the reversal's note), or null.
// ponytail: loads every reversal, since they're rare corrections; filter by id if they ever number in the thousands.
async function withReversals(result: { data: { id: string }[] | null; error: DbError | null }) {
  if (result.error) return result
  const reversals = await db.from('stock_movements').select('reverses, note, created_at, recorded_by:profiles(username)').not('reverses', 'is', null)
  if (reversals.error) return reversals
  const byId = new Map(reversals.data.map(({ reverses, ...r }) => [reverses, r]))
  return { data: result.data!.map((m) => ({ ...m, reversal: byId.get(m.id) ?? null })), error: null }
}

// Every stock movement, in and out, reversals included, for Overall Inventory.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
app.get('/api/movements', async (_req, res) => {
  send(res, await withReversals(await db.from('stock_movements').select(movementColumns).order('created_at', { ascending: false }).limit(await historyLimit())))
})

// One item's full history, newest first, for its History view. No limit, so the running balance is always right.
app.get('/api/items/:id/movements', async (req, res) => {
  send(res, await withReversals(await db.from('stock_movements').select(movementColumns).eq('item_id', req.params.id).order('created_at', { ascending: false })))
})

// Admins undo a delivery or release with a reversal: an opposite movement for the same item, quantity and department
// (the fill_reversal trigger copies them), with the reason as its note. Returns the reversal.
app.post('/api/movements/:id/reverse', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can reverse entries.' })
  const reason = text(req.body?.reason)
  if (!reason) return res.status(400).json({ error: 'Enter the reason for reversing this entry.' })
  const { data: original } = await db.from('stock_movements').select('reverses, item:items(name, quantity, unit)').eq('id', req.params.id).maybeSingle()
  if (!original) return res.status(400).json({ error: 'That entry no longer exists. Refresh the page and try again.' })
  if (original.reverses) return res.status(400).json({ error: 'A reversal can’t be reversed. Record a new delivery or release instead.' })
  const row = { reverses: req.params.id, note: reason, created_by: res.locals.userId }
  const result = await db.from('stock_movements').insert(row).setHeader(...actor(res)).select(movementColumns).single()
  // 23514: the item's quantity would go below 0, i.e. some of this delivery has already been released.
  if (result.error?.code === '23514') {
    const item = original.item as unknown as { name: string; quantity: number; unit: string } | null
    return res.status(400).json({ error: `Only ${n(item?.quantity ?? 0)} ${item?.unit ?? ''} of ${item?.name ?? 'this item'} left in stock, so this delivery can’t be reversed. Reverse the releases that used it first.` })
  }
  send(res, result)
})

// Deliveries only; reversals show as a tag on the delivery they undo.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
app.get('/api/supply-in', async (_req, res) => {
  send(res, await withReversals(await db.from('stock_movements').select(movementColumns).eq('direction', 'in').is('reverses', null).order('created_at', { ascending: false }).limit(await historyLimit())))
})

// Stock arriving: `item_id` restocks an existing item, otherwise `name` (+ optional product_code, unit) creates one.
// Only admins can price a new item; an encoder's new item arrives unpriced ("needs price").
// Either way the quantity is recorded as an `in` movement, and the stock_movements trigger adds it.
// Returns { item, movement }.
app.post('/api/supply-in', async (req, res) => {
  const { item_id, quantity, supplier, note } = req.body ?? {}
  const qty = Number(quantity)
  if (!Number.isInteger(qty) || qty < 1) return res.status(400).json({ error: 'Enter a quantity of 1 or more.' })
  let itemId = typeof item_id === 'string' && item_id ? item_id : null
  if (!itemId) {
    const { name, product_code, unit, price } = req.body
    const fields = itemFields({ name, product_code, unit, ...(res.locals.role === 'admin' && { price }) })
    if (typeof fields === 'string') return res.status(400).json({ error: fields })
    // ponytail: not one transaction; if the movement below fails, the new item stays at 0 stock (harmless, can be restocked or deleted).
    const created = await db.from('items').insert({ ...fields, created_by: res.locals.userId }).setHeader(...actor(res)).select('id').single()
    if (created.error) return send(res, created)
    itemId = created.data.id
  }
  const row = { item_id: itemId, direction: 'in', quantity: qty, supplier: text(supplier), note: text(note), created_by: res.locals.userId }
  const movement = await db.from('stock_movements').insert(row).setHeader(...actor(res)).select(movementColumns).single()
  if (movement.error) return send(res, movement)
  // Read the item after the insert so its quantity includes this delivery.
  const item = await db.from('items').select(itemColumns).eq('id', itemId).single()
  if (item.error) return send(res, item)
  res.json({ item: item.data, movement: movement.data })
})

// Releases only; reversals show as a tag on the release they undo.
// ponytail: newest `history_limit` rows only (Settings); add paging when history outgrows that.
// Optional ?department=<id> narrows to one department's deliveries.
app.get('/api/supply-out', async (req, res) => {
  let query = db.from('stock_movements').select(movementColumns).eq('direction', 'out').is('reverses', null)
  if (typeof req.query.department === 'string') query = query.eq('department_id', req.query.department)
  send(res, await withReversals(await query.order('created_at', { ascending: false }).limit(await historyLimit())))
})

// The stock_movements trigger subtracts the quantity; items' quantity >= 0 check rejects over-releases.
app.post('/api/supply-out', async (req, res) => {
  const { item_id, quantity, department_id, note } = req.body ?? {}
  const qty = Number(quantity)
  if (typeof item_id !== 'string' || !item_id) return res.status(400).json({ error: 'Choose an item.' })
  if (!Number.isInteger(qty) || qty < 1) return res.status(400).json({ error: 'Enter a quantity of 1 or more.' })
  if (typeof department_id !== 'string' || !department_id) return res.status(400).json({ error: 'Choose the department receiving the stock.' })
  const { data: department } = await db.from('departments').select('active').eq('id', department_id).maybeSingle()
  if (!department) return res.status(400).json({ error: 'That department no longer exists. Refresh the page and try again.' })
  if (!department.active) return res.status(400).json({ error: 'That department is inactive. Choose another one.' })
  // Nothing reaches a department without the owner's price on it.
  const { data: item } = await db.from('items').select('name, price').eq('id', item_id).maybeSingle()
  if (item && item.price === null) return res.status(400).json({ error: `${item.name} has no price yet. Ask the owner to set one before releasing it.` })
  const row = {
    item_id,
    direction: 'out',
    quantity: qty,
    department_id,
    note: (typeof note === 'string' && note.trim()) || null,
    created_by: res.locals.userId,
  }
  const result = await db.from('stock_movements').insert(row).setHeader(...actor(res)).select(movementColumns).single()
  if (result.error?.code === '23514') {
    const { data: item } = await db.from('items').select('name, quantity').eq('id', item_id).single()
    return res.status(400).json({ error: `Not enough stock. Only ${item?.quantity ?? 0} ${item?.name ?? 'of this item'} left.` })
  }
  send(res, result)
})

const departmentColumns = '*, added_by:profiles(username), releases:stock_movements(count)'

// Everyone can list departments (encoders pick from them); only admins change them.
app.use('/api/departments', (req, res, next) => {
  if (req.method !== 'GET' && res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can manage departments.' })
  next()
})

app.get('/api/departments', async (_req, res) => {
  send(res, await db.from('departments').select(departmentColumns).order('name'))
})

// One department's mini inventory, from the department_stock view plus each item's name and code.
app.get('/api/departments/:id/stock', async (req, res) => {
  const stock = await db.from('department_stock').select('item_id, quantity, deliveries, last_received_at').eq('department_id', req.params.id)
  if (stock.error) return send(res, stock)
  const items = await db.from('items').select('id, name, product_code, unit, price').in('id', stock.data.map((r) => r.item_id))
  if (items.error) return send(res, items)
  const byId = new Map(items.data.map((i) => [i.id, i]))
  res.json(stock.data.map((r) => ({ ...r, item: byId.get(r.item_id) ?? null })))
})

// Validates name/code/active from the body; returns only the fields that were sent.
function departmentFields(body: Record<string, unknown>) {
  const fields: { name?: string; code?: string | null; active?: boolean } = {}
  if ('name' in body) {
    if (typeof body.name !== 'string' || !body.name.trim()) return 'Enter a department name.'
    fields.name = body.name.trim()
  }
  if ('code' in body) fields.code = (typeof body.code === 'string' && body.code.trim()) || null
  if ('active' in body) fields.active = body.active === true
  return fields
}

app.post('/api/departments', async (req, res) => {
  const fields = departmentFields({ name: '', ...req.body })
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  send(res, await db.from('departments').insert({ ...fields, created_by: res.locals.userId }).setHeader(...actor(res)).select(departmentColumns).single())
})

app.patch('/api/departments/:id', async (req, res) => {
  const fields = departmentFields(req.body ?? {})
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  send(res, await db.from('departments').update(fields).setHeader(...actor(res)).eq('id', req.params.id).select(departmentColumns).single())
})

app.delete('/api/departments/:id', async (req, res) => {
  const result = await db.from('departments').delete().setHeader(...actor(res)).eq('id', req.params.id).select().single()
  if (result.error?.code === '23503') return res.status(400).json({ error: 'This department has releases, so it can’t be deleted. Deactivate it instead.' })
  send(res, result)
})

app.use('/api/audit-log', (_req, res, next) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can view the audit log.' })
  next()
})

// Filters: from/to (ISO timestamps, `to` exclusive), user (username), q (item name or product code),
// table (one audited table), action (insert/update/delete, or in/out for stock movements; insert excludes movements,
// which the page shows as Stock in / Released).
const auditTables = ['items', 'stock_movements', 'departments', 'settings']
// ponytail: newest `history_limit` rows only (Settings); add paging when the log outgrows that.
app.get('/api/audit-log', async (req, res) => {
  const { from, to, user, q, table, action } = req.query
  const columns: string = `*, user:profiles${user ? '!inner' : ''}(username)`
  let query = db.from('audit_log').select(columns).order('at', { ascending: false }).limit(await historyLimit())
  if (typeof from === 'string' && from) query = query.gte('at', from)
  if (typeof to === 'string' && to) query = query.lt('at', to)
  if (typeof user === 'string' && user) query = query.eq('user.username', user)
  if (typeof table === 'string' && auditTables.includes(table)) query = query.eq('table_name', table)
  if (action === 'in' || action === 'out') query = query.eq('table_name', 'stock_movements').eq('action', 'insert').eq('after->>direction', action)
  else if (action === 'insert') query = query.eq('action', 'insert').neq('table_name', 'stock_movements')
  else if (action === 'update' || action === 'delete') query = query.eq('action', action)
  const term = typeof q === 'string' ? q.replace(/[,()*"\\]/g, '').trim() : ''
  if (term) query = query.or(['name', 'product_code'].flatMap((f) => [`after->>${f}.ilike.*${term}*`, `before->>${f}.ilike.*${term}*`]).join(','))
  send(res, await query)
})

app.get('/api/audit-log/users', async (_req, res) => {
  send(res, await db.from('profiles').select('username').order('username'))
})

// Accounts (admins only). Accounts are deactivated, never deleted: their names stay on the audit history.
app.use('/api/accounts', (_req, res, next) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can manage accounts.' })
  next()
})

const accountColumns = 'id, username, role, active'

// Usernames sign in in place of an email, so no '@' and no spaces.
function accountFields(body: Record<string, unknown>) {
  const fields: { username?: string; role?: string; active?: boolean } = {}
  if ('username' in body) {
    const username = text(body.username)?.toLowerCase()
    if (!username || /[@\s]/.test(username)) return 'Enter a username without spaces or @.'
    fields.username = username
  }
  if ('role' in body) {
    if (body.role !== 'admin' && body.role !== 'encoder') return 'Choose a role.'
    fields.role = body.role
  }
  if ('active' in body) fields.active = body.active === true
  return fields
}

app.get('/api/accounts', async (_req, res) => {
  send(res, await db.from('profiles').select(accountColumns).order('username'))
})

// Same as `npm run create-user`: the login email is <username>@inventory.local.
app.post('/api/accounts', async (req, res) => {
  const fields = accountFields({ role: 'encoder', ...req.body, active: true })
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
  const fields = accountFields(rest)
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  const tooShort = password ? await shortPassword(password) : null
  if (tooShort) return res.status(400).json({ error: tooShort })
  if (req.params.id === res.locals.userId && (fields.active === false || (fields.role && fields.role !== 'admin')))
    return res.status(400).json({ error: 'You can’t deactivate your own account or remove your own admin role.' })
  if (password) {
    const { error } = await auth.admin.updateUserById(req.params.id, { password })
    if (error) return res.status(400).json({ error: error.message })
  }
  send(res, await db.from('profiles').update(fields).eq('id', req.params.id).select(accountColumns).single())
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
} as const

// Validates the settings sent in `body`; returns only those fields, or an error message.
function settingsFields(body: Record<string, unknown>) {
  const fields: Partial<Settings> = {}
  for (const [key, [label, min, max]] of Object.entries(settingRanges)) {
    if (!(key in body)) continue
    const value = Number(body[key])
    if (!Number.isInteger(value) || value < min || value > max) return `${label} must be a whole number from ${n(min)} to ${n(max)}.`
    fields[key as keyof typeof settingRanges] = value
  }
  if ('units' in body) {
    const units = Array.isArray(body.units) ? [...new Set(body.units.map(text).filter((u): u is string => !!u))] : []
    if (!units.length) return 'Add at least one unit.'
    fields.units = units
  }
  if ('default_unit' in body) {
    const unit = text(body.default_unit)
    if (!unit) return 'Enter the default unit.'
    fields.default_unit = unit
  }
  if ('currency' in body) {
    const currency = text(body.currency)?.toUpperCase()
    if (!currency || !Intl.supportedValuesOf('currency').includes(currency)) return 'Enter a 3-letter currency code, such as PHP or USD.'
    fields.currency = currency
  }
  return fields
}

app.patch('/api/settings', async (req, res) => {
  if (res.locals.role !== 'admin') return res.status(403).json({ error: 'Only admins can change settings.' })
  const fields = settingsFields(req.body ?? {})
  if (typeof fields === 'string') return res.status(400).json({ error: fields })
  send(res, await db.from('settings').update(fields).setHeader(...actor(res)).eq('singleton', true).select(settingsColumns).single())
})

const port = process.env.PORT ?? 3000
// Express 5 passes listen errors (e.g. port already in use) to this callback instead of throwing.
app.listen(port, (err?: Error) => {
  if (err) {
    console.error(`API could not start on port ${port}: ${err.message}`)
    process.exit(1)
  }
  console.log(`API on http://localhost:${port}`)
})
