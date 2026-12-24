import test from 'node:test'
import assert from 'node:assert/strict'
import { open, fixture, L, pageTexts, loadPdfjs } from './helpers.ts'
import { PdfEngine, EngineError } from '../core/engine.ts'
import { extractDocument } from '../core/extract.ts'
import { Measurer } from '../core/fonts.ts'
import { buildPlan } from '../core/plan.ts'
import { parseContent, analyze, rewrite } from '../core/contentStream.ts'
import { metricsFor, readContent } from '../core/pdflibInfo.ts'
import { readFonts } from '../core/pdflibInfo.ts'
import { pdfToCss, cssToPdf, rectToCss } from '../core/geometry.ts'
import { wrapText } from '../core/layout.ts'
import { EditorStore } from '../core/store.ts'
import { reconstruct, layoutFlow } from '../core/reflow.ts'

const find = (doc: any, text: string) => Object.values<any>(doc.els).find((e) => e.text === text)
async function opsOf(bytes: Uint8Array, page: number) {
  const d = await L.PDFDocument.load(bytes), pg = d.getPage(page)
  return analyze(parseContent(readContent(L, d, pg)!), metricsFor(readFonts(L, d, pg)))
}

test('geometry: zoom never changes stored geometry; css<->pdf round trip', () => {
  const p = { x0: 0, y0: 0, width: 595, height: 842 }
  for (const z of [0.5, 1, 1.75, 3]) {
    const [cx, cy] = pdfToCss(p, z, 100, 700)
    const [x, y] = cssToPdf(p, z, cx, cy)
    assert.ok(Math.abs(x - 100) < 1e-9 && Math.abs(y - 700) < 1e-9)
  }
  const r = rectToCss(p, 2, { x: 10, y: 20, w: 30, h: 40 })
  assert.deepEqual(r, { left: 20, top: (842 - 60) * 2, width: 60, height: 80 })
  const off = { x0: 10, y0: 20, width: 100, height: 100 } // non-zero origin crop box
  const [ox, oy] = pdfToCss(off, 1, 10, 120)
  assert.deepEqual([ox, oy], [0, 0])
})

test('tokenizer: escapes, hex strings, arrays, comments, inline images', () => {
  const src = '% c\nBT /F1 12 Tf (a\\(b\\)\\101) Tj <4142> Tj [(x) -20 (y)] TJ ET\nq BI /W 1 /H 1 ID \x00EI\x01 EI Q (z) Tj'
  const ins = parseContent(src)
  assert.deepEqual(ins.map((i) => i.op), ['BT', 'Tf', 'Tj', 'Tj', 'TJ', 'ET', 'q', 'BI', 'Q', 'Tj'])
  assert.equal(ins[2].args[0].v, 'a(b)A')
  assert.equal(ins[3].args[0].v, 'AB')
  assert.equal(ins[9].args[0].v, 'z')
})

test('rewrite: only the targeted instruction changes; byte-exact elsewhere; move wraps with Td pair', () => {
  const src = 'BT /F1 10 Tf 1 0 0 1 50 700 Tm (keep) Tj 1 0 0 1 50 680 Tm (gone) Tj ET'
  const ins = parseContent(src)
  const out = rewrite(src, ins, [{ idx: 5, action: 'remove' }])
  assert.ok(out.includes('(keep) Tj') && !out.includes('gone'))
  const mv = rewrite(src, ins, [{ idx: 5, action: 'move', dy: -12.5 }])
  assert.ok(/0 -12.5 Td\n\(gone\) Tj\n0 12.5 Td/.test(mv))
})

test('extraction recovers original font family, size, weight, italic and colour', async () => {
  const { doc } = await open('resume.pdf')
  const h = find(doc, 'Jane Doe'), sub = find(doc, 'Software Developer'), it = find(doc, 'Backend engineer working on payments'), mono = find(doc, 'GPA 3.8 / 4.0')
  assert.deepEqual([h.style.family, h.style.bold, h.style.size], ['Helvetica', true, 24])
  assert.ok(Math.abs(h.style.color[2] - 0.5) < 0.01 && Math.abs(h.style.color[0] - 0.1) < 0.01)
  assert.deepEqual(sub.style.color.map((c: number) => +c.toFixed(2)), [0.3, 0.3, 0.3])
  assert.deepEqual([it.style.family, it.style.italic, it.style.bold], ['Times', true, false])
  assert.equal(mono.style.family, 'Courier')
  assert.equal(h.fidelity, 'exact')
  assert.equal(doc.pages.length, 2)
  assert.ok(doc.pages[0].images >= 1 && doc.pages[0].paints >= 1)
})

test('editing text preserves style/colour/position and is non-destructive (no white rectangle)', async () => {
  const { engine, doc, m } = await open('resume.pdf')
  const before = await opsOf(fixture('resume.pdf'), 0)
  const e = find(doc, 'Software Developer')
  e.text = 'Senior Software Developer'
  const { bytes, report } = await engine.build(buildPlan(doc, m))
  assert.equal(report.pageCount, 2)
  const texts = await pageTexts(bytes)
  assert.ok(texts[0].includes('Senior Software Developer'))
  assert.ok(!/\|Software Developer\|/.test(texts[0]), 'original text must be gone')
  for (const keep of ['Jane Doe', 'Experience', 'Acme Corp', 'BSc Computer Science, State University']) assert.ok(texts[0].includes(keep), keep)
  assert.ok(texts[1].includes('Python, JavaScript'))
  const after = await opsOf(bytes, 0)
  const nw = after.ops.find((o) => o.y.toFixed(1) === e.baseline.toFixed(1) && Math.abs(o.x - e.x) < 0.01 && o.size === 11 && o.idx > before.ops.length)!
  assert.ok(nw, 'new text drawn at original origin and size')
  assert.deepEqual(nw.color!.map((c) => +c.toFixed(2)), [0.3, 0.3, 0.3])
  // graphics untouched: same image + same fills count, and no extra filled rectangles were added
  assert.equal(after.images, before.images)
  assert.equal(after.paints, before.paints)
})

test('Design Lock: longer text is flagged (overflow), never silently clipped; wrap and shrink resolve it', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  const store = new EditorStore(doc, m)
  const dates = find(doc, '2020 - 2023')
  store.setText(dates.id, '2020 - 2023 (present, ongoing contract role)')
  let rep = store.issues()
  assert.ok(rep.byId[dates.id]?.some((i) => i.kind === 'overflow' || i.kind === 'collision'))
  const acme = find(doc, 'Acme Corp')
  store.setText(acme.id, 'Acme Corporation International Holdings and Partners Worldwide Limited Group of Companies Europe')
  assert.ok(store.issues().byId[acme.id]?.some((i) => i.kind === 'overflow'), 'region ends before the date column, not at the page edge')
  assert.ok(store.doc.els[acme.id].maxW < 440)
  store.shrinkToFit(acme.id)
  store.setWrap(acme.id, true)
  const { bytes } = await engine.build(buildPlan(store.doc, m))
  assert.ok((await pageTexts(bytes))[0].includes('Acme Corporation'))
})

test('wrapping: width-correct lines, explicit breaks, long words broken', async () => {
  const m = await Measurer.create(L)
  const st: any = { family: 'Helvetica', bold: false, italic: false, size: 10, charSpacing: 0, wordSpacing: 0 }
  const lines = wrapText('one two three four five six seven eight nine ten\nsecond para', 80, st, m)
  for (const l of lines) assert.ok(m.width(l, st) <= 80.01, l)
  assert.ok(lines.includes('second para'))
  const long = wrapText('Supercalifragilisticexpialidocious', 50, st, m)
  assert.ok(long.length > 1 && long.every((l) => m.width(l, st) <= 50.01))
})

test('unsupported characters are reported, never silently dropped', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const e = find(doc, 'Jane Doe')
  s.setText(e.id, 'Jane ✓ Doe')
  assert.ok(s.issues().byId[e.id].some((i) => i.kind === 'encoding'))
  const { report } = await engine.build(buildPlan(s.doc, m))
  assert.ok(report.warnings.length >= 1)
})

test('fonts that cannot be reproduced are labelled as substituted, with a note', async () => {
  const { doc } = await open('ttf.pdf')
  const e = Object.values<any>(doc.els)[0]
  assert.equal(e.fidelity, 'substituted')
  assert.match(e.fontNote, /cannot be reproduced/)
})

