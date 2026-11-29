// pdfToExcel.js — client-side PDF -> styled XLSX (pdf.js 3.x + ExcelJS)
// Public API (unchanged): pdfToExcel(file, onProgress, options) -> { data: Blob, warnings: string[] }
// options: { singleSheet=false, dropRedacted=true, useOcr=false }
// paddleOcr.js is used as a read-only black box (getPaddleOCREngine, ocrRawLines).

const CFG = {
  SNAP: 3,          // pt: merge ruling lines closer than this
  MIN_LINE: 8,      // pt: ignore shorter segments
  THIN: 2.5,        // pt: filled rect thinner than this is a line
  COVER: 0.8,       // fraction of a cell edge that must be ruled to count as a border
  FILL_MIN: 0.35,   // fraction of a cell a filled rect must cover to colour it
  WORD_GAP: 0.15,   // x font size: gap that inserts a space between fragments
  CELL_GAP: 0.8,    // x font size: gap that starts a new cell inside a line (was SEG_GAP 2.5: glued columns)
  OVERLAP: 0.4,     // x font size: item starting this far inside previous item = separate (clipped) cell
  COL_VOTE: 0.15,   // share of rows allowed to cross a column gap (clipped headers, spanning rows)
  MIN_COL_PT: 6,    // pt: closest two stream column edges may be
  SOFT_WRAP: 0.75,  // line filling >= this much of its cell = soft-wrapped paragraph line
  REDACT_COVER: 0.5,// text covered this much by a dark rect is treated as redacted
  REDACT_LUM: 0.2,
  MAX_LINES: 4000,  // above this, skip lattice detection (drawings / hatching)
  FOOT_ZONE: 0.9,   // lines whose baseline is below this fraction of page height are footer candidates
  HEAD_RATIO: 1.12, // font size / body size that makes a line a heading
  IMG_OCR: 0.15,    // image area / page area that makes OCR worth running in OCR mode
  BAD_PAGE: 0.08,   // share of garbled characters that marks a page as mojibake
}

let _pdfjs = null
export const setPdfjs = (lib) => { _pdfjs = lib }
const pdfjs = () => {
  const lib = _pdfjs || globalThis.pdfjsLib || (typeof window !== 'undefined' && window.pdfjsLib)
  if (typeof window !== 'undefined' && lib?.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  }
  return lib
}

// ───────────────────────── 0. TEXT QUALITY ─────────────────────────
// Detect text that came out of a broken ToUnicode CMap (Latin-1 soup, control chars, shifted ASCII).
const isOddChar = (c) =>
  c <= 8 || c === 11 || c === 12 || (c >= 14 && c <= 31) || (c >= 0x7f && c <= 0xbf) || (c >= 0xc0 && c <= 0xff) ||
  c === 0xfffd || (c >= 0xe000 && c <= 0xf8ff) || (c >= 0x152 && c <= 0x192) || c === 0x2c6 || c === 0x2dc ||
  (c >= 0x2013 && c <= 0x203a && c !== 0x2022 && c !== 0x2019 && c !== 0x2018 && c !== 0x201c && c !== 0x201d && c !== 0x2013 && c !== 0x2014) ||
  c === 0x2122
export function garbleCount(str) {
  const s = String(str).replace(/\s+/g, '')
  if (s.length < 4) return 0
  let odd = 0, ctrl = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (isOddChar(c)) odd++
    if (c <= 31 || c === 0xfffd || (c >= 0x7f && c <= 0x9f) || (c >= 0xe000 && c <= 0xf8ff)) ctrl++
  }
  const n = [...s].length
  if (odd / n >= 0.35 || ctrl / n >= 0.15) return n
  // shifted-ASCII (Cyrillic/Greek mapped onto ;<=>?@ etc.)
  const sym = (s.match(/[;<=>?@[\\\]^]/g) || []).length
  if (n >= 8 && sym >= 2 && sym / n >= 0.12 && /\d/.test(s) && /[A-Za-z]/.test(s)) return n
  return 0
}
export const isGarbled = (s) => garbleCount(s) > 0
const cleanStr = (s) => String(s).normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')

// ───────────────────────── 1. EXTRACT ─────────────────────────
function deduplicateOverlappingText(items) {
  // If a later item covers an earlier item at the same spot (whiteout/correction edit), drop earlier
  const kept = []
  for (let i = 0; i < items.length; i++) {
    const a = items[i]
    let covered = false
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const oy = Math.min(a.bot, b.bot) - Math.max(a.top, b.top)
      const aArea = Math.max(a.w, 1) * Math.max(a.bot - a.top, 1)
      if (ox > 0 && oy > 0 && (ox * oy) / aArea >= 0.5) { covered = true; break }
    }
    if (!covered) kept.push(a)
  }
  return kept
}

