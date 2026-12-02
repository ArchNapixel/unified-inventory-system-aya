// Self-check for receive.ts. Run: node client/src/receive.check.ts
import { lineProblems, maxReceiveLines, type LineInput, type Problems } from './receive.ts'

const limits = { max_quantity: 1000, max_contents: 500, max_code_length: 10 }
const ok: LineInput = { code: 'E1', name: 'Eraser', brand: 'Faber', type: 'Eraser', unit: 'box', quantity: '5', decimals: false, packAsked: true, holds: '', inner: 'pcs', loops: false, serials: null, queued: [] }

let failed = 0
const check = (label: string, got: Problems, want: Problems) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }
}
const run = (over: Partial<LineInput>, tried = false, lines = 0) => lineProblems({ ...ok, ...over }, limits, tried, lines)

check('a good line', run({}, true), {})
check('a fresh form is not red', run({ code: '', name: '', brand: '', type: '', quantity: '' }), {})
check('empty boxes once tried', run({ code: ' ', name: '', brand: '', type: '', unit: '', quantity: '' }, true),
  { code: 'Enter the product code.', name: 'Enter the item name.', brand: 'Enter the brand.', type: 'Enter the type.', unit: 'Enter the unit.', quantity: 'Enter a quantity.' })
check('code already listed in this unit, any case', run({ code: ' e1 ', unit: 'Box', queued: ['E1|box'] }), { code: 'E1 in Box is already on this delivery. Remove that line first to change it.' })
check('same code in another unit is fine', run({ code: 'E1', unit: 'pcs', queued: ['E1|box'] }), {})
check('quantity zero', run({ quantity: '0' }), { quantity: 'Enter a quantity above 0.' })
check('quantity negative', run({ quantity: '-2' }), { quantity: 'Enter a quantity above 0.' })
check('quantity at the max', run({ quantity: '1000' }), {})
check('quantity over the max', run({ quantity: '1001' }), { quantity: 'Enter a quantity up to 1,000.' })
check('whole units only', run({ quantity: '2.5' }), { quantity: 'box can’t be split. Enter a whole number.' })
check('decimals allowed', run({ quantity: '2.5', decimals: true }), {})
check('too many places', run({ quantity: '0.0004', decimals: true }), { quantity: 'Use at most 3 decimal places.' })
check('contents blank are skipped', run({ holds: '', inner: '' }, true), {})
check('contents need the smaller unit', run({ holds: '20', inner: '' }), {})
check('contents need the smaller unit, tried', run({ holds: '20', inner: '' }, true), { inner: 'Enter the smaller unit.' })
check('contents zero', run({ holds: '0' }), { holds: 'Enter how many are in 1 box, above 0.' })
check('contents over the max', run({ holds: '501' }), { holds: 'Enter up to 500.' })
check('a box can’t hold itself', run({ holds: '2', inner: 'BOX' }), { inner: 'A box can’t hold itself. Enter the smaller unit inside it.' })
check('contents that loop back', run({ holds: '2', inner: 'pcs', loops: true }), { inner: 'A box can’t hold a pcs: a pcs already holds a box.' })
check('known contents are not checked', run({ packAsked: false, holds: '0', inner: 'box' }), {})
check('serials follow their count', run({ serials: ['A', 'B'], quantity: '' }, true), {})
check('serial twice', run({ serials: ['a1', 'B', 'A1'] }), { serials: 'Serial number A1 is listed twice.' })
check('serial too long', run({ serials: ['12345678901'] }), { serials: 'Keep a serial number to 10 characters or fewer.' })
check('serials needed once tried', run({ serials: [] }, true), { serials: 'Enter at least one serial number.' })
check('too many serials', run({ serials: Array.from({ length: 1001 }, (_, n) => `S${n}`) }), { quantity: 'Enter a quantity up to 1,000.' })
check('delivery full', run({}, false, maxReceiveLines), { line: 'A delivery can have up to 500 lines. Save this one and enter the rest after.' })

if (failed) throw new Error(`${failed} check(s) failed`)
console.log('receive.ts: all checks passed')
