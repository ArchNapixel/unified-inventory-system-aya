// Self-check for csv.ts. Run: node client/src/csv.check.ts
import { toCsv } from './csv.ts'

let failed = 0
const check = (label: string, got: unknown, want: unknown) => {
  if (got !== want) {
    failed++
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }
}
const body = (rows: Parameters<typeof toCsv>[0]) => toCsv(rows).slice(1) // without the BOM

check('bom', toCsv([]).charCodeAt(0), 0xfeff)
check('plain', body([['a', 'b']]), 'a,b\r\n')
check('quoting', body([['Faber, Castell', 'say "hi"', 'two\nlines']]), '"Faber, Castell","say ""hi""","two\nlines"\r\n')
check('formulas defused', body([['=SUM(A1)', '+1', '-1', '@x']]), "'=SUM(A1),'+1,'-1,'@x\r\n")
check('numbers plain', body([[1250.5, 0, null, undefined]]), '1250.5,0,,\r\n')
check('negative number is not a formula', body([[-3]]), '-3\r\n')

if (failed) throw new Error(`${failed} csv checks failed`)
console.log('All csv checks pass.')