async function extractPage(page, boldFonts) {
  const { OPS, Util } = pdfjs()
  const vp = page.getViewport({ scale: 1 })
  const [tc, ol, annos] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(),
    page.getAnnotations ? page.getAnnotations({ intent: 'display' }).catch(() => []) : Promise.resolve([])
  ])

  const fontCache = {}
  const fontOf = (name) => {
    if (fontCache[name]) return fontCache[name]
    let fontObj = null
    try { fontObj = page.commonObjs.get(name) } catch { /* not resolved */ }
    let n = fontObj?.name || ''
    n = n || tc.styles[name]?.fontFamily || ''
    const loaded = fontObj?.loadedName || ''
    const isBold = (boldFonts && (boldFonts.has(n) || boldFonts.has(loaded) || boldFonts.has(name))) ||
                   /bold|black|heavy|semibold|demi/i.test(n) || /bold|black|heavy|semibold|demi/i.test(loaded) ||
                   fontObj?.bold === true || fontObj?.black === true
    const isItalic = /italic|oblique/i.test(n) || /italic|oblique/i.test(loaded) || fontObj?.italic === true
    return (fontCache[name] = { bold: isBold, italic: isItalic, name: n })
  }

  const rawItems = []
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue
    const m = Util.transform(vp.transform, it.transform)
    const size = Math.hypot(m[2], m[3]) || 8
    const f = fontOf(it.fontName)
    rawItems.push({
      str: cleanStr(it.str), x: m[4], w: it.width * vp.scale, base: m[5], size,
      top: m[5] - size * 0.8, bot: m[5] + size * 0.2,
      bold: f.bold, italic: f.italic, font: f.name,
    })
  }

  // Interactive form field values (AcroForms)
  if (Array.isArray(annos)) {
    for (const anno of annos) {
      const val = anno.fieldValue ?? anno.buttonValue ?? anno.contents
      if (!val || typeof val !== 'string' || !val.trim()) continue
      if (!anno.rect || anno.rect.length < 4) continue
      try {
        const rect = vp.convertToViewportRectangle(anno.rect)
        const x = Math.min(rect[0], rect[2]), w = Math.abs(rect[2] - rect[0])
        const top = Math.min(rect[1], rect[3]), bot = Math.max(rect[1], rect[3])
        const size = Math.max(bot - top - 4, 10)
        rawItems.push({ str: val.trim(), x, w, base: bot - 2, size, top, bot, bold: false, italic: false, font: 'Calibri' })
      } catch (_) {}
    }
  }

  const items = deduplicateOverlappingText(rawItems)

  const hLines = [], vLines = [], rects = [], textOps = []
  let ctm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], fill = [0, 0, 0], stroke = [0, 0, 0], lw = 1
  const stack = []
  let pending = null
  let order = 0
  let hasImages = false, imgArea = 0

  const recordTextOp = () => {
    const M = Util.transform(vp.transform, Util.transform(ctm, tlm))
    textOps.push({ x: M[4], y: M[5], col: [...fill] })
  }

  const commit = (doFill, doStroke) => {
    if (!pending) return
    const M = Util.transform(vp.transform, pending.ctm)
    const sc = Math.hypot(M[0], M[1]) || 1
    const P = (x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]
    const thick = lw * sc
    const curFill = fill, curStroke = stroke
    const addLine = (a, b, t, col) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (len < CFG.MIN_LINE) return
      if (Math.abs(a[0] - b[0]) < 1.5) vLines.push({ x: (a[0] + b[0]) / 2, y1: Math.min(a[1], b[1]), y2: Math.max(a[1], b[1]), t, col })
      else if (Math.abs(a[1] - b[1]) < 1.5) hLines.push({ y: (a[1] + b[1]) / 2, x1: Math.min(a[0], b[0]), x2: Math.max(a[0], b[0]), t, col })
    }
    const fillRects = doFill ? [...pending.rects, ...pending.open] : pending.rects
    for (const r of fillRects) {
      const p = P(r[0], r[1]), q = P(r[0] + r[2], r[1] + r[3])
      const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1])
      const w = x1 - x0, h = y1 - y0
      if (doFill) {
        if (Math.min(w, h) <= CFG.THIN && Math.max(w, h) >= CFG.MIN_LINE) {
          if (w >= h) addLine([x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2], Math.max(h, 0.5), curFill)
          else addLine([(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], Math.max(w, 0.5), curFill)
        } else if (w > 1 && h > 1) rects.push({ x0, y0, x1, y1, col: curFill, order: order++ })
      }
      if (doStroke && pending.rects.includes(r)) {
        addLine([x0, y0], [x1, y0], thick, curStroke); addLine([x0, y1], [x1, y1], thick, curStroke)
        addLine([x0, y0], [x0, y1], thick, curStroke); addLine([x1, y0], [x1, y1], thick, curStroke)
      }
    }
    if (doStroke) for (const s of pending.segs) addLine(P(s[0], s[1]), P(s[2], s[3]), thick, curStroke)
    pending = null
  }

  const num = (a) => a.map((v) => (v <= 1 ? v : v / 255))
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i]
    switch (fn) {
      case OPS.save: stack.push({ ctm: [...ctm], fill: [...fill], stroke: [...stroke], lw }); break
      case OPS.restore: if (stack.length) ({ ctm, fill, stroke, lw } = stack.pop()); break
      case OPS.transform: ctm = Util.transform(ctm, a); break
      case OPS.paintFormXObjectBegin:
        stack.push({ ctm: [...ctm], fill: [...fill], stroke: [...stroke], lw })
        if (Array.isArray(a?.[0])) ctm = Util.transform(ctm, a[0])
        break
      case OPS.paintFormXObjectEnd:
        if (stack.length) ({ ctm, fill, stroke, lw } = stack.pop())
        break
      case OPS.beginText: tlm = [1, 0, 0, 1, 0, 0]; break
      case OPS.setTextMatrix: if (Array.isArray(a) && a.length >= 6) tlm = [...a]; break
      case OPS.moveText: tlm = Util.transform(tlm, [1, 0, 0, 1, a[0] || 0, a[1] || 0]); break
      case OPS.setLeadingMoveText: tlm = Util.transform(tlm, [1, 0, 0, 1, a[0] || 0, a[1] || 0]); break
      case OPS.showText: case OPS.showSpacedText: case OPS.nextLineShowText: case OPS.nextLineSetSpacingShowText:
        recordTextOp()
        break
      case OPS.setLineWidth: lw = a[0]; break
      case OPS.setFillRGBColor: {
        const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
        fill = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        break
      }
      case OPS.setStrokeRGBColor: {
        const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
        stroke = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        break
      }
      case OPS.setFillGray: { const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0]); fill = [g, g, g]; break }
      case OPS.setStrokeGray: { const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0]); stroke = [g, g, g]; break }
      case OPS.setFillCMYKColor: {
        const [c, m, y, k] = num(a)
        fill = [Math.round(255 * (1 - c) * (1 - k)), Math.round(255 * (1 - m) * (1 - k)), Math.round(255 * (1 - y) * (1 - k))]
        break
      }
      case OPS.setStrokeCMYKColor: {
        const [c, m, y, k] = num(a)
        stroke = [Math.round(255 * (1 - c) * (1 - k)), Math.round(255 * (1 - m) * (1 - k)), Math.round(255 * (1 - y) * (1 - k))]
        break
      }
      case OPS.setFillColor:
      case OPS.setFillColorN: {
        if (a && a.length >= 3) {
          const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
          fill = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        } else if (a && a.length === 1) { const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0]); fill = [g, g, g] }
        break
      }
      case OPS.setStrokeColor:
      case OPS.setStrokeColorN: {
        if (a && a.length >= 3) {
          const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
          stroke = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        } else if (a && a.length === 1) { const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0]); stroke = [g, g, g] }
        break
      }
      case OPS.constructPath: {
        const [ops, pts] = a
        const segs = [], rs = [], open = []
        let k = 0, cur = [0, 0], start = [0, 0]
        let subpath = []
        const bbox = (sp) => {
          const xs = sp.map((p) => p[0]), ys = sp.map((p) => p[1])
          const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
          return [minX, minY, maxX - minX, maxY - minY]
        }
        const flushOpen = () => { if (subpath.length >= 3) open.push(bbox(subpath)); subpath = [] }
        for (const op of ops) {
          if (op === OPS.moveTo) {
            flushOpen()
            cur = start = [pts[k], pts[k + 1]]; subpath = [[pts[k], pts[k + 1]]]; k += 2
          } else if (op === OPS.lineTo) {
            const n = [pts[k], pts[k + 1]]
            segs.push([cur[0], cur[1], n[0], n[1]]); subpath.push(n); cur = n; k += 2
          } else if (op === OPS.curveTo) {
            // rounded rects / pills: keep control + end points so the bbox is right (was dropped -> banners lost)
            subpath.push([pts[k], pts[k + 1]], [pts[k + 2], pts[k + 3]], [pts[k + 4], pts[k + 5]])
            cur = [pts[k + 4], pts[k + 5]]; k += 6
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            subpath.push([pts[k], pts[k + 1]], [pts[k + 2], pts[k + 3]])
            cur = [pts[k + 2], pts[k + 3]]; k += 4
          } else if (op === OPS.closePath) {
            segs.push([cur[0], cur[1], start[0], start[1]]); cur = start
            if (subpath.length >= 3) rs.push(bbox(subpath))
            subpath = []
          } else if (op === OPS.rectangle) { rs.push([pts[k], pts[k + 1], pts[k + 2], pts[k + 3]]); k += 4 }
        }
        flushOpen()
        pending = { ctm, segs, rects: rs, open }
        break
      }
      case OPS.stroke: case OPS.closeStroke: commit(false, true); break
      case OPS.fill: case OPS.eoFill: commit(true, false); break
      case OPS.fillStroke: case OPS.eoFillStroke: case OPS.closeFillStroke: case OPS.closeEOFillStroke: commit(true, true); break
      case OPS.endPath: pending = null; break
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: case OPS.paintJpegXObject: {
        hasImages = true
        const M = Util.transform(vp.transform, ctm)
        imgArea += Math.abs(M[0] * M[3] - M[1] * M[2])
        break
      }
    }
  }
  if (textOps.length) {
    for (const it of items) {
      let best = null, bestD = 12
      for (const op of textOps) {
        const d = Math.hypot(op.x - it.x, op.y - it.base)
        if (d < bestD) { bestD = d; best = op }
      }
      if (best && (best.col[0] > 15 || best.col[1] > 15 || best.col[2] > 15)) it.color = best.col
    }
  }
  return { items, hLines, vLines, rects, hasImages, imgFrac: imgArea / Math.max(vp.width * vp.height, 1), W: vp.width, H: vp.height }
}

// ───────────────────────── 2. HELPERS ─────────────────────────
const lum = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255
const argb = (c) => 'FF' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()
const median = (a) => { if (!a.length) return 8; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }
const sd = (a) => { if (!a.length) return 0; const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length) }

function cluster(vals, tol = CFG.SNAP) {
  const s = [...vals].sort((a, b) => a - b), out = []
  for (const v of s) {
    const g = out[out.length - 1]
    if (g && v - g.last <= tol) { g.sum += v; g.n++; g.last = v } else out.push({ sum: v, n: 1, last: v })
  }
  return out.map((g) => g.sum / g.n)
}
const nearest = (arr, v) => arr.reduce((b, x, i) => (Math.abs(x - v) < Math.abs(arr[b] - v) ? i : b), 0)
const findIdx = (edges, v) => { let r = 0; for (let i = 0; i < edges.length - 1; i++) if (edges[i] <= v + 1.5) r = i; return r }

function coverage(ivs, a, b) {
  const s = ivs.map(([x, y]) => [x - 1.5, y + 1.5]).sort((p, q) => p[0] - q[0])
  let cov = 0, end = a
  for (const [x, y] of s) {
    const lo = Math.max(x, end, a), hi = Math.min(y, b)
    if (hi > lo) { cov += hi - lo; end = hi }
  }
  return cov / Math.max(b - a, 0.01)
}

class DSU { constructor(n) { this.p = Array.from({ length: n }, (_, i) => i) } f(x) { return this.p[x] === x ? x : (this.p[x] = this.f(this.p[x])) } u(a, b) { this.p[this.f(a)] = this.f(b) } }
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

