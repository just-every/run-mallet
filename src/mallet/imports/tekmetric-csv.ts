import { reject } from './types.ts'

/** Parse a UTF-8 CSV after decoding. Keep physical line numbers for diagnostics. */
export function csvRows(text: string) {
  const rows: { line: number; cells: string[] }[] = []
  let cells: string[] = [], cell = '', line = 1, start = 1
  let state: 'plain' | 'quoted' | 'closed' = 'plain'
  const finishCell = () => { cells.push(cell); cell = ''; state = 'plain' }
  const finishRow = () => {
    finishCell()
    if (cells.length > 1 || cells[0].trim()) rows.push({ line: start, cells })
    cells = []
    start = line + 1
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    const newline = char === '\n' || char === '\r'
    if (state === 'quoted') {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') state = 'closed'
      else {
        cell += char
        if (newline && !(char === '\r' && text[i + 1] === '\n')) line++
      }
    } else if (newline) {
      finishRow()
      if (char === '\r' && text[i + 1] === '\n') i++
      line++
    } else if (char === ',') finishCell()
    else if (char === '"' && state === 'plain' && !cell) state = 'quoted'
    else if (char === '"' || state === 'closed')
      reject('IMPORT_CSV_SYNTAX', `CSV line ${line} has an unexpected character in a quoted field.`, 400)
    else cell += char
  }
  if (state === 'quoted') reject('IMPORT_CSV_SYNTAX', `CSV line ${start} has an unclosed quoted field.`, 400)
  finishRow()
  return rows
}