test('text in form XObjects is locked, not destroyed; explicit cover is opt-in', async () => {
  const { doc, m, engine } = await open('form.pdf')
  const f = find(doc, 'Inside a form xobject')
  assert.ok(f.locked)
  const s = new EditorStore(doc, m)
  s.setText(f.id, 'changed')
  assert.equal(s.doc.els[f.id].text, 'Inside a form xobject', 'locked text is not editable')
  assert.ok(find(doc, 'Plain text line').locked === null)
  s.coverLocked(f.id, [1, 1, 1]); s.setText(f.id, 'changed')
  const { bytes } = await engine.build(buildPlan(s.doc, m))
  assert.ok((await pageTexts(bytes))[0].includes('changed'))
})

test('rotated pages are read-only; scans and bad files fail gracefully', async () => {
  const r = await open('rotated.pdf')
  assert.ok(Object.values<any>(r.doc.els).filter((e) => e.page === 0).every((e) => e.locked), 'rotated page read-only')
  assert.ok(Object.values<any>(r.doc.els).filter((e) => e.page === 1).every((e) => !e.locked))
  const sc = await open('scan.pdf')
  assert.ok(sc.notes.some((n) => /No selectable text/.test(n)))
  const enc = new PdfEngine(L)
  await assert.rejects(() => enc.open(fixture('encrypted.pdf')), (e: any) => e instanceof EngineError && e.code === 'encrypted')
  const bad = new PdfEngine(L)
  await assert.rejects(() => bad.open(fixture('corrupt.pdf')), (e: any) => e instanceof EngineError && e.code === 'corrupt')
})

test('store: undo/redo restore exact state; Format Painter copies style only; global style ops', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const a = find(doc, 'Experience'), b = find(doc, 'BSc Computer Science, State University'), c = find(doc, 'Education')
  const original = JSON.stringify(s.doc)
  s.select({ kind: 'el', id: b.id }); s.setStyle({ bold: true, size: 13, color: [1, 0, 0], underline: true })
  assert.equal(s.doc.els[b.id].style.size, 13)
  s.undo(); assert.equal(JSON.stringify(s.doc), original); s.redo(); assert.equal(s.doc.els[b.id].style.size, 13)
  // painter: source = Experience heading
  s.select({ kind: 'el', id: a.id }); assert.ok(s.startPainter())
  const textBefore = s.doc.els[b.id].text, posBefore = [s.doc.els[b.id].x, s.doc.els[b.id].baseline]
  s.paintOn({ kind: 'el', id: b.id })
  assert.deepEqual(s.doc.els[b.id].style, a.style)
  assert.equal(s.doc.els[b.id].text, textBefore); assert.deepEqual([s.doc.els[b.id].x, s.doc.els[b.id].baseline], posBefore)
  s.undo(); assert.equal(s.doc.els[b.id].style.size, 13)
  // global: all headings matching "Experience" style -> navy to red, undoable
  s.select({ kind: 'el', id: a.id })
  const match = s.matchSelection(); assert.ok(match.els.includes(a.id) && match.els.includes(c.id))
  s.applyToAll(match, { color: [0.8, 0, 0] }, 'Colour'); assert.equal(s.doc.els[c.id].style.color[0], 0.8)
  assert.equal(s.doc.els[find(doc, 'Jane Doe').id].style.color[0], 0.1 , 'unrelated elements untouched')
  s.undo(); assert.equal(s.doc.els[c.id].style.color[0], a.style.color[0])
  assert.equal(s.findReplace('Acme', 'Globex'), 1); assert.equal(find(s.doc, 'Globex Corp') ? 1 : 0, 1)
  s.undo(); assert.ok(find(s.doc, 'Acme Corp'))
})

test('formatting reaches the exported PDF (bold, italic, size, colour, underline, highlight, spacing)', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const t = find(doc, 'BSc Computer Science, State University')
  s.select({ kind: 'el', id: t.id })
  s.setStyle({ bold: true, italic: true, size: 14, color: [0, 0.5, 0], underline: true, strike: true, highlight: [1, 1, 0], charSpacing: 0.5 })
  const { bytes } = await engine.build(buildPlan(s.doc, m))
  const a = await opsOf(bytes, 0)
  const op = a.ops.find((o) => o.size === 14 && Math.abs(o.x - t.x) < 0.01 && Math.abs(o.y - t.baseline) < 0.01)!
  assert.ok(op); assert.deepEqual(op.color!.map((c) => +c.toFixed(1)), [0, 0.5, 0]); assert.equal(op.tc, 0.5)
  const d = await L.PDFDocument.load(bytes)
  const f = readFonts(L, d, d.getPage(0))
  assert.ok(Object.values<any>(f).some((x) => x.baseFont === 'Helvetica-BoldOblique'))
  assert.ok(a.paints >= (await opsOf(fixture('resume.pdf'), 0)).paints + 3, 'highlight + underline + strike drawn')
})

test('Document Reflow: unedited reconstruct is lossless; growth pushes content, followers travel; extra page generated', async () => {
  const { doc, m, engine } = await open('paragraphs.pdf')
  const s = new EditorStore(doc, m)
  const { notes } = s.setMode('reflow'); assert.ok(Array.isArray(notes))
  const blocks = s.doc.blocks!
  assert.ok(blocks.some((b) => b.role === 'heading') && blocks.some((b) => b.role === 'paragraph'))
  assert.ok(blocks.some((b) => b.followers.length), 'right-aligned dates are row followers')
  const plain = buildPlan(s.doc, m)
  assert.ok(plain.pages.every((p) => p.edits.length === 0 && p.draws.length === 0), 'no change => untouched output')
  const p0 = blocks.filter((b) => b.page === 0 && b.role === 'paragraph')[0]
  const orig = s.doc.blocks!.map((b) => b.top)
  s.setBlockText(p0.id, (p0.text + ' ').repeat(2) + 'ENDMARK')
  const f = layoutFlow(s.doc, m)
  assert.ok(f.placed.every((pb) => pb.lines.length > 0))
  const first = f.placed.find((x) => x.block.id === p0.id)!
  const nextBlock = f.placed.find((x) => x.block.id === blocks[blocks.indexOf(p0) + 1].id)!
  assert.ok(nextBlock.rect.top < blocks[blocks.indexOf(p0) + 1].top - 1 || nextBlock.page > 0, 'following block moved down / to next page')
  // grow enough to create an additional page
  s.setBlockText(p0.id, (p0.text + ' ').repeat(40) + 'ENDMARK')
  const rep = s.issues(); assert.ok(rep.pageCount > 2, 'additional pages generated')
  const { bytes, report } = await engine.build(buildPlan(s.doc, m))
  assert.equal(report.pageCount, rep.pageCount)
  const texts = await pageTexts(bytes)
  assert.ok(texts.join('').includes('ENDMARK'))
  // every original word still present exactly once for headings
  for (const h of ['Section 1', 'Section 2', 'Section 3', 'Section 4', 'Company 1']) assert.equal((texts.join('|').match(new RegExp(h + '(?!\\d)', 'g')) ?? []).length, 1, h)
  // dates (followers) still next to their companies: appear once
  assert.equal((texts.join('|').match(/2012 - 2014/g) ?? []).length, 1)
  void orig; void first
  // no text is drawn below the content limit or off page
  for (let i = 0; i < report.pageCount; i++) {
    const a = await opsOf(bytes, i)
    for (const o of a.ops) assert.ok(o.y > 20 && o.y < 792, `baseline ${o.y} page ${i}`)
  }
})

test('reflow edits are undoable and Design Lock switch restores the original model', async () => {
  const { doc, m } = await open('paragraphs.pdf')
  const s = new EditorStore(doc, m)
  const snapshot = JSON.stringify(s.doc)
  s.setMode('reflow')
  const b = s.doc.blocks!.find((x) => x.role === 'paragraph')!
  s.setBlockText(b.id, 'short'); assert.ok(s.doc.blocks!.find((x) => x.id === b.id)!.edited)
  s.setBlockText(b.id, b.text); assert.ok(!s.doc.blocks!.find((x) => x.id === b.id)!.edited, 'reverting text clears edited flag')
  s.undo(); s.undo(); s.undo()
  assert.equal(JSON.stringify(s.doc), snapshot)
})