// ───────────────────────── 3. LATTICE TABLE DETECTION (ruled tables) ─────────────────────────
function findTables(hLines, vLines) {
  if (hLines.length + vLines.length > CFG.MAX_LINES) return []
  const lines = [...hLines.map((l) => ({ ...l, h: true })), ...vLines.map((l) => ({ ...l, h: false }))]
  const d = new DSU(lines.length), tol = 3
  hLines.forEach((H, i) => vLines.forEach((V, j) => {
    if (V.x >= H.x1 - tol && V.x <= H.x2 + tol && H.y >= V.y1 - tol && H.y <= V.y2 + tol) d.u(i, hLines.length + j)
  }))
  const comps = {}
  lines.forEach((l, i) => (comps[d.f(i)] ||= []).push(l))
  const tables = []
  for (const comp of Object.values(comps)) {
    const hs = comp.filter((l) => l.h), vs = comp.filter((l) => !l.h)
    if (hs.length < 2 || vs.length < 2) continue
    const t = buildGrid(hs, vs)
    if (t) tables.push(t)
  }
  return tables.sort((a, b) => a.top - b.top)
}

function buildGrid(hs, vs) {
  const ys = cluster(hs.map((l) => l.y)), xs = cluster(vs.map((l) => l.x))
  if (ys.length < 2 || xs.length < 2) return null
  const R = ys.length - 1, C = xs.length - 1
  const hCov = ys.map(() => []), vCov = xs.map(() => []), hT = ys.map(() => 0), vT = xs.map(() => 0)
  hs.forEach((l) => { const i = nearest(ys, l.y); hCov[i].push([l.x1, l.x2]); hT[i] = Math.max(hT[i], l.t) })
  vs.forEach((l) => { const j = nearest(xs, l.x); vCov[j].push([l.y1, l.y2]); vT[j] = Math.max(vT[j], l.t) })
  const hCol = ys.map(() => null), vCol = xs.map(() => null)
  hs.forEach((l) => { hCol[nearest(ys, l.y)] ||= l.col }); vs.forEach((l) => { vCol[nearest(xs, l.x)] ||= l.col })

  const hOK = (i, c) => coverage(hCov[i], xs[c], xs[c + 1]) >= CFG.COVER
  const vOK = (j, r) => coverage(vCov[j], ys[r], ys[r + 1]) >= CFG.COVER

  const d = new DSU(R * C), id = (r, c) => r * C + c
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    if (c < C - 1 && !vOK(c + 1, r)) d.u(id(r, c), id(r, c + 1))
    if (r < R - 1 && !hOK(r + 1, c)) d.u(id(r, c), id(r + 1, c))
  }
  const groups = {}
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) (groups[d.f(id(r, c))] ||= []).push([r, c])
  const cells = []
  for (const g of Object.values(groups)) {
    const r0 = Math.min(...g.map((p) => p[0])), r1 = Math.max(...g.map((p) => p[0]))
    const c0 = Math.min(...g.map((p) => p[1])), c1 = Math.max(...g.map((p) => p[1]))
    if (g.length === (r1 - r0 + 1) * (c1 - c0 + 1)) cells.push({ r0, r1, c0, c1 })
    else g.forEach(([r, c]) => cells.push({ r0: r, r1: r, c0: c, c1: c }))
  }
  for (const k of cells) {
    k.l = xs[k.c0]; k.r = xs[k.c1 + 1]; k.t = ys[k.r0]; k.b = ys[k.r1 + 1]
    k.borders = {
      top: range(k.c0, k.c1).every((c) => hOK(k.r0, c)) ? { t: hT[k.r0], col: hCol[k.r0] } : null,
      bottom: range(k.c0, k.c1).every((c) => hOK(k.r1 + 1, c)) ? { t: hT[k.r1 + 1], col: hCol[k.r1 + 1] } : null,
      left: range(k.r0, k.r1).every((r) => vOK(k.c0, r)) ? { t: vT[k.c0], col: vCol[k.c0] } : null,
      right: range(k.r0, k.r1).every((r) => vOK(k.c1 + 1, r)) ? { t: vT[k.c1 + 1], col: vCol[k.c1 + 1] } : null,
    }
  }
  return { type: 'table', xs, ys, R, C, cells, top: ys[0], bottom: ys[R], left: xs[0], right: xs[C] }
}

// ───────────────────────── 4. TEXT ─────────────────────────
function dropRedacted(items, rects, W) {
  const dark = rects.filter((r) => lum(r.col) < 0.05 && r.x1 - r.x0 < W * 0.35)
  if (!dark.length || !items.length) return items
  const kept = items.filter((it) => {
    if (it.color && lum(it.color) > 0.5) return true
    const area = Math.max(it.w, 1) * (it.bot - it.top)
    return !dark.some((r) => {
      const ox = Math.min(it.x + it.w, r.x1) - Math.max(it.x, r.x0), oy = Math.min(it.bot, r.y1) - Math.max(it.top, r.y0)
      return ox > 0 && oy > 0 && (ox * oy) / area >= CFG.REDACT_COVER
    })
  })
  if (kept.length === 0 || (items.length >= 5 && kept.length < items.length * 0.2)) return items
  return kept
}

function groupLines(items) {
  const s = [...items].sort((a, b) => a.base - b.base || a.x - b.x), lines = []
  for (const it of s) {
    const l = lines.find((q) => Math.abs(q.base - it.base) <= it.size * 0.5)
    if (l) l.items.push(it); else lines.push({ base: it.base, items: [it] })
  }
  lines.forEach((l) => l.items.sort((a, b) => a.x - b.x))
  return lines.sort((a, b) => a.base - b.base)
}
function joinItems(its) {
  let s = '', prev = null
  for (const it of its) {
    if (prev && it.x - (prev.x + prev.w) > it.size * CFG.WORD_GAP && !/\s$/.test(s) && !/^\s/.test(it.str)) s += ' '
    s += it.str; prev = it
  }
  return s.trim()
}
const lineBox = (its) => ({ l: its[0].x, r: its[its.length - 1].x + its[its.length - 1].w })

// Text of one lattice cell: soft-wrapped paragraph lines are joined, hard breaks kept as \n
function cellText(its, cellW) {
  const lines = groupLines(its).map((l) => ({ txt: joinItems(l.items), ...lineBox(l.items) }))
  let out = ''
  lines.forEach((ln, i) => {
    out += ln.txt
    if (i < lines.length - 1) {
      const full = (ln.r - ln.l) >= cellW * CFG.SOFT_WRAP
      out += /-$/.test(ln.txt) && /^[a-z]/.test(lines[i + 1].txt) ? '' : full ? ' ' : '\n'
    }
  })
  return { text: out, lines: lines.length, l: Math.min(...lines.map((x) => x.l)), r: Math.max(...lines.map((x) => x.r)) }
}

const NUM_RE = /^\d{1,3}(,\d{2,3})*(\.\d+)?$|^\d+(\.\d+)?$/
const SCI_RE = /^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/
function parseNum(s) {
  let t = String(s).trim(), neg = false, cur = ''
  if (SCI_RE.test(t)) return { v: parseFloat(t), dec: 2, sci: true, cur: '' }
  if (/%$/.test(t)) {
    const inner = t.slice(0, -1).trim().replace(/,/g, '')
    if (/^[+-]?\d+(\.\d+)?$/.test(inner)) {
      const dec = (inner.split('.')[1] || '').length
      return { v: Number((parseFloat(inner) / 100).toPrecision(12)), dec: Math.min(dec, 4), pct: true, cur: '' }
    }
  }
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim() }
  if (/^[-−]/.test(t)) { neg = true; t = t.slice(1).trim() }
  if (/[-−]$/.test(t)) { t = t.replace(/[-−]+$/, '').trim() }
  const m = t.match(/^([₹$€£]|Rs\.?)\s*(.*)$/); if (m) { cur = m[1]; t = m[2] }
  if (!NUM_RE.test(t) || t.replace(/\D/g, '').length > 15) return null
  if (/^0\d/.test(t)) return null // codes like 00123 stay text
  const dec = (t.split('.')[1] || '').length
  return { v: (neg ? -1 : 1) * parseFloat(t.replace(/,/g, '')), dec, comma: t.includes(','), cur: cur.startsWith('R') ? '₹' : cur }
}
const numFmt = (n, dec = n.dec) =>
  n.sci ? '0.00E+00'
  : n.pct ? (dec ? '0.' + '0'.repeat(dec) + '%' : '0%')
  : (n.cur ? `"${n.cur}"` : '') + (dec ? '#,##0.' + '0'.repeat(dec) : n.comma ? '#,##0' : '0')

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g
const isRtl = (t) => ((t.match(RTL_RE) || []).length / Math.max(t.replace(/\s/g, '').length, 1)) > 0.5

