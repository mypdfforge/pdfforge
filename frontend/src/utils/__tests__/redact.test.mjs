import { describe, it, expect, beforeAll } from 'vitest'
import * as PDFLib from '@cantoo/pdf-lib'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.js'
import { clientRedact } from '../pdfClient.js'

// Minimal 1x1 white JPEG for headless Node canvas.toBlob() stub
const TINY_JPEG = Uint8Array.from([
  0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x01,0x00,0x48,
  0x00,0x48,0x00,0x00,0xff,0xdb,0x00,0x43,0x00,0x03,0x02,0x02,0x03,0x02,0x02,0x03,
  0x03,0x03,0x03,0x04,0x03,0x03,0x04,0x05,0x08,0x05,0x05,0x04,0x04,0x05,0x0a,0x07,
  0x07,0x06,0x08,0x0c,0x0a,0x0c,0x0c,0x0b,0x0a,0x0b,0x0b,0x0d,0x0e,0x12,0x10,0x0d,
  0x0e,0x11,0x0e,0x0b,0x0b,0x10,0x16,0x10,0x11,0x13,0x14,0x15,0x15,0x15,0x0c,0x0f,
  0x17,0x18,0x16,0x14,0x18,0x12,0x14,0x15,0x14,0xff,0xc0,0x00,0x0b,0x08,0x00,0x01,
  0x00,0x01,0x01,0x01,0x11,0x00,0xff,0xc4,0x00,0x14,0x00,0x01,0x00,0x00,0x00,0x00,
  0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x09,0xff,0xc4,0x00,0x14,
  0x10,0x01,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,
  0x00,0x00,0xff,0xda,0x00,0x08,0x01,0x01,0x00,0x00,0x3f,0x00,0x72,0xff,0xd9,
])

beforeAll(() => {
  globalThis.window = globalThis
  globalThis.window.requestAnimationFrame = (cb) => setTimeout(cb, 0)
  globalThis.window.PDFLib = PDFLib
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdfjs-dist/legacy/build/pdf.worker.js'
  globalThis.window.pdfjsLib = pdfjsLib
  globalThis.FileReader = class {
    readAsArrayBuffer(f) {
      f.arrayBuffer().then(buf => this.onload?.({ target: { result: buf } })).catch(e => this.onerror?.(e))
    }
  }
  globalThis.document = {
    createElement: () => {
      const el = {
        width: 0,
        height: 0,
        toBlob: (cb) => cb(new Blob([TINY_JPEG], { type: 'image/jpeg' })),
      }
      const baseCtx = {
        canvas: el,
        fillStyle: '#000',
        strokeStyle: '#000',
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
        measureText: () => ({ width: 10 }),
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      }
      const proxyCtx = new Proxy(baseCtx, {
        get(t, p) { return p in t ? t[p] : () => {} },
      })
      el.getContext = () => proxyCtx
      return el
    },
  }
})

async function makeSamplePdf() {
  const doc = await PDFLib.PDFDocument.create()
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica)
  const p1 = doc.addPage([400, 400])
  p1.drawText('SECRET-SSN-9999', { x: 40, y: 300, size: 16, font })
  const p2 = doc.addPage([400, 400])
  p2.drawText('PUBLIC-PAGE-2', { x: 40, y: 300, size: 16, font })
  const bytes = await doc.save()
  return { size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
}

async function extractText(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer())
  const doc = await pdfjsLib.getDocument({ data: buf, disableWorker: true }).promise
  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i)
    const tc = await p.getTextContent()
    pages.push(tc.items.map(it => it.str).join(' '))
  }
  doc.destroy()
  return pages
}

describe('clientRedact', () => {
  it('destroys text on term-redacted pages while keeping untouched pages intact', async () => {
    const file = await makeSamplePdf()
    const { data } = await clientRedact(file, [{ text: 'SECRET-SSN-9999' }], 'black')
    const pages = await extractText(data)
    expect(pages[0]).not.toContain('SECRET-SSN-9999')
    expect(pages[1]).toContain('PUBLIC-PAGE-2')
  })

  it('destroys text on region-redacted pages so redacted text cannot be extracted', async () => {
    const file = await makeSamplePdf()
    const { data } = await clientRedact(file, [], 'black', null, [
      { page: 1, xNorm: 0.05, yNorm: 0.1, wNorm: 0.6, hNorm: 0.2 },
    ])
    const pages = await extractText(data)
    expect(pages[0]).not.toContain('SECRET-SSN-9999')
    expect(pages[1]).toContain('PUBLIC-PAGE-2')
  })
})