test('preview of single pages matches the full export for those pages', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  find(doc, 'Jane Doe').text = 'Janet Doe'
  const plan = buildPlan(doc, m)
  const full = await pageTexts((await engine.build(plan)).bytes)
  const prev = await pageTexts((await engine.build(plan, { only: [0] })).bytes)
  assert.equal(prev.length, 1); assert.equal(prev[0], full[0])
})

test('cancellation stops a build', async () => {
  const { doc, m, engine } = await open('many.pdf')
  await assert.rejects(() => engine.build(buildPlan(doc, m), { isCancelled: () => true }), (e: any) => e.code === 'cancelled')
})

test('large document (60 pages): extract + edit + export stays fast; untouched pages unchanged', async () => {
  const t0 = performance.now()
  const { doc, m, engine } = await open('many.pdf')
  const tOpen = performance.now() - t0
  find(doc, 'Page 30 line 5 lorem ipsum dolor sit amet consectetur').text = 'EDITED LINE'
  const t1 = performance.now()
  const { bytes, report } = await engine.build(buildPlan(doc, m))
  const tExport = performance.now() - t1
  assert.equal(report.pageCount, 60)
  const texts = await pageTexts(bytes)
  assert.ok(texts[29].includes('EDITED LINE') && !texts[29].includes('line 5 lorem'))
  assert.ok(texts[10].includes('Page 11 line 1 '))
  console.log(`  [perf] 60 pages: open+extract ${Math.round(tOpen)}ms, export ${Math.round(tExport)}ms`)
  assert.ok(tOpen < 15000 && tExport < 8000)
})

test('exported PDF reopens in a second parser and keeps document structure (page count, sizes)', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  find(doc, 'Jane Doe').text = 'Janet Doe'
  const { bytes } = await engine.build(buildPlan(doc, m))
  const pdf = await loadPdfjs(bytes)
  assert.equal(pdf.numPages, 2)
  const vp = (await pdf.getPage(1)).getViewport({ scale: 1 })
  assert.ok(Math.abs(vp.width - 595.28) < 0.1)
  const re = await L.PDFDocument.load(bytes); assert.equal(re.getPageCount(), 2)
})

test('reflow geometry (read back with pdf.js): shrinking a paragraph moves later blocks up by the same amount, dates stay on their row', async () => {
  const { doc, m, engine, pdf } = await open('paragraphs.pdf')
  const s = new EditorStore(doc, m); s.setMode('reflow')
  const para = s.doc.blocks!.filter((b) => b.page === 0 && b.role === 'paragraph')[0]
  s.setBlockText(para.id, 'Short.')
  const { bytes } = await engine.build(buildPlan(s.doc, m))
  const items = async (b: Uint8Array | any, pg: number) => {
    const d = b instanceof Uint8Array ? await loadPdfjs(b) : b
    const tc = await (await d.getPage(pg + 1)).getTextContent()
    return tc.items.filter((i: any) => i.str.trim()).map((i: any) => ({ s: i.str, x: i.transform[4], y: i.transform[5] }))
  }
  const o = await items(pdf, 0), n = await items(bytes, 0)
  const at = (arr: any[], t: string) => arr.find((i) => i.s === t)
  // heading before the edited paragraph is untouched
  assert.ok(Math.abs(at(o, 'Section 1').y - at(n, 'Section 1').y) < 0.01)
  // "Section 2" is after the edited paragraph in the same column => moved up
  const dy = at(n, 'Section 2').y - at(o, 'Section 2').y
  assert.ok(dy > 20, `expected Section 2 to move up, got ${dy}`)
  // every later item on the page moved by the same amount (rigid shift), including the dates
  for (const t of ['Company 2', '2012 - 2014']) assert.ok(Math.abs((at(n, t).y - at(o, t).y) - dy) < 0.05, t)
  assert.ok(Math.abs(at(n, 'Company 2').y - at(n, '2012 - 2014').y) < 0.05, 'date stays on its heading row')
  // x positions never change in reflow
  assert.ok(Math.abs(at(n, '2012 - 2014').x - at(o, '2012 - 2014').x) < 0.05)
  // the page header band etc. are not part of this fixture; all original lines of untouched paragraphs are still present
  const lorem = o.filter((i: any) => i.s.startsWith('Designed')).length
  assert.ok(n.filter((i: any) => i.s.startsWith('Designed')).length >= lorem - 3)
})

test('export validation reopens the PDF and confirms page count + edited content; catches a wrong export', async () => {
  const { validateExport } = await import('../core/validate.ts')
  const { getPdfjs } = await import('./helpers.ts')
  const pdfjs = await getPdfjs()
  const { doc, m, engine, bytes: src } = await open('resume.pdf')
  find(doc, 'Software Developer').text = 'Senior Software Developer'
  const plan = buildPlan(doc, m)
  const good = await validateExport(pdfjs, (await engine.build(plan)).bytes, doc, plan)
  assert.ok(good.ok, JSON.stringify(good)); assert.equal(good.checked, 1)
  // exporting the unmodified source while the model shows edits must be detected
  const bad = await validateExport(pdfjs, src, doc, plan)
  assert.ok(!bad.ok && bad.missing.length === 1)
  // a wrong plan (edit drawn but original not removed) is caught as a leftover
  const sloppy = { pages: plan.pages.map((p) => ({ ...p, edits: [] })) }
  const leak = await validateExport(pdfjs, (await engine.build(sloppy)).bytes, doc, plan)
  assert.ok(leak.leftovers.length === 1 && !leak.ok)
})

test('file validation: size limit, PDF signature, empty files', async () => {
  const { checkFile, LIMITS } = await import('../core/limits.ts')
  const head = fixture('resume.pdf').slice(0, 1024)
  assert.equal(checkFile('a.pdf', 1000, head).ok, true)
  assert.match((checkFile('a.pdf', 0, head) as any).error, /empty/)
  assert.match((checkFile('a.pdf', LIMITS.maxBytes + 1, head) as any).error, /supports up to 50 MB/)
  assert.match((checkFile('a.pdf', 10, new TextEncoder().encode('hello')) as any).error, /does not look like a PDF/)
})

test('invisible OCR text layer (3 Tr): cover & replace samples bg/fg, removes old 3 Tr op, and draws cover rect on delete', async () => {
  const { validateExport } = await import('../core/validate.ts')
  const { isChanged } = await import('../core/plan.ts')
  const { getPdfjs } = await import('./helpers.ts')
  const { flowOverlays } = await import('../core/store.ts')
  const { canCoverLocked, sampleBackground } = await import('../ui-util.js')

  const pdfDoc = await L.PDFDocument.create()
  const pg = pdfDoc.addPage([400, 400])
  const f = pdfDoc.embedStandardFont('Helvetica')
  const key = pg.node.newFontDictionary(f.name, f.ref)
  const stream = pdfDoc.context.flateStream(new TextEncoder().encode(`BT /${key.decodeText()} 12 Tf 1 0 0 1 50 300 Tm 3 Tr (Scanned OCR line) Tj ET`))
  pg.node.set(L.PDFName.of('Contents'), pdfDoc.context.register(stream))
  const srcBytes = await pdfDoc.save()

  const engine = new PdfEngine(L)
  await engine.open(srcBytes)
  const pdfjs = await getPdfjs()
  const pdf = await loadPdfjs(srcBytes)
  const m = await Measurer.create(L)
  const { doc } = await extractDocument(pdf, async (i) => engine.analyzePage(i), 'ocr.pdf')
  const ocrEl = find(doc, 'Scanned OCR line')
  assert.ok(ocrEl && /Invisible text layer/i.test(ocrEl.locked ?? ''))
  assert.equal(canCoverLocked(ocrEl.locked), true)
  assert.equal(canCoverLocked('Rotated or mirrored text cannot be edited.'), false)

  // Mock 200x200 canvas: white outside, pale-yellow pill inside rect with brown ink (simulates tight badge pill)
  const mockCanvas = {
    width: 200,
    height: 200,
    getContext: () => ({
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4)
        for (let py = 0; py < h; py++) {
          for (let px = 0; px < w; px++) {
            const idx = (py * w + px) * 4
            const ink = w > 1 && h > 1 && (px + py) % 4 === 0
            data[idx] = ink ? 175 : 255
            data[idx + 1] = ink ? 95 : 243
            data[idx + 2] = ink ? 25 : 198
            data[idx + 3] = 255
          }
        }
        return { data }
      },
    }),
  }
  const sampled = sampleBackground(mockCanvas, ocrEl.origBox, doc.pages[0], 0.5)
  assert.equal(sampled.uniform, true)
  assert.ok(Math.abs(sampled.color[1] - 243 / 255) < 0.01 && Math.abs(sampled.color[2] - 198 / 255) < 0.01, 'samples yellow pill bg')
  assert.ok(sampled.fg && Math.abs(sampled.fg[0] - 175 / 255) < 0.02 && sampled.fg[2] < 0.15, 'samples brown ink fg')

  const s = new EditorStore(doc, m)
  assert.equal(flowOverlays(s.doc, s.cascade()).pages[0][0].locked, true)
  s.coverLocked(ocrEl.id, sampled.color, sampled.fg)
  assert.equal(isChanged(s.doc.els[ocrEl.id]), false, 'covering without editing leaves element unchanged')
  assert.equal(flowOverlays(s.doc, s.cascade()).pages[0][0].locked, false, 'covered element unlocked in flow overlays')
  assert.equal(flowOverlays(s.doc, s.cascade()).pages[0][0].changed, false)
  s.setText(ocrEl.id, 'Edited OCR line')
  assert.deepEqual(s.doc.els[ocrEl.id].style.color, sampled.fg)

  const plan = buildPlan(s.doc, m)
  assert.ok(plan.pages[0].draws.some((d) => d.kind === 'rect'))
  assert.ok(plan.pages[0].edits.some((e) => e.action === 'remove'), 'removes old 3 Tr op')
  const { bytes } = await engine.build(plan)
  const val = await validateExport(pdfjs, bytes, s.doc, plan)
  assert.ok(val.ok, JSON.stringify(val))
  const outText = (await pageTexts(bytes))[0]
  assert.ok(outText.includes('Edited OCR line') && !outText.includes('Scanned OCR line'))

  // Deleting a covered OCR element in cascadePlan still emits cover rect + removes 3 Tr op
  s.select({ kind: 'el', id: ocrEl.id })
  s.deleteSelected()
  const delPlan = buildPlan(s.doc, m)
  assert.ok(delPlan.pages[0].draws.some((d) => d.kind === 'rect'), 'cover rect preserved when deleted')
  assert.ok(delPlan.pages[0].edits.some((e) => e.action === 'remove'))
})