function sampleBoxColors(imgData, x0, y0, x1, y1) {
  const { data, width, height } = imgData
  const px = (x, y) => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(x))), cy = Math.max(0, Math.min(height - 1, Math.round(y)))
    const i = (cy * width + cx) * 4
    return [data[i], data[i + 1], data[i + 2]]
  }
  const bgPts = [px(x0 + 1, y0 + 1), px(x1 - 1, y0 + 1), px(x0 + 1, y1 - 1), px(x1 - 1, y1 - 1)]
  const bg = [0, 1, 2].map((c) => Math.round(bgPts.reduce((s, p) => s + p[c], 0) / 4))
  let fg = null, bestD = 35
  const stepX = Math.max(1, Math.floor((x1 - x0) / 14)), stepY = Math.max(1, Math.floor((y1 - y0) / 6))
  for (let y = y0 + 1; y < y1; y += stepY) {
    for (let x = x0 + 1; x < x1; x += stepX) {
      const p = px(x, y)
      const d = Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2])
      if (d > bestD) { bestD = d; fg = p }
    }
  }
  return { fill: lum(bg) < 0.97 ? bg : null, color: fg, bg }
}

// ink density + horizontal ink runs inside an OCR box (used for bold / heading / column split)
function inkProfile(imgData, x0, y0, x1, y1, bg) {
  const { data, width, height } = imgData
  const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(width - 1, Math.ceil(x1))
  const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(height - 1, Math.ceil(y1))
  const w = ix1 - ix0 + 1
  if (w < 2 || iy1 <= iy0) return { density: 0, runs: [[x0, x1]] }
  const col = new Uint16Array(w)
  let ink = 0, tot = 0
  const stepY = Math.max(1, Math.floor((iy1 - iy0) / 14))
  for (let y = iy0; y <= iy1; y += stepY) {
    for (let x = ix0; x <= ix1; x++) {
      const i = (y * width + x) * 4
      const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2])
      tot++
      if (d > 120) { col[x - ix0]++; ink++ }
    }
  }
  const gap = Math.max(4, (y1 - y0) * 0.7), runs = []
  let start = -1, last = -1
  for (let i = 0; i < w; i++) {
    if (col[i] > 0) {
      if (start < 0) start = i
      else if (i - last > gap) { runs.push([ix0 + start, ix0 + last]); start = i }
      last = i
    }
  }
  if (start >= 0) runs.push([ix0 + start, ix0 + last])
  return { density: ink / Math.max(tot, 1), runs: runs.length ? runs : [[x0, x1]] }
}

// split one OCR line's text into cells, using real horizontal ink gaps (not just \s{2,})
function splitByInk(raw, runs) {
  const tokens = raw.split(/\s+/).filter(Boolean)
  if (runs.length < 2 || tokens.length < 2) return [{ text: raw, a: runs[0][0], b: runs[runs.length - 1][1] }]
  const widths = runs.map((r) => Math.max(r[1] - r[0], 1)), totW = widths.reduce((s, x) => s + x, 0)
  const totC = tokens.reduce((s, t) => s + t.length, 0)
  const cum = []; let acc = 0
  for (const w of widths) { acc += w; cum.push(acc / totW) }
  const groups = runs.map((r) => ({ toks: [], a: r[0], b: r[1] }))
  let cc = 0
  for (const t of tokens) {
    const f = (cc + t.length / 2) / totC; cc += t.length
    let k = cum.findIndex((c) => f <= c); if (k < 0) k = runs.length - 1
    groups[k].toks.push(t)
  }
  return groups.filter((g) => g.toks.length).map((g) => ({ text: g.toks.join(' '), a: g.a, b: g.b }))
}

