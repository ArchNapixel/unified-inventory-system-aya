# Unified Inventory System

Supabase (Postgres) · Express · React + Vite + TypeScript · Tailwind CSS

## Setup
1. Run `supabase/schema.sql` in the Supabase SQL editor.
2. `cp server/.env.example server/.env` and fill in your project URL + service role key.
3. `cd server && npm i && npm run dev` (API on :3000)
4. `cd client && npm i && npm run dev` (Vite proxies `/api` to :3000)
