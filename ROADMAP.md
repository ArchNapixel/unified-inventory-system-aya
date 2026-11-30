# Roadmap

What's built, what's next, and the open decisions. Update this as phases land.

## Done

- **Login**: username or email + password, through the Express API (Supabase Auth behind it).
- **Forgot password**: emailed reset link → "Set a new password" screen.
- **Roles**: `admin` and `encoder`, stored in `profiles`. Only admins can delete items.
- **Master Dashboard**: all items with who added them and when.
- **Supply In**: add a new item (the dashboard's "Add item" button leads here).
- **Navigation**: Master Dashboard · Supply In · Supply Out · Departments and Audit Log (admins only).
- **Master Dashboard design**: navy sidebar, search by name, code or user, LOW tag at 10 or fewer units.
- **Audit log**: a database trigger records every add, edit and delete on items with the date and time, the user, the action, and the values before and after. Entries can't be edited or deleted. The admin-only page filters by date range, user and item, and shows the newest 500 entries.
- **Supply In page**: list of all items, newest first; "Add item" opens a modal.
- **Supply Out**: release stock to a department through a modal (item, quantity, department, note), and see the history of releases. Admins and encoders can both release stock. Each release is saved in a `stock_movements` table, and a database trigger lowers the item's quantity. Quantities can't go below 0, so you can't release more than is in stock. Items with movements can't be deleted. Releases also appear in the audit log.
- **Departments** (admins only): add, rename, deactivate and reactivate the departments stock is released to. Supply Out lists active departments only. A department with releases can't be deleted, only deactivated, so the history always shows where stock went. Department changes are recorded in the audit log.
- **Department inventories** (admins only): the sidebar's Departments entry opens a list of active departments, each with its own inventory page. The page shows totals (items, total units, last delivery), a searchable item table with LOW tags, and recent deliveries. Stock comes from the `department_stock` view, which adds up releases per department and item; releases count as received immediately.

## Next

### 1. Business logins (each department's own users)

The departments are the client's businesses, each running its own minor inventory inside this app.

- A department role (or a `department_id` on `profiles`) so a business's users sign in and land on their own department page.
- They see only their department's stock and deliveries, not the central inventory, the other departments, or the admin pages.
- Later: recording what each business uses, sells or returns, subtracted in the `department_stock` view.

### 2. Supply In: restock existing items

- Choose an existing item, enter the quantity received, and optionally the supplier, a reference number, and a note.
- Records an `in` movement in `stock_movements`; the existing trigger raises the quantity.
- Adding a brand-new item stays on this page.

### 3. Item history

- Each item gets a history view on the dashboard: every stock in and stock out, with a running total.
- Correcting a mistaken release: record a correcting movement rather than editing or deleting the old one, so the history always adds up.

### 4. User management (admin)

- Create users, assign roles, and deactivate accounts (users with audit history can't be deleted) from the app (today this is done with `npm run create-user` in `server/`).
- Change password while signed in.

## Later

- Dashboard sorting.
- Audit log item filter that also matches stock movements (it searches item names, which movement entries don't store).
- Edit item details (name and product code); the audit log records them automatically.
- Audit log paging past the newest 500 entries.
- Per-department release reports (what each department received, by date range).
- Export to CSV.
- Custom email sender (SMTP) so reset emails aren't limited by Supabase's built-in email limits.
- Sessions that stay signed in past the 1-hour token lifetime (refresh tokens).

## Open questions

- Should items have a unit (pcs, box, kg) and a category?
- Is a low-stock threshold needed per item?