async function ocrPageItems(page, onProgress, pageNum, totalPages) {
  if (typeof document === 'undefined') return []
  const { getPaddleOCREngine, ocrRawLines } = await import('./paddleOcr.js')
  const { engine, pack } = await getPaddleOCREngine((p) => {
    onProgress?.({ done: pageNum - 1, total: totalPages, label: p.label || 'Loading OCR engine…' })
  })
  onProgress?.({ done: pageNum - 1, total: totalPages, label: `Running free OCR on page ${pageNum} of ${totalPages}…` })
  const baseVp = page.getViewport({ scale: 1 })
  const scale = Math.min(2.0, 2400 / Math.max(baseVp.width, baseVp.height, 1))
  const vp = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(vp.width)
  canvas.height = Math.floor(vp.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  await page.render({ canvasContext: ctx, viewport: vp }).promise
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const lines = await ocrRawLines(engine, imgData, { pack })
  canvas.width = 0; canvas.height = 0
  const out = []
  const dens = []
  for (const ln of lines) {
    if (!ln.text || !ln.text.trim() || !Array.isArray(ln.box) || ln.box.length < 4) continue
    const xs = ln.box.map((p) => p[0]), ys = ln.box.map((p) => p[1])
    const px0 = Math.min(...xs), px1 = Math.max(...xs), py0 = Math.min(...ys), py1 = Math.max(...ys)
    const { fill, color, bg } = sampleBoxColors(imgData, px0, py0, px1, py1)
    const ink = inkProfile(imgData, px0, py0, px1, py1, bg)
    dens.push(ink.density)
    const top = py0 / scale, bot = py1 / scale
    const size = Math.max(Math.round((bot - top) * 0.85), 8)
    const raw = cleanStr(ln.text).trim()
    if (!raw) continue
    for (const part of splitByInk(raw, ink.runs)) {
      const sx = part.a / scale, sw = Math.max((part.b - part.a) / scale, 4)
      out.push({ str: part.text, x: sx, w: sw, base: bot - size * 0.15, size, top, bot, bold: false, italic: false, font: 'Calibri', fill, color, _d: ink.density, _ocr: true })
    }
  }
  if (out.length >= 3) {
    const sizes = out.map((o) => o.size).sort((a, b) => a - b)
    const med = sizes[Math.floor(sizes.length / 2)]
    const md = median(dens) || 0.001
    for (const o of out) {
      if (Math.abs(o.size - med) <= 1.5) o.size = med
      // bold = clearly more ink per pixel than the page median at similar size; heading = clearly bigger
      if (o._d > md * 1.35 && o.size <= med * 1.4) o.bold = true
      if (o.size >= med * 1.3) o.bold = true
    }
  }
  return out
}

// ───────────────────────── 5. LINES -> SECTIONS ─────────────────────────
// A line is split into cells where the gap is wide, or where an item starts inside the previous one
// (clipped/overflowing headers). This replaces the old 2.5x-font-size SEG_GAP that glued neighbouring columns.
function cellsOf(items, size) {
  const cells = []
  let overlap = false
  for (const it of items) {
    const c = cells[cells.length - 1], last = c && c.items[c.items.length - 1]
    const gap = last ? it.x - (last.x + last.w) : 0
    if (gap < -size * CFG.OVERLAP) overlap = true
    if (c && gap <= size * CFG.CELL_GAP && gap >= -size * CFG.OVERLAP) c.items.push(it); else cells.push({ items: [it] })
  }
  cells.forEach((c) => {
    c.x = c.items[0].x
    c.r = Math.max(...c.items.map((i) => i.x + i.w))
    c.w = c.r - c.x
    c.text = joinItems(c.items)
  })
  return { cells, overlap }
}

function decorateLines(free) {
  return groupLines(free).map((l) => {
    const size = Math.max(...l.items.map((i) => i.size))
    const { cells, overlap } = cellsOf(l.items, size)
    return {
      base: l.base, items: l.items, size, cells, overlap,
      top: Math.min(...l.items.map((i) => i.top)), bot: Math.max(...l.items.map((i) => i.bot)),
      l: l.items[0].x, r: Math.max(...l.items.map((i) => i.x + i.w)),
    }
  })
}

const PAGE_NO_RE = /^(page\s+\d+(\s*(of|\/)\s*\d+)?|\d+\s*(of|\/)\s*\d+)$/i

function findSections(lines, med, H) {
  const n = lines.length, inFoot = (l) => l.base > H * CFG.FOOT_ZONE
  const tab = lines.map((l) => l.cells.length >= 3)
  const used = new Array(n).fill(false), runs = []
  for (let i = 0; i < n; i++) {
    if (!tab[i] || used[i]) continue
    let a = i, b = i
    while (b + 1 < n) {
      const nx = lines[b + 1], gap = nx.base - lines[b].base
      if (gap > med * 6) break
      if (nx.cells.length >= 3) b++
      else if (nx.cells.length === 2 && !inFoot(nx)) b++
      else break
    }
    while (a - 1 >= 0 && !used[a - 1] && !tab[a - 1]) { // header row with fewer cells (group headers)
      const pv = lines[a - 1], gap = lines[a].base - pv.base
      if (pv.cells.length >= 2 && gap <= med * 3.2 && pv.size <= med * 1.15 && !inFoot(pv)) a--; else break
    }
    for (let k = a; k <= b; k++) used[k] = true
    if (b - a + 1 >= 2) runs.push([a, b]); else used[i] = false
  }
  // label/value blocks: >=3 consecutive 2-cell lines whose 2nd cell shares a left or right edge
  for (let i = 0; i < n; i++) {
    if (used[i] || lines[i].cells.length !== 2 || inFoot(lines[i])) continue
    let j = i
    while (j + 1 < n && !used[j + 1] && lines[j + 1].cells.length === 2 && !inFoot(lines[j + 1]) && lines[j + 1].base - lines[j].base <= med * 4) j++
    if (j - i + 1 >= 3) {
      const seg = lines.slice(i, j + 1)
      const lx = seg.map((l) => l.cells[1].x), rx = seg.map((l) => l.cells[1].r)
      if (Math.min(sd(lx), sd(rx)) <= 4) { for (let k = i; k <= j; k++) used[k] = true; runs.push([i, j]) }
    }
    i = j
  }
  runs.sort((x, y) => x[0] - y[0])
  return { runs, used }
}

// Column edges of a stream table by voting: a gap is a column edge when (almost) every row is empty there.
function detectColumns(lines, med) {
  const minGap = Math.max(2.5, med * 0.45)
  const voters = lines.filter((l) => !l.overlap)
  const pool = voters.length >= 2 ? voters : lines
  let xmin = Infinity, xmax = -Infinity
  for (const l of lines) for (const it of l.items) { xmin = Math.min(xmin, it.x); xmax = Math.max(xmax, it.x + it.w) }
  const STEP = 0.5, N = Math.ceil((xmax - xmin) / STEP) + 2
  const crossed = new Float32Array(N)
  for (const l of pool) {
    const mark = new Uint8Array(N)
    for (const it of l.items) {
      const a = Math.max(0, Math.floor((it.x - xmin) / STEP)), b = Math.min(N - 1, Math.ceil((it.x + it.w - xmin) / STEP))
      for (let i = a; i <= b; i++) mark[i] = 1
    }
    for (let i = 0; i < N; i++) crossed[i] += mark[i]
  }
  const thr = Math.floor(pool.length * CFG.COL_VOTE)
  let bounds = [xmin - 1]
  for (let i = 0; i < N;) {
    if (crossed[i] > thr) { i++; continue }
    let j = i
    while (j + 1 < N && crossed[j + 1] <= thr) j++
    const x0 = xmin + i * STEP, x1 = xmin + j * STEP
    if (x1 - x0 + STEP >= minGap && x0 > xmin + 0.5 && x1 < xmax - 0.5) bounds.push((x0 + x1) / 2)
    i = j + 1
  }
  // sparse columns: a wide gap inside one row that no other row crosses (e.g. empty "Column 6 | Column 7")
  for (const l of lines) {
    for (let k = 1; k < l.items.length; k++) {
      const p = l.items[k - 1], q = l.items[k], a = p.x + p.w, gap = q.x - a
      if (gap < Math.max(minGap, l.size * 0.9)) continue
      const m = (a + q.x) / 2
      if (bounds.some((b) => b > a && b < q.x)) continue
      if (lines.some((o) => o !== l && o.items.some((it) => it.x < m && it.x + it.w > m))) continue
      bounds.push(m)
    }
  }
  bounds.push(xmax + 1)
  bounds.sort((a, b) => a - b)
  const out = [bounds[0]]
  for (let i = 1; i < bounds.length; i++) {
    const isLast = i === bounds.length - 1
    if (bounds[i] - out[out.length - 1] >= CFG.MIN_COL_PT) out.push(bounds[i])
    else if (isLast) out[out.length - 1] = bounds[i]
  }
  return out.length >= 2 ? out : [xmin - 1, xmax + 1]
}

function colAlignments(rows, bounds, hasHeader) {
  const C = bounds.length - 1, out = Array(C).fill('left')
  for (let c = 0; c < C; c++) {
    const L = [], R = [], M = []
    let nums = 0, tot = 0
    rows.forEach((r, ri) => {
      if (ri === 0 && hasHeader) return
      for (const cell of r.cells) {
        if (cell.c0 !== c || cell.c1 !== c) continue
        tot++
        if (parseNum(cell.text)) nums++
        const l = cell.x - bounds[c], rr = bounds[c + 1] - cell.r
        L.push(l); R.push(rr); M.push(l - rr)
      }
    })
    if (!tot) continue
    if (nums / tot >= 0.7) { out[c] = 'right'; continue }
    if (tot < 3) continue
    const sl = sd(L), sr = sd(R), sm = sd(M)
    if (sl <= Math.min(sr, sm) + 1) out[c] = 'left'
    else out[c] = sr <= sm ? 'right' : 'center'
  }
  return out
}

function buildStream(lines, ctx) {
  const { med, rects, hLines } = ctx
  const bounds = detectColumns(lines, med)
  const C = bounds.length - 1
  const colOf = (x) => { let r = 0; for (let i = 0; i < C; i++) if (bounds[i] <= x + 1.5) r = i; return r }
  const left = bounds[0], right = bounds[C], tw = right - left

  // Item -> column by its CENTRE (left edge was wrong for right-aligned data under left/centred headers).
  // Clipped/overflowing header rows use the visible part: from the item start to the next item start.
  let rows = lines.map((ln) => {
    const map = new Map()
    ln.items.forEach((it, k) => {
      const nx = ln.items[k + 1], pv = ln.items[k - 1]
      const vis = nx ? nx.x - it.x : pv ? it.x - pv.x : it.w
      const cx = ln.overlap ? it.x + Math.min(it.w, Math.max(vis, 1)) / 2 : it.x + it.w / 2
      let c0 = colOf(cx), c1 = c0
      if (!ln.overlap) { // spanning item: covers >=40% of every column it touches
        const a = colOf(it.x), z = colOf(it.x + it.w - 1.5)
        if (z > a) {
          let ok = true
          for (let c = a; c <= z; c++) {
            const ov = Math.min(it.x + it.w, bounds[c + 1]) - Math.max(it.x, bounds[c])
            if (ov < 0.4 * (bounds[c + 1] - bounds[c])) { ok = false; break }
          }
          if (ok) { c0 = a; c1 = z }
        }
      }
      const cell = map.get(c0) || { c0, c1, items: [] }
      cell.c1 = Math.max(cell.c1, c1); cell.items.push(it); map.set(c0, cell)
    })
    const cells = [...map.values()].sort((a, b) => a.c0 - b.c0)
    cells.forEach((cell, i) => {
      cell.items.sort((a, b) => a.x - b.x)
      cell.x = cell.items[0].x
      cell.r = Math.max(...cell.items.map((it) => it.x + it.w))
      cell.lastR = cell.r
      cell.text = joinItems(cell.items)
      if (cells[i + 1]) cell.c1 = Math.min(cell.c1, cells[i + 1].c0 - 1)
      if (cell.c1 < cell.c0) cell.c1 = cell.c0
    })
    return { top: ln.top, bot: ln.bot, base: ln.base, lastBase: ln.base, size: ln.size, cells }
  })

  // soft-wrapped cell text on tight leading continues the row above (text reached the column edge)
  const merged = []
  for (const r of rows) {
    const p = merged[merged.length - 1]
    const cont = p && r.base - p.lastBase < r.size * 1.55 && r.cells.length < p.cells.length &&
      r.cells.every((c) => {
        const q = p.cells.find((x) => x.c0 === c.c0)
        return q && !parseNum(c.text) && (q.lastR - bounds[q.c0]) >= (bounds[q.c1 + 1] - bounds[q.c0]) * 0.85
      })
    if (!cont) { merged.push(r); continue }
    for (const c of r.cells) {
      const q = p.cells.find((x) => x.c0 === c.c0)
      q.text += (/-$/.test(q.text) ? '' : ' ') + c.text
      q.items.push(...c.items); q.lastR = c.r
    }
    p.bot = r.bot; p.lastBase = r.base
  }
  rows = merged

  for (const r of rows) {
    const cy = (r.top + r.bot) / 2
    r.fill = null
    for (const rc of rects) { // rects are in paint order: later wins
      if (rc.x0 <= left + 4 && rc.x1 >= right - 4 && cy >= rc.y0 && cy <= rc.y1 && rc.y1 - rc.y0 < Math.max(r.size * 5, 40) && lum(rc.col) < 0.97) r.fill = rc.col
    }
    for (const c of r.cells) {
      c.fill = null
      const cx = (c.x + c.r) / 2
      for (const rc of rects) {
        if (cx >= rc.x0 && cx <= rc.x1 && cy >= rc.y0 && cy <= rc.y1 && rc.y1 - rc.y0 < r.size * 4 && rc.x1 - rc.x0 < tw * 0.6 && lum(rc.col) < 0.97) c.fill = rc.col
      }
    }
    r.borderBottom = null
    let best = Infinity
    for (const h of hLines) {
      const d = h.y - r.bot
      if (d >= -1 && d <= r.size * 1.2 + 6 && d < best && coverage([[h.x1, h.x2]], left, right) >= 0.6) { best = d; r.borderBottom = { t: h.t, col: h.col } }
    }
  }
  const first = rows[0]
  const hasHeader = !!(first && (first.fill || first.cells.some((c) => c.items.some((i) => i.bold))))
  first.isHeader = hasHeader
  const colAlign = colAlignments(rows, bounds, hasHeader)
  return { type: 'stream', bounds, rows, colAlign, left, right, top: rows[0].top, bottom: rows[rows.length - 1].bot }
}

function buildTextBlocks(lines, ctx) {
  const { med, rects, W, H } = ctx
  const out = []
  const R = Math.max(0, ...lines.filter((l) => l.cells.length === 1).map((l) => l.r))
  const allBold = (l) => { const ns = l.items.filter((i) => i.str.trim()); return ns.length > 0 && ns.every((i) => i.bold) }
  const bandOf = (l) => {
    const cy = (l.top + l.bot) / 2; let band = null
    for (const rc of rects) if (rc.x1 - rc.x0 >= W * 0.5 && cy >= rc.y0 && cy <= rc.y1 && rc.y1 - rc.y0 < Math.max(l.size * 5, 48) && lum(rc.col) < 0.97) band = rc.col
    return band
  }
  const segFill = (s, cy, size) => {
    let f = null
    const cx = s.x + s.w / 2
    for (const rc of rects) if (cx >= rc.x0 && cx <= rc.x1 && cy >= rc.y0 && cy <= rc.y1 && rc.y1 - rc.y0 < size * 4 && rc.x1 - rc.x0 < W * 0.5 && lum(rc.col) < 0.97) f = rc.col
    return f || s.items.find((i) => i.fill)?.fill || null
  }
  const mk = (kind, ls) => {
    const l0 = ls[0], cy = (l0.top + l0.bot) / 2
    const segs = ls.length === 1
      ? l0.cells.map((c) => ({ x: c.x, w: c.w, text: c.text, items: c.items }))
      : [{ x: Math.min(...ls.map((l) => l.l)), w: Math.max(...ls.map((l) => l.r)) - Math.min(...ls.map((l) => l.l)),
           text: ls.map((l) => l.cells[0].text).reduce((a, t) => a + (/-$/.test(a) && /^[a-z]/.test(t) ? '' : ' ') + t),
           items: ls.flatMap((l) => l.items) }]
    segs.forEach((s) => { s.fill = segFill(s, cy, l0.size) })
    return { type: 'text', kind, top: l0.top, bot: ls[ls.length - 1].bot, size: l0.size, segs, rowFill: bandOf(l0), bold: allBold(l0) }
  }
  let para = null
  const flush = () => { if (para) { out.push(mk('para', para)); para = null } }
  for (const l of lines) {
    const text = l.cells.map((c) => c.text).join(' ')
    const footer = l.base > H * CFG.FOOT_ZONE || PAGE_NO_RE.test(text.trim())
    const band = bandOf(l)
    const heading = !footer && (l.size >= med * CFG.HEAD_RATIO || (allBold(l) && l.cells.length <= 2) || (band && lum(band) < 0.5))
    if (footer) { flush(); out.push(mk('footer', [l])); continue }
    if (heading) { flush(); out.push(mk('heading', [l])); continue }
    if (l.cells.length > 1) { flush(); out.push(mk('kv', [l])); continue }
    const p = para && para[para.length - 1]
    if (p && Math.abs(l.size - p.size) < 0.6 && Math.abs(l.l - para[0].l) <= 4 && l.base - p.base <= l.size * 1.9 && p.r >= R - p.size * 2.5) para.push(l)
    else { flush(); para = [l] }
  }
  flush()
  return out
}

// ───────────────────────── 6. PAGE -> BLOCKS ─────────────────────────
const overlapsAny = (o, list) => list.some((n) =>
  Math.min(o.x + o.w, n.x + n.w) - Math.max(o.x, n.x) > 2 && Math.min(o.bot, n.bot) - Math.max(o.top, n.top) > 2)

async function pageToBlocks(page, opts, boldFonts, onProgress, pageNum, totalPages) {
  const ex = await extractPage(page, boldFonts)
  const warnings = []
  let rawCount = ex.items.length
  let items = opts.dropRedacted === false ? ex.items : dropRedacted(ex.items, ex.rects, ex.W)

  // ---- garbled native text (broken ToUnicode CMap) / image pages -> OCR recovery ----
  const chars = items.reduce((s, i) => s + i.str.length, 0) || 1
  const badChars = items.reduce((s, i) => s + (i.bad = isGarbled(i.str) ? i.str.length : 0), 0)
  const badRatio = badChars / chars
  if (opts.useOcr && (items.length < 5 || badChars > 0 || ex.imgFrac >= CFG.IMG_OCR)) {
    try {
      const ocrItems = await ocrPageItems(page, onProgress, pageNum, totalPages)
      if (ocrItems.length) {
        const good = items.filter((i) => !i.bad)
        // keep exact native text; OCR fills garbled regions and image-only regions
        const extra = ocrItems.filter((o) => !overlapsAny(o, good))
        items = [...good, ...extra]
        rawCount = items.length
      }
    } catch (e) { warnings.push(`Page ${pageNum}: OCR failed (${e?.message || e}).`) }
  } else if (badRatio >= CFG.BAD_PAGE) {
    warnings.push(`Page ${pageNum}: about ${Math.round(badRatio * 100)}% of the text looks garbled (broken font encoding). Re-run in OCR Mode to recover it.`)
  }

  // Sample pixel fill & text color for items on image-backed pages without vector rects
  if (typeof document !== 'undefined' && ex.hasImages && ex.rects.length === 0 && items.some((it) => !it.fill && !it.color)) {
    const sc = Math.min(2.0, 1800 / Math.max(ex.W, ex.H, 1))
    const vp = page.getViewport({ scale: sc })
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(vp.width)
    canvas.height = Math.floor(vp.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    canvas.width = 0; canvas.height = 0
    for (const it of items) {
      if (it.fill && it.color) continue
      const { fill, color } = sampleBoxColors(imgData, it.x * sc, it.top * sc, (it.x + Math.max(it.w, 4)) * sc, it.bot * sc)
      if (!it.fill && fill) it.fill = fill
      if (!it.color && color) it.color = color
    }
  }

  // ---- ruled (lattice) tables ----
  const tables = findTables(ex.hLines, ex.vLines)
  const free = []
  for (const it of items) {
    const cx = it.x + it.w / 2, cy = (it.top + it.bot) / 2
    const t = tables.find((t) => cx >= t.left - 1 && cx <= t.right + 1 && cy >= t.top - 1 && cy <= t.bottom + 1)
    if (!t) { free.push(it); continue }
    const k = t.cells.find((k) => cx >= k.l - 1.5 && cx <= k.r + 1.5 && cy >= k.t - 1.5 && cy <= k.b + 1.5) ||
      t.cells.find((k) => k.r0 <= findIdx(t.ys, cy) && k.r1 >= findIdx(t.ys, cy) && k.c0 <= findIdx(t.xs, cx) && k.c1 >= findIdx(t.xs, cx))
    if (k) (k.items ||= []).push(it); else free.push(it)
  }
  for (const t of tables) for (const k of t.cells) {
    k.fill = null
    const area = (k.r - k.l) * (k.b - k.t)
    for (const r of ex.rects) { // later-drawn rects win
      const ox = Math.min(k.r, r.x1) - Math.max(k.l, r.x0), oy = Math.min(k.b, r.y1) - Math.max(k.t, r.y0)
      const tableArea = (t.right - t.left) * (t.bottom - t.top)
      if (ox > 0 && oy > 0 && (ox * oy) / area >= CFG.FILL_MIN && (r.x1 - r.x0) * (r.y1 - r.y0) < tableArea * 0.9 && lum(r.col) < 0.97) k.fill = r.col
    }
  }

  // ---- everything else: stream tables, headings, paragraphs, key/value lines, footers ----
  const blocks = [...tables]
  if (free.length) {
    const lines = decorateLines(free)
    const med = median(free.map((i) => i.size))
    const ctx = { med, rects: ex.rects, hLines: ex.hLines, W: ex.W, H: ex.H }
    const { runs, used } = findSections(lines, med, ex.H)
    for (const [a, b] of runs) blocks.push(buildStream(lines.slice(a, b + 1), ctx))
    blocks.push(...buildTextBlocks(lines.filter((_, i) => !used[i] || !runs.some(([a, b]) => i >= a && i <= b)), ctx))
  }
  blocks.sort((a, b) => a.top - b.top)
  return { blocks, W: ex.W, H: ex.H, tableCount: tables.length, itemsCount: items.length, rawItemsCount: rawCount, warnings }
}

// ───────────────────────── 7. BLOCKS -> WORKSHEET ─────────────────────────
const fontName = (f) => (/times|serif|georgia|garamond|cambria/i.test(f) && !/sans/i.test(f) ? 'Times New Roman' : /courier|mono/i.test(f) ? 'Courier New' : 'Calibri')
const pt2w = (pt) => Math.max(1, (pt * 1.3333 - 5) / 7)
const bStyle = (b) => (b ? { style: b.t >= 1.2 ? 'medium' : 'thin', color: { argb: b.col ? argb(b.col) : 'FF000000' } } : undefined)
const gridBorder = { style: 'thin', color: { argb: 'FFD3D3D3' } }
const solid = (c) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: argb(c) } })

