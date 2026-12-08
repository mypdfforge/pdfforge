import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, StandardFonts, rgb, degrees, PDFName, PDFArray, PDFDict, PDFStream, PDFString, pushGraphicsState, popGraphicsState, drawText } from '@cantoo/pdf-lib'
import fontkit from '@pdf-lib/fontkit'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const out = (n) => path.join(HERE, n)

const REQUIRED = ['resume.pdf', 'ttf.pdf', 'form.pdf', 'rotated.pdf', 'encrypted.pdf', 'corrupt.pdf', 'many.pdf', 'scan.pdf', 'paragraphs.pdf']
if (REQUIRED.every((n) => fs.existsSync(out(n)))) process.exit(0)

const A4 = [595.28, 841.89]
const LETTER = [612, 792]

// 1x1 red PNG
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')

async function makeResume() {
  const doc = await PDFDocument.create()
  const helv = await doc.embedFont(StandardFonts.Helvetica)
  const helvB = await doc.embedFont(StandardFonts.HelveticaBold)
  const timesI = await doc.embedFont(StandardFonts.TimesRomanItalic)
  const courier = await doc.embedFont(StandardFonts.Courier)
  const img = await doc.embedPng(PNG_1X1)

  const [W, H] = A4
  const p1 = doc.addPage(A4)
  p1.drawRectangle({ x: 0, y: H - 90, width: W, height: 90, color: rgb(0.9, 0.92, 0.97) })
  p1.drawText('Jane Doe', { x: 50, y: H - 55, size: 24, font: helvB, color: rgb(0.1, 0.2, 0.5) })
  p1.drawText('Software Developer', { x: 50, y: H - 75, size: 11, font: helv, color: rgb(0.3, 0.3, 0.3) })
  p1.drawImage(img, { x: W - 110, y: H - 80, width: 50, height: 50 })

  let y = H - 130
  p1.drawText('Experience', { x: 50, y, size: 14, font: helvB, color: rgb(0.1, 0.2, 0.5) }); y -= 22
  p1.drawText('Acme Corp', { x: 50, y, size: 11, font: helvB, color: rgb(0, 0, 0) })
  const dw = helv.widthOfTextAtSize('2020 - 2023', 11)
  p1.drawText('2020 - 2023', { x: W - 50 - dw, y, size: 11, font: helv, color: rgb(0, 0, 0) }); y -= 16
  p1.drawText('Backend engineer working on payments', { x: 50, y, size: 11, font: timesI, color: rgb(0, 0, 0) }); y -= 18
  for (const line of [
    'Built and maintained REST services handling two million requests per day.',
    'Reduced infrastructure cost by thirty percent through caching and batching.',
    'Mentored four junior engineers and led weekly design reviews.',
  ]) {
    p1.drawText('- ', { x: 62, y, size: 10, font: helv })
    p1.drawText(line, { x: 72, y, size: 10, font: helv }); y -= 14
  }
  y -= 10
  p1.drawText('Education', { x: 50, y, size: 14, font: helvB, color: rgb(0.1, 0.2, 0.5) }); y -= 22
  p1.drawText('BSc Computer Science, State University', { x: 50, y, size: 11, font: helv, color: rgb(0, 0, 0) }); y -= 16
  p1.drawText('GPA 3.8 / 4.0', { x: 50, y, size: 10, font: courier, color: rgb(0, 0, 0) })

  const p2 = doc.addPage(A4)
  p2.drawText('Skills', { x: 50, y: H - 60, size: 14, font: helvB, color: rgb(0.1, 0.2, 0.5) })
  p2.drawText('Python, JavaScript, SQL, Docker', { x: 50, y: H - 82, size: 11, font: helv, color: rgb(0, 0, 0) })

  const bytes = await doc.save({ useObjectStreams: false })
  fs.writeFileSync(out('resume.pdf'), bytes)
  return bytes
}

async function makeTtf() {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const ttfPath = path.resolve(HERE, '../../../../public/wasm/docx2pdf/fonts/Nirmala-Regular.ttf')
  const font = await doc.embedFont(fs.readFileSync(ttfPath))
  const p = doc.addPage(LETTER)
  p.drawText('Embedded font line', { x: 72, y: 700, size: 12, font })
  p.drawText('Another embedded line', { x: 72, y: 680, size: 12, font })
  fs.writeFileSync(out('ttf.pdf'), await doc.save({ useObjectStreams: false }))
}

