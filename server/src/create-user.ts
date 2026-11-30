// Usage: npm run create-user -- <username> <password> [admin|encoder] [email]
import { createClient } from '@supabase/supabase-js'

const [username, password, role = 'encoder', email = `${username}@inventory.local`] = process.argv.slice(2)
if (!username || !password || !['admin', 'encoder'].includes(role)) {
  console.error('Usage: npm run create-user -- <username> <password> [admin|encoder] [email]')
  process.exit(1)
}

const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true })
if (error) throw error
const { error: profileError } = await db.from('profiles').insert({ id: data.user.id, username: username.toLowerCase(), role })
if (profileError) {
  await db.auth.admin.deleteUser(data.user.id)
  throw profileError
}
console.log(`Created ${role} "${username.toLowerCase()}" <${email}>`)
// Exit explicitly: Supabase leaves handles open, and Node on Windows asserts if they close during natural exit.
process.exit(0)
