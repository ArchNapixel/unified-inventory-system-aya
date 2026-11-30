// Self-check for spelling.ts. Run: node client/src/spelling.check.ts
import { correct, titleCase } from './spelling.ts'

const cases: [typed: string, items: string[], want: string][] = [
  ['pilot permanant markr', [], 'Pilot Permanent Marker'],
  ['gel pne', ['Gel Pen'], 'Gel Pen'], // whole name one swap away from a saved item
  ['Red Pen', ['Red Pan'], 'Red Pen'], // every word known: a real new item, not a typo
  ['fabr castel pencil', ['Faber Castell Eraser'], 'Faber Castell Pencil'], // learned from a saved item
  ['pne', [], 'Pne'], // short words untouched
  ['750mll bottle', [], '750mll Bottle'], // digits untouched
  ['PVCC pipe', [], 'PVCC Pipe'], // acronyms untouched
  ['carx', ['Cart', 'Card'], 'Carx'], // two equally close: untouched
  ['markers', [], 'Markers'], // plural of a known word
  ['zzyzx', [], 'Zzyzx'], // never seen: kept
  ['ball-pen (blue) a4 children\'s iPhone', [], 'Ball-Pen (Blue) A4 Children\'s IPhone'],
]

let failed = 0
for (const [typed, items, want] of cases) {
  const got = titleCase(correct(typed, items).text)
  if (got !== want) {
    failed++
    console.error(`FAIL "${typed}": got "${got}", want "${want}"`)
  }
}
const changes = correct('pilot permanant markr', []).changes.map((c) => `${c.from}→${c.to}`).join(', ')
if (changes !== 'permanant→permanent, markr→marker') { failed++; console.error(`FAIL changes: ${changes}`) }
if (failed) throw new Error(`${failed} spelling checks failed`)
console.log(`All ${cases.length + 1} spelling checks pass.`)
