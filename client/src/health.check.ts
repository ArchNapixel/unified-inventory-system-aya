// Self-check for health.ts. Run: node client/src/health.check.ts
import { healthOf, lowShare } from './health.ts'

let failed = 0
const check = (label: string, got: unknown, want: unknown) => {
  if (got !== want) {
    failed++
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }
}
const limits = { health_watch_pct: 50, health_warn_pct: 70, health_critical_pct: 90 }

check('no products', healthOf(0, 0, limits), 'none')
check('no low', healthOf(0, 10, limits), 'good')
check('49%', healthOf(49, 100, limits), 'good')
check('50%', healthOf(50, 100, limits), 'watch')
check('69%', healthOf(69, 100, limits), 'watch')
check('70%', healthOf(70, 100, limits), 'warn')
check('89%', healthOf(89, 100, limits), 'warn')
check('89.9% rounds down', healthOf(899, 1000, limits), 'warn')
check('90%', healthOf(90, 100, limits), 'critical')
check('all low', healthOf(5, 5, limits), 'critical')
check('limits come from settings', healthOf(30, 100, { health_watch_pct: 20, health_warn_pct: 30, health_critical_pct: 40 }), 'warn')
check('share', lowShare(1, 3), 33)

if (failed) throw new Error(`${failed} health checks failed`)
console.log('All health checks pass.')
