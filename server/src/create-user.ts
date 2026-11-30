// Usage: npm run create-user -- <username> <password> [admin|encoder] [email]
//        npm run create-user -- <username> <password> department <department code> [email]
import { createClient } from '@supabase/supabase-js'

const args = process.argv.slice(2)
const [username, password, role = 'encoder'] = args
const code = role === 'department' ? args[3] : undefined
const email = args[role === 'department' ? 4 : 3] ?? `${username}@inventory.local`
if (!username || !password || !['admin', 'encoder', 'department'].includes(role) || (role === 'department' && !code)) {
  console.error('Usage: npm run create-user -- <username> <password> [admin|encoder] [email]')
  console.error('       npm run create-user -- <username> <password> department <department code> [email]')
  process.exit(1)
}

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
let department_id: string | null = null
if (code) {
  const { data } = await db.from('departments').select('id').eq('code', code).maybeSingle()
  if (!data) {
    console.error(`No department with code "${code}".`)
    process.exit(1)
  }
  department_id = data.id
}
const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true })
if (error) throw error
const { error: profileError } = await db.from('profiles').insert({ id: data.user.id, username: username.toLowerCase(), role, department_id })
if (profileError) {
  await db.auth.admin.deleteUser(data.user.id)
  throw profileError
}
console.log(`Created ${role} "${username.toLowerCase()}" <${email}>${code ? ` for department ${code}` : ''}`)
// Exit explicitly: Supabase leaves handles open, and Node on Windows asserts if they close during natural exit.
process.exit(0)