function fontFor(items, size, fill, forceBold) {
  const ns = items.filter((i) => i.str.trim())
  const tc = items.find((i) => i.color)?.color
  const color = fill && lum(fill) < 0.4 ? { color: { argb: 'FFFFFFFF' } } : tc && (!fill || lum(tc) < 0.9) ? { color: { argb: argb(tc) } } : {}
  return {
    name: fontName(items[0].font), size: Math.min(Math.max(Math.round(size), 8), 22),
    bold: !!forceBold || (ns.length > 0 && ns.some((i) => i.bold)), italic: items.some((i) => i.italic), ...color,
  }
}

function layout(ws, pages) {
  const blocks = pages.flatMap((p) => p.blocks)
  const W = Math.max(...pages.map((p) => p.W))

  // Global column edges come ONLY from tables (lattice xs / stream bounds). Headings, footers and
  // paragraphs never add edges any more (they used to, and shifted/split the data columns).
  const xsAll = []
  let lo = Infinity, hi = -Infinity
  for (const b of blocks) {
    if (b.type === 'table') xsAll.push(...b.xs)
    else if (b.type === 'stream') xsAll.push(...b.bounds)
    else for (const s of b.segs) { lo = Math.min(lo, s.x); hi = Math.max(hi, s.x + s.w) }
  }
  let edges = xsAll.length ? cluster(xsAll, 4) : isFinite(lo) ? [lo - 1, hi + 1] : []
  if (edges.length < 2) edges = [0, W]
  const last = edges.length - 2 // index of last real column
  edges.slice(0, -1).forEach((e, i) => { ws.getColumn(i + 1).width = pt2w(edges[i + 1] - e) })

  let row = 1, prevBottom = null, blockId = 0
  const numCols = new Map() // "block:col" -> [{cell, n}] for decimal normalisation
  const fit = {}            // col -> longest single-column text (auto-fit)
  const spacer = (h) => { if (h > 14) ws.getRow(row++).height = Math.min(h * 0.8, 40) }
  const track = (g, text) => { const len = Math.max(...String(text).split('\n').map((l) => l.length)); if (len > (fit[g] || 0)) fit[g] = len }

  const merge = (r, g0, g1) => {
    if (g1 <= g0) return g0
    try { (ws.mergeCellsWithoutStyle || ws.mergeCells).call(ws, r, g0 + 1, r, g1 + 1); return g1 } catch (_) { return g0 }
  }
  const paint = (r, g0, g1, fill, border) => {
    for (let g = g0; g <= g1; g++) {
      const c = ws.getCell(r, g + 1)
      if (fill) c.fill = solid(fill)
      if (border) c.border = border
    }
  }
  const setValue = (m, text, allowNum) => {
    const n = allowNum && !String(text).includes('\n') ? parseNum(text) : null
    m.value = n ? n.v : text
    if (n) m.numFmt = numFmt(n)
    return n
  }

  for (const b of blocks) {
    blockId++
    if (prevBottom !== null) spacer(b.top - prevBottom)

    // ───────── heading / paragraph / key-value / footer ─────────
    if (b.type === 'text') {
      const isFoot = b.kind === 'footer', isHead = b.kind === 'heading', isPara = b.kind === 'para'
      const fontSize = Math.min(Math.max(Math.round(isFoot ? Math.min(b.size, 10) : b.size), 8), 22)
      let h = Math.max(b.size * 1.4, fontSize * 1.4, 16)
      if (isHead && b.rowFill) h = Math.max(h, 24)
      if (b.rowFill) paint(row, 0, last, b.rowFill)
      const left = edges[0], right = edges[last + 1]
      let minCol = 0
      b.segs.forEach((s, i) => {
        const next = b.segs[i + 1]
        let g0 = Math.max(findIdx(edges, s.x), minCol)
        let g1
        if (next) g1 = Math.max(g0, findIdx(edges, next.x) - 1)
        else if (isPara || (isHead && s.w >= W * 0.4)) g1 = last
        else g1 = Math.max(g0, findIdx(edges, s.x + s.w - 1.5))
        g1 = Math.max(g0, Math.min(g1, Math.max(last, g0)))
        g1 = merge(row, g0, g1)
        minCol = g1 + 1
        const m = ws.getCell(row, g0 + 1)
        const rtl = isRtl(s.text)
        const n = setValue(m, s.text, !isHead && !isPara)
        const lp = s.x - left, rp = right - (s.x + s.w)
        const only = b.segs.length === 1
        let align = n ? 'right' : 'left'
        if (only && !isPara && lp > 8 && Math.abs(lp - rp) < Math.max(8, (right - left) * 0.02)) align = 'center'
        else if (!only && !next && rp < 6 && lp > 0) align = 'right'
        if (rtl) align = align === 'left' ? 'right' : align
        const eff = s.fill || b.rowFill
        m.font = fontFor(s.items, fontSize, eff, isHead || b.bold)
        if (isFoot) m.font = { ...m.font, size: Math.min(fontSize, 10), bold: false, color: m.font.color || { argb: 'FF64748B' } }
        const lines = Math.max(1, Math.ceil(s.text.length / Math.max(20, ((edges[Math.min(g1, last) + 1] - edges[g0]) / (fontSize * 0.55)))))
        m.alignment = { vertical: 'middle', horizontal: align, wrapText: isPara, ...(rtl ? { readingOrder: 'rtl' } : {}) }
        if (isPara && lines > 1) h = Math.max(h, lines * fontSize * 1.45 + 4)
        if (s.fill) paint(row, g0, g1, s.fill)
        if (g1 === g0 && !isPara) track(g0, s.text)
      })
      ws.getRow(row).height = Math.min(h, 409)
      row++; prevBottom = b.bot
      continue
    }

    // ───────── stream table (no ruling lines) ─────────
    if (b.type === 'stream') {
      const gcol = b.bounds.map((x) => nearest(edges, x))
      for (const r of b.rows) {
        let need = 0
        const g00 = gcol[0], g11 = Math.max(gcol[gcol.length - 1] - 1, g00)
        const bd = r.borderBottom ? { bottom: bStyle(r.borderBottom) } : undefined
        if (r.fill || bd) paint(row, g00, g11, r.fill, bd)
        const bandBold = r.isHeader && r.fill && lum(r.fill) < 0.5
        for (const c of r.cells) {
          const g0 = gcol[c.c0]
          let g1 = Math.max(g0, gcol[c.c1 + 1] - 1)
          g1 = merge(row, g0, g1)
          const m = ws.getCell(row, g0 + 1)
          const rtl = isRtl(c.text)
          const n = setValue(m, c.text, true)
          if (n && g1 === g0) { const key = blockId + ':' + g0; if (!numCols.has(key)) numCols.set(key, []); numCols.get(key).push({ cell: m, n }) }
          let align = c.c0 === c.c1 ? b.colAlign[c.c0] : 'center'
          if (r.isHeader && (r.fill || c.items.every((i) => i.bold))) align = 'center'
          if (n && align === 'left' && !r.isHeader) align = 'right'
          if (rtl && align === 'left') align = 'right'
          const eff = c.fill || r.fill
          m.font = fontFor(c.items, r.size, eff, bandBold)
          const cw = b.bounds[c.c1 + 1] - b.bounds[c.c0]
          const cpl = Math.max(6, cw / (r.size * 0.52))
          const lines = c.text.split('\n').reduce((s, t) => s + Math.max(1, Math.ceil(t.length / cpl)), 0)
          const wrap = lines > 1
          m.alignment = { vertical: 'middle', horizontal: align, wrapText: wrap, ...(rtl ? { readingOrder: 'rtl' } : {}) }
          if (wrap) need = Math.max(need, lines * Math.max(r.size * 1.45, 15) + 6)
          if (c.fill) paint(row, g0, g1, c.fill)
          if (g1 === g0 && !wrap) track(g0, n ? n.v.toLocaleString('en-US', { minimumFractionDigits: n.dec }) : c.text)
        }
        ws.getRow(row).height = Math.min(Math.max(r.size * 1.7, 18, need), 409)
        row++
      }
      prevBottom = b.bottom
      continue
    }

    // ───────── ruled (lattice) table ─────────
    const base = row, rowH = Array.from({ length: b.R }, (_, i) => b.ys[i + 1] - b.ys[i])
    const colOf = (x) => nearest(edges, x)
    const need = Array(b.R).fill(0)
    for (const k of b.cells) {
      const c0 = colOf(k.l), c1 = Math.max(c0, colOf(k.r) - 1), r0 = base + k.r0, r1 = base + k.r1
      const cw = k.r - k.l, size = k.items ? Math.max(...k.items.map((i) => i.size)) : 8
      const fontSize = Math.min(Math.max(Math.round(size), 8), 20)
      const tx = k.items ? cellText(k.items, cw - 4) : null
      const single = tx && !tx.text.includes('\n')
      const n = single ? parseNum(tx.text) : null
      if (r1 > r0 || c1 > c0) ws.mergeCellsWithoutStyle(r0, c0 + 1, r1, c1 + 1)
      const m = ws.getCell(r0, c0 + 1)
      if (tx) {
        m.value = n ? n.v : tx.text
        if (n) { m.numFmt = numFmt(n); if (c1 === c0) { const key = blockId + ':' + c0; if (!numCols.has(key)) numCols.set(key, []); numCols.get(key).push({ cell: m, n }) } }
        const lp = tx.l - k.l, rp = k.r - tx.r
        const isCentered = (lp > 3 && Math.abs(lp - rp) < Math.max(cw * 0.25, 12)) || (k.r0 === 0 && !n)
        const hz = isCentered ? 'center' : tx.lines > 1 ? 'left' : rp < lp - 3 ? 'right' : lp < rp - 3 ? 'left' : n ? 'right' : 'left'
        const rtl = isRtl(tx.text)
        m.alignment = { vertical: 'middle', horizontal: rtl && hz === 'left' ? 'right' : hz, wrapText: true, ...(rtl ? { readingOrder: 'rtl' } : {}) }
        const f = k.items.find((i) => i.size === size) || k.items[0]
        m.font = fontFor([f, ...k.items], fontSize, k.fill, false)
        if (k.r0 === k.r1) {
          const colChars = Math.max(8, (cw * 1.3333 - 5) / 7)
          let wrapped = 0
          for (const line of tx.text.split('\n')) wrapped += Math.max(1, Math.ceil(line.length / (colChars * 0.78)))
          need[k.r0] = Math.max(need[k.r0], wrapped * Math.max(fontSize * 1.45, 15) + 12)
        }
        if (c1 === c0 && single) track(c0, n ? n.v.toLocaleString('en-US', { minimumFractionDigits: n.dec }) : tx.text)
      }
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const cell = ws.getCell(r, c + 1)
        cell.border = {
          top: r === r0 ? (bStyle(k.borders.top) || gridBorder) : gridBorder,
          bottom: r === r1 ? (bStyle(k.borders.bottom) || gridBorder) : gridBorder,
          left: c === c0 ? (bStyle(k.borders.left) || gridBorder) : gridBorder,
          right: c === c1 ? (bStyle(k.borders.right) || gridBorder) : gridBorder,
        }
        if (k.fill) cell.fill = solid(k.fill)
      }
    }
    for (let i = 0; i < b.R; i++) ws.getRow(base + i).height = Math.min(Math.max(rowH[i] * 1.3, need[i], 18), 409)
    row += b.R; prevBottom = b.bottom
  }

  // per-column decimal consistency, money-like columns only: 3060 next to 34,000.00 -> 3,060.00
  for (const list of numCols.values()) {
    const maxDec = Math.max(...list.map((x) => x.n.dec))
    if (list.length >= 2 && maxDec >= 1 && list.some((x) => x.n.comma || x.n.cur)) {
      list.forEach(({ cell, n }) => { if (n.dec < maxDec && !n.pct && !n.sci) cell.numFmt = numFmt(n, maxDec) })
    }
  }

  // auto-fit: only single-column cells count, so merged banners / long titles cannot blow up column A
  const nCols = Math.max(edges.length - 1, ...Object.keys(fit).map((k) => +k + 1))
  for (let g = 0; g < nCols; g++) {
    const baseW = g < edges.length - 1 ? pt2w(edges[g + 1] - edges[g]) : 8
    const want = fit[g] ? fit[g] + 3 : 0
    ws.getColumn(g + 1).width = Math.min(Math.max(want, baseW, 8), 60)
  }
}

