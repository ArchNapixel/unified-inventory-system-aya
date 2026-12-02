// Self-check for units.ts. Run: node client/src/units.check.ts
import { adjust, missingSetup, ordered, restockQty, stockText, type UnitLike } from './units.ts'

const unit = (id: string, stock: number, contains: number | null = null, inner: string | null = null, created_at = '2026-01-01'): UnitLike =>
  ({ id, name: id, contains, contains_unit_id: inner, price: 1, stock, created_at })

let failed = 0
const check = (label: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }
}

// pc is added first (oldest), but case → box → pc still orders largest first.
const pen = { units: [unit('pc', 35, null, null, '2026-01-01'), unit('box', 3, 50, 'pc', '2026-01-02'), unit('case', 1, 20, 'box', '2026-01-03')] }
check('largest first', ordered(pen.units).map((u) => u.id), ['case', 'box', 'pc'])
check('stock text', stockText(pen), '1 case · 3 box · 35 pc')

// Unlinked units are their own chain: a new "sack" doesn't count toward box.
const mixed = { units: [unit('box', 2), unit('sack', 9, null, null, '2026-02-01')] }
check('unlinked after linked, oldest first', ordered(mixed.units).map((u) => u.id), ['box', 'sack'])

check('no stock shows 0 in the largest unit', stockText({ units: [unit('pc', 0), unit('box', 0, 50, 'pc')] }), '0 box')
check('decimals and commas', stockText({ units: [{ ...unit('kg', 1250.5), name: 'kg' }] }), '1,250.5 kg')
check('adjust one unit', adjust(pen, 'box', -2).units.map((u) => u.stock), [35, 1, 1])

// Ready to release: every unit priced, and every unit but the newest without contents says what it holds.
check('linked and priced chain is ready', missingSetup(pen), [])
check('one priced unit is ready', missingSetup({ units: [unit('box', 5)] }), [])
check('unpriced and unlinked units are named', missingSetup({ units: [unit('box', 5), { ...unit('pc', 0, null, null, '2026-02-01'), price: null }] }),
  ['the price of pc', 'what 1 box holds'])

// Suggested restock: back above the reorder level, capped by what's available.
check('low: back above the level', restockQty(3, 10, 100), 8)
check('at the level counts as low', restockQty(10, 10, 100), 1)
check('above the level: nothing', restockQty(11, 10, 100), null)
check('empty', restockQty(0, 10, 100), 11)
check('capped by stock', restockQty(0, 10, 4), 4)
check('nothing available', restockQty(0, 10, 0), null)
check('decimal level rounds up', restockQty(2.5, 5, 100), 4)

if (failed) throw new Error(`${failed} unit checks failed`)
console.log('All unit checks pass.')
