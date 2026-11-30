# Roadmap

What's built, what's next, and the open decisions. Update this as phases land.

## Done

- **Login**: username or email + password, through the Express API (Supabase Auth behind it).
- **Forgot password**: emailed reset link → "Set a new password" screen.
- **Roles**: `admin` and `encoder`, stored in `profiles`. Only admins can delete items.
- **Master Dashboard**: all items with who added them and when.
- **Supply In**: add a new item (the dashboard's "Add item" button leads here).
- **Navigation**: Master Dashboard · Supply In · Supply Out.

## Next

### 1. Audit log

Every change to inventory is recorded: **when** (date and time), **who**, **what** (the action), and **what changed** (values before and after).

Proposed design:

- An `audit_log` table: `id`, `at timestamptz`, `user_id`, `action` (`insert` / `update` / `delete`), `table_name`, `record_id`, `before jsonb`, `after jsonb`.
- Written by a **Postgres trigger** on `items` (and later on the stock movement table), so no write path can skip it. The server passes the signed-in user to the trigger, so each entry records who made the change.
- Rows are never updated or deleted, even by admins.
- An **Audit Log** page (admin only) with filters by date range, user, and item.

### 2. Supply In: restock existing items

- Choose an existing item, enter the quantity received, and optionally the supplier, a reference number, and a note.
- Adds to the item's quantity and records a stock movement.
- Adding a brand-new item stays on this page.

### 3. Supply Out

- Choose an item, enter the quantity released, the recipient or purpose, and a note.
- Can't release more than is in stock; the database enforces this, since quantities can't go below 0.
- Records a stock movement.

### 4. Stock movements

- A `stock_movements` table: `item_id`, `direction` (`in` / `out`), `quantity`, `note`, `created_by`, `created_at`.
- An item's quantity changes only through movements, never by direct edits, so the history always adds up.
- Each item gets a history view on the dashboard.

### 5. User management (admin)

- Create users, assign roles, and deactivate accounts from the app (today this is done with `npm run create-user` in `server/`).
- Change password while signed in.

## Later

- Dashboard search, sorting, and low-stock highlighting.
- Edit item details (name and product code), recorded in the audit log.
- Export to CSV.
- Custom email sender (SMTP) so reset emails aren't limited by Supabase's built-in email limits.
- Sessions that stay signed in past the 1-hour token lifetime (refresh tokens).

## Open questions

- Should encoders be able to do Supply Out, or only Supply In?
- Should items have a unit (pcs, box, kg) and a category?
- Is a low-stock threshold needed per item?
