// Self-check for sellList.ts. Run: node client/src/modules/school-supplies/sellList.check.ts
import { addOne, inReach, lineProblem, listTotal, type SellRow } from './sellList.ts'

let failed = 0
const check = (label: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }
}

const pcs: SellRow = { key: 'a', unit: 'pcs', stock: 1200, price: 12.5, decimals: false }
const free: SellRow = { key: 'b', unit: 'box', stock: 3, price: null, decimals: false }

check('fine', lineProblem(pcs, '5', 'sale', 1000), null)
check('blank is not red', lineProblem(pcs, '', 'sale', 1000), null)
check('gone', lineProblem(undefined, '1', 'sale', 1000), 'No longer listed here. Remove it.')
check('sold out', lineProblem({ ...pcs, stock: 0 }, '1', 'sale', 1000), 'No longer in stock here. Remove it.')
check('return needs no stock', lineProblem({ ...pcs, stock: 0 }, '3', 'return', 1000), null)
check('return above stock is fine', lineProblem(pcs, '1300', 'return', 5000), null)
check('return of unpriced is fine', lineProblem(free, '1', 'return', 1000), null)
check('return keeps the max', lineProblem(pcs, '1001', 'return', 1000), 'Up to 1,000 at a time (Settings).')
check('loose only', inReach(7, null), 7)
check('loose plus packs', inReach(7, { contains: 50, quantity: 2 }), 107)
check('packs only', inReach(0, { contains: 12, quantity: 3 }), 36)
check('zero', lineProblem(pcs, '0', 'sale', 1000), 'Enter a quantity above 0.')
check('whole only', lineProblem(pcs, '1.5', 'sale', 1000), 'pcs can’t be split. Enter a whole number.')
check('over stock', lineProblem(pcs, '1201', 'sale', 5000), 'Only 1,200 pcs here.')
check('over the max', lineProblem(pcs, '1001', 'sale', 1000), 'Up to 1,000 at a time (Settings).')
check('unpriced sale', lineProblem(free, '1', 'sale', 1000), 'No price yet, so it can’t be sold. Remove it.')
check('unpriced use is fine', lineProblem(free, '1', 'use', 1000), null)

const rows = new Map([[pcs.key, pcs], [free.key, free]])
check('total', listTotal([{ key: 'a', quantity: '4' }, { key: 'b', quantity: '2' }, { key: 'a', quantity: '' }], rows), 50)

check('add new', addOne([], 'a'), [{ key: 'a', quantity: '1' }])
check('add again adds 1', addOne([{ key: 'a', quantity: '4' }, { key: 'b', quantity: '1' }], 'a'), [{ key: 'a', quantity: '5' }, { key: 'b', quantity: '1' }])
check('add to blank', addOne([{ key: 'a', quantity: '' }], 'a'), [{ key: 'a', quantity: '1' }])

if (failed) throw new Error(`${failed} sell list checks failed`)
console.log('All sell list checks pass.')