test('detects box + initial left/center/right alignment; center moves right-aligned text left into box center', async () => {
  const { layoutElement } = await import('../core/layout.ts')
  const { isChanged } = await import('../core/plan.ts')
  const pdfDoc = await L.PDFDocument.create()
  const pg = pdfDoc.addPage([600, 400])
  const f = pdfDoc.embedStandardFont('Helvetica')
  const key = pg.node.newFontDictionary(f.name, f.ref)
  const k = key.decodeText()
  const stream = pdfDoc.context.flateStream(new TextEncoder().encode(
    `BT /${k} 14 Tf 1 0 0 1 50 350 Tm (CORPORATE EXECUTIVE KPI & MULTI-YEAR OVERVIEW) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 50 310 Tm (FUNCTIONAL DEPARTMENT) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 300 310 Tm (BUDGET ALLOCATED) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 50 280 Tm (Security & Legal) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 370 280 Tm ($1,250) Tj ET\n`
  ))
  pg.node.set(L.PDFName.of('Contents'), pdfDoc.context.register(stream))
  const bytes = await pdfDoc.save()
  const engine = new PdfEngine(L)
  await engine.open(bytes)
  const m = await Measurer.create(L)
  const { doc } = await extractDocument(await loadPdfjs(bytes), async (i) => engine.analyzePage(i), 'table.pdf')

  const sec = find(doc, 'Security & Legal')
  const col2 = find(doc, 'BUDGET ALLOCATED')
  const amt = find(doc, '$1,250')
  assert.equal(sec.style.align, 'left')
  assert.equal(amt.style.align, 'right', 'detects right-aligned column item')
  assert.equal(isChanged(amt), false, 'initial alignment detection does not mark untouched element changed')
  assert.ok(sec.origBox.x + sec.maxW < col2.origBox.x, 'maxW clamped before next column despite empty cell')

  const s = new EditorStore(doc, m)
  s.select({ kind: 'el', id: sec.id })
  s.setStyle({ align: 'center' }, 'Alignment')
  const centered = layoutElement(s.doc.els[sec.id], m)
  assert.ok(centered.lines[0].x > sec.origBox.x + 5, 'left-aligned text moves right into column center')
  assert.ok(centered.lines[0].x + centered.lines[0].width < col2.origBox.x, 'centered text stays inside column 1')

  // Right-aligned item in column 2 moves LEFT when switched to center or left
  s.select({ kind: 'el', id: amt.id })
  s.setStyle({ align: 'center' }, 'Alignment')
  const amtCentered = layoutElement(s.doc.els[amt.id], m)
  assert.ok(amtCentered.lines[0].x < amt.origBox.x - 10, 'right-aligned text moves LEFT into column 2 center')
  assert.ok(amtCentered.lines[0].x > col2.origBox.x, 'centered text stays inside column 2')
  s.setStyle({ align: 'left' }, 'Alignment')
  const amtLeft = layoutElement(s.doc.els[amt.id], m)
  assert.ok(Math.abs(amtLeft.lines[0].x - col2.origBox.x) < 2, 'left align moves right-aligned text to column 2 left edge')
})

test('commitRuns splits a single line into styled runs, shifts trailing piece, and exports cleanly', async () => {
  const { validateExport } = await import('../core/validate.ts')
  const { getPdfjs } = await import('./helpers.ts')
  const { doc, m, engine } = await open('resume.pdf')
  const el = find(doc, 'BSc Computer Science, State University')
  const s = new EditorStore(doc, m)
  const snap = JSON.stringify(s.doc)

  const midStyle = { ...el.style, bold: true, size: 18 }
  assert.equal(s.commitRuns(el.id, [
    { text: 'BSc ', style: el.style },
    { text: 'Computer', style: midStyle },
    { text: ' Science, State University', style: el.style },
  ]), true)

  const before = s.doc.els[el.id]
  const midId = s.doc.order[s.doc.order.indexOf(el.id) + 1]
  const afterId = s.doc.order[s.doc.order.indexOf(el.id) + 2]
  const mid = s.doc.els[midId], after = s.doc.els[afterId]
  assert.equal(before.text, 'BSc')
  assert.equal(before.style.bold, el.style.bold, 'unselected prefix keeps original weight')
  assert.equal(mid.text, 'Computer')
  assert.equal(mid.style.bold, true)
  assert.equal(mid.style.size, 18)
  assert.equal(after.text, ' Science, State University')
  assert.equal(after.style.size, el.style.size, 'unselected suffix keeps original size')
  assert.ok(after.x >= mid.x + m.width('Computer', mid.style) - 0.5, 'trailing piece shifts right so bigger word does not overlap')

  const plan = buildPlan(s.doc, m)
  const { bytes } = await engine.build(plan)
  const val = await validateExport(await getPdfjs(), bytes, s.doc, plan)
  assert.ok(val.ok, JSON.stringify(val))

  s.undo()
  assert.equal(JSON.stringify(s.doc), snap, 'one undo restores original single unsplit element')

  // Bolding the last word of a line must not wrap the prefix or shift the line below down
  const nextLine = s.doc.order.map((id) => s.doc.els[id]).find((e) => e.page === el.page && e.origBaseline < el.origBaseline)
  assert.ok(nextLine)
  const splitIdx = el.text.lastIndexOf(' ') + 1
  s.commitRuns(el.id, [
    { text: el.text.slice(0, splitIdx), style: el.style },
    { text: el.text.slice(splitIdx), style: { ...el.style, bold: true } },
  ])
  const flowRes = s.cascade()
  assert.ok((flowRes.rects.get(el.id)?.h ?? Infinity) <= el.origBox.h + 2, 'prefix stays on 1 line')
  assert.ok(Math.abs(flowRes.shifts.get(nextLine.id)?.dy ?? 0) < 0.01, 'line below does not shift down')

  // Now bold the split prefix via setStyle: trailing bold word shifts right and prefix stays 1 line
  const lastId = s.doc.order[s.doc.order.indexOf(el.id) + 1]
  const xLastBefore = s.doc.els[lastId].x
  s.select({ kind: 'el', id: el.id })
  s.setStyle({ bold: true }, 'Bold')
  assert.ok(s.doc.els[lastId].x > xLastBefore + 2, 'trailing split word shifts right when prefix is bolded')
  const flowRes2 = s.cascade()
  assert.ok((flowRes2.rects.get(el.id)?.h ?? Infinity) <= el.origBox.h + 2, 'bolded prefix stays on 1 line without wrapping')
  assert.ok(Math.abs(flowRes2.shifts.get(nextLine.id)?.dy ?? 0) < 0.01, 'line below still does not shift down')
})

