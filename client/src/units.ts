// Unit maths for items that come in several units ("1 case = 20 box", "1 box = 50 pc"). No React, so the
// self-check (units.check.ts) can run it with plain Node.

export type UnitLike = { id: string; name: string; contains: number | null; contains_unit_id: string | null; price: number | null; stock: number; created_at: string }
type ItemLike = { units: UnitLike[] }

// "1,250.5": commas, up to 3 decimals, no trailing zeros.
export const qty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 })

// How many of its chain's smallest unit one unit holds (case = 1,000 when case → 20 box → 50 pc), and that smallest
// unit's id. Units not linked to anything are their own chain of size 1.
function size(units: UnitLike[], unit: UnitLike) {
  let n = 1
  let at: UnitLike | undefined = unit
  for (let steps = 0; at?.contains_unit_id && steps < units.length; steps++) {
    n *= at.contains ?? 1
    at = units.find((u) => u.id === at!.contains_unit_id)
  }
  return { n, base: at?.id ?? unit.id }
}

// Largest first (case, box, pc); unlinked units after, oldest first.
export const ordered = <U extends UnitLike>(units: U[]) =>
  [...units].sort((a, b) => size(units, b).n - size(units, a).n || a.created_at.localeCompare(b.created_at))

// Stock counted in `unit`, including linked smaller and bigger units of the same chain (35 pc = 0.7 box).
export function stockIn(units: UnitLike[], unit: UnitLike) {
  const target = size(units, unit)
  return units.reduce((sum, u) => {
    const s = size(units, u)
    return s.base === target.base ? sum + (u.stock * s.n) / target.n : sum
  }, 0)
}

// LOW: the stock of the item's largest unit (with linked smaller units counted in) is at or below the level.
export function isLow(item: ItemLike, level: number) {
  const main = ordered(item.units)[0]
  return !!main && stockIn(item.units, main) <= level
}

export const inStock = (item: ItemLike) => item.units.some((u) => u.stock > 0)
export const needsPrice = (item: ItemLike) => item.units.some((u) => u.price === null)

// "2 case · 4 box", or "0 box" when there's no stock.
export function stockText(item: ItemLike) {
  const units = ordered(item.units)
  const parts = units.filter((u) => u.stock > 0).map((u) => `${qty(u.stock)} ${u.name}`)
  return parts.length ? parts.join(' · ') : `0 ${units[0]?.name ?? ''}`.trim()
}

// The item with one unit's stock changed by `delta` (after a delivery, release or reversal).
export const adjust = <I extends ItemLike>(item: I, unitId: string, delta: number): I =>
  ({ ...item, units: item.units.map((u) => (u.id === unitId ? { ...u, stock: u.stock + delta } : u)) })
