# Roadmap

What's built, what's next, and the open decisions. Update this as phases land.

## Done

- **Login**: username or email + password, through the Express API (Supabase Auth behind it).
- **Forgot password**: emailed reset link → "Set a new password" screen.
- **Roles**: `admin` and `encoder`, stored in `profiles`. Only admins can delete items.
- **Master Dashboard**: all items with who added them and when.
- **Supply In**: one "Add item" form for all stock arriving (item name, quantity, optional supplier and note). Typing a name suggests existing items: an existing item gets the quantity added, a new name creates the item (with an optional product code). Every delivery, including a new item's first stock, is an `in` movement in `stock_movements`, and the trigger raises the quantity. The page lists deliveries received, newest first; they also appear in the audit log.
- **Navigation**: Master Dashboard · Supply In · Supply Out · Departments and Audit Log (admins only).
- **Master Dashboard design**: navy sidebar, search by name, code or user, LOW tag at 10 or fewer units.
- **Audit log**: a database trigger records every add, edit and delete on items with the date and time, the user, the action, and the values before and after. Entries can't be edited or deleted. The admin-only page filters by date range, user and item, and shows the newest 500 entries.
- **Supply In**: "Add item" creates a new item; "Receive stock" restocks an existing one (item, quantity, and optionally supplier, reference no. and note). Each delivery is an `in` movement in `stock_movements`, and the trigger raises the item's quantity. The page lists deliveries received, newest first. Deliveries also appear in the audit log.
- **Supply Out**: release stock to a department through a modal (item, quantity, department, note), and see the history of releases. Admins and encoders can both release stock. Each release is saved in a `stock_movements` table, and a database trigger lowers the item's quantity. Quantities can't go below 0, so you can't release more than is in stock. Items with movements can't be deleted. Releases also appear in the audit log.
- **Departments** (admins only): add, rename, deactivate and reactivate the departments stock is released to. Supply Out lists active departments only. A department with releases can't be deleted, only deactivated, so the history always shows where stock went. Department changes are recorded in the audit log.
- **Department inventories** (admins only): the sidebar's Departments entry opens a list of active departments, each with its own inventory page. The page shows totals (items, total units, last delivery), a searchable item table with LOW tags, and recent deliveries. Stock comes from the `department_stock` view, which adds up releases per department and item; releases count as received immediately.

## Next (optional, in priority order)

From a business-owner review of the app. These are optional jobs, not commitments: pick them up in any order, but this is the order that unblocks day-to-day use soonest.

### 1. Movements are the only way quantities change

- `PATCH /api/items/:id` stops accepting `quantity` (today any signed-in user can overwrite it with no movement behind it).

### 2. Item history and correcting a mistaken release

- Each item gets a history view on the dashboard: every stock in and stock out, with a running total.
- Correcting a mistaken release: record a correcting (reversal) movement rather than editing or deleting the old one, so the history always adds up.

### 3. Stay signed in, and a searchable item picker

- Sessions that stay signed in past the 1-hour token lifetime (refresh tokens), so encoders don't lose a half-filled form.
- Type-to-search item picker on Release stock (e.g. a native `<datalist>`) instead of one long dropdown.

### 4. Units and per-item reorder levels

- Each item has a unit (pcs, box, ream, kg).
- Each item has its own low-stock level; the LOW tag uses it instead of the fixed 10.

### 5. User management (admin)

- Create users, assign roles, and deactivate accounts (users with audit history can't be deleted) from the app (today this is done with `npm run create-user` in `server/`), so a leaver's login can be shut off right away.
- Change password while signed in.

### 6. Multi-item releases with a printable slip

- One release holds several items under one reference number.
- A printable release slip the receiving business signs.

### 7. Department reports and CSV export

- Per-department release reports (what each department received, by date range).
- Export to CSV.

### 8. Business logins (each department's own users)

The departments are the client's businesses, each running its own minor inventory inside this app.

- A department role (or a `department_id` on `profiles`) so a business's users sign in and land on their own department page.
- They see only their department's stock and deliveries, not the central inventory, the other departments, or the admin pages.
- Confirm receipt of a release, so stock lost in transit shows up.
- Then: recording what each business uses, sells or returns, subtracted in the `department_stock` view. Until then, label department stock as "total received".

### 9. Stock-count adjustments

- Admin-only adjustment movement with a required reason, so differences found in a physical count are on record.

## Later

- Dashboard sorting (e.g. by quantity) and a summary: low-stock items first, this week's ins and outs.
- Audit log item filter that also matches stock movements (it searches item names, which movement entries don't store).
- Edit item details (name and product code); the audit log records them automatically.
- Audit log paging past the newest 500 entries.
- Custom email sender (SMTP) so reset emails aren't limited by Supabase's built-in email limits.

## Open questions

- Should items have a category? (Unit and per-item low-stock level: yes, see Next #4.)
