// Self-check for validate.ts: the stress-test inputs from the input audit. Run: node src/validate.check.ts (in server/)
import assert from 'node:assert/strict'
import { amountError, isoDate, num, plainDate, text, tooLong, usernameError } from './validate.ts'

// text: blanks become null; hidden characters go; what people type stays as plain text.
for (const blank of ['', '   ', '\t\t', '\n\n', '​', null, undefined, 5, ['a'], { a: 1 }]) assert.equal(text(blank), null, String(blank))
assert.equal(text('  Faber-Castell  '), 'Faber-Castell')
assert.equal(text('Faber​Castell'), 'FaberCastell') // zero-width space
assert.equal(text('‮abc'), 'abc') // right-to-left override
assert.equal(text('a\u0007b\tc'), 'a b c') // bell and tab become spaces
assert.equal(text('line 1\nline 2'), 'line 1\nline 2') // notes keep line breaks
for (const kept of ['Piñata Ñ é', 'Pen 🖊️', "' OR 1=1 --", '<script>alert(1)</script>', '{{7*7}}', '../../etc/passwd', 'مرحبا'])
  assert.equal(text(kept), kept)

// tooLong: exactly the max fits, one more doesn't; empty values are skipped.
assert.equal(tooLong(['the name', 'a'.repeat(100), 100]), null)
assert.equal(tooLong(['the name', 'a'.repeat(101), 100]), 'Keep the name to 100 characters or fewer.')
assert.equal(tooLong(['the note', 'x'.repeat(10_000), 500]), 'Keep the note to 500 characters or fewer.')
assert.equal(tooLong(['the code', null, 5], ['the unit', 'box', 2]), 'Keep the unit to 2 characters or fewer.')

// num: real numbers and plain decimal strings only.
for (const [input, expected] of [[12, 12], ['12', 12], [' 2.5 ', 2.5], ['.5', 0.5], ['00012', 12], ['-1', -1], [-0, -0]] as const)
  assert.equal(num(input), expected, String(input))
for (const bad of ['', ' ', 'abc', '1e5', '0x10', '1,000.50', 'NaN', 'Infinity', NaN, Infinity, null, undefined, true, [5], {}])
  assert.equal(num(bad), null, String(bad))

// amountError: above 0 (or 0 with `zero`), up to the max, at most `places` decimals.
const q = (x: unknown, max = 1000) => amountError(num(x), max, { what: 'a quantity' })
assert.equal(q('1'), null)
assert.equal(q('1000'), null) // exactly the max
assert.equal(q('1001'), 'Enter a quantity up to 1,000.')
assert.equal(q('999999999999'), 'Enter a quantity up to 1,000.')
assert.equal(q('2.125'), null)
assert.equal(q('0.0004'), 'Enter a quantity with at most 3 decimal places.') // would be saved as 0
for (const bad of ['0', '-0', '-1', 'abc', true, [5]]) assert.equal(q(bad), 'Enter a quantity above 0.', String(bad))
const price = (x: unknown) => amountError(num(x), 20_000, { what: 'a price', zero: true, places: 2 })
assert.equal(price('0'), null)
assert.equal(price('20000'), null)
assert.equal(price('20000.01'), 'Enter a price up to 20,000.')
assert.equal(price('-5'), 'Enter a price of 0 or more.')

// usernameError: 3 to 30 of a-z 0-9 . _ -
for (const ok of ['ana', 'juan.dela-cruz_2', 'a'.repeat(30)]) assert.equal(usernameError(ok), null, ok)
for (const bad of ['ab', 'a'.repeat(31), 'a@b', 'a b', 'a,b', 'x/y', 'Ana', 'piña', '<b>']) assert.notEqual(usernameError(bad), null, bad)

// isoDate: only exact timestamps as toISOString writes them.
assert.equal(isoDate('2026-03-01T16:00:00.000Z'), '2026-03-01T16:00:00.000Z')
assert.equal(isoDate('2099-12-31T16:00:00.000Z'), '2099-12-31T16:00:00.000Z')
for (const bad of ['2026-02-30T00:00:00.000Z', '0000-00-00', '2026-02-30', 'abc', '', ['2026-03-01T16:00:00.000Z'], null])
  assert.equal(isoDate(bad), null, String(bad))

// plainDate: a real calendar date as <input type="date"> sends it.
assert.equal(plainDate('2027-03-31'), true)
for (const bad of ['2027-02-30', '2027-13-01', '27-03-31', '2027-3-1', '', 'tomorrow', '2027-03-31T00:00:00Z']) assert.equal(plainDate(bad), false, bad)

console.log('validate.ts: all checks passed')