test('addText stays pinned at click point without disrupting tables/pages and deletes cleanly', async () => {
  const pdfDoc = await L.PDFDocument.create()
  const pg = pdfDoc.addPage([600, 400])
  const f = pdfDoc.embedStandardFont('Helvetica')
  const k = pg.node.newFontDictionary(f.name, f.ref).decodeText()
  const stream = pdfDoc.context.flateStream(new TextEncoder().encode(
    `BT /${k} 10 Tf 1 0 0 1 480 370 Tm ($1,250) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 50 370 Tm (Header) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 50 300 Tm (Row 1) Tj ET\n` +
    `BT /${k} 10 Tf 1 0 0 1 480 300 Tm ($900) Tj ET\n`
  ))
  pg.node.set(L.PDFName.of('Contents'), pdfDoc.context.register(stream))
  const bytes = await pdfDoc.save()
  const engine = new PdfEngine(L)
  await engine.open(bytes)
  const m = await Measurer.create(L)
  const { doc } = await extractDocument(await loadPdfjs(bytes), async (i) => engine.analyzePage(i), 'blank.pdf')
  const s = new EditorStore(doc, m)
  const baseCount = s.doc.order.length
  const baseLanes = s.cascade().lanes

  const id = s.addText(0, 120, 40, 'Added note')
  const added = s.doc.els[id]
  assert.equal(added.style.align, 'left')
  assert.equal(added.style.lineHeight, 1.33)
  assert.equal(added.pinned, true)
  const res = s.cascade()
  assert.equal(res.pageCount, 1, 'adding near page bottom does not overflow to page 2')
  assert.equal(res.shifts.get(id)?.page, 0)
  assert.ok(Math.abs((res.rects.get(id)?.x ?? 0) - 120) < 0.5, 'stays at clicked x, not pushed right')
  assert.deepEqual(res.lanes, baseLanes, 'does not disturb existing lanes')

  assert.equal(s.deleteSelected(), true)
  assert.equal(s.doc.els[id], undefined, 'created element removed cleanly')
  assert.equal(s.doc.order.length, baseCount, 'existing elements unaffected')
})

test('custom TTF font families measure, embed via fontkit, and export cleanly', async () => {
  const { validateExport } = await import('../core/validate.ts')
  const { getPdfjs } = await import('./helpers.ts')
  const { doc, m, engine } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const el = find(doc, 'Jane Doe')
  await m.loadFamily('Inter')
  s.select({ kind: 'el', id: el.id })
  s.setStyle({ family: 'Inter', bold: true }, 'Font family')
  assert.ok(m.width('Jane Doe', s.doc.els[el.id].style) > 0)

  const plan = buildPlan(s.doc, m)
  const { bytes } = await engine.build(plan)
  const val = await validateExport(await getPdfjs(), bytes, s.doc, plan)
  assert.ok(val.ok, JSON.stringify(val))
})

test('redactions: add, recolour, undo/redo, deleteSelected, and plan rect draw', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const id = s.addRedaction(0, { x: 40, y: 700, w: 120, h: 18 }, 'black')
  assert.ok(id)
  assert.equal(s.selection?.kind, 'redact')
  assert.equal(s.changedCount(), 1)
  assert.equal(s.setStyle({ bold: true }), false)

  s.setRedactionFill(id, 'grey')
  const plan = buildPlan(s.doc, m)
  assert.ok(plan.pages[0].draws.some((d) => d.kind === 'rect' && d.x === 40 && d.w === 120 && d.color[0] === 0.5))

  s.undo()
  assert.equal(s.doc.redactions?.[0]?.fill, 'black')
  s.redo()
  assert.equal(s.doc.redactions?.[0]?.fill, 'grey')

  assert.equal(s.deleteSelected(), true)
  assert.equal(s.doc.redactions?.length, 0)
  assert.equal(s.selection, null)
})

test('images: add, move/resize, replace existing PDF logo, undo/redo, and export', async () => {
  const PNG_1X1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const { doc, m, engine } = await open('resume.pdf')
  const before = await opsOf(fixture('resume.pdf'), 0)
  const s = new EditorStore(doc, m)

  // 1. Add a new image
  const imgId = s.addImage(0, { x: 40, y: 600, w: 80, h: 40 }, { mime: 'image/png', bytes: PNG_1X1, w: 1, h: 1 })
  assert.ok(imgId)
  s.updateImageRect(imgId, { x: 50, y: 610, w: 100, h: 50 })
  const built1 = await engine.build(buildPlan(s.doc, m))
  const afterAdd = await opsOf(built1.bytes, 0)
  assert.equal(afterAdd.images, before.images + 1)

  // 2. Replace existing PDF image if present
  const pdfImg = s.doc.objects?.find((o) => o.page === 0 && o.kind === 'image')
  assert.ok(pdfImg, 'resume.pdf fixture has an existing image object')
  const repId = s.replacePdfImage(pdfImg.id, { mime: 'image/png', bytes: PNG_1X1, w: 1, h: 1 })
  assert.ok(repId)
  assert.ok(s.doc.removedObjects?.includes(pdfImg.id))
  const built2 = await engine.build(buildPlan(s.doc, m))
  const afterRep = await opsOf(built2.bytes, 0)
  assert.equal(afterRep.images, before.images + 1, 'old Do removed, new image + added image present')

  // 3. Undo restores old PDF image
  s.undo()
  assert.ok(!s.doc.removedObjects?.includes(pdfImg.id))
})

test('tables: insert, add/remove row & col, delete, undo/redo, and export', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 60, 500, 2, 2)
  assert.ok(tid)
  assert.equal(s.selection?.kind, 'table')
  let tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.cells.length, 4)

  s.addTableRow(tid)
  s.addTableCol(tid)
  tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.ys.length, 4)
  assert.equal(tbl.xs.length, 4)
  assert.equal(tbl.cells.length, 9)

  const plan = buildPlan(s.doc, m)
  assert.ok(plan.pages[0].draws.some((d) => d.kind === 'text' && d.text === 'Header 3'))
  const { bytes } = await engine.build(plan)
  assert.ok((await pageTexts(bytes))[0].includes('Header 3'))

  s.removeTableRow(tid)
  s.removeTableCol(tid)
  tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.cells.length, 4)

  assert.equal(s.deleteSelected(), true)
  assert.ok(!s.doc.tables!.some((t) => t.id === tid && !t.deleted))
  s.undo()
  assert.ok(s.doc.tables!.some((t) => t.id === tid && !t.deleted))
})

test('tables: deleting middle row or middle column shifts remaining cells like MS Word', async () => {
  const { doc, m, engine } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 60, 500, 3, 3)!
  const row2Cell0 = s.doc.tables!.find((t) => t.id === tid)!.cells.find((c) => c.r === 2 && c.c === 0)!.elIds[0]
  const col2Cell0 = s.doc.tables!.find((t) => t.id === tid)!.cells.find((c) => c.r === 0 && c.c === 2)!.elIds[0]
  s.setText(row2Cell0, 'KeepRow2')
  s.setText(col2Cell0, 'KeepCol2')

  const origY2 = s.doc.els[row2Cell0].baseline
  const origX2 = s.doc.els[col2Cell0].x
  s.removeTableRowAt(tid, 1) // delete middle row 1
  s.removeTableColAt(tid, 1) // delete middle col 1

  const tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.ys.length, 3)
  assert.equal(tbl.xs.length, 3)
  assert.ok(s.doc.els[row2Cell0].baseline > origY2, 'bottom row shifted up into gap')
  assert.ok(s.doc.els[col2Cell0].x < origX2, 'right column shifted left into gap')

  const { bytes } = await engine.build(buildPlan(s.doc, m))
  const txt = (await pageTexts(bytes))[0]
  assert.ok(txt.includes('KeepRow2') && txt.includes('KeepCol2'))
  assert.ok(!txt.includes('Header 2'), 'deleted middle column header removed')
})