// ───────────────────────── 8. PUBLIC API ─────────────────────────
export async function pdfToExcel(file, onProgress, options = {}) {
  const exceljsMod = await import('exceljs')
  const ExcelJS = exceljsMod.default || exceljsMod // lazy: keeps main bundle small
  const buf = file.arrayBuffer ? await file.arrayBuffer() : file

  // Pre-scan bold fonts from raw PDF bytes. (Old code used Buffer.isBuffer -> ReferenceError in the
  // browser, caught silently, so bold detection never ran there.)
  const boldFonts = new Set()
  try {
    const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf
    if (view.byteLength < 40 * 1024 * 1024) {
      const raw = new TextDecoder('latin1').decode(view)
      for (const m of raw.matchAll(/\/FontName\s*\/([A-Za-z0-9_+-]+)[\s\S]*?\/FontFile2\s*(\d+)\s+0\s+R/g)) {
        const fn = m[1], objNum = m[2]
        const objIdx = raw.indexOf(objNum + ' 0 obj')
        if (objIdx !== -1 && /Bold|Black|Heavy|Semibold/i.test(raw.slice(objIdx, objIdx + 60000))) {
          boldFonts.add(fn); boldFonts.add(fn.replace(/^[A-Z0-9]{6}\+/, ''))
        }
      }
      for (const m of raw.matchAll(/\/BaseFont\s*\/([A-Za-z0-9_+-]+)/g)) {
        if (/Bold|Black|Heavy|Semibold/i.test(m[1])) { boldFonts.add(m[1]); boldFonts.add(m[1].replace(/^[A-Z0-9]{6}\+/, '')) }
      }
    }
  } catch (_) {}

  const pdf = await pdfjs().getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise
  const wb = new ExcelJS.Workbook()
  const pages = [], warnings = []

  let totalTextItems = 0
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.({ done: i, total: pdf.numPages, label: `Extracting table from page ${i} of ${pdf.numPages}…` })
    const pageData = await pageToBlocks(await pdf.getPage(i), options, boldFonts, onProgress, i, pdf.numPages)
    totalTextItems += Math.max(pageData.itemsCount || 0, pageData.rawItemsCount || 0)
    warnings.push(...pageData.warnings)
    pages.push(pageData)
  }

  if (totalTextItems === 0) {
    const err = new Error('No selectable text was found in this PDF. It appears to be a scanned or image-based document.')
    err.code = 'NO_TEXT_LAYER'
    throw err
  }

  const groups = options.singleSheet ? [pages] : pages.map((p) => [p])
  groups.forEach((g, i) => {
    const ws = wb.addWorksheet(groups.length === 1 ? 'Sheet1' : `Page ${i + 1}`, { views: [{ showGridLines: true }] })
    layout(ws, g)
    ws.pageSetup = { orientation: g[0].W > g[0].H ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 } }
  })

  const out = await wb.xlsx.writeBuffer()
  return { data: new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), warnings }
}

// exported for tests only
export const _internal = { cellsOf, decorateLines, findSections, detectColumns, buildStream, buildTextBlocks, parseNum, garbleCount }
