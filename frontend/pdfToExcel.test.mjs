// Run: node pdfToExcel.test.mjs [path/to/sample.pdf]   (needs: npm i -D pdfjs-dist@3.11.174 exceljs)
import { createRequire } from 'module'
import fs from 'fs'
import assert from 'assert'
import ExcelJS from 'exceljs'
const require = createRequire(import.meta.url)
const { setPdfjs, pdfToExcel } = await import('./src/utils/convertClient.js')
setPdfjs(require('pdfjs-dist/legacy/build/pdf.js'))

const pdf = fs.readFileSync(process.argv[2] || new URL('./fixtures/bill-sample.pdf', import.meta.url))
const { data } = await pdfToExcel(pdf, null, {})
const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await data.arrayBuffer())
const ws = wb.worksheets[0]
const cells = []; ws.eachRow((r) => r.eachCell((c) => { if (c.type !== ExcelJS.ValueType.Merge) cells.push(c) }))
const find = (t) => cells.find((c) => String(c.value).trim() === t)

// 1. hidden text under redaction boxes must not leak
assert(!find('10.1') && !find('GRO'), 'redacted text leaked')
// 2. group headers merge across their 3 sub-columns
const span = (c) => ws._merges?.[c.address]?.model
for (const h of ['Quantity', 'Amount']) {
  const m = span(find(h)); assert(m && m.right - m.left === 2, `${h} must merge over 3 columns`)
}
// 3. money is numeric, 2 decimals, incl. integer-looking 3060
for (const [v, label] of [[34000, '34,000.00'], [3060, '3060'], [40120, '40,120.00']]) {
  const c = cells.find((x) => x.value === v); assert(c, `${label} must be a Number`); assert.equal(c.numFmt, '#,##0.00')
}
// 4. total rows keep fills
const fills = (t) => ws.getCell(find(t).address).fill?.fgColor?.argb
assert(fills('TOTAL Amount') && fills('TOTAL WITH TAXES'), 'row fills lost')
// 5. title block is above the table, outside the table's header cell
assert(String(find('Brigade Enterprises Limited.').value) && find('Brigade Enterprises Limited.').row < find('Description').row)
// 6. borders survive on merged cells
assert(ws.getCell(find('Quantity').address).border?.top, 'merged cell lost border')

// 7. Unit tests for universal algorithmic fixes
const { _internal } = await import('./src/utils/pdfToExcel.js')

// 7a. Mixed-alignment phantom-column merge
{
  const bodyRows = [
    { band: 'tableBody', segs: [{ x: 232, w: 61, text: 'Input Expression' }, { x: 364, w: 56, text: 'Formula Output' }] },
    { band: 'tableBody', segs: [{ x: 318, w: 13, text: '100' }, { x: 444, w: 13, text: '100' }] },
    { band: 'tableBody', segs: [{ x: 250, w: 30, text: 'VALID' }, { x: 380, w: 30, text: 'VALID' }] },
  ]
  const edges = _internal.streamEdges(bodyRows, 842, 595)
  assert.equal(edges.length - 1, 2, 'Mixed-alignment column must stay 1 column per header (2 total, 0 phantom)')
}

// 7b. Format-pattern guard, accounting parentheses, UTC dates, times, booleans, Excel errors
{
  assert.equal(_internal.inferCellValue('0.0000%', 'Number Format Applied').kind, 'text')
  assert.equal(_internal.inferCellValue('0.00E+00').kind, 'text')
  assert.equal(_internal.inferCellValue('"$"#,##0.00').kind, 'text')
  assert.equal(_internal.inferCellValue('yyyy-mm-dd').kind, 'text')
  assert.equal(_internal.inferCellValue('hh:mm:ss.000').kind, 'text')

  const acc = _internal.inferCellValue('(-4,829,100.50)')
  assert.equal(acc.kind, 'number')
  assert.equal(acc.value, -4829100.5)
  assert.equal(acc.numFmt, '(#,##0.00)')

  const dt = _internal.inferCellValue('2026-10-31')
  assert.equal(dt.kind, 'date')
  assert.equal(dt.value.toISOString(), '2026-10-31T00:00:00.000Z')
  assert.equal(dt.numFmt, 'yyyy-mm-dd')

  const tm = _internal.inferCellValue('21:35:59.125')
  assert.equal(tm.kind, 'time')
  assert.equal(tm.numFmt, 'hh:mm:ss.000')
  assert(Math.abs(tm.value - (21 * 3600 + 35 * 60 + 59.125) / 86400) < 1e-9)

  assert.deepEqual(_internal.inferCellValue('True'), { kind: 'boolean', value: true })
  assert.deepEqual(_internal.inferCellValue('FALSE'), { kind: 'boolean', value: false })
  assert.deepEqual(_internal.inferCellValue('#DIV/0!'), { kind: 'error', value: '#DIV/0!' })
  assert.deepEqual(_internal.inferCellValue('#REF!'), { kind: 'error', value: '#REF!' })
}

// 7c. Mode-based fill sampling (excluding text boxes)
{
  const w = 20, h = 10, data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    // Dark header #1E293B (30,41,59) with white text (255,255,255) in middle
    const isText = x >= 4 && x <= 15 && y >= 2 && y <= 7
    data[i] = isText ? 255 : 30; data[i + 1] = isText ? 255 : 41; data[i + 2] = isText ? 255 : 59; data[i + 3] = 255
  }
  const { fill } = _internal.sampleBoxColors({ data, width: w, height: h }, 0, 0, w, h, [{ x0: 4, y0: 2, x1: 15, y1: 7 }])
  assert.deepEqual(fill, [30, 41, 59], 'Mode perimeter fill must exclude text pixels')
}

// 7d. Alignment inference
{
  assert.equal(_internal.inferAlign(30, 80, 28, 150, 'text'), 'left')
  assert.equal(_internal.inferAlign(210, 270, 160, 275, 'number'), 'right')
  assert.equal(_internal.inferAlign(120, 160, 100, 180, 'text'), 'center')
}

// 7e. Mojibake detector
{
  assert.equal(_internal.isGarbled('þæþóþ°þ¨þ˜þßþ•', true), true)
  assert.equal(_internal.isGarbled('N\x00‹¡{—g\x01R¡', true), true)
  assert.equal(_internal.isGarbled('CostCenter_E_48', true), false)
}

// 7f. Row-level header fill consensus
{
  const wbTest = new ExcelJS.Workbook()
  const wsTest = wbTest.addWorksheet('HdrTest')
  wsTest.getCell(1, 1).value = 'Col A'
  wsTest.getCell(1, 2).value = 'Col B'
  wsTest.getCell(1, 3).value = 'Col C'
  wsTest.getCell(1, 4).value = 'Col D'
  _internal.applyHeaderFillConsensus(wsTest, 1, 4, [[30, 42, 60], [31, 43, 61], [113, 120, 134], [30, 42, 60]])
  assert.equal(wsTest.getCell(1, 3).fill?.fgColor?.argb, 'FF1E2A3C')
  assert.equal(wsTest.getCell(1, 3).font?.color?.argb, 'FFFFFFFF')
  assert.equal(wsTest.getCell(1, 3).font?.bold, true)
}

console.log('PASS: pdfToExcel')
