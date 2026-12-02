// Department stock health for the Master Dashboard cards: the share of a department's products that are LOW, put in a band
// by the three limits in Settings. No React, so health.check.ts runs it with plain Node.
export type Health = 'none' | 'good' | 'watch' | 'warn' | 'critical'
export type Limits = { health_watch_pct: number; health_warn_pct: number; health_critical_pct: number }

// Whole percent of products that are LOW (rounded down, so 89.9% doesn't look like 90%); null when there are no products.
export const lowShare = (low: number, products: number) => (products > 0 ? Math.floor((low / products) * 100) : null)

export function healthOf(low: number, products: number, limits: Limits): Health {
  const share = lowShare(low, products)
  if (share === null) return 'none'
  if (share >= limits.health_critical_pct) return 'critical'
  if (share >= limits.health_warn_pct) return 'warn'
  if (share >= limits.health_watch_pct) return 'watch'
  return 'good'
}
