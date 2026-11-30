import express from 'express'
import { createClient } from '@supabase/supabase-js'

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const app = express()
app.use(express.json())

const send = (res: express.Response, { data, error }: { data: unknown; error: { message: string } | null }) =>
  error ? res.status(400).json({ error: error.message }) : res.json(data)

app.get('/api/items', async (_req, res) => {
  send(res, await db.from('items').select().order('created_at', { ascending: false }))
})

app.post('/api/items', async (req, res) => {
  const { name, sku, quantity } = req.body ?? {}
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name is required' })
  send(res, await db.from('items').insert({ name: name.trim(), sku: sku || null, quantity: Number(quantity) || 0 }).select().single())
})

app.patch('/api/items/:id', async (req, res) => {
  const { name, sku, quantity } = req.body ?? {}
  send(res, await db.from('items').update({ name, sku, quantity }).eq('id', req.params.id).select().single())
})

app.delete('/api/items/:id', async (req, res) => {
  send(res, await db.from('items').delete().eq('id', req.params.id).select().single())
})

const port = process.env.PORT ?? 3000
app.listen(port, () => console.log(`API on http://localhost:${port}`))
