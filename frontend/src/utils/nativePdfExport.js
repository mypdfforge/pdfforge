/**
 * Native PDF vector & text exporter for pptxToPdf, xlsxToPdf, and DOM-overlay fallback for htmlToPdf/wordToPdf.
 * Reuses bundled TrueType fonts in /wasm/docx2pdf/fonts/ via @cantoo/pdf-lib + @pdf-lib/fontkit.
 */
import { PDFDocument, PDFName, PDFNumber, PDFOperator, StandardFonts, rgb } from '@cantoo/pdf-lib'
import * as fontkit from 'fontkit'

const FONT_BASE = '/wasm/docx2pdf/fonts/'
const fontBytesCache = new Map()

const COMPLEX_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0590-\u05FF\uFB50-\uFDFF\uFE70-\uFEFF\u0900-\u0D7F\u0E00-\u0E7F]/
const EMOJI_RE = /\p{Extended_Pictographic}/u
const CJK_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/
const INDIC_RE = /[\u0900-\u0D7F]/
const SYMBOL_RE = /[\u2190-\u27BF\u2B00-\u2BFF]/

async function loadFontAsset(fileName) {
  if (fontBytesCache.has(fileName)) return fontBytesCache.get(fileName)
  const p = (async () => {
    try {
      if (typeof fetch === 'function' && typeof location !== 'undefined') {
        const url = new URL(`${FONT_BASE}${fileName}`, location.href).href
        const res = await fetch(url)
        if (res.ok) return new Uint8Array(await res.arrayBuffer())
      }
      if (typeof process !== 'undefined' && process.versions?.node) {
        const { readFile } = await import(/* @vite-ignore */ 'fs/promises')
        const buf = await readFile(new URL(`../../public/wasm/docx2pdf/fonts/${fileName}`, import.meta.url))
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      }
    } catch { /* fallback handled by caller */ }
    return null
  })()
  fontBytesCache.set(fileName, p)
  return p
}

export function parseCssColor(str, fallback = [0, 0, 0, 1]) {
  if (!str || str === 'transparent') return null
  const s = String(str).trim()
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (h.length === 3) h = [...h].map((c) => c + c).join('')
    if (h.length !== 6) return fallback
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, 1]
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i)
  if (m) {
    return [
      Math.min(1, Math.max(0, parseFloat(m[1]) / 255)),
      Math.min(1, Math.max(0, parseFloat(m[2]) / 255)),
      Math.min(1, Math.max(0, parseFloat(m[3]) / 255)),
      m[4] !== undefined ? Math.min(1, Math.max(0, parseFloat(m[4]))) : 1,
    ]
  }
  return fallback
}

export function luminance(rgba) {
  if (!rgba) return 0
  return 0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]
}

export function drawRoundedRect(page, { x, yTop, w, h, r = 0, fill, opacity = 1, borderColor, borderOpacity = 1, borderWidth = 0.75 }) {
  if (w <= 0 || h <= 0) return
  const rad = Math.min(r, w / 2, h / 2)
  const opts = {
    ...(fill ? { color: rgb(fill[0], fill[1], fill[2]), opacity } : {}),
    ...(borderColor ? { borderColor: rgb(borderColor[0], borderColor[1], borderColor[2]), borderOpacity, borderWidth } : {}),
  }
  if (rad <= 0.2) {
    page.drawRectangle({ x, y: yTop - h, width: w, height: h, ...opts })
    return
  }
  const d = `M ${rad} 0 H ${w - rad} A ${rad} ${rad} 0 0 1 ${w} ${rad} V ${h - rad} A ${rad} ${rad} 0 0 1 ${w - rad} ${h} H ${rad} A ${rad} ${rad} 0 0 1 0 ${h - rad} V ${rad} A ${rad} ${rad} 0 0 1 ${rad} 0 Z`
  page.drawSvgPath(d, { x, y: yTop, ...opts })
}