async function makeForm() {
  const src = await PDFDocument.create()
  const helv = await src.embedFont(StandardFonts.Helvetica)
  const sp = src.addPage(LETTER)
  sp.drawText('Inside a form xobject', { x: 72, y: 700, size: 12, font: helv })
  const srcBytes = await src.save({ useObjectStreams: false })

  const doc = await PDFDocument.create()
  const docHelv = await doc.embedFont(StandardFonts.Helvetica)
  const [embedded] = await doc.embedPdf(srcBytes, [0])
  const p = doc.addPage(LETTER)
  p.drawPage(embedded)
  p.drawText('Plain text line', { x: 72, y: 650, size: 12, font: docHelv })
  fs.writeFileSync(out('form.pdf'), await doc.save({ useObjectStreams: false }))
}

async function makeMany() {
  const doc = await PDFDocument.create()
  const helv = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 0; i < 60; i++) {
    const p = doc.addPage(LETTER)
    for (let j = 0; j < 40; j++) {
      p.drawText(`Page ${i + 1} line ${j + 1} lorem ipsum dolor sit amet consectetur`, { x: 60, y: 740 - j * 16, size: 12, font: helv })
    }
  }
  fs.writeFileSync(out('many.pdf'), await doc.save({ useObjectStreams: false }))
}

async function makeScan() {
  const doc = await PDFDocument.create()
  const img = await doc.embedPng(PNG_1X1)
  const p = doc.addPage([600, 800])
  p.drawImage(img, { x: 0, y: 0, width: 600, height: 800 })
  fs.writeFileSync(out('scan.pdf'), await doc.save({ useObjectStreams: false }))
}

async function makeParagraphs() {
  const doc = await PDFDocument.create()
  const helv = await doc.embedFont(StandardFonts.Helvetica)
  const helvB = await doc.embedFont(StandardFonts.HelveticaBold)
  const [Wl, Hl] = LETTER
  const lines = [
    'Designed and shipped a distributed billing platform used by thousands of customers,',
    'improving reliability and reducing latency across regions while mentoring teammates',
    'and documenting architecture decisions for the whole organisation.',
  ]
  const drawPara = (p, y) => {
    for (const ln of lines) { p.drawText(ln, { x: 60, y, size: 10, font: helv }); y -= 13 }
    return y
  }
  for (let pg = 0; pg < 2; pg++) {
    const p = doc.addPage(LETTER)
    let y = Hl - 60
    const count = pg === 0 ? 3 : 1
    for (let sec = 1; sec <= count; sec++) {
      p.drawText(`Section ${pg * 3 + sec}`, { x: 60, y, size: 14, font: helvB, color: rgb(0.1, 0.2, 0.5) }); y -= 22
      p.drawText(`Company ${pg * 3 + sec}`, { x: 60, y, size: 11, font: helvB, color: rgb(0, 0, 0) })
      const dateStr = `20${10 + sec} - 20${12 + sec}`
      p.drawText(dateStr, { x: Wl - 80 - helv.widthOfTextAtSize(dateStr, 11), y, size: 11, font: helv, color: rgb(0, 0, 0) }); y -= 16
      for (let k = 0; k < (pg === 0 ? 2 : 1); k++) { y = drawPara(p, y); y -= 8 }
      y -= 6
    }
    if (pg === 0) while (y > 100) { y = drawPara(p, y); y -= 8 }
  }
  fs.writeFileSync(out('paragraphs.pdf'), await doc.save({ useObjectStreams: false }))
}

const resumeBytes = await makeResume()

// rotated.pdf
const rotDoc = await PDFDocument.load(resumeBytes)
rotDoc.getPage(0).setRotation(degrees(90))
fs.writeFileSync(out('rotated.pdf'), await rotDoc.save({ useObjectStreams: false }))

// encrypted.pdf
const encDoc = await PDFDocument.load(resumeBytes)
await encDoc.encrypt({ userPassword: 'secret', ownerPassword: 'owner' })
fs.writeFileSync(out('encrypted.pdf'), await encDoc.save({ useObjectStreams: false }))

// corrupt.pdf
fs.writeFileSync(out('corrupt.pdf'), Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog'))

await makeTtf()
await makeForm()
await makeMany()
await makeScan()
await makeParagraphs()
