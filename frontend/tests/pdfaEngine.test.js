import { describe, it, expect } from 'vitest'
import { PDFDocument, PDFName } from '@cantoo/pdf-lib'
import {
  rewriteCmykOperators,
  buildToUnicodeCmap,
  buildSrgbIcc,
  convertToPdfA2b,
} from '../src/utils/pdfaEngine.js'

describe('pdfaEngine', () => {
  it('rewrites CMYK k/K operators to sRGB rg/RG without touching text strings or /Name tokens', () => {
    const input = 'q /GS0 gs /F1 12 Tf 0 1 1 0 k 0 0 0 1 K (0 1 1 0 k) Tj Q'
    const { text, changed } = rewriteCmykOperators(input)
    expect(changed).toBe(true)
    expect(text).toContain('/GS0 gs')
    expect(text).toContain('1 0 0 rg')
    expect(text).toContain('0 0 0 RG')
    expect(text).toContain('(0 1 1 0 k) Tj')
  })

  it('builds a valid ToUnicode CMap for 2-byte CID codes', () => {
    const cmap = buildToUnicodeCmap([[0x0001, 0x4E2D], [0x0002, 0x0627]], true)
    expect(cmap).toContain('<0000> <FFFF>')
    expect(cmap).toContain('<0001> <4E2D>')
    expect(cmap).toContain('<0002> <0627>')
  })

  it('builds a valid sRGB ICC v2 profile', () => {
    const icc = buildSrgbIcc()
    expect(icc.length).toBeGreaterThan(200)
    expect(String.fromCharCode(...icc.slice(12, 16))).toBe('mntr')
    expect(String.fromCharCode(...icc.slice(16, 20))).toBe('RGB ')
  })

  it('converts a PDF to PDF/A-2b with synced XMP, OutputIntent, and Group transparency', async () => {
    const doc = await PDFDocument.create()
    doc.setTitle('Test & Report <2026>')
    const page = doc.addPage([400, 400])
    page.drawRectangle({ x: 10, y: 10, width: 100, height: 100 })
    const raw = await doc.save()

    const { data, compliance } = await convertToPdfA2b(raw, { fileName: 'test.pdf' })
    expect(compliance.standard).toBe('PDF/A-2b')

    const outDoc = await PDFDocument.load(await data.arrayBuffer())
    expect(outDoc.catalog.lookup(PDFName.of('Metadata'))).toBeTruthy()
    expect(outDoc.catalog.lookup(PDFName.of('OutputIntents'))).toBeTruthy()
    expect(outDoc.getPages()[0].node.lookup(PDFName.of('Group'))).toBeTruthy()
    expect(outDoc.getTitle()).toBe('Test & Report <2026>')
  })
})
