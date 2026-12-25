import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as PDFLib from '@cantoo/pdf-lib'
import * as XLSX from 'xlsx'

import { renderPptxSlidesToPdf, buildRasterWithTextPdf } from '../nativePdfExport.js'
import { xlsxToPdf } from '../convertClient.js'
import { sampleBoxColors, attachOcrLineColors } from '../colorSample.js'
import { buildSearchablePdf } from '../paddleOcr.js'
import { canCoverLocked } from '../../editor/ui-util.js'
import { isScannedDoc } from '../../features/find-replace/findReplaceEngine.js'
import { PdfEngine } from '../../editor/core/engine.ts'
import { extractDocument } from '../../editor/core/extract.ts'
import { Measurer } from '../../editor/core/fonts.ts'
import { EditorStore } from '../../editor/core/store.ts'
import { buildPlan } from '../../editor/core/plan.ts'
import { validateExport } from '../../editor/core/validate.ts'

const require = createRequire(import.meta.url)
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js')

const JPG_4X4 = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==',
    'base64',
  ),
)

async function openInEditor(bytes, name) {
  const engine = new PdfEngine(PDFLib)
  await engine.open(bytes)
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, verbosity: 0 }).promise
  const { doc, notes } = await extractDocument(pdf, async (i) => engine.analyzePage(i), name)
  const m = await Measurer.create(PDFLib)
  return { engine, pdf, doc, notes, m }
}

test('pptxToPdf native output produces unlocked editable text and round-trips through editor export', async () => {
  const slides = [
    {
      shapes: [
        {
          phType: 'title',
          x: '5', y: '6', cx: '90', cy: '14',
          bgColor: null, borderColor: null,
          paragraphs: [{ align: 'l', indent: 0, runs: [{ text: 'ENTERPRISE BENCHMARK', bold: true, italic: false, sz: 24, color: '#ffffff' }] }],
        },
        {
          phType: 'body',
          x: '5', y: '25', cx: '42', cy: '55',
          bgColor: '#ffffff', borderColor: '#cbd5e1',
          paragraphs: [
            { align: 'l', indent: 0, runs: [{ text: 'Pillar Component 1.1', bold: true, italic: false, sz: 16, color: '#111827' }] },
            { align: 'l', indent: 0, runs: [{ text: 'Status: PASS (98% confidence)', bold: false, italic: false, sz: 13, color: '#15803d' }] },
          ],
        },
      ],
      tables: [
        {
          x: '50', y: '25', cx: '45', cy: '35',
          rows: [
            { isHeader: true, cells: [{ cellBg: null, paragraphs: [{ align: 'l', runs: [{ text: 'Region', bold: true, italic: false, sz: 12, color: null }] }] }, { cellBg: null, paragraphs: [{ align: 'r', runs: [{ text: 'Throughput', bold: true, italic: false, sz: 12, color: null }] }] }] },
            { isHeader: false, cells: [{ cellBg: null, paragraphs: [{ align: 'l', runs: [{ text: 'US-East', bold: false, italic: false, sz: 12, color: null }] }] }, { cellBg: null, paragraphs: [{ align: 'r', runs: [{ text: '12450', bold: false, italic: false, sz: 12, color: null }] }] }] },
          ],
        },
      ],
    },
  ]

  const blob = await renderPptxSlidesToPdf(slides, { globalBg: '#1a1a2e' })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const { engine, doc, m } = await openInEditor(bytes, 'deck.pdf')

  assert.equal(isScannedDoc(doc), false)
  const els = Object.values(doc.els)
  const title = els.find((e) => e.text.includes('ENTERPRISE BENCHMARK'))
  const pillar = els.find((e) => e.text.includes('Pillar Component 1.1'))
  const cell = els.find((e) => e.text.includes('US-East'))

  assert.ok(title && title.locked === null, 'slide title must be unlocked')
  assert.ok(pillar && pillar.locked === null, 'card heading must be unlocked')
  assert.ok(cell && cell.locked === null, 'table cell must be unlocked')

  const store = new EditorStore(doc, m)
  store.setText(pillar.id, 'Pillar Component Updated')
  const plan = buildPlan(store.doc, m)
  const out = await engine.build(plan)
  const val = await validateExport(pdfjs, out.bytes, store.doc, plan)
  assert.equal(val.ok, true, JSON.stringify(val))
})

