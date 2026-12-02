# Unified Inventory System

Stack: Supabase (Postgres) · Express (`server/`) · React + Vite + TypeScript (`client/`) · Tailwind CSS. Schema lives in `supabase/schema.sql`.

## Goal

Each department is one of the client's businesses, built as its own coded **module**: a folder in `client/src/modules/<name>/`, a line in `client/src/modules/index.tsx`, and a `departments` row with the same `code` seeded by a migration. Departments are never added, edited or deleted in the app. Central (pricing, Supply In, Supply Out) stays shared by all modules. Needs that only some businesses have, such as expiry dates for grocery and pharmacy, are opt-in **considerations** set on a module's `departments` row, never global behaviour. A department without a consideration must not see it anywhere: no extra fields, columns, tags or steps.

## Rules

- **Get approval before changing code.** Before editing, creating or deleting any file, explain the planned change and wait for my explicit go-ahead. Reading files and answering questions need no approval.
- **No hardcoded business values: put them in Settings.** Thresholds, limits, lists, defaults, currency and similar values the owner might want to change go in the `settings` table (`supabase/schema.sql`, with a check constraint), the `/api/settings` validation in `server/src/index.ts`, and the Settings page (`client/src/Settings.tsx`). Read them from `settings` in `client/src/api.ts` on the client and `getSettings()` on the server. Technical config (ports, URLs, keys) goes in environment variables instead.
- **Format numbers with comma thousands separators.** Use `toLocaleString('en-US')` for counts (1,000) and `money()` for prices (₱1,250.00), never a bare `toLocaleString()`, which follows the browser's language.
- **Every table gets a search bar with filters.** Use the shared pieces in `client/src/Filters.tsx`: `useFilters` for the state and `FilterBar` with a `search` box and a `fields` list (dropdowns and date ranges for the table's main columns: status or level, category, person, dates). FilterBar renders the Filters button, its panel and the active-filter chips. Add `Showing` for the "Showing X of Y" count.
- **Every delete asks for confirmation first.** Any action that deletes something (a row, an item, a department, a unit, a file) opens the shared `ConfirmDelete` dialog in `client/src/Modal.tsx` before anything is sent to the server. It names what is being deleted, and `also` says what goes with it (for example an item's stock history). Cancel is focused first, so Enter never deletes by accident.
- **Don't worry about commits or SQL migrations unless I ask.** Assume everything already done is committed and every migration in `supabase/` has been run on the database. Don't remind me to run a migration or ask whether work is committed; only check when I ask you to.
- **Suggest a commit message after each finished task.** Give one git commit message in Conventional Commits format (e.g. `feat(items): add stock movement log`). Don't run `git commit` or `git push` yourself unless I ask.