test('flow: spanner heading on page 2 does not pull page 2 table back onto page 1', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const p0El = Object.values<any>(s.doc.els).find((e) => e.page === 0 && !e.locked)!
  s.setText(p0El.id, p0El.text + ' edited')
  const res = s.cascade()
  for (const e of Object.values<any>(s.doc.els)) {
    if (e.page === 1 && !e.deleted && res.shifts.has(e.id)) {
      assert.ok(res.shifts.get(e.id)!.page >= 1, `page 2 element "${e.text}" must never jump back to page 1`)
    }
  }
})

test('tables: adding rows pushes existing text below instead of overlapping it', async () => {
  const { doc, m } = await open('resume.pdf')
  const { intersects } = await import('../core/geometry.ts')
  const s = new EditorStore(doc, m)
  // Pick a real page-0 heading/line near the middle and insert an existing-style table right above it
  const below = Object.values<any>(s.doc.els).find((e) => e.page === 0 && !e.locked && e.origBaseline < 660 && e.origBaseline > 400)!
  assert.ok(below)
  const tTop = below.origBox.y + below.origBox.h + 54
  const tid = s.insertTable(0, 40, tTop, 2, 2)!
  // Mark table as an existing PDF table (created=false) so new rows participate in flow
  s.doc = { ...s.doc, tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, created: false } : t)) }
  s.addTableRow(tid)
  s.addTableRow(tid)
  const res = s.cascade()
  const belowRect = res.rects.get(below.id)!
  const t = s.doc.tables!.find((x) => x.id === tid)!
  const lastRowCellId = t.cells.find((c) => c.r === t.ys.length - 2)!.elIds[0]
  const lastRowRect = res.rects.get(lastRowCellId)!
  assert.ok(!intersects(lastRowRect, belowRect), 'added table row must not overlap text below')
  assert.ok(belowRect.y + belowRect.h < lastRowRect.y, 'text below table must be pushed downward')
})

test('tables: spanner table pushes down new global lane below it, and tight addCol scales to fit margins', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  // On page 1 (index 1) of resume.pdf, insert a full-width spanner table above existing page-1 content
  const p1Top = Math.max(...Object.values<any>(s.doc.els).filter((e) => e.page === 1).map((e) => e.origBox.y + e.origBox.h))
  const tid = s.insertTable(1, 36, p1Top + 30, 2, 3)!
  s.doc = { ...s.doc, tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, created: false } : t)) }
  // Make column-2 cell font size 8pt so newly added row/col inherits 8pt
  const c12 = s.doc.tables!.find((t) => t.id === tid)!.cells.find((c) => c.r === 1 && c.c === 2)!.elIds[0]
  s.select({ kind: 'el', id: c12 })
  s.setStyle({ size: 8 })

  const beforeW = s.doc.tables!.find((t) => t.id === tid)!.rect.w
  s.addTableRow(tid)
  s.addTableCol(tid)
  const tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.xs.length, 5)
  assert.ok(tbl.xs[4] <= s.doc.pages[1].x0 + s.doc.pages[1].width - 23.9, 'tight addCol stays within right margin')
  assert.ok(tbl.rect.w >= beforeW, 'table expands cleanly within margins')
  const addedCellId = tbl.cells.find((c) => c.r === 2 && c.c === 3)!.elIds[0]
  assert.equal(s.doc.els[addedCellId].style.size, 8, 'added row/col inherits existing cell font size')

  const res = s.cascade()
  const p1Below = Object.values<any>(s.doc.els).find((e) => e.page === 1 && !e.created && !e.locked)!
  const belowSh = res.shifts.get(p1Below.id)!
  assert.ok(belowSh.dy < 0 || belowSh.page > 1, 'content below spanner table on page 2 is pushed down')
})

test('tables: tight addCol scales adjacent fills seamlessly and keeps right-aligned numbers inside column', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 36, 650, 2, 3)!
  // Attach two adjacent header fills and place a right-aligned number at col 2's right edge
  let tbl = s.doc.tables!.find((t) => t.id === tid)!
  const c12Id = tbl.cells.find((c) => c.r === 1 && c.c === 2)!.elIds[0]
  s.setText(c12Id, '$1,250,000')
  const tw = m.width('$1,250,000', s.doc.els[c12Id].style)
  const rightAlignedX = tbl.xs[3] - tbl.padX - tw
  s.doc = {
    ...s.doc,
    els: { ...s.doc.els, [c12Id]: { ...s.doc.els[c12Id], x: rightAlignedX, origX: rightAlignedX } },
    tables: s.doc.tables!.map((t) => (t.id === tid ? {
      ...t,
      fills: [
        { x0: t.xs[0], x1: t.xs[1], y0: t.ys[1], y1: t.ys[0], color: [0.1, 0.2, 0.4], rowIdx: 0, ops: [], translatable: false, from: 0, span: 0 },
        { x0: t.xs[1], x1: t.xs[3], y0: t.ys[1], y1: t.ys[0], color: [0.1, 0.2, 0.4], rowIdx: 0, ops: [], translatable: false, from: 0, span: 0 },
      ],
    } : t)),
  }
  // Fill page width first with one addCol, then force scaling on a second addCol
  s.addTableCol(tid)
  s.addTableCol(tid)
  tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(tbl.fills![0].x1, tbl.fills![1].x0, 'adjacent fills meet with zero gap after scaling')
  assert.equal(tbl.fills![1].x1, tbl.xs[tbl.xs.length - 1], 'last fill extends to new table right edge')
  const numEl = s.doc.els[c12Id]
  assert.ok(numEl.x + tw <= tbl.xs[3] + 0.1, 'right-aligned number stays inside narrowed column')
})

test('tables: tight addCol preserves merged header span without wrapping or inflating header height', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 36, 650, 2, 4)!
  let tbl = s.doc.tables!.find((t) => t.id === tid)!
  // Simulate merged row 0: text in col 0 and wide title in col 2 spanning empty cols 1 & 3
  const c01 = tbl.cells.find((c) => c.r === 0 && c.c === 1)!.elIds[0]
  const c02 = tbl.cells.find((c) => c.r === 0 && c.c === 2)!.elIds[0]
  const c03 = tbl.cells.find((c) => c.r === 0 && c.c === 3)!.elIds[0]
  s.setText(c02, 'FY 2026 Regional Revenue ($ USD)')
  s.doc = {
    ...s.doc,
    els: {
      ...s.doc.els,
      [c01]: { ...s.doc.els[c01], deleted: true },
      [c03]: { ...s.doc.els[c03], deleted: true },
    },
    tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, mergedRows: [0] } : t)),
  }
  const beforeRow1Y = tbl.ys[1]
  s.addTableCol(tid)
  tbl = s.doc.tables!.find((t) => t.id === tid)!
  const titleEl = s.doc.els[c02]
  assert.ok(titleEl.maxW > (tbl.xs[3] - tbl.xs[2]) * 1.5, 'merged header cell keeps multi-column maxW')
  const res = s.cascade()
  const r1Id = tbl.cells.find((c) => c.r === 1 && c.c === 0)!.elIds[0]
  assert.ok((res.shifts.get(r1Id)?.dy ?? 0) >= -2, 'row 1 is not pushed down by wrapped merged header')
  assert.equal(tbl.ys[1], beforeRow1Y)
})

