// Suggests a unit for a new item name. Saved items come first, so correcting a unit and saving
// teaches it; the starter list only covers names the inventory hasn't seen yet.

// First-time hints across business types. Keywords are singular, at most two words.
// Kept in code rather than Settings on purpose: the owner overrides it by saving items, never by editing it.
const starter: Record<string, string> = {
  // School / office
  'bond paper': 'ream', paper: 'ream', ballpen: 'pcs', pen: 'pcs', pencil: 'pcs', notebook: 'pcs', folder: 'pcs',
  envelope: 'pack', 'staple wire': 'box', stapler: 'pcs', tape: 'roll', ink: 'bottle', crayon: 'box', glue: 'bottle',
  marker: 'pcs', eraser: 'pcs', ruler: 'pcs', scissor: 'pcs', 'index card': 'pack', 'manila paper': 'pcs', cartolina: 'pcs',
  // Grocery / sari-sari
  rice: 'kg', sugar: 'kg', flour: 'kg', salt: 'kg', 'cooking oil': 'L', oil: 'L', softdrink: 'case', 'bottled water': 'bottle',
  water: 'bottle', egg: 'tray', sardine: 'can', 'corned beef': 'can', 'canned good': 'can', noodle: 'pack', coffee: 'sachet',
  milk: 'can', shampoo: 'sachet', conditioner: 'sachet', soap: 'bar', toothpaste: 'pcs', cigarette: 'pack', candy: 'pack',
  biscuit: 'pack', bread: 'pcs', 'tissue': 'roll',
  // Food / restaurant
  pork: 'kg', chicken: 'kg', beef: 'kg', fish: 'kg', meat: 'kg', onion: 'kg', garlic: 'kg', tomato: 'kg', potato: 'kg',
  vegetable: 'kg', 'soy sauce': 'bottle', vinegar: 'bottle', sauce: 'bottle', ketchup: 'bottle', lpg: 'tank', gas: 'tank',
  // Hardware
  cement: 'bag', 'engine oil': 'bottle', 'motor oil': 'bottle', nail: 'kg', paint: 'gal', 'electrical wire': 'm', wire: 'm', plywood: 'sheet', screw: 'box', bolt: 'pcs',
  sand: 'cu.m', gravel: 'cu.m', pipe: 'pcs', hose: 'm', 'oil filter': 'pcs', 'light bulb': 'pcs', bulb: 'pcs',
  // Pharmacy
  tablet: 'pcs', capsule: 'pcs', syrup: 'bottle', vitamin: 'bottle', alcohol: 'bottle', glove: 'box', 'face mask': 'box',
  mask: 'box', syringe: 'pcs', bandage: 'box', cotton: 'pack',
  // Salon / laundry
  detergent: 'kg', 'fabric conditioner': 'L', bleach: 'L', 'hair color': 'box', 'hair dye': 'box',
  // Clothing / tailoring
  shirt: 'pcs', pants: 'pcs', fabric: 'm', cloth: 'm', thread: 'spool', button: 'pack',
}

// Also the spelling checker's first dictionary (spelling.ts).
export const starterWords = [...Object.keys(starter), ...Object.values(starter)].flatMap((k) => k.split(' '))

const filler = new Set(['a', 'an', 'and', 'with', 'of', 'the', 'for', 'in', 'sa', 'ng', 'at', 'na'])

// "Ball-Pens (Blue)" → ['ball', 'pen', 'blue']: lowercase, no punctuation or filler words, simple plurals made singular.
function words(name: string) {
  return name.toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !filler.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
}

// Words plus each neighbouring pair joined, so "ball pen" and "ballpen" match.
function tokens(name: string) {
  const w = words(name)
  return new Set([...w, ...w.slice(1).map((x, i) => w[i] + x)])
}

const starterKeys = Object.entries(starter).map(([keyword, unit]) => ({ keyword, key: words(keyword).join(''), unit }))

export type UnitGuess = { unit: string; from?: string; keyword?: string }

// ponytail: scans every item on each keystroke; fine for a few thousand items, move to the server past ~10,000.
export function guessUnit(name: string, items: { name: string; unit: string }[]): UnitGuess | null {
  const typed = tokens(name)
  if (!typed.size) return null
  const first = words(name)[0]

  // Most similar saved item: one point per shared word or word pair.
  let best = 0
  let tied: { name: string; unit: string }[] = []
  for (const item of items) {
    let score = 0
    for (const t of tokens(item.name)) if (typed.has(t)) score++
    if (score > best) [best, tied] = [score, [item]]
    else if (score === best && score > 0) tied.push(item)
  }
  // Ties: same first word wins, then the most common unit among them.
  const sameStart = tied.filter((i) => words(i.name)[0] === first)
  const pool = sameStart.length ? sameStart : tied
  const counts = new Map<string, number>()
  for (const i of pool) counts.set(i.unit, (counts.get(i.unit) ?? 0) + 1)
  const unit = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
  const similar = unit ? { unit, from: pool.find((i) => i.unit === unit)!.name } : null

  // Longest starter keyword in the name (whole words only: "pen" never matches "pencil").
  const hit = starterKeys.filter((s) => typed.has(s.key)).sort((a, b) => b.key.length - a.key.length)[0]
  const known = hit ? { unit: hit.unit, keyword: hit.keyword } : null

  // A strong match (2+ shared) beats the starter list; a one-word match only fills in when the list has nothing.
  return (best >= 2 ? similar : null) ?? known ?? similar
}

// The saved item whose name shares the most words with `name`, ignoring numbers ("Eraser5" matches "Eraser1");
// ties go to the first in the list (the API lists newest first). null when nothing shares a word.
// Used to suggest a new item's brand and type.
export function mostSimilar<T extends { name: string }>(name: string, items: T[]): T | null {
  const plain = (s: string) => s.replace(/\d+/g, ' ')
  const typed = tokens(plain(name))
  let best = 0
  let found: T | null = null
  for (const item of items) {
    let score = 0
    for (const t of tokens(plain(item.name))) if (typed.has(t)) score++
    if (score > best) [best, found] = [score, item]
  }
  return found
}
