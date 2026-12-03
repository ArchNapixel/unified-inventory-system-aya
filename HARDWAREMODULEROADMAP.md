# Hardware module roadmap

The client's hardware store as a department module (`hardware`). Started 2026-12-03.

Guiding rule: **easier than paper, not just digital.** Every task takes staff as few steps as possible: one tap with
sensible defaults, no extra fields or confirmations the store didn't ask for. Hardware builds its own features where that
fits better; it doesn't have to reuse other modules' (see CLAUDE.md).

## What the store needs

- Thousands of small products in many sizes (nails, screws, pipes, fittings), sold by the piece, box, kilo or meter.
- Bulk and long goods cut or weighed at the counter (wire from a roll, nails by the kilo).
- Power tools and equipment with serial numbers and warranties.
- Breakage and defects: cracked tiles, dented cans, torn sacks, tools dead on arrival or returned by customers.
- Tiles and paint where the shade or batch must match within one customer's order.
- Customers who pay now and pick up later, often in several trips (cement, rebar, hollow blocks).

## Decisions

| Topic | Decision |
|---|---|
| Sizes and variants | The size goes in the type: "Common Nail 2 in", "PVC Pipe ¾ in". Catalog categories ("Nails", "PVC Pipes") group them. No separate size field. |
| Pricing | One central price per unit, set by the owner. **No price tiers** (retail, contractor, wholesale). |
| Selling by length or weight | Uses the existing decimal units (m, ft, kg) and pack contents ("1 roll holds 100 m"). |
| Sell list | Hardware has **its own** sell list, with serial items, lots, pick-up later and defective returns in it. |
| Defects | Hardware's **own Defects table**. Stock moves there from the shelf or from a customer return. |
| Lots | Hardware's **own lots** (tile shade, paint batch), with no expiry dates. Pharmacy's lots aren't reused. |
| Pay now, pick up later | Built: **For pick-up**. |
| Settings | Settings per department: Hardware can have its own limits without changing the other businesses. |

## Ruled out (for now)

- Locations, bins or aisles, and counting by location.
- Remnants and offcuts (short leftover pieces of wire or rebar).
- Quantity estimator (wall area → blocks, cement and sand).
- Price tiers, credit accounts (utang), quotations, delivery orders, tool rental, kits and bundles, BIR receipts and VAT.
- Expiry dates for cement, sealants and paint.

## Phases

Progress: ✅ done · 🟡 database and server done, screen not built yet · ⬜ not started. Database work is tested in
`supabase/check-hardware.sql` (runs on a fresh schema and on the migration).

### ✅ Phase 0: Settings per department (affects every module)
- `department_settings` table: one optional row per department. Any value left empty uses the global Settings, so School
  Supplies and Pharmacy keep working exactly as before.
- Values a department can override: low stock level, largest quantity per entry, minutes staff can undo their own
  entries, and days a sale can be dated back.
- Hardware's own values: the list of defect reasons, and the days before a pick-up counts as waiting long.
- The Settings page gets a section per department. A blank field shows the global value it falls back to.
- The highest price stays global: the owner sets a price once at central, before the item belongs to any department.

### ✅ Phase 1: The module and its own Sell
- `client/src/modules/hardware/`, plus a seed migration for a `hardware` row with the `serials` consideration.
- Stock, Catalog, Requests and History come from the shared department page. Hardware swaps in its own Sell and adds
  its own tabs and row actions.
- Hardware Sell (one list per customer, kept in the browser like the other modules):
  - Serial items go on the list like anything else: tick the serial numbers on the line.
  - When a product has more than one lot in stock, the line asks which lot. Otherwise it doesn't ask.
  - Sell, Use and Return. A returned line can be ticked **Defective**, and it goes straight to Defects, not back on
    the shelf. A returned serial item is found by typing or scanning its serial number.
  - **Customer picks up later** on a sale: customer's name (phone optional). See Phase 4.

### ✅ Phase 2: Defects
- ✅ Stock row ⋮ → **Mark defective**: quantity (or serial numbers) and a reason picked from Settings' list (picked for you
  when the list has one). Asks which lot only when the row has more than one, as Sell does; "No lot" takes only stock
  without a lot (`migrate-hardware-defect-no-lot.sql`). The stock leaves the shelf and waits in Defects; Undo on the message.
- ✅ Defects tab: what's waiting, where it came from (shelf or customer return), reason, who, when, and its value at
  today's price. Search bar and filters (status, from, reason, who, date); opens on Waiting.
- ✅ Each defect ends one of three ways, each one tap: **Write off**, **Back to supplier**, or **Repaired** (the stock
  comes back to the shelf, with its lot). A closed defect can be reopened. Undo on the message reverses either.
- ✅ In the ledger: a `defect` entry takes the stock off and a `repair` entry brings it back, so History, counts and Undo
  all stay right.
- Not yet tried in a running app.

### 🟡 Phase 3: Hardware's own lots
- 🟡 Stock row ⋮ → **Set lot**: give some or all of the stock a lot (shade or batch), or change it. A `lot` entry in the
  ledger, which can be undone.
- ✅ Sell asks which lot only when there's more than one. One line comes from one lot, so a customer never gets mixed shades.
- ✅ Stock arrives without a lot (central records none). Staff set it on the shelf when they need to.

### 🟡 Phase 4: For pick-up (paid now, picked up later)
- ✅ The sale is recorded when the customer pays, at that day's price. The stock is taken off the record then, because it
  belongs to the customer.
- 🟡 The For pick-up tab lists who has what waiting. **Picked up** on a line records each trip (all of it, or part). Its
  Undo is on the message.
- 🟡 Anything unclaimed longer than Settings' days gets a "Waiting long" tag.
- ⬜ Count reminds staff not to count the goods waiting for pick-up, since they're still in the store but already sold.
- ✅ Undoing the sale removes its pick-up lines. Undoing a sale that was already partly picked up is refused.

## Open questions (defaults in use until answered)

1. **Back to supplier**: Hardware sends defects back itself and only records it (default). Central has no path back to a supplier.
2. **For pick-up payments**: always paid in full up front (default). Deposits would make this a payments feature.
3. **When lots are set**: at Hardware, on the shelf (default), not at central's Supply In.

## Later ideas (not planned)

- Defect totals on the Master Dashboard.
- Warranty lookup by serial number (when it was sold).
- Printable pick-up slip for the customer.
