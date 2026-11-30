# Unified Inventory System

Stack: Supabase (Postgres) · Express (`server/`) · React + Vite + TypeScript (`client/`) · Tailwind CSS. Schema lives in `supabase/schema.sql`.

## Rules

- **Get approval before changing code.** Before editing, creating or deleting any file, explain the planned change and wait for my explicit go-ahead. Reading files and answering questions need no approval.
- **No hardcoded business values: put them in Settings.** Thresholds, limits, lists, defaults, currency and similar values the owner might want to change go in the `settings` table (`supabase/schema.sql`, with a check constraint), the `/api/settings` validation in `server/src/index.ts`, and the Settings page (`client/src/Settings.tsx`). Read them from `settings` in `client/src/api.ts` on the client and `getSettings()` on the server. Technical config (ports, URLs, keys) goes in environment variables instead.
- **Format numbers with comma thousands separators.** Use `toLocaleString('en-US')` for counts (1,000) and `money()` for prices (₱1,250.00), never a bare `toLocaleString()`, which follows the browser's language.
- **Suggest a commit message after each finished task.** Give one git commit message in Conventional Commits format (e.g. `feat(items): add stock movement log`). Don't run `git commit` or `git push` yourself unless I ask.