test('tables: header anchor higher than left follower does not clamp effW to 20pt on addCol', async () => {
  const { doc, m } = await open('resume.pdf')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 36, 760, 2, 4)!
  let tbl = s.doc.tables!.find((t) => t.id === tid)!
  const c00 = tbl.cells.find((c) => c.r === 0 && c.c === 0)!.elIds[0]
  const c01 = tbl.cells.find((c) => c.r === 0 && c.c === 1)!.elIds[0]
  const c02 = tbl.cells.find((c) => c.r === 0 && c.c === 2)!.elIds[0]
  const c03 = tbl.cells.find((c) => c.r === 0 && c.c === 3)!.elIds[0]
  s.setText(c00, 'Department')
  s.setText(c02, 'FY 2026 Regional Revenue ($ USD)')
  s.doc = {
    ...s.doc,
    els: {
      ...s.doc.els,
      [c00]: { ...s.doc.els[c00], pinned: false },
      [c01]: { ...s.doc.els[c01], deleted: true },
      [c02]: { ...s.doc.els[c02], pinned: false, baseline: s.doc.els[c02].baseline + 1.5, origBaseline: s.doc.els[c02].origBaseline + 1.5, origBox: { ...s.doc.els[c02].origBox, y: s.doc.els[c02].origBox.y + 1.5 } },
      [c03]: { ...s.doc.els[c03], deleted: true },
      [tbl.cells.find((c) => c.r === 1 && c.c === 0)!.elIds[0]]: { ...s.doc.els[tbl.cells.find((c) => c.r === 1 && c.c === 0)!.elIds[0]], pinned: false },
    },
    tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, mergedRows: [] } : t)),
  }
  s.addTableCol(tid)
  tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.ok(s.doc.els[c02].maxW > (tbl.xs[3] - tbl.xs[2]) * 1.5, 'empty-neighbor header keeps spanned maxW even without mergedRows')
  const res = s.cascade()
  const titleRect = res.rects.get(c02)!
  assert.ok(titleRect.h < 25, `header should not wrap into narrow stack (got h=${titleRect.h})`)
  const r1Id = tbl.cells.find((c) => c.r === 1 && c.c === 0)!.elIds[0]
  const dy = res.shifts.get(r1Id)?.dy ?? 0
  assert.ok(dy >= -5, `row 1 stays directly beneath header row (got dy=${dy})`)
})

test('tables & images: resizeTable scales grid and pushes below content; updatePdfImageRect scales Do op', async () => {
  const { cascadePlan } = await import('../core/plan.ts')
  const { doc, m } = await open('resume.pdf')
  const below = find(doc, 'BSc Computer Science, State University')
  const s = new EditorStore(doc, m)
  const tid = s.insertTable(0, 36, below.origBox.y + 80, 2, 2)!
  let origTbl = s.doc.tables!.find((t) => t.id === tid)!
  const els = { ...s.doc.els }
  for (const c of origTbl.cells) for (const id of c.elIds) els[id] = { ...els[id], pinned: false }
  s.doc = { ...s.doc, els, tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, created: false } : t)) }
  origTbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(s.resizeTable(tid, { x: origTbl.rect.x, y: origTbl.rect.y - 60, w: origTbl.rect.w * 0.8, h: origTbl.rect.h + 60 }), true)
  const resized = s.doc.tables!.find((t) => t.id === tid)!
  assert.ok(resized.rect.h > origTbl.rect.h + 50, 'table grew taller')
  const res = s.cascade()
  const belowBox = res.rects.get(below.id)!
  assert.ok(belowBox.y + belowBox.h < resized.ys[resized.ys.length - 1] - 5, 'text below resized table clears table bottom border')
  // Moving the table further down also pushes text beneath it without overlap
  assert.equal(s.resizeTable(tid, { ...resized.rect, y: resized.rect.y - 40 }), true)
  const movedTbl = s.doc.tables!.find((t) => t.id === tid)!
  const movedBelow = s.cascade().rects.get(below.id)!
  assert.ok(movedBelow.y + movedBelow.h < movedTbl.ys[movedTbl.ys.length - 1] - 5, 'text below moved table clears table bottom border')

  const imgTop = below.origBox.y + 90
  const imgObj = { id: 'obj_img_test', page: 0, kind: 'image' as const, rect: { x: below.origBox.x, y: imgTop - 50, w: 100, h: 50 }, ops: [0, 1], translatable: false, flow: 'inline' as const, anchorId: null, keepTogetherId: null, locked: null, color: [0, 0, 0] as [number, number, number] }
  const sImg = new EditorStore({ ...doc, objects: [imgObj] }, m)
  assert.equal(sImg.updatePdfImageRect('obj_img_test', { x: below.origBox.x + 10, y: imgTop - 100, w: 200, h: 100 }), true)
  const pl = cascadePlan(sImg.doc, m)
  const tr = pl.pages[0].edits.find((e) => e.action === 'translate') as any
  assert.ok(tr && tr.idx === 1 && tr.span === 1 && tr.a === 2 && tr.d === 2, 'pdfimg resize wraps single Do op with balanced CTM scale')
  // Growing a pdfimg downward (same top edge) pushes unlocked text below it
  assert.equal(sImg.updatePdfImageRect('obj_img_test', { x: below.origBox.x, y: below.origBox.y - 30, w: 120, h: imgTop - (below.origBox.y - 30) }), true)
  const res2 = sImg.cascade()
  assert.ok((res2.shifts.get(below.id)?.dy ?? 0) < -20, 'text below resized pdfimg is pushed downward')
  // Dragging/moving a pdfimg down below lower text leaves the text above in place
  assert.equal(sImg.updatePdfImageRect('obj_img_test', { x: below.origBox.x, y: 120, w: 100, h: 50 }), true)
  const resMovedImg = sImg.cascade()
  assert.ok(Math.abs((resMovedImg.shifts.get(below.id)?.dy ?? 0)) < 1, 'moving pdfimg down past text does not drag text above down with it')

  // Resizing a clean PDF table wider+taller (without wrapping cells) still triggers pushdown, and growing into leading Shift+Enter blank space does not prematurely push text off-page
  const s2 = new EditorStore(doc, m)
  const tid2 = s2.insertTable(0, 36, 360, 2, 2)!
  const subId = s2.addText(0, 36, 280, 'Borderless Summary')!
  const t2 = s2.doc.tables!.find((t) => t.id === tid2)!
  const cleanEls = { ...s2.doc.els }
  for (const c of t2.cells) for (const id of c.elIds) cleanEls[id] = { ...cleanEls[id], pinned: false, originalText: cleanEls[id].text, created: false }
  cleanEls[subId] = { ...cleanEls[subId], pinned: false, created: false, originalText: 'Borderless Summary' }
  s2.doc = { ...s2.doc, els: cleanEls, tables: s2.doc.tables!.map((t) => (t.id === tid2 ? { ...t, created: false } : t)) }
  const origTbl2 = s2.doc.tables!.find((t) => t.id === tid2)!
  // Add 4 leading blank lines above `sub` (~50pt of empty whitespace between table bottom ~316 and visible text ~230)
  s2.setText(subId, '\n\n\n\nBorderless Summary')
  const visBefore = s2.cascade().rects.get(subId)!
  // Grow table down by 20pt into the empty whitespace above `sub`'s visible text: visible text stays at same Y
  assert.equal(s2.resizeTable(tid2, { x: origTbl2.rect.x, y: origTbl2.rect.y - 20, w: origTbl2.rect.w + 40, h: origTbl2.rect.h + 20 }), true)
  const visMid = s2.cascade().rects.get(subId)!
  assert.ok(Math.abs(visMid.y - visBefore.y) < 5, `growing into Shift+Enter blank space does not push visible text further down (before=${visBefore.y}, mid=${visMid.y})`)
  // Grow table all the way past visible text: visible text is pushed below the table
  assert.equal(s2.resizeTable(tid2, { x: origTbl2.rect.x, y: origTbl2.rect.y - 160, w: origTbl2.rect.w + 40, h: origTbl2.rect.h + 160 }), true)
  const resBig = s2.cascade()
  const bigTbl = s2.doc.tables!.find((t) => t.id === tid2)!
  const bigSub = resBig.rects.get(subId)!
  assert.ok(bigSub.y + 11 < bigTbl.ys[bigTbl.ys.length - 1] - 5, `large resize pushes visible text below table bottom (subY=${bigSub.y}, tblBot=${bigTbl.ys[bigTbl.ys.length - 1]})`)

  // Dragging a table down below lower text into empty bottom space keeps the above text in place
  const s3 = new EditorStore(doc, m)
  const tid3 = s3.insertTable(0, 36, 420, 2, 4)!
  const t3 = s3.doc.tables!.find((t) => t.id === tid3)!
  const c02Id = t3.cells.find((c) => c.r === 0 && c.c === 2)!.elIds[0]
  const c01Id = t3.cells.find((c) => c.r === 0 && c.c === 1)!.elIds[0]
  const c03Id = t3.cells.find((c) => c.r === 0 && c.c === 3)!.elIds[0]
  s3.setText(c02Id, 'FY 2026 Regional Revenue ($ USD)')
  const lowerId = s3.addText(0, 36, 340, 'Borderless Summary')!
  const els3 = { ...s3.doc.els, [c01Id]: { ...s3.doc.els[c01Id], deleted: true }, [c03Id]: { ...s3.doc.els[c03Id], deleted: true }, [lowerId]: { ...s3.doc.els[lowerId], pinned: false, created: false, originalText: 'Borderless Summary' } }
  for (const c of t3.cells) for (const id of c.elIds) if (id !== c01Id && id !== c03Id) els3[id] = { ...els3[id], pinned: false, created: false, originalText: els3[id].text, wrap: false }
  s3.doc = { ...s3.doc, els: els3, tables: s3.doc.tables!.map((t) => (t.id === tid3 ? { ...t, created: false } : t)) }
  const t3Before = s3.doc.tables!.find((t) => t.id === tid3)!
  const lowerBefore = s3.cascade().rects.get(lowerId)!
  assert.equal(s3.resizeTable(tid3, { ...t3Before.rect, y: 180 }), true)
  const res3 = s3.cascade()
  const lowerAfter = res3.rects.get(lowerId)!
  assert.ok(Math.abs(lowerAfter.y - lowerBefore.y) < 2, `dragging table to bottom keeps above text put (before=${lowerBefore.y}, after=${lowerAfter.y})`)
  assert.equal(s3.doc.els[c02Id].wrap, false, 'spanned header does not wrap when moving table')
  assert.ok(res3.rects.get(c02Id)!.h < 20, 'spanned header renders on 1 line')
})

