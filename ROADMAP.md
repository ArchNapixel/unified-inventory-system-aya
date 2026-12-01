# Roadmap

What's built, what's next, and the open decisions. Update this as phases land.

## Done

- **Login**: username or email + password, through the Express API (Supabase Auth behind it).
- **Forgot password**: emailed reset link → "Set a new password" screen.
- **Staying signed in**: the 1-hour access token renews itself from a refresh token kept in an httpOnly, SameSite=Strict cookie (page scripts can't read it; Supabase swaps it on every use). Renewal stops after "Stay signed in for (hours)" in Settings (default 12), counted from the password sign-in, and for deactivated accounts. When it stops, a "Sign in again" box opens over the page: typed forms are kept, and the refused request is sent again once the same user signs in (a refused request never ran, so nothing saves twice). Sign out revokes the session on the server; an admin changing someone's password signs them out everywhere (`end_sessions`). Another tab signing out or switching user reloads the page. `supabase/migrate-session-hours.sql` adds it to an existing database.
- **Release stock list** (admins): a Release stock popup on Overall Inventory with central's in-stock items on the left (search by product code or name, Brand/Type/Ready filters) and the list being released on the right. + Add puts an item on the list with all of its stock in every unit; Add all shown adds everything the filters show. Quantities can be lowered per line (never above stock), lines removed, and the list cleared (asks first). One department per send, with a confirmation, and every line saves together or none does (`release_many`); each line is a normal release, reversed one by one on Supply Out. The list is kept in the browser per user, so a reload doesn't lose it. `supabase/migrate-release-many.sql` adds it to an existing database.
- **Roles**: `admin`, `encoder` and `department` (department staff), stored in `profiles`. Only admins can delete items. Encoders see only Supply In (sidebar and every address), where Add item records deliveries; the server lets them reach only an allow-list (`encoderMayUse` in `server/src/access.ts`: settings, items, Supply In) and answers 403 to everything else.
- **Department logins**: department staff belong to one department (`profiles.department_id`, required for them and only them). They sign in to a one-entry menu and their department's page: stock per unit, prices, LOW tags and recent deliveries, read-only. The server lets them reach only an allow-list (`server/src/access.ts`: settings, their own department and its deliveries) for the department on their account, never one from the request; every other route, including ones added later, answers 403. Admins add them on the Accounts page (role Department staff + department) or with `npm run create-user -- <user> <pass> department <code>`.
- **Master Dashboard** (admins only): a summary of item count, low-stock count and items needing a price, with Add item and Add department.
- **Overall Inventory**: all items (search, price filter; admins edit and delete) and every stock movement, in (+) and out (−), newest first (latest 500).
- **Supply In**: one "Add item" form for all stock arriving (item name, quantity, optional supplier and note). Typing a name suggests existing items: an existing item gets the quantity added, a new name creates the item (with an optional product code). Every delivery, including a new item's first stock, is an `in` movement in `stock_movements`, and the trigger raises the quantity. The page lists deliveries received, newest first; they also appear in the audit log.
- **Pages stay current**: after any save in the app every open page reloads its data, so a change the database spreads (a price shared by a brand + type group) shows at once; pages also reload when the window gets focus again, picking up other people's changes. A price or pack-contents change in Edit item asks first, listing each change and the other items of the same brand + type it also changes.
- **Navigation**: Admins: Master Dashboard · Overall Inventory · Item Record · Supply In · Supply Out · Departments, Audit Log, Accounts and Settings. Encoders: Supply In only.
- **Paging and one-screen pages**: every table shows Rows per page (Settings, default 10) with a pager. Pages are compact enough to fit a 1366×768 laptop screen without scrolling; Overall Inventory (Items · Stock movements) and department pages (Stock · Recent deliveries) use tabs, and Audit Log changes sit on one line.
- **Search and filters on every table**: Overall Inventory (items and stock movements), department pages, Supply In, Supply Out, Departments, Accounts and the Audit Log each have a search box, filters for their main columns (stock level, price, unit, direction, supplier or department, user, status, role, dates), Clear filters and a "Showing X of Y" count. The Audit Log filters on the server (now also by type and action); the others filter the rows already loaded.
- **Settings** (admins only, last in the sidebar): low stock level, unit suggestions, default unit, recent deliveries on department pages, rows in history lists, minimum password length, and currency. Stored in a one-row `settings` table and applied everywhere right away; changes are recorded in the audit log. Every number shows comma thousands separators (1,000; ₱1,250.00).
- **Accounts** (admins only): add accounts (username, password, role), edit username, role or password, and deactivate or reactivate. A deactivated account can't sign in and its open session ends on its next request. Accounts are never deleted, so the audit history keeps their names. You can't deactivate yourself or remove your own admin role.
- **Master Dashboard design**: navy sidebar, search by name, code or user, LOW tag at or below the low stock level (Settings, default 10).
- **Audit log**: a database trigger records every add, edit and delete on items with the date and time, the user, the action, and the values before and after. Entries can't be edited or deleted. The admin-only page filters by date range, user and item, and shows the newest 500 entries.
- **Supply Out**: see the history of releases (stock is released from the Release stock popup, above). Only admins release stock from the app. Each release is saved in a `stock_movements` table, and a database trigger lowers the item's quantity. Quantities can't go below 0, so you can't release more than is in stock. Items with movements can't be deleted. Releases also appear in the audit log.
- **Departments** (admins only): add, rename, deactivate and reactivate the departments stock is released to. Supply Out lists active departments only. A department with releases can't be deleted, only deactivated, so the history always shows where stock went. Department changes are recorded in the audit log.
- **Department inventories** (admins only): the sidebar's Departments entry opens a list of active departments, each with its own inventory page. The page shows totals (items, low stock, last delivery), a searchable stock list grouped by Type (collapsible headings with product count, total stock and a low count; open by default up to 50 products, closed above; every match opens while searching), one row per product with its units side by side (LOW per unit), scrolling with pinned headings instead of pages, and recent deliveries. Stock is the department's balance in the stock ledger; releases count as received immediately.
- **Pricing** (the master inventory's main purpose): the owner (admin) sets a selling price for each unit of each item (₱450 per box, ₱10 per pc); encoders can see prices but not change them. One price per unit: changing it updates it everywhere, including every department's page; departments have no prices of their own. Unpriced units show a "Needs price" tag. Price changes are recorded in the audit log.
- **Units per item**: an item can come in several units (case, box, pc, kg…), each with its own price and stock. The central encoder only records the bulk unit stock arrived in; receiving in a unit the item doesn't have yet adds it. Admins link units in Edit item ("1 box = 50 pc"), which the LOW tag uses (it checks the largest unit, counting linked smaller ones). Units named in Settings' "Units that allow decimals" (kg, L, m…) accept quantities like 2.5; the rest are whole numbers.
- **Stock ledger**: every stock change is an entry (delivery, release, reversal) with lines that add to or take from a place (central or a department) in one unit. Database functions record each entry in one transaction, a trigger keeps per-place balances, and balances can never go below 0. Entries and lines can't be edited or deleted. `supabase/check-ledger.sql` checks it all without changing data; `supabase/migrate-units-ledger.sql` converted the earlier one-unit data.
- **Unit suggestions**: when adding a new item on Supply In, the Unit box fills in from the most similar saved item (2+ shared words), else a built-in starter list of common names across business types (bond paper → ream, rice → kg, cement → bag, …), else the default unit. A grey hint says where the guess came from. Saving an item with a different unit teaches it; typing a unit stops the guess. No setup.
- **Item Record** (admins): its own page listing every item, searched by product code, with Stock, Brand, Type and Added filters. Clicking a row opens the item's history: all of its deliveries, releases and reversals, newest first, with the stock left after each (worked back from today's quantity, so it always matches). Searchable, date-filtered and paged.
- **Reversals** (admins only): a mistaken delivery or release is undone with a Reverse button (Supply In, Supply Out, Item Record history) and a required reason, never edited or deleted. The reversal is an opposite movement: a database trigger copies the item, quantity and department from the original, each entry can be reversed once, and a reversal can't be reversed. The original shows a "Reversed" tag with the reason; Supply In/Out list only originals, Overall Inventory and History show both. Reversed releases leave the department's stock and delivery count. A delivery whose stock was already released can't be reversed until those releases are. No time limit.
- **Opening packs** (department staff and admins): an Open button on every row of a department page turns packs into the smaller unit they hold (−1 box, +50 pc) as one `open` ledger entry (`open_pack`). What 1 holds ("1 box = 50 pc") and the smaller unit's price are set by the admin at central in Edit item, before the stock is opened; until both are set, Open is greyed out and `open_pack` refuses, so pieces never reach a department unpriced. Departments never type contents. A short or damaged box records the count actually found, with a required note. Admins can change the contents later in Edit item; past openings keep the counts they recorded. Openings can be reversed by admins while the pieces are still there.
- **Ready to release**: central can release an item only when every unit has a price and every unit but the smallest says what it holds ("1 box = 20 pc"), so departments can sell and open whatever arrives (`item_setup_missing`, checked by `release_stock`). Supply Out greys these items and says what's missing; Overall Inventory lists them first with a "Not ready to release" filter, and the dashboard counts them. `supabase/migrate-drop-department-prices.sql` adds it and removes department prices from an existing database.
- **Brand and type** (encoders, in Add item): every item has a brand and a type ("Faber-Castell", "Dust-Free Eraser"), required on every item (a database rule; `supabase/cleanup-untyped-items.sql` deleted the items saved before brands and added it). Leaving the name box suggests both from the most similar saved item; both boxes offer saved values and fix spelling with Undo. Items with the same brand + type are one product: each unit name shares one price and one pack contents across them (database triggers copy an admin's change to the whole group, and new items joining a group take its settings, so later deliveries are ready at once). Departments see one row per brand + type (each unit's stock summed, Sell, Use and Open pick the unit when there are several); Sell and Use take from the oldest item first in one entry (`record_sale_fifo`), Open opens the oldest. Central keeps one item per product code. `supabase/migrate-brand-type.sql` adds it to an existing database.
- **Department history**: a department page's History tab lists everything that changed its stock (deliveries from central, openings, sales, use, reversals), with search, a What filter and dates. Central lists (Overall Inventory, Supply In/Out, Item Record) show central activity only.
- **Department sales and use** (department staff and admins): Sell and Use buttons on every row of a department page take stock out as a `sale` or `use` ledger entry (`record_sale`). A sale saves the unit's price at that moment on its line, so later price changes don't rewrite it, and History shows its amount; staff can't change the price, and an unpriced unit can't be sold. Use is for supplies the business uses up itself (no money). Admins undo either with Reverse. `supabase/migrate-sales.sql` adds it to an existing database.
- **Edit items** (admins only): name, product code, and per unit its price, what it contains and whether it allows decimals. An Add unit row adds a unit (such as the pc a box holds) with its price, and the same save can set "1 box = 50 pc" to it. Stock can't be edited; it changes only through deliveries, releases and reversals.

## Next (optional, in priority order)

From a business-owner review of the app. These are optional jobs, not commitments: pick them up in any order, but this is the order that unblocks day-to-day use soonest.

### 3. Per-item reorder levels

- Each item has its own low-stock level; the LOW tag uses it instead of the one low stock level in Settings.

### 4. User management (admin)

- Change your own password while signed in (admins can already set anyone's password on the Accounts page).

### 5. Printable release slip

- A printable release slip the receiving business signs.

### 6. Department reports and CSV export

- Per-department release reports (what each department received, by date range).
- Export to CSV.

### 7. What department staff do (logins are done)

The departments are the client's businesses, each running its own minor inventory inside this app. Their staff can sign in and view their department; next they act on it.

- Confirm receipt of a release, so stock lost in transit shows up.

### 8. Stock-count adjustments

- Admin-only adjustment movement with a required reason, so differences found in a physical count are on record.

## Later

- Dashboard sorting (e.g. by quantity) and a summary: low-stock items first, this week's ins and outs.
- Audit log item filter that also matches stock movements (it searches item names, which movement entries don't store).
- Audit log paging past the newest 500 entries.
- Custom email sender (SMTP) so reset emails aren't limited by Supabase's built-in email limits.

## Open questions

- Should items have a category? (Per-item low-stock level: yes, see Next #3.)
