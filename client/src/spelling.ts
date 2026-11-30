// Fixes typos in an item name against the words the inventory already knows: every saved item's name plus a starter
// list. No React, so the self-check (spelling.check.ts) can run it with plain Node. The form shows each fix with Undo.
import { starterWords } from './unitGuess.ts'

// Common words in item names beyond the unit-guess keywords. The inventory's own names teach it the rest.
const extra = `permanent whiteboard refill black blue red green yellow white orange pink violet purple brown gray grey
  small medium large long short big mini jumbo thin thick plastic metal steel wood wooden glass rubber clear
  liquid powder spray stick roll sheet heavy duty assorted colored correction highlighter sharpener calculator
  battery charger cable extension keyboard mouse printer cartridge toner stamp pad clip binder fastener`.split(/\s+/)

const word = /[\p{L}\p{N}'’]+/gu

// Title Case that keeps the rest of each word as typed (PVC, iPhone, 750ml): the first letter after a space or
// punctuation is capitalized. The database trigger (normalize_item in schema.sql) applies the same rule on every save.
export const titleCase = (s: string) => s.replace(/(?<![\p{L}\p{N}'’])\p{L}/gu, (c) => c.toUpperCase())

// Edits needed to turn a into b; swapping two neighbouring letters counts as one ("pne" → "pen").
function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

// The one known spelling within 1 edit (2 for words of 8+ letters); null when none, or when two are equally close.
function closest(typed: string, known: Iterable<string>) {
  const limit = typed.length >= 8 ? 2 : 1
  let best = limit + 1
  let found: string[] = []
  for (const k of known) {
    if (Math.abs(k.length - typed.length) > limit) continue
    const d = distance(typed, k)
    if (d < best) [best, found] = [d, [k]]
    else if (d === best) found.push(k)
  }
  return found.length === 1 ? found[0] : null
}

export type Change = { from: string; to: string }

// ponytail: compares each unknown word with every known word on blur; fine for tens of thousands of words.
export function correct(name: string, itemNames: string[]): { text: string; changes: Change[] } {
  // lowercase → spelling to use; saved items override the starter list's lowercase.
  const words = new Map<string, string>()
  for (const w of [...starterWords, ...extra]) words.set(w, w)
  for (const n of itemNames) for (const w of n.match(word) ?? []) words.set(w.toLowerCase(), w)
  // Plurals of known words count as known, so "markers" never becomes "marker".
  const known = (w: string) => words.has(w) || words.has(w + 's') || (w.endsWith('s') && words.has(w.slice(0, -1))) || (w.endsWith('es') && words.has(w.slice(0, -2)))

  // A whole name one typo away from exactly one saved item becomes that item's name, short words included
  // ("gel pne" → "Gel Pen"), but only when it has a word the inventory doesn't know.
  const typed = name.trim().replace(/\s+/g, ' ')
  if ((typed.match(word) ?? []).some((w) => !/\d/.test(w) && !known(w.toLowerCase()))) {
    const byLower = new Map(itemNames.map((n) => [n.toLowerCase(), n]))
    const match = closest(typed.toLowerCase(), byLower.keys())
    if (match) return { text: byLower.get(match)!, changes: [{ from: typed, to: byLower.get(match)! }] }
  }

  // Otherwise word by word, leaving alone short words, words with digits (750ml, A4), acronyms (PVC) and known words.
  const changes: Change[] = []
  const text = name.replace(word, (w) => {
    const lower = w.toLowerCase()
    if (w.length <= 3 || /\d/.test(w) || w === w.toUpperCase() || known(lower)) return w
    const fix = closest(lower, words.keys())
    if (!fix) return w
    changes.push({ from: w, to: words.get(fix)! })
    return words.get(fix)!
  })
  return { text, changes }
}