test('cross-page move: uploaded image, PDF Do image, and table move cleanly onto page 2 and export', async () => {
  const { cascadePlan } = await import('../core/plan.ts')
  const { doc, m } = await open('resume.pdf')
  assert.ok(doc.pages.length >= 2)
  const s = new EditorStore(doc, m)
  // 1. Uploaded image moved to page 2
  const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,222,0,0,0,12,73,68,65,84,8,215,99,248,207,192,0,0,3,1,1,0,24,221,141,176,0,0,0,0,73,69,78,68,174,66,96,130])
  const imId = s.addImage(0, { x: 60, y: 500, w: 80, h: 60 }, { mime: 'image/png', bytes: png, w: 1, h: 1 })!
  assert.equal(s.updateImageRect(imId, { x: 90, y: 400, w: 80, h: 60 }, 1), true)
  assert.equal(s.doc.addedImages!.find((x) => x.id === imId)!.page, 1)

  // 2. Existing PDF Do image moved to page 2 -> removed from page 0, drawn as xobject on page 1
  const imgObj = { id: 'obj_p0', page: 0, kind: 'image' as const, rect: { x: 50, y: 500, w: 100, h: 50 }, ops: [0, 1], xobjName: 'Im1', translatable: false, flow: 'inline' as const, anchorId: null, keepTogetherId: null, locked: null, color: [0, 0, 0] as [number, number, number] }
  s.doc = { ...s.doc, objects: [imgObj] }
  assert.equal(s.updatePdfImageRect('obj_p0', { x: 100, y: 300, w: 120, h: 60 }, 1), true)
  assert.equal(s.doc.objectPages!['obj_p0'], 1)

  // 3. Table moved from page 0 to page 2 -> rules/fills/cells render on page 1, old rules removed from page 0
  const tid = s.insertTable(0, 36, 650, 2, 2)!
  const tbl = s.doc.tables!.find((t) => t.id === tid)!
  s.doc = { ...s.doc, tables: s.doc.tables!.map((t) => (t.id === tid ? { ...t, ruleOps: [2, 3], created: false } : t)) }
  assert.equal(s.resizeTable(tid, { ...s.doc.tables!.find((t) => t.id === tid)!.rect, y: 300 }, 1), true)
  const movedTbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.equal(movedTbl.page, 1)
  assert.equal(movedTbl.origPage, 0)
  const pl = cascadePlan(s.doc, m)
  assert.ok(pl.pages[0].edits.some((e) => e.action === 'remove' && e.idx === 1), 'removes source Do op on page 0')
  assert.ok(pl.pages[0].edits.some((e) => e.action === 'remove' && e.idx === 2), 'removes table ruleOps on origPage 0')
  assert.ok(pl.pages[1].draws.some((d) => d.kind === 'xobject' && d.srcPage === 0 && d.name === 'Im1'), 'draws moved xobject on page 1')
  assert.ok(pl.pages[1].draws.some((d) => d.kind === 'image'), 'draws moved uploaded image on page 1')
  assert.ok(pl.pages[1].draws.some((d) => d.kind === 'text' && d.text === 'Header 1'), 'draws moved table header text on page 1')
})

test('end-to-end export: cross-page PDF Do image, rotation, table colours, and redaction move/resize', async () => {
  const { cascadePlan } = await import('../core/plan.ts')
  const { extractDocument } = await import('../core/extract.ts')
  const { loadPdfjs } = await import('./helpers.ts')
  const { readContent } = await import('../core/pdflibInfo.ts')

  // Create real 2-page PDF with PNG image on page 0
  const rawPdf = await L.PDFDocument.create()
  const p0 = rawPdf.addPage([595, 842]), p1 = rawPdf.addPage([595, 842])
  const helv = await rawPdf.embedStandardFont('Helvetica')
  p0.drawText('Page 1 caption', { x: 72, y: 700, size: 12, font: helv })
  p1.drawText('Page 2 target', { x: 72, y: 700, size: 12, font: helv })
  const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,2,0,0,0,144,119,83,222,0,0,0,12,73,68,65,84,8,215,99,248,207,192,0,0,3,1,1,0,24,221,141,176,0,0,0,0,73,69,78,68,174,66,96,130])
  const emb = await rawPdf.embedPng(png)
  p0.drawImage(emb, { x: 72, y: 550, width: 100, height: 60 })
  const rawBytes = new Uint8Array(await rawPdf.save())

  const eng = new PdfEngine(L)
  await eng.open(rawBytes.slice())
  const { doc } = await extractDocument(await loadPdfjs(rawBytes), async (i) => eng.analyzePage(i), 'ximg.pdf')
  const m = await Measurer.create(L)
  const s = new EditorStore(doc, m)

  // Move + rotate existing PDF Do image to page 1, add & rotate uploaded image, add & move/resize redaction, recolour table
  const pdfImg = s.doc.objects!.find((o) => o.kind === 'image')!
  assert.equal(s.updatePdfImageRect(pdfImg.id, { x: 150, y: 300, w: 120, h: 72 }, 1), true)
  assert.equal(s.updatePdfImageRotation(pdfImg.id, 90), true)

  const upId = s.addImage(0, { x: 100, y: 400, w: 80, h: 40 }, { mime: 'image/png', bytes: png, w: 1, h: 1 })!
  assert.equal(s.updateImageRotation(upId, 45), true)

  const rid = s.addRedaction(0, { x: 72, y: 695, w: 80, h: 16 }, 'black')!
  assert.equal(s.updateRedactionRect(rid, { x: 90, y: 500, w: 110, h: 24 }, 1), true)
  assert.equal(s.doc.redactions!.find((r) => r.id === rid)!.page, 1)

  const tid = s.insertTable(0, 72, 350, 2, 2)!
  assert.equal(s.setTableColors(tid, { ruleColor: [0.8, 0.1, 0.1], headerFill: [0.1, 0.2, 0.5] }), true)
  const tbl = s.doc.tables!.find((t) => t.id === tid)!
  assert.deepEqual(tbl.ruleColor, [0.8, 0.1, 0.1])
  assert.deepEqual(tbl.fills![0].color, [0.1, 0.2, 0.5])

  const pl = cascadePlan(s.doc, m)
  const { bytes: prevBytes } = await eng.build(pl, { only: [1] })
  const prevDoc = await L.PDFDocument.load(prevBytes)
  assert.match(readContent(L, prevDoc, prevDoc.getPage(0)) ?? '', /\/Moved_\d+_.+ Do/, 'preview renders moved XObject onto copied page')
  const { bytes: outBytes } = await eng.build(pl)
  const outDoc = await L.PDFDocument.load(outBytes)
  assert.equal(outDoc.getPageCount(), 2)
  const s0 = readContent(L, outDoc, outDoc.getPage(0)) ?? ''
  const s1 = readContent(L, outDoc, outDoc.getPage(1)) ?? ''
  assert.ok(!s0.includes(`/${pdfImg.xobjName} Do`), 'original Do removed from page 0')
  assert.match(s1, /\/Moved_\d+_.+ Do/, 'moved XObject Do drawn onto page 1')
})
