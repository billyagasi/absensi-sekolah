import { csvCell } from '../shared'

export function parseTable(text: string): string[][] {
  const separator = text.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : text.split(/\r?\n/, 1)[0].includes(';') ? ';' : ','
  const rows: string[][] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; continue }
      quoted = !quoted
    } else if (!quoted && (char === separator || char === '\n' || char === '\r')) {
      cells.push(cell.trim())
      cell = ''
      if (char !== separator) {
        if (cells.some(Boolean)) rows.push(cells)
        cells = []
        if (char === '\r' && text[i + 1] === '\n') i++
      }
    } else {
      cell += char
    }
  }
  if (quoted) throw new Error('Ada tanda kutip yang belum ditutup pada data impor.')
  cells.push(cell.trim())
  if (cells.some(Boolean)) rows.push(cells)
  return rows
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const blob = new Blob(['\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000)
}
