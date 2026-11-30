// Self-check for units.ts. Run: node client/src/units.check.ts
import { adjust, missingSetup, ordered, stockText, type UnitLike } from './units.ts'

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
check('missing brand comes first', missingSetup({ brand: 'Pilot', type: null, units: [unit('box', 5)] }), ['the brand and type'])
check('brand and type set is ready', missingSetup({ brand: 'Pilot', type: 'Gel Pen', units: [unit('box', 5)] }), [])

if (failed) throw new Error(`${failed} unit checks failed`)
console.log('All unit checks pass.')
