// Self-check for hwSell.ts. Run: node src/modules/hardware/hwSell.check.ts (in client/)
// No node:assert: the client has no Node types (tsc -b checks this file too).
const assert = {
  equal: (got: unknown, want: unknown, label = '') => { if (got !== want) throw new Error(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) },
  deepEqual: (got: unknown, want: unknown, label = '') => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) },
}
import { addOne, asksLot, lineProblem, lineReady, listTotal, lotsOf, missing, newLine, noLot, toRequest, typedSerials, type HwRow } from './hwSell.ts'

const tiles: HwRow = { key: 't', unit: 'box', stock: 10, price: 500, decimals: false, serial: false, lots: lotsOf([{ lot_no: 'A', quantity: 6 }, { lot_no: null, quantity: 1 }, { lot_no: 'B', quantity: 3 }]) }
const nails: HwRow = { key: 'n', unit: 'kg', stock: 20, price: 80, decimals: true, serial: false, lots: lotsOf([{ lot_no: null, quantity: 20 }]) }
const drill: HwRow = { key: 'd', unit: 'unit', stock: 2, price: 3500, decimals: false, serial: true, lots: [] }

assert.deepEqual(tiles.lots.map((l) => l.lot), [null, 'A', 'B'], 'lots sorted, no lot first')
assert.equal(asksLot(tiles, 'sale'), true, 'several lots: asks')
assert.equal(asksLot(nails, 'sale'), false, 'one lot: never asks')
assert.equal(asksLot(tiles, 'return'), false, 'returns never ask')

const line = { ...newLine('t', false), quantity: '4' }
assert.equal(lineReady(tiles, line, 'sale'), false, 'no lot chosen yet')
assert.equal(missing(tiles, line, 'sale'), 'choose the lot')
assert.equal(lineProblem(tiles, { ...line, lot: 'B' }, 'sale', 1000), 'Only 3 box here in this lot.')
assert.equal(lineProblem(tiles, { ...line, lot: 'A' }, 'sale', 1000), null)
assert.equal(lineReady(tiles, { ...line, lot: 'A' }, 'sale'), true)
assert.deepEqual(toRequest({ unit_ids: ['u1'] }, tiles, { ...line, lot: noLot, quantity: '1' }, 'sale'), { unit_ids: ['u1'], quantity: 1, no_lot: true })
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
