// Self-check for guessUnit. Run: node client/src/unitGuess.check.ts
import { guessUnit } from './unitGuess.ts'

const cases: [name: string, items: { name: string; unit: string }[], want: string | null][] = [
  ['Long bond paper', [{ name: 'Short bond paper', unit: 'ream' }], 'ream'],
  ['Long bond paper', [{ name: 'Short bond paper', unit: 'pack' }], 'pack'], // a saved correction beats the starter list
  ['Bear Brand 150g', [{ name: 'Bear Brand 33g', unit: 'sachet' }], 'sachet'],
  ['Bear Brand 33g twin', [{ name: 'Bear Brand 33g', unit: 'sachet' }, { name: 'Bear Brand 150g', unit: 'pack' }], 'sachet'],
  ['Red ballpen', [{ name: 'Red folder', unit: 'set' }], 'pcs'], // one shared word loses to the starter list
  ['Ball pen black', [], 'pcs'],
  ['Pencil', [], 'pcs'],
  ['Cooking oil 1L', [], 'L'],
  ['Oil filter', [], 'pcs'],
  ['engine oil 750ml', [], 'bottle'],
  ['Eggs (large)', [], 'tray'],
  ['Xyz gadget', [], null],
  ['Xyz gadget blue', [{ name: 'Abc gadget', unit: 'set' }], 'set'], // weak match when nothing else fits
  ['', [], null],
]

let failed = 0
for (const [name, items, want] of cases) {
  const got = guessUnit(name, items)?.unit ?? null
  if (got !== want) {
    failed++
    console.error(`FAIL "${name}": got ${got}, want ${want}`)
  }
}
if (failed) throw new Error(`${failed} of ${cases.length} cases failed`)
console.log(`All ${cases.length} unit guess cases pass.`)