test('xlsxToPdf produces native unlocked vector table & text editable in editor', async () => {
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([
    ['Quarterly Capacity Report', null, null],
    ['Region', 'RPS', 'Status'],
    ['US-East', 12450, 'PASS'],
    ['EU-Central', 9100, 'PENDING'],
    ['SA-East', 0, '#DIV/0!'],
  ])
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }]
  XLSX.utils.book_append_sheet(wb, ws, 'Summary')
  const xlsxBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
  const fakeFile = { name: 'report.xlsx', arrayBuffer: async () => xlsxBuf }

  const { data } = await xlsxToPdf(fakeFile)
  const bytes = new Uint8Array(await data.arrayBuffer())
  const { engine, doc, m } = await openInEditor(bytes, 'report.pdf')

  assert.equal(isScannedDoc(doc), false)
  const els = Object.values(doc.els)
  const banner = els.find((e) => e.text.includes('Quarterly Capacity Report'))
  const region = els.find((e) => e.text.includes('US-East'))
  const pill = els.find((e) => e.text.includes('PASS'))
  assert.ok(banner && banner.locked === null, 'banner must be unlocked')
  assert.ok(region && region.locked === null, 'cell must be unlocked')
  assert.ok(pill && pill.locked === null, 'status pill must be unlocked')

  const store = new EditorStore(doc, m)
  store.setText(region.id, 'US-West')
  const plan = buildPlan(store.doc, m)
  const out = await engine.build(plan)
  const val = await validateExport(pdfjs, out.bytes, store.doc, plan)
  assert.equal(val.ok, true, JSON.stringify(val))
})

test('buildRasterWithTextPdf preserves visual image + searchable 3 Tr text with CSS color', async () => {
  const blob = await buildRasterWithTextPdf([
    {
      jpgBytes: JPG_4X4,
      pageW_mm: 210,
      pageH_mm: 297,
      srcW: 794,
      srcH: 1123,
      textItems: [{ text: 'Hello HTML overlay', xPx: 80, botPx: 120, fontPx: 16, bold: true, italic: false, color: [0.1, 0.2, 0.5] }],
    },
  ])
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const { doc } = await openInEditor(bytes, 'html.pdf')
  assert.equal(isScannedDoc(doc), false)
  const el = Object.values(doc.els).find((e) => e.text.includes('Hello HTML overlay'))
  assert.ok(el, 'HTML overlay text must be extractable')
  assert.match(el.locked || '', /Invisible text layer/i)
  assert.ok(Math.abs(el.style.color[0] - 0.1) < 0.02 && Math.abs(el.style.color[2] - 0.5) < 0.02)
})

test('sampleBoxColors & OCR layer preserve dark bg (#1a1a2e) and bright fg ink (#ffffff)', async () => {
  // Simulate 100x40 dark navy canvas (#1a1a2e = 26,26,46) with dense white text (255,255,255) inside [20..80, 10..30]
  const w = 100, h = 40
  const buf = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const inBox = x >= 20 && x <= 80 && y >= 10 && y <= 30
      const isInk = inBox && (x % 3 !== 0 && y % 3 !== 0) // ~56% white ink inside box, >40% dark bg
      buf[i] = isInk ? 255 : 26
      buf[i + 1] = isInk ? 255 : 26
      buf[i + 2] = isInk ? 255 : 46
      buf[i + 3] = 255
    }
  }
  const ctx = {
    getImageData: (sx, sy, sw, sh) => {
      const out = new Uint8ClampedArray(sw * sh * 4)
      for (let yy = 0; yy < sh; yy++) {
        for (let xx = 0; xx < sw; xx++) {
          const srcI = ((sy + yy) * w + (sx + xx)) * 4
          const dstI = (yy * sw + xx) * 4
          out[dstI] = buf[srcI]; out[dstI + 1] = buf[srcI + 1]; out[dstI + 2] = buf[srcI + 2]; out[dstI + 3] = 255
        }
      }
      return { data: out }
    },
  }

  const { bg, fg } = sampleBoxColors(ctx, w, h, 20, 10, 80, 30)
  assert.ok(Math.abs(bg[0] - 26 / 255) < 0.02 && Math.abs(bg[2] - 46 / 255) < 0.02, `expected dark bg, got ${bg}`)
  assert.ok(fg && fg[0] > 0.95 && fg[1] > 0.95 && fg[2] > 0.95, `expected white fg, got ${fg}`)

  // Verify attachOcrLineColors + buildSearchablePdf embeds fg into 3 Tr stream so Editor reads true ink color
  const doc = await PDFLib.PDFDocument.create()
  const pg = doc.addPage([200, 100])
  const jpg = await doc.embedJpg(JPG_4X4)
  pg.drawImage(jpg, { x: 0, y: 0, width: 200, height: 100 })
  const baseBytes = await doc.save()

  const line = {
    text: 'White on dark',
    source: 'ocr',
    box: [[40, 20], [160, 20], [160, 60], [40, 60]],
    xMin: 40, xMax: 160, yMin: 20, yMax: 60,
  }
  attachOcrLineColors(ctx, w, h, [line])
  assert.ok(line.fgColor && line.fgColor[0] > 0.95)

  const { bytes: ocrBytes } = await buildSearchablePdf(baseBytes, [
    { lines: [line], viewportTransform: [2, 0, 0, -2, 0, 200] },
  ])
  const opened = await openInEditor(ocrBytes, 'ocr-dark.pdf')
  const el = Object.values(opened.doc.els).find((e) => e.text.includes('White on dark'))
  assert.ok(el && el.style.color[0] > 0.95, `OCR element should retain white ink color, got ${el?.style.color}`)
  assert.equal(canCoverLocked(el.locked), true)
  const s = new EditorStore(opened.doc, opened.m)
  s.coverLocked(el.id, [0.1, 0.1, 0.18], el.style.color)
  s.setText(el.id, 'White edited')
  const pl = buildPlan(s.doc, opened.m)
  const rect = pl.pages[0].draws.find((d) => d.kind === 'rect')
  assert.ok(rect && rect.y <= 70 && rect.y + rect.h >= 90, `OCR cover rect should cover full [70..90] span, got ${JSON.stringify(rect)}`)
})