export async function createFontPool(pdfDoc) {
  pdfDoc.registerFontkit(fontkit.default || fontkit)
  const cache = new Map()
  const sets = new Map()
  const sprites = new Map()
  const pageFontKeys = new WeakMap()

  const loadSlot = async (key, fileName, stdFallback) => {
    if (cache.has(key)) return cache.get(key)
    const bytes = await loadFontAsset(fileName)
    let font = null
    if (bytes) {
      try { font = await pdfDoc.embedFont(bytes, { subset: true }) } catch { font = null }
    }
    if (!font) font = await pdfDoc.embedFont(stdFallback)
    cache.set(key, font)
    try { sets.set(font, new Set(font.getCharacterSet())) } catch { sets.set(font, null) }
    return font
  }

  // Preload core sans variants
  await Promise.all([
    loadSlot('reg', 'Arial-Regular.ttf', StandardFonts.Helvetica),
    loadSlot('bold', 'Arial-Bold.ttf', StandardFonts.HelveticaBold),
    loadSlot('ital', 'Arial-Italic.ttf', StandardFonts.HelveticaOblique),
    loadSlot('boldital', 'Arial-BoldItalic.ttf', StandardFonts.HelveticaBoldOblique),
  ])

  const ensureExtrasFor = async (text) => {
    if (CJK_RE.test(text) && !cache.has('cjk')) await loadSlot('cjk', 'SimSun-Regular.ttf', StandardFonts.Helvetica)
    if (INDIC_RE.test(text) && !cache.has('indic')) await loadSlot('indic', 'Nirmala-Regular.ttf', StandardFonts.Helvetica)
    if ((SYMBOL_RE.test(text) || EMOJI_RE.test(text)) && !cache.has('symbol')) await loadSlot('symbol', 'SegoeUISymbol.ttf', StandardFonts.Helvetica)
  }

  const baseFor = (bold, italic) => cache.get(bold && italic ? 'boldital' : bold ? 'bold' : italic ? 'ital' : 'reg')

  const segment = (text, bold, italic) => {
    const base = baseFor(bold, italic)
    const fallbacks = [base, cache.get('reg'), cache.get('cjk'), cache.get('indic'), cache.get('symbol')].filter(Boolean)
    const runs = []
    for (const ch of Array.from(String(text || '').replace(/\r/g, ''))) {
      const cp = ch.codePointAt(0)
      if (cp === 0xfe0f || cp === 0xfe0e || cp < 32) continue
      let chosen = null
      if (cp === 32) chosen = runs.length ? runs[runs.length - 1].font : base
      else {
        for (const f of fallbacks) {
          const s = sets.get(f)
          if (!s || s.has(cp)) { chosen = f; break }
        }
      }
      if (!chosen) continue
      const last = runs[runs.length - 1]
      if (last && last.font === chosen) last.text += ch
      else runs.push({ font: chosen, text: ch })
    }
    return runs
  }

  const widthOf = (text, size, bold = false, italic = false) => {
    let w = 0
    for (const seg of segment(text, bold, italic)) {
      try { w += seg.font.widthOfTextAtSize(seg.text, size) } catch { w += seg.text.length * size * 0.5 }
    }
    return w
  }

  const wrapLines = (text, maxW, size, bold = false, italic = false) => {
    const raw = String(text || '').replace(/\r/g, '').trimEnd()
    if (!raw) return []
    const out = []
    for (const para of raw.split('\n')) {
      const words = para.split(/\s+/).filter(Boolean)
      if (!words.length) { out.push(''); continue }
      let cur = ''
      for (const word of words) {
        const test = cur ? `${cur} ${word}` : word
        if (widthOf(test, size, bold, italic) <= maxW) { cur = test; continue }
        if (cur) { out.push(cur); cur = '' }
        if (widthOf(word, size, bold, italic) <= maxW) { cur = word; continue }
        let chunk = ''
        for (const ch of Array.from(word)) {
          if (widthOf(chunk + ch, size, bold, italic) <= maxW) chunk += ch
          else { if (chunk) out.push(chunk); chunk = ch }
        }
        cur = chunk
      }
      if (cur) out.push(cur)
    }
    return out
  }

  const fontKeyOnPage = (page, font) => {
    let map = pageFontKeys.get(page)
    if (!map) { map = new Map(); pageFontKeys.set(page, map) }
    if (!map.has(font)) {
      const k = `NF${map.size}`
      page.node.setFontDictionary(PDFName.of(k), font.ref)
      map.set(font, k)
    }
    return map.get(font)
  }

  const drawInvisibleText = (page, text, x, yBaseline, size, bold, italic, color) => {
    const segs = segment(text, bold, italic)
    if (!segs.length) return
    const op = (name, ...args) => PDFOperator.of(name, args)
    const num = (n) => PDFNumber.of(Number.isFinite(n) ? n : 0)
    const ops = [op('q'), op('Tr', num(3))]
    let cx = x
    for (const seg of segs) {
      let w = seg.text.length * size * 0.5
      try { w = seg.font.widthOfTextAtSize(seg.text, size) } catch {}
      try {
        ops.push(op('BT'))
        if (color) ops.push(op('rg', num(color[0]), num(color[1]), num(color[2])))
        ops.push(
          op('Tf', PDFName.of(fontKeyOnPage(page, seg.font)), num(size)),
          op('Tm', num(1), num(0), num(0), num(1), num(cx), num(yBaseline)),
          op('Tj', seg.font.encodeText(seg.text)),
          op('ET'),
        )
      } catch { /* ignore unencodable chunk */ }
      cx += w
    }
    ops.push(op('Q'))
    page.pushOperators(...ops)
  }

  const drawSprite = async (page, text, x, yBaseline, size, bold, italic, colorHex) => {
    const key = `${text}|${size}|${bold}|${italic}|${colorHex}`
    let sp = sprites.get(key)
    if (!sp) {
      const scale = 3
      const px = size * scale
      const cv = document.createElement('canvas')
      const ctx = cv.getContext('2d')
      const font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${px}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, "Noto Sans", "Segoe UI Emoji", sans-serif`
      ctx.font = font
      const tw = Math.max(4, Math.ceil(ctx.measureText(text).width) + 4)
      const th = Math.max(4, Math.ceil(px * 1.4))
      cv.width = tw; cv.height = th
      ctx.font = font
      ctx.fillStyle = colorHex
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(text, 2, Math.round(px * 1.05))
      const blob = await new Promise((res) => cv.toBlob(res, 'image/png'))
      const img = await pdfDoc.embedPng(new Uint8Array(await blob.arrayBuffer()))
      cv.width = 0
      sp = { img, w: tw / scale, h: th / scale, descent: (th - Math.round(px * 1.05)) / scale }
      sprites.set(key, sp)
    }
    page.drawImage(sp.img, { x: x - 2 / 3, y: yBaseline - sp.descent, width: sp.w, height: sp.h })
  }

  const drawLine = async (page, text, { x, yBaseline, size, bold = false, italic = false, color = [0, 0, 0], opacity = 1, invisible = false }) => {
    const clean = String(text || '').replace(/\r/g, '')
    if (!clean.trim()) return
    await ensureExtrasFor(clean)
    if (invisible) {
      drawInvisibleText(page, clean, x, yBaseline, size, bold, italic, color)
      return
    }
    if ((COMPLEX_SCRIPT_RE.test(clean) || EMOJI_RE.test(clean)) && typeof document !== 'undefined') {
      const hex = '#' + color.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')
      await drawSprite(page, clean, x, yBaseline, size, bold, italic, hex)
      drawInvisibleText(page, clean, x, yBaseline, size, bold, italic, color)
      return
    }
    let cx = x
    for (const seg of segment(clean, bold, italic)) {
      let w = seg.text.length * size * 0.5
      try { w = seg.font.widthOfTextAtSize(seg.text, size) } catch {}
      try {
        page.drawText(seg.text, {
          x: cx, y: yBaseline, size, font: seg.font,
          color: rgb(color[0], color[1], color[2]), opacity,
        })
      } catch { /* ignore unencodable */ }
      cx += w
    }
  }

  return { ensureExtrasFor, widthOf, wrapLines, drawLine }
}

/** Draw the 6px (#ea580c -> #f97316) gradient bar cleanly with vector slices. */
function drawTopAccentBar(page, pageW, pageH) {
  const h = 4.5 // 6px * 0.75
  const steps = 16
  const sliceW = pageW / steps
  const c0 = [0xea / 255, 0x58 / 255, 0x0c / 255]
  const c1 = [0xf9 / 255, 0x73 / 255, 0x16 / 255]
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1)
    page.drawRectangle({
      x: i * sliceW, y: pageH - h, width: sliceW + 0.5, height: h,
      color: rgb(c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t),
    })
  }
}

/** Render parsed PPTX slides directly into native PDF vectors and editable text. */
export async function renderPptxSlidesToPdf(slides, { slideW = 9144000, slideH = 5143500, globalBg = '#1a1a2e', onProgress } = {}) {
  const aspect = slideW / slideH
  const SLIDE_W = 1280
  const SLIDE_H = Math.round(1280 / aspect)
  const PT = 0.75
  const pageW = SLIDE_W * PT
  const pageH = SLIDE_H * PT

  const pdfDoc = await PDFDocument.create()
  const pool = await createFontPool(pdfDoc)
  const bgRgba = parseCssColor(globalBg, [0x1a / 255, 0x1a / 255, 0x2e / 255, 1])
  const isDark = luminance(bgRgba) < 0.45

  for (let si = 0; si < slides.length; si++) {
    const slide = slides[si]
    const page = pdfDoc.addPage([pageW, pageH])
    page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(bgRgba[0], bgRgba[1], bgRgba[2]) })
    drawTopAccentBar(page, pageW, pageH)

    // 1. Shapes
    for (const shape of slide.shapes || []) {
      if (!shape.paragraphs?.length) continue
      const isTitle = shape.phType === 'title' || shape.phType === 'ctrTitle'
      const isSubtitle = shape.phType === 'subTitle'
      const isFtr = shape.phType === 'ftr' || shape.phType === 'dt' || shape.phType === 'sldNum'
      if (isFtr) continue

      const x = (parseFloat(shape.x) / 100) * pageW
      const yTop = pageH - (parseFloat(shape.y) / 100) * pageH
      const w = (parseFloat(shape.cx) / 100) * pageW
      const minH = (parseFloat(shape.cy) / 100) * pageH

      let fillRgba = shape.bgColor ? parseCssColor(shape.bgColor) : null
      let defaultText
      if (fillRgba) {
        defaultText = luminance(fillRgba) > 0.55 ? [0x11 / 255, 0x18 / 255, 0x27 / 255] : [1, 1, 1]
      } else {
        fillRgba = isTitle ? [0, 0, 0, 0.45] : isDark ? [0, 0, 0, 0.35] : [1, 1, 1, 0.85]
        defaultText = isDark ? [1, 1, 1] : [0x11 / 255, 0x18 / 255, 0x27 / 255]
      }

      const padX = (isTitle ? 20 : 16) * PT
      const padY = (isTitle ? 14 : 12) * PT
      const defPx = isTitle ? 32 : isSubtitle ? 22 : 14

      // Pre-layout paragraphs so container height expands like CSS min-height
      const laid = []
      let totalTextH = 0
      for (const p of shape.paragraphs) {
        const indent = (p.indent || 0) * 16 * PT
        const availW = Math.max(20, w - padX * 2 - indent)
        const fullText = p.runs.map((r) => r.text).join('')
        await pool.ensureExtrasFor(fullText)
        const firstRun = p.runs[0]
        const fs = Math.max(9, Math.min(52, firstRun?.sz || defPx)) * PT
        const bold = !!(firstRun?.bold || isTitle)
        const italic = !!firstRun?.italic
        const lh = fs * 1.35

        // Keep multi-styled runs intact when single-line; otherwise wrap concatenated paragraph with primary style
        const hasMixedStyles = p.runs.length > 1 && p.runs.some((r) =>
          !!r.bold !== !!firstRun.bold || !!r.italic !== !!firstRun.italic || r.color !== firstRun.color || r.sz !== firstRun.sz
        )
        const lines = !hasMixedStyles || pool.widthOf(fullText, fs, bold, italic) <= availW
          ? (hasMixedStyles ? [{ runs: p.runs, text: fullText, w: 0 }] : pool.wrapLines(fullText, availW, fs, bold, italic).map((t) => ({ runs: [{ ...firstRun, text: t }], text: t })))
          : pool.wrapLines(fullText, availW, fs, bold, italic).map((t) => ({ runs: [{ ...firstRun, text: t }], text: t }))

        laid.push({ align: p.align || 'l', indent, availW, fs, lh, lines })
        totalTextH += lines.length * lh + 6 * PT
      }
      if (laid.length) totalTextH -= 6 * PT

      const boxH = Math.min(yTop, Math.max(minH, totalTextH + padY * 2))
      const borderParsed = shape.borderColor
        ? parseCssColor(shape.borderColor)
        : (isDark && !shape.bgColor ? [1, 1, 1, 0.1] : null)

      drawRoundedRect(page, {
        x, yTop, w, h: boxH, r: (isTitle ? 8 : 6) * PT,
        fill: fillRgba, opacity: fillRgba[3] ?? 1,
        borderColor: borderParsed, borderOpacity: borderParsed?.[3] ?? 1, borderWidth: 0.75,
      })
      if (isTitle && !shape.borderColor) {
        page.drawRectangle({ x, y: yTop - boxH, width: 3, height: boxH, color: rgb(0xea / 255, 0x58 / 255, 0x0c / 255) })
      }

      let curTop = yTop - padY
      for (const p of laid) {
        for (const ln of p.lines) {
          if (curTop - p.lh < yTop - boxH + 1) break
          const yBase = curTop - p.fs * 0.85
          // Measure line width
          let lineW = 0
          const measuredRuns = ln.runs.map((r) => {
            const rFs = Math.max(9, Math.min(52, r.sz || defPx)) * PT
            const rB = !!(r.bold || isTitle)
            const rI = !!r.italic
            const rw = pool.widthOf(r.text, rFs, rB, rI)
            lineW += rw
            return { ...r, fs: rFs, bold: rB, italic: rI, w: rw }
          })
          let cx = x + padX + p.indent
          if (p.align === 'c') cx += Math.max(0, (p.availW - lineW) / 2)
          else if (p.align === 'r') cx += Math.max(0, p.availW - lineW)

          for (const r of measuredRuns) {
            const c = r.color ? parseCssColor(r.color, [...defaultText, 1]) : defaultText
            await pool.drawLine(page, r.text, { x: cx, yBaseline: yBase, size: r.fs, bold: r.bold, italic: r.italic, color: c })
            cx += r.w
          }
          curTop -= p.lh
        }
        curTop -= 6 * PT
      }
    }

    // 2. Tables
    for (const tbl of slide.tables || []) {
      const x = (parseFloat(tbl.x) / 100) * pageW
      const yTop = pageH - (parseFloat(tbl.y) / 100) * pageH
      const w = (parseFloat(tbl.cx) / 100) * pageW
      const colCount = Math.max(1, tbl.rows[0]?.cells?.length || 1)
      const colW = w / colCount
      const padX = 14 * PT, padY = 10 * PT
      const borderRgb = isDark ? [1, 1, 1, 0.15] : [0, 0, 0, 0.12]

      let curTop = yTop
      for (const row of tbl.rows) {
        let maxCellH = 24 * PT
        const cellLayouts = []
        for (let c = 0; c < colCount; c++) {
          const cell = row.cells[c] || { paragraphs: [] }
          const bg = cell.cellBg
            ? parseCssColor(cell.cellBg)
            : row.isHeader
              ? (isDark ? [0x1e / 255, 0x29 / 255, 0x3b / 255, 1] : [0xe2 / 255, 0xe8 / 255, 0xf0 / 255, 1])
              : (isDark ? [0x1e / 255, 0x29 / 255, 0x3b / 255, 0.7] : [1, 1, 1, 1])
          const defColor = luminance(bg) > 0.55 ? [0x11 / 255, 0x18 / 255, 0x27 / 255] : [1, 1, 1]
          const availW = Math.max(12, colW - padX * 2)
          const pLines = []
          let hUsed = 0
          for (const p of cell.paragraphs || []) {
            const first = p.runs[0]
            const fs = Math.max(9, Math.min(16, first?.sz || 12)) * PT
            const bold = !!(first?.bold || row.isHeader)
            const italic = !!first?.italic
            const lh = fs * 1.35
            const txt = p.runs.map((r) => r.text).join('')
            await pool.ensureExtrasFor(txt)
            const lines = pool.wrapLines(txt, availW, fs, bold, italic)
            const col = first?.color ? parseCssColor(first.color, [...defColor, 1]) : defColor
            for (const t of lines) { pLines.push({ t, fs, bold, italic, lh, col, align: p.align || 'l' }); hUsed += lh }
          }
          maxCellH = Math.max(maxCellH, hUsed + padY * 2)
          cellLayouts.push({ bg, lines: pLines, availW, totalH: hUsed })
        }

        for (let c = 0; c < colCount; c++) {
          const cx = x + c * colW
          const cl = cellLayouts[c]
          page.drawRectangle({
            x: cx, y: curTop - maxCellH, width: colW, height: maxCellH,
            color: rgb(cl.bg[0], cl.bg[1], cl.bg[2]), opacity: cl.bg[3] ?? 1,
            borderColor: rgb(borderRgb[0], borderRgb[1], borderRgb[2]), borderOpacity: borderRgb[3], borderWidth: 0.75,
          })
          let ty = curTop - Math.max(padY, (maxCellH - cl.totalH) / 2)
          for (const ln of cl.lines) {
            const lw = pool.widthOf(ln.t, ln.fs, ln.bold, ln.italic)
            let tx = cx + padX
            if (ln.align === 'c') tx += Math.max(0, (cl.availW - lw) / 2)
            else if (ln.align === 'r') tx += Math.max(0, cl.availW - lw)
            await pool.drawLine(page, ln.t, { x: tx, yBaseline: ty - ln.fs * 0.85, size: ln.fs, bold: ln.bold, italic: ln.italic, color: ln.col })
            ty -= ln.lh
          }
        }
        curTop -= maxCellH
      }
    }

    onProgress?.({ done: si + 1, total: slides.length })
  }

  return new Blob([await pdfDoc.save({ useObjectStreams: true })], { type: 'application/pdf' })
}

/** Render a single XLSX worksheet page natively into `pdfDoc`. */
export async function renderXlsxPageNative(pdfDoc, pool, {
  sheetName, titleBanner, isFirstPage, pageNum, totalPages,
  colIndices, headerRow, dataRows, colWidthsPct, tileLabel, totalCols, totalDataRows,
  isNumericStr, isRtlText,
}) {
  const pageW = 841.89, pageH = 595.28 // Landscape A4 in pt
  const marginX = 24, marginY = 18
  const contentW = pageW - marginX * 2
  const page = pdfDoc.addPage([pageW, pageH])
  page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(1, 1, 1) })

  const PT = 0.75
  const colCount = colIndices.length
  const cellFontPx = colCount > 24 ? 6.5 : colCount > 16 ? 7.5 : colCount > 12 ? 8.5 : 10
  const cellFont = cellFontPx * PT
  const padX = (colCount > 16 ? 3 : colCount > 12 ? 5 : 8) * PT
  const thPadX = (colCount > 16 ? 3 : 10) * PT
  let curTop = pageH - marginY

  const fitEllipsis = (txt, maxW, fs, bold) => {
    const s = String(txt || '')
    if (!s || pool.widthOf(s, fs, bold, false) <= maxW) return s
    let out = ''
    for (const ch of Array.from(s)) {
      if (pool.widthOf(out + ch + '…', fs, bold, false) > maxW) break
      out += ch
    }
    return out ? out + '…' : ''
  }

  // 1. Banner / Continuation Header
  if (isFirstPage && titleBanner) {
    const bannerH = 28
    drawRoundedRect(page, { x: marginX, yTop: curTop, w: contentW, h: bannerH, r: 4.5, fill: [0x0f / 255, 0x17 / 255, 0x2a / 255] })
    const badgeW = Math.min(180, pool.widthOf(sheetName, 7.5, true, false) + 16)
    drawRoundedRect(page, { x: marginX + contentW - badgeW - 10, yTop: curTop - 6, w: badgeW, h: 16, r: 8, fill: [1, 1, 1], opacity: 0.18 })
    await pool.drawLine(page, sheetName, { x: marginX + contentW - badgeW - 2, yBaseline: curTop - 17, size: 7.5, bold: true, color: [1, 1, 1] })
    const titleFit = fitEllipsis(titleBanner, contentW - badgeW - 32, 9.5, true)
    await pool.drawLine(page, titleFit, { x: marginX + 12, yBaseline: curTop - 17.5, size: 9.5, bold: true, color: [1, 1, 1] })
    curTop -= bannerH + 9
  } else {
    const hdrText = `${titleBanner || sheetName} (Continued)`
    await pool.drawLine(page, fitEllipsis(hdrText, contentW - 140, 9, true), { x: marginX, yBaseline: curTop - 11, size: 9, bold: true, color: [0x0f / 255, 0x17 / 255, 0x2a / 255] })
    const badgeTxt = tileLabel || sheetName
    const bw = Math.min(160, pool.widthOf(badgeTxt, 7.5, true, false) + 12)
    drawRoundedRect(page, { x: marginX + contentW - bw, yTop: curTop - 1, w: bw, h: 14, r: 4, fill: [0xf1 / 255, 0xf5 / 255, 0xf9 / 255] })
    await pool.drawLine(page, fitEllipsis(badgeTxt, bw - 8, 7.5, true), { x: marginX + contentW - bw + 6, yBaseline: curTop - 10.5, size: 7.5, bold: true, color: [0x47 / 255, 0x55 / 255, 0x69 / 255] })
    page.drawRectangle({ x: marginX, y: curTop - 19, width: contentW, height: 1, color: rgb(0xe2 / 255, 0xe8 / 255, 0xf0 / 255) })
    curTop -= 27
  }

  // 2. Column widths + Table Header + Data Rows
  const colWidths = colWidthsPct.map((pct) => (parseFloat(pct) / 100) * contentW)
  const thH = (colCount > 16 ? 18 : 22)
  let cx = marginX
  for (let i = 0; i < colIndices.length; i++) {
    const cw = colWidths[i]
    const raw = String(headerRow[colIndices[i]] || '').toUpperCase()
    const isNum = isNumericStr(raw)
    page.drawRectangle({
      x: cx, y: curTop - thH, width: cw, height: thH,
      color: rgb(0x1e / 255, 0x29 / 255, 0x3b / 255),
      borderColor: rgb(0x33 / 255, 0x41 / 255, 0x55 / 255), borderWidth: 0.75,
    })
    await pool.ensureExtrasFor(raw)
    const txt = fitEllipsis(raw, Math.max(4, cw - thPadX * 2), cellFont, true)
    const tw = pool.widthOf(txt, cellFont, true, false)
    const tx = isNum ? cx + cw - thPadX - tw : cx + Math.max(thPadX, (cw - tw) / 2)
    await pool.drawLine(page, txt, { x: tx, yBaseline: curTop - thH / 2 - cellFont * 0.35, size: cellFont, bold: true, color: [1, 1, 1] })
    cx += cw
  }
  curTop -= thH

  const footerTop = marginY + 18
  const rowH = Math.min(18.5, Math.max(13, (curTop - footerTop - 6) / Math.max(1, dataRows.length)))
  for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
    const row = dataRows[rIdx]
    const rowBg = rIdx % 2 === 1 ? [0xf8 / 255, 0xfa / 255, 0xfc / 255] : [1, 1, 1]
    cx = marginX
    for (let i = 0; i < colIndices.length; i++) {
      const cw = colWidths[i]
      const text = String(row[colIndices[i]] || '').trim()
      page.drawRectangle({
        x: cx, y: curTop - rowH, width: cw, height: rowH,
        color: rgb(rowBg[0], rowBg[1], rowBg[2]),
        borderColor: rgb(0xe2 / 255, 0xe8 / 255, 0xf0 / 255), borderWidth: 0.6,
      })
      if (text) {
        await pool.ensureExtrasFor(text)
        let pill = null
        if (/^(APPROVED|PASS|VALID|VERIFIED)$/i.test(text)) pill = { bg: [0xdc / 255, 0xfc / 255, 0xe7 / 255], fg: [0x15 / 255, 0x80 / 255, 0x3d / 255] }
        else if (/^(UNDER_REVIEW|PENDING|WARNING)$/i.test(text)) pill = { bg: [0xfe / 255, 0xf3 / 255, 0xc7 / 255], fg: [0xb4 / 255, 0x53 / 255, 0x09 / 255] }
        else if (/^(#DIV\/0!|#REF!|#VALUE!|#N\/A|#NAME\?|#NUM!|#NULL!|#ERR|ERROR|FAIL|INVALID)$/i.test(text)) pill = { bg: [0xfe / 255, 0xe2 / 255, 0xe2 / 255], fg: [0xb9 / 255, 0x1c / 255, 0x1c / 255] }

        if (pill) {
          const pFs = Math.min(cellFont, 7.2)
          const txt = fitEllipsis(text, Math.max(4, cw - 10), pFs, true)
          const tw = pool.widthOf(txt, pFs, true, false)
          const pw = Math.min(cw - 4, tw + 10), ph = Math.min(rowH - 3, pFs + 5)
          const px = cx + (cw - pw) / 2
          drawRoundedRect(page, { x: px, yTop: curTop - (rowH - ph) / 2, w: pw, h: ph, r: ph / 2, fill: pill.bg })
          await pool.drawLine(page, txt, { x: cx + (cw - tw) / 2, yBaseline: curTop - rowH / 2 - pFs * 0.35, size: pFs, bold: true, color: pill.fg })
        } else {
          const isRtl = isRtlText(text)
          const isNum = isNumericStr(text)
          const txt = fitEllipsis(text, Math.max(4, cw - padX * 2), cellFont, false)
          const tw = pool.widthOf(txt, cellFont, false, false)
          const tx = (isRtl || isNum) ? Math.max(cx + padX, cx + cw - padX - tw) : cx + padX
          await pool.drawLine(page, txt, { x: tx, yBaseline: curTop - rowH / 2 - cellFont * 0.35, size: cellFont, color: [0x1e / 255, 0x29 / 255, 0x3b / 255] })
        }
      }
      cx += cw
    }
    curTop -= rowH
  }

  // 3. Footer
  page.drawRectangle({ x: marginX, y: marginY + 14, width: contentW, height: 0.75, color: rgb(0xe2 / 255, 0xe8 / 255, 0xf0 / 255) })
  const fCol = [0x64 / 255, 0x74 / 255, 0x8b / 255]
  const leftFtr = `${sheetName} • ${totalDataRows} rows × ${totalCols} cols${tileLabel ? ' • ' + tileLabel : ''}`
  await pool.drawLine(page, leftFtr, { x: marginX, yBaseline: marginY + 4, size: 7.2, color: fCol })
  const rightFtr = `Page ${pageNum} of ${totalPages}`
  const rW = pool.widthOf(rightFtr, 7.2, false, false)
  await pool.drawLine(page, rightFtr, { x: marginX + contentW - rW, yBaseline: marginY + 4, size: 7.2, color: fCol })
}

/** Convert a canvas into raw JPEG bytes for pdf-lib embedding. */
export async function canvasToJpgBytes(canvas, quality = 0.94) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality))
  return new Uint8Array(await blob.arrayBuffer())
}

/** Collect visible DOM text items inside `[offsetY, offsetY + sliceH)` relative to `rootEl`. */
export function collectDomTextItems(rootEl, offsetY = 0, sliceH = Infinity, rootW = 0) {
  const doc = rootEl?.ownerDocument
  const win = doc?.defaultView
  if (!rootEl || !doc || typeof doc.createTreeWalker !== 'function') return []
  const rect = rootEl.getBoundingClientRect()
  const w = rootW || rect.width
  if (w <= 0) return []
  const items = []
  const walker = doc.createTreeWalker(rootEl, 4 /* NodeFilter.SHOW_TEXT */)
  let node
  while ((node = walker.nextNode())) {
    const txt = node.nodeValue?.replace(/\s+/g, ' ').trim()
    if (!txt) continue
    const el = node.parentElement
    if (!el) continue
    const cs = (win || window).getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue
    const range = doc.createRange()
    range.selectNodeContents(node)
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
    if (!rects.length) continue
    const fs = parseFloat(cs.fontSize) || 12
    const bold = cs.fontWeight === 'bold' || parseInt(cs.fontWeight, 10) >= 600
    const italic = cs.fontStyle === 'italic'
    const color = parseCssColor(cs.color, [0, 0, 0, 1]).slice(0, 3)
    const totalW = rects.reduce((s, r) => s + r.width, 0) || 1
    let pos = 0
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i]
      const nextPos = i === rects.length - 1 ? txt.length : Math.min(txt.length, Math.round(pos + (r.width / totalW) * txt.length))
      const chunk = (rects.length === 1 ? txt : txt.slice(pos, nextPos)).trim()
      pos = nextPos
      if (!chunk) continue
      const top = r.top - rect.top - offsetY
      const bot = r.bottom - rect.top - offsetY
      if (bot <= 0 || top >= sliceH) continue
      items.push({ text: chunk, xPx: r.left - rect.left, botPx: bot, fontPx: fs, bold, italic, color })
    }
  }
  return items
}

export { PDFDocument }

/** Build a PDF from captured JPEG page buffers + DOM text overlays (3 Tr, Unicode TTF). */
export async function buildRasterWithTextPdf(pages) {
  const pdfDoc = await PDFDocument.create()
  const pool = await createFontPool(pdfDoc)
  const MM_TO_PT = 72 / 25.4
  for (const p of pages) {
    const pageW = p.pageW_mm * MM_TO_PT
    const pageH = p.pageH_mm * MM_TO_PT
    const page = pdfDoc.addPage([pageW, pageH])
    const img = await pdfDoc.embedJpg(p.jpgBytes)
    const drawW = (p.drawW_mm ?? p.pageW_mm) * MM_TO_PT
    const drawH = (p.drawH_mm ?? p.pageH_mm) * MM_TO_PT
    const offX = (p.marginMm ?? 0) * MM_TO_PT
    const offYTop = (p.marginMm ?? 0) * MM_TO_PT
    page.drawImage(img, { x: offX, y: pageH - offYTop - drawH, width: drawW, height: drawH })
    if (p.textItems?.length && p.srcW > 0 && p.srcH > 0) {
      const sx = drawW / p.srcW
      const sy = drawH / p.srcH
      for (const it of p.textItems) {
        const size = Math.max(4, Math.min(48, it.fontPx * sy))
        await pool.drawLine(page, it.text, {
          x: offX + it.xPx * sx,
          yBaseline: pageH - offYTop - it.botPx * sy + size * 0.15,
          size,
          bold: it.bold,
          italic: it.italic,
          color: it.color,
          invisible: true,
        })
      }
    }
  }
  return new Blob([await pdfDoc.save({ useObjectStreams: true })], { type: 'application/pdf' })
}
