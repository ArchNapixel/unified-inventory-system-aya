// Self-check for hwSell.ts. Run: node src/modules/hardware/hwSell.check.ts (in client/)
// No node:assert: the client has no Node types (tsc -b checks this file too).
const assert = {
  equal: (got: unknown, want: unknown, label = '') => { if (got !== want) throw new Error(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) },
  deepEqual: (got: unknown, want: unknown, label = '') => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) },
}
import { addOne, lineProblem, lineReady, listTotal, missing, newLine, toRequest, typedSerials, type HwRow } from './hwSell.ts'

const tiles: HwRow = { key: 't', unit: 'box', stock: 10, price: 500, decimals: false, serial: false }
const nails: HwRow = { key: 'n', unit: 'kg', stock: 20, price: 80, decimals: true, serial: false }
const drill: HwRow = { key: 'd', unit: 'unit', stock: 2, price: 3500, decimals: false, serial: true }

const line = { ...newLine('t', false), quantity: '4' }
assert.equal(lineReady(tiles, line, 'sale'), true, 'a quantity is all a line needs')
assert.equal(missing(tiles, { ...line, quantity: '' }, 'sale'), 'enter a quantity')
assert.equal(lineProblem(tiles, { ...line, quantity: '11' }, 'sale', 1000), 'Only 10 box here.')
assert.equal(lineProblem(tiles, { ...line, quantity: '11' }, 'return', 1000), null, 'a return isn’t capped by stock')
assert.deepEqual(toRequest({ unit_ids: ['u1'] }, tiles, line, 'sale'), { unit_ids: ['u1'], quantity: 4 })
assert.deepEqual(toRequest({ unit_ids: ['u1'] }, nails, { ...newLine('n', false), quantity: '2.5' }, 'sale'), { unit_ids: ['u1'], quantity: 2.5 })
assert.equal(lineProblem(nails, { ...newLine('n', false), quantity: '2.5' }, 'sale', 1000), null, 'kg allows decimals')

// Serial items: counted by serial; a return takes typed serial numbers.
const dl = newLine('d', true)
assert.equal(lineReady(drill, dl, 'sale'), false, 'no serials chosen')
assert.equal(listTotal([{ ...dl, serials: ['s1', 's2'] }], new Map([['d', drill]]), 'sale'), 7000, 'two drills')
assert.deepEqual(typedSerials(' sn-1, SN-1  sn-2 '), ['SN-1', 'SN-2'])
assert.deepEqual(toRequest({ unit_ids: ['u2'] }, drill, { ...dl, typed: 'sn-1 ', defective: true, reason: 'Dead' }, 'return'), { unit_ids: ['u2'], serials: ['SN-1'], defective: true, reason: 'Dead' })
assert.equal(lineReady(drill, { ...dl, typed: 'sn-1', defective: true }, 'return'), false, 'a defective return needs its reason')
assert.equal(lineReady(drill, { ...dl, serials: ['s1'] }, 'return'), false, 'a return counts typed serials, not chosen ones')
assert.deepEqual(addOne([dl], 'd', true), [dl], 'scanning a serial item again adds nothing')
assert.equal(addOne([line], 't', false)[0].quantity, '5', 'scanning again adds one')

console.log('hwSell checks pass.')