test('slightly tilted OCR lines (1-3 deg) are cover-replaceable instead of locked as rotated', async () => {
  // 1) buildSearchablePdf snaps <2 deg box tilt to horizontal
  const doc = await PDFLib.PDFDocument.create()
  const pg = doc.addPage([400, 120])
  const jpg = await doc.embedJpg(JPG_4X4)
  pg.drawImage(jpg, { x: 0, y: 0, width: 400, height: 120 })
  const baseBytes = await doc.save()

  const tiltedLine = {
    text: 'Slide 03 Overview',
    source: 'ocr',
    // 1.5 deg tilt in 2x canvas coords: dy = -5 over dx = 200
    box: [[40, 40], [240, 35], [240, 65], [40, 70]],
    xMin: 40, xMax: 240, yMin: 35, yMax: 70,
  }
  const { bytes: ocrBytes } = await buildSearchablePdf(baseBytes, [
    { lines: [tiltedLine], viewportTransform: [2, 0, 0, -2, 0, 240] },
  ])
  const opened = await openInEditor(ocrBytes, 'tilted-ocr.pdf')
  const el = Object.values(opened.doc.els).find((e) => e.text.includes('Slide 03 Overview'))
  assert.ok(el && canCoverLocked(el.locked), `expected coverable OCR lock, got ${el?.locked}`)

  // 2) Pre-existing 3 Tr text with ~3 deg matrix tilt (sin=0.05) is also coverable, while 45 deg 0 Tr text stays rotated-locked
  const d2 = await PDFLib.PDFDocument.create()
  const p2 = d2.addPage([400, 200])
  const f = d2.embedStandardFont('Helvetica')
  const key = p2.node.newFontDictionary(f.name, f.ref)
  const st = d2.context.flateStream(new TextEncoder().encode(
    `BT /${key.decodeText()} 12 Tf 3 Tr 0.998 0.05 -0.05 0.998 40 120 Tm (Slightly tilted OCR) Tj ET\n` +
    `BT /${key.decodeText()} 12 Tf 0 Tr 0.707 0.707 -0.707 0.707 40 60 Tm (Truly rotated text) Tj ET`
  ))
  p2.node.set(PDFLib.PDFName.of('Contents'), d2.context.register(st))
  const op2 = await openInEditor(await d2.save(), 'mixed-tilt.pdf')
  const ocrEl = Object.values(op2.doc.els).find((e) => e.text.includes('Slightly tilted OCR'))
  const rotEl = Object.values(op2.doc.els).find((e) => e.text.includes('Truly rotated text'))
  assert.ok(ocrEl && canCoverLocked(ocrEl.locked), `3 Tr slight tilt should be coverable, got ${ocrEl?.locked}`)
  assert.ok(rotEl && rotEl.locked === 'Rotated or mirrored text cannot be edited.' && !canCoverLocked(rotEl.locked))
})
