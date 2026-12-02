// CSV download for report tables. No React, so csv.check.ts runs it with plain Node.

// A cell that starts with = + - @ (or a tab/return) would run as a formula when the file opens in a spreadsheet, so it
// gets a leading '. Numbers are written plain (no thousands commas) so they add up in a spreadsheet.
const cell = (v: string | number | null | undefined) => {
  let s = v === null || v === undefined ? '' : String(v)
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// A BOM first so Excel reads it as UTF-8; rows end in CRLF as the CSV standard says.
export const toCsv = (rows: (string | number | null | undefined)[][]) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'

export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  a.click()
  URL.revokeObjectURL(url)
}
