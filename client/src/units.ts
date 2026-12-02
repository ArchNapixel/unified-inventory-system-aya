// Unit maths for items that come in several units ("1 case = 20 box", "1 box = 50 pc"). No React, so the
// self-check (units.check.ts) can run it with plain Node.

export type UnitLike = { id: string; name: string; contains: number | null; contains_unit_id: string | null; price: number | null; stock: number; created_at: string }
type ItemLike = { units: UnitLike[] }

// "1,250.5": commas, up to 3 decimals, no trailing zeros.
export const qty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 })

// How many of its chain's smallest unit one unit holds (case = 1,000 when case → 20 box → 50 pc).
// Units not linked to anything are their own chain of size 1.
function size(units: UnitLike[], unit: UnitLike) {
  let n = 1
  let at: UnitLike | undefined = unit
  for (let steps = 0; at?.contains_unit_id && steps < units.length; steps++) {
    n *= at.contains ?? 1
    at = units.find((u) => u.id === at!.contains_unit_id)
  }
  return n
}

// Largest first (case, box, pc); unlinked units after, oldest first.
export const ordered = <U extends UnitLike>(units: U[]) =>
  [...units].sort((a, b) => size(units, b) - size(units, a) || a.created_at.localeCompare(b.created_at))

export const inStock = (item: ItemLike) => item.units.some((u) => u.stock > 0)
export const needsPrice = (item: ItemLike) => item.units.some((u) => u.price === null)

// What an item's setup is missing ("the price of pc", "what 1 box holds"); empty = done. Every unit needs a price, and
// every unit but the newest one without contents (usually the smaller unit) needs what it holds. Central releases a unit
// once it has a price (release_stock); a pack opens once its contents and the smaller unit's price are set (open_pack).
export function missingSetup(item: ItemLike) {
  const byAge = [...item.units].sort((a, b) => a.created_at.localeCompare(b.created_at))
  return [
    ...byAge.filter((u) => u.price === null).map((u) => `the price of ${u.name}`),
    ...byAge.filter((u) => !u.contains_unit_id).slice(0, -1).map((u) => `what 1 ${u.name} holds`),
  ]
}
export const isReady = (item: ItemLike) => missingSetup(item).length === 0

// How much to send a place that has `have` of a product with reorder level `level`: enough to get back above the
// level (level − have + 1), never more than `available`. null when it isn't at or under its level.
export function restockQty(have: number, level: number, available: number) {
  const need = Math.ceil(level - have + 1)
  return have > level || need <= 0 || available <= 0 ? null : Math.min(need, available)
}

// "2 case · 4 box", or "0 box" when there's no stock.
export function stockText(item: ItemLike) {
  const units = ordered(item.units)
  const parts = units.filter((u) => u.stock > 0).map((u) => `${qty(u.stock)} ${u.name}`)
  return parts.length ? parts.join(' · ') : `0 ${units[0]?.name ?? ''}`.trim()
}

// The item with one unit's stock changed by `delta` (after a delivery, release or reversal).
export const adjust = <I extends ItemLike>(item: I, unitId: string, delta: number): I =>
  ({ ...item, units: item.units.map((u) => (u.id === unitId ? { ...u, stock: u.stock + delta } : u)) })
