// Self-check for csv.ts. Run: node client/src/csv.check.ts
import assert from 'node:assert/strict'
import { toCsv } from './csv.ts'

const body = (rows: Parameters<typeof toCsv>[0]) => toCsv(rows).slice(1) // without the BOM

assert.equal(toCsv([]).charCodeAt(0), 0xfeff)
assert.equal(body([['a', 'b']]), 'a,b\r\n')
assert.equal(body([['Faber, Castell', 'say "hi"', 'two\nlines']]), '"Faber, Castell","say ""hi""","two\nlines"\r\n')
assert.equal(body([['=SUM(A1)', '+1', '-1', '@x']]), "'=SUM(A1),'+1,'-1,'@x\r\n") // formulas are defused
assert.equal(body([[1250.5, 0, null, undefined]]), '1250.5,0,,\r\n') // numbers stay plain; a negative number is not a formula
assert.equal(body([[-3]]), '-3\r\n')
console.log('csv ok')
