// pdfToExcel.js — client-side PDF -> styled XLSX (pdf.js 3.x + ExcelJS)
// Public API (unchanged): pdfToExcel(file, onProgress, options) -> { data: Blob }
// options: { singleSheet=false, dropRedacted=true }

const CFG = {
  SNAP: 3,          // pt: merge ruling lines closer than this
  MIN_LINE: 8,      // pt: ignore shorter segments
  THIN: 2.5,        // pt: filled rect thinner than this is a line
  COVER: 0.8,       // fraction of a cell edge that must be ruled to count as a border
  FILL_MIN: 0.35,   // fraction of a cell a filled rect must cover to colour it
  WORD_GAP: 0.15,   // x font size: gap that inserts a space between fragments
  SEG_GAP: 0.85,    // x font size: gap that splits a free-text line into segments
  SOFT_WRAP: 0.75,  // line filling >= this much of its cell = soft-wrapped paragraph line
  REDACT_COVER: 0.5,// text covered this much by a dark rect is treated as redacted
  REDACT_LUM: 0.2,  // "dark" threshold (0..1)
  MAX_LINES: 4000,  // above this, skip lattice detection (drawings / hatching)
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
      if (ox > 0 && oy > 0 && (ox * oy) / aArea >= 0.5) {
        covered = true
        break
      }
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
                   fontObj?.bold === true
    const isItalic = /italic|oblique/i.test(n) || /italic|oblique/i.test(loaded) || fontObj?.italic === true
    return (fontCache[name] = {
      bold: isBold,
      italic: isItalic,
      name: n,
    })
  }

  const rawItems = []
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue
    const m = Util.transform(vp.transform, it.transform)
    const size = Math.hypot(m[2], m[3]) || 8
    const f = fontOf(it.fontName)
    rawItems.push({
      str: it.str, x: m[4], w: it.width * vp.scale, base: m[5], size,
      top: m[5] - size * 0.8, bot: m[5] + size * 0.2,
      bold: f.bold, italic: f.italic, font: f.name,
    })
  }

  // Extract interactive form field values (AcroForms) if present
  if (Array.isArray(annos)) {
    for (const anno of annos) {
      const val = anno.fieldValue ?? anno.buttonValue ?? anno.contents
      if (!val || typeof val !== 'string' || !val.trim()) continue
      if (!anno.rect || anno.rect.length < 4) continue
      try {
        const rect = vp.convertToViewportRectangle(anno.rect)
        const x = Math.min(rect[0], rect[2])
        const w = Math.abs(rect[2] - rect[0])
        const top = Math.min(rect[1], rect[3])
        const bot = Math.max(rect[1], rect[3])
        const size = Math.max(bot - top - 4, 10)
        rawItems.push({
          str: val.trim(),
          x,
          w,
          base: bot - 2,
          size,
          top,
          bot,
          bold: false,
          italic: false,
          font: 'Calibri',
        })
      } catch (_) {}
    }
  }

  const items = deduplicateOverlappingText(rawItems)

  const hLines = [], vLines = [], rects = [], textOps = []
  let ctm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], fill = [0, 0, 0], stroke = [0, 0, 0], lw = 1
  const stack = []
  let pending = null
  let order = 0
  let hasImages = false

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
    for (const r of pending.rects) {
      const p = P(r[0], r[1]), q = P(r[0] + r[2], r[1] + r[3])
      const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1])
      const w = x1 - x0, h = y1 - y0
      if (doFill) {
        if (Math.min(w, h) <= CFG.THIN && Math.max(w, h) >= CFG.MIN_LINE) {
          if (w >= h) addLine([x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2], Math.max(h, 0.5), curFill)
          else addLine([(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], Math.max(w, 0.5), curFill)
        } else if (w > 1 && h > 1) rects.push({ x0, y0, x1, y1, col: curFill, order: order++ })
      }
      if (doStroke) {
        addLine([x0, y0], [x1, y0], thick, curStroke); addLine([x0, y1], [x1, y1], thick, curStroke)
        addLine([x0, y0], [x0, y1], thick, curStroke); addLine([x1, y0], [x1, y1], thick, curStroke)
      }
    }
    if (doStroke) for (const s of pending.segs) addLine(P(s[0], s[1]), P(s[2], s[3]), thick, curStroke)
    pending = null
  }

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
      case OPS.setFillGray: {
        const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0])
        fill = [g, g, g]
        break
      }
      case OPS.setStrokeGray: {
        const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0])
        stroke = [g, g, g]
        break
      }
      case OPS.setFillCMYKColor: {
        const c = a[0] <= 1 ? a[0] : a[0] / 255
        const m = a[1] <= 1 ? a[1] : a[1] / 255
        const y = a[2] <= 1 ? a[2] : a[2] / 255
        const k = a[3] <= 1 ? a[3] : a[3] / 255
        fill = [
          Math.round(255 * (1 - c) * (1 - k)),
          Math.round(255 * (1 - m) * (1 - k)),
          Math.round(255 * (1 - y) * (1 - k))
        ]
        break
      }
      case OPS.setStrokeCMYKColor: {
        const c = a[0] <= 1 ? a[0] : a[0] / 255
        const m = a[1] <= 1 ? a[1] : a[1] / 255
        const y = a[2] <= 1 ? a[2] : a[2] / 255
        const k = a[3] <= 1 ? a[3] : a[3] / 255
        stroke = [
          Math.round(255 * (1 - c) * (1 - k)),
          Math.round(255 * (1 - m) * (1 - k)),
          Math.round(255 * (1 - y) * (1 - k))
        ]
        break
      }
      case OPS.setFillColor:
      case OPS.setFillColorN: {
        if (a && a.length >= 3) {
          const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
          fill = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        } else if (a && a.length === 1) {
          const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0])
          fill = [g, g, g]
        }
        break
      }
      case OPS.setStrokeColor:
      case OPS.setStrokeColorN: {
        if (a && a.length >= 3) {
          const sc = a[0] <= 1 && a[1] <= 1 && a[2] <= 1 && (a[0] > 0 || a[1] > 0 || a[2] > 0) ? 255 : 1
          stroke = [Math.round(a[0] * sc), Math.round(a[1] * sc), Math.round(a[2] * sc)]
        } else if (a && a.length === 1) {
          const g = a[0] <= 1 ? Math.round(a[0] * 255) : Math.round(a[0])
          stroke = [g, g, g]
        }
        break
      }
      case OPS.constructPath: {
        const [ops, pts] = a
        const segs = [], rs = []
        let k = 0, cur = [0, 0], start = [0, 0]
        let subpath = []
        for (const op of ops) {
          if (op === OPS.moveTo) {
            cur = start = [pts[k], pts[k + 1]]
            subpath = [[pts[k], pts[k + 1]]]
            k += 2
          } else if (op === OPS.lineTo) {
            const n = [pts[k], pts[k + 1]]
            segs.push([cur[0], cur[1], n[0], n[1]])
            subpath.push(n)
            cur = n
            k += 2
          } else if (op === OPS.curveTo) { cur = [pts[k + 4], pts[k + 5]]; k += 6 }
          else if (op === OPS.curveTo2 || op === OPS.curveTo3) { cur = [pts[k + 2], pts[k + 3]]; k += 4 }
          else if (op === OPS.closePath) {
            segs.push([cur[0], cur[1], start[0], start[1]])
            cur = start
            if (subpath.length >= 3) {
              const xs = subpath.map(p => p[0]), ys = subpath.map(p => p[1])
              const minX = Math.min(...xs), maxX = Math.max(...xs)
              const minY = Math.min(...ys), maxY = Math.max(...ys)
              rs.push([minX, minY, maxX - minX, maxY - minY])
            }
            subpath = []
          } else if (op === OPS.rectangle) { rs.push([pts[k], pts[k + 1], pts[k + 2], pts[k + 3]]); k += 4 }
        }
        pending = { ctm, segs, rects: rs }
        break
      }
      case OPS.stroke: case OPS.closeStroke: commit(false, true); break
      case OPS.fill: case OPS.eoFill: commit(true, false); break
      case OPS.fillStroke: case OPS.eoFillStroke: case OPS.closeFillStroke: case OPS.closeEOFillStroke: commit(true, true); break
      case OPS.endPath: pending = null; break
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: case OPS.paintJpegXObject:
        hasImages = true; break
    }
  }
  if (textOps.length) {
    for (const it of items) {
      let best = null, bestD = 12
      for (const op of textOps) {
        const d = Math.hypot(op.x - it.x, op.y - it.base)
        if (d < bestD) { bestD = d; best = op }
      }
      if (best && (best.col[0] > 15 || best.col[1] > 15 || best.col[2] > 15)) {
        it.color = best.col
      }
    }
  }
  return { items, hLines, vLines, rects, hasImages, W: vp.width, H: vp.height }
}

// ───────────────────────── 2. HELPERS ─────────────────────────
const lum = (c) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255
const argb = (c) => 'FF' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()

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

// ───────────────────────── 3. TABLE DETECTION ─────────────────────────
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

  // merge cells whose separating ruling is absent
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
    else g.forEach(([r, c]) => cells.push({ r0: r, r1: r, c0: c, c1: c })) // non-rectangular -> un-merge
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
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

// ───────────────────────── 4. TEXT ─────────────────────────
function dropRedacted(items, rects, W) {
  const dark = rects.filter((r) => lum(r.col) < 0.05 && r.x1 - r.x0 < W * 0.35)
  if (!dark.length || !items.length) return items
  const kept = items.filter((it) => {
    if (it.color && lum(it.color) > 0.5) return true // white/light text on dark header is not redacted
    const area = Math.max(it.w, 1) * (it.bot - it.top)
    return !dark.some((r) => {
      const ox = Math.min(it.x + it.w, r.x1) - Math.max(it.x, r.x0), oy = Math.min(it.bot, r.y1) - Math.max(it.top, r.y0)
      return ox > 0 && oy > 0 && (ox * oy) / area >= CFG.REDACT_COVER
    })
  })
  // If dark rects would wipe out all (or >80% of) text on the page, they are theme/background fills, not redactions
  if (kept.length === 0 || (items.length >= 5 && kept.length < items.length * 0.2)) {
    return items
  }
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

// Text of one cell: soft-wrapped paragraph lines are joined, hard breaks kept as \n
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
  let t = s.trim(), neg = false, cur = ''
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
  return { fill: lum(bg) < 0.97 ? bg : null, color: fg }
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
  for (const ln of lines) {
    if (!ln.text || !ln.text.trim() || !Array.isArray(ln.box) || ln.box.length < 4) continue
    const xs = ln.box.map((p) => p[0]), ys = ln.box.map((p) => p[1])
    const px0 = Math.min(...xs), px1 = Math.max(...xs), py0 = Math.min(...ys), py1 = Math.max(...ys)
    const { fill, color } = sampleBoxColors(imgData, px0, py0, px1, py1)
    const x = px0 / scale, boxW = Math.max((px1 - px0) / scale, 4), top = py0 / scale, bot = py1 / scale
    const size = Math.max(Math.round((bot - top) * 0.85), 8)
    const raw = ln.text.trim(), parts = raw.split(/\s{2,}/)
    if (parts.length > 1) {
      let off = 0
      for (const part of parts) {
        const idx = raw.indexOf(part, off)
        const sx = x + (idx / raw.length) * boxW, sw = Math.max((part.length / raw.length) * boxW, 4)
        out.push({ str: part, x: sx, w: sw, base: bot - size * 0.15, size, top, bot, bold: false, italic: false, font: 'Calibri', fill, color })
        off = idx + part.length
      }
    } else {
      out.push({ str: raw, x, w: boxW, base: bot - size * 0.15, size, top, bot, bold: false, italic: false, font: 'Calibri', fill, color })
    }
  }
  if (out.length >= 3) {
    const sizes = out.map((o) => o.size).sort((a, b) => a - b)
    const med = sizes[Math.floor(sizes.length / 2)]
    for (const o of out) if (Math.abs(o.size - med) <= 1.5) o.size = med
  }
  return out
}

// ───────────────────────── 5. PAGE -> BLOCKS ─────────────────────────
const isGarbled = (s) => {
  const t = String(s).replace(/\s+/g, '')
  if (t.length < 4) return false
  let bad = 0
  for (const ch of t) {
    const c = ch.codePointAt(0)
    if (c <= 8 || c === 11 || c === 12 || (c >= 14 && c <= 31) || (c >= 0x7f && c <= 0xff) || c === 0xfffd || (c >= 0xe000 && c <= 0xf8ff)) bad++
  }
  return bad / [...t].length >= 0.35
}

async function pageToBlocks(page, opts, boldFonts, onProgress, pageNum, totalPages) {
  const ex = await extractPage(page, boldFonts)
  let rawCount = ex.items.length
  let items = opts.dropRedacted === false ? ex.items : dropRedacted(ex.items, ex.rects, ex.W)
  const hasGarbled = items.some((it) => isGarbled(it.str))
  if (opts.useOcr && (items.length < 5 || hasGarbled)) {
    const ocrItems = await ocrPageItems(page, onProgress, pageNum, totalPages)
    const good = items.filter((it) => !isGarbled(it.str))
    if (good.length === 0) {
      items = ocrItems
    } else {
      // Hybrid merge: keep exact native items; only add non-overlapping OCR items from garbled/image regions
      const extra = ocrItems.filter((o) => !good.some((n) =>
        Math.min(o.x + o.w, n.x + n.w) - Math.max(o.x, n.x) > 2 &&
        Math.min(o.bot, n.bot) - Math.max(o.top, n.top) > 2
      ))
      items = [...good, ...extra]
    }
    rawCount = items.length
  }
  // Sample pixel fill & text color for native items on image-backed pages without vector rects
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
  const tables = findTables(ex.hLines, ex.vLines)

  // assign items to tables
  const free = []
  for (const it of items) {
    const cx = it.x + it.w / 2, cy = (it.top + it.bot) / 2
    const t = tables.find((t) => cx >= t.left - 1 && cx <= t.right + 1 && cy >= t.top - 1 && cy <= t.bottom + 1)
    if (!t) { free.push(it); continue }
    const k = t.cells.find((k) => cx >= k.l - 1.5 && cx <= k.r + 1.5 && cy >= k.t - 1.5 && cy <= k.b + 1.5) ||
      t.cells.find((k) => k.r0 <= findIdx(t.ys, cy) && k.r1 >= findIdx(t.ys, cy) && k.c0 <= findIdx(t.xs, cx) && k.c1 >= findIdx(t.xs, cx))
    if (k) {
      (k.items ||= []).push(it)
    } else {
      free.push(it)
    }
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

  // free text -> one block per line, split into segments
  const blocks = [...tables]
  for (const l of groupLines(free)) {
    const size = Math.max(...l.items.map((i) => i.size)), segs = []
    for (const it of l.items) {
      const s = segs[segs.length - 1], last = s && s.items[s.items.length - 1]
      const gap = last ? it.x - (last.x + last.w) : 0
      if (s && gap <= size * CFG.SEG_GAP && gap >= -size * 0.35) s.items.push(it); else segs.push({ items: [it] })
    }
    segs.forEach((s) => {
      s.x = s.items[0].x; s.w = s.items[s.items.length - 1].x + s.items[s.items.length - 1].w - s.x; s.text = joinItems(s.items)
      const cy = l.base - size * 0.3
      for (const r of ex.rects) {
        if (s.x + s.w / 2 >= r.x0 && s.x + s.w / 2 <= r.x1 && cy >= r.y0 && cy <= r.y1 && (r.y1 - r.y0) < size * 4 && lum(r.col) < 0.97) s.fill = r.col
      }
      if (!s.fill) s.fill = s.items.find((i) => i.fill)?.fill || null
    })
    blocks.push({ type: 'line', top: l.base - size * 0.8, size, segs })
  }
  blocks.sort((a, b) => a.top - b.top)
  return { blocks, W: ex.W, H: ex.H, tableCount: tables.length, itemsCount: items.length, rawItemsCount: rawCount }
}

// stream-mode columns (no ruled tables): vote column gaps across multi-segment data rows only
function streamEdges(lineBlocks, W, H) {
  const dataRows = lineBlocks.filter((b) => b.segs.length >= 2 && (!H || b.top < H * 0.88))
  const multi = dataRows.filter((b) => b.segs.length >= 3)
  const pool = multi.length >= 2 ? multi : dataRows.length ? dataRows : lineBlocks
  const segs = pool.flatMap((b) => b.segs).filter((s) => s.w < W * 0.6)
  if (!segs.length) return [0, W]
  const xmin = Math.min(...segs.map((s) => s.x)), xmax = Math.max(...segs.map((s) => s.x + s.w))
  const N = Math.ceil(xmax - xmin) + 2, crossed = new Uint16Array(N)
  for (const b of pool) {
    const rowMark = new Uint8Array(N)
    for (const s of b.segs) {
      if (s.w >= W * 0.6) continue
      const a = Math.max(0, Math.floor(s.x - xmin)), z = Math.min(N - 1, Math.ceil(s.x + s.w - xmin))
      for (let i = a; i <= z; i++) rowMark[i] = 1
    }
    for (let i = 0; i < N; i++) crossed[i] += rowMark[i]
  }
  const thr = Math.floor(pool.length * 0.15)
  const edges = [xmin - 1]
  for (let i = 0; i < N;) {
    if (crossed[i] > thr) { i++; continue }
    let j = i; while (j + 1 < N && crossed[j + 1] <= thr) j++
    if (j - i + 1 >= 2 && i > 0 && j < N - 1) edges.push(xmin + (i + j) / 2)
    i = j + 1
  }
  edges.push(xmax + 1)
  return edges.length >= 2 ? edges : [0, W]
}

// ───────────────────────── 6. BLOCKS -> WORKSHEET ─────────────────────────
const fontName = (f) => (/times|serif|georgia|garamond|cambria/i.test(f) && !/sans/i.test(f) ? 'Times New Roman' : /courier|mono/i.test(f) ? 'Courier New' : 'Calibri')
const pt2w = (pt) => Math.max(1, (pt * 1.3333 - 5) / 7)
const bStyle = (b) => (b ? { style: b.t >= 1.2 ? 'medium' : 'thin', color: { argb: b.col ? argb(b.col) : 'FF000000' } } : undefined)
const gridBorder = { style: 'thin', color: { argb: 'FFD3D3D3' } }

function layout(ws, pages) {
  const blocks = pages.flatMap((p) => p.blocks), tables = blocks.filter((b) => b.type === 'table')
  const lineBlocks = blocks.filter((b) => b.type === 'line')
  const W = Math.max(...pages.map((p) => p.W)), H = Math.max(...pages.map((p) => p.H))

  // global column edges
  let edges
  if (tables.length) {
    const ex = tables.flatMap((t) => t.xs), lo = Math.min(...ex), hi = Math.max(...ex)
    const extra = lineBlocks.flatMap((b) => b.segs).flatMap((s) => (s.x < lo - 3 ? [s.x] : s.x > hi + 3 ? [s.x, s.x + s.w] : []))
    edges = cluster([...ex, ...extra])
  } else edges = streamEdges(lineBlocks, W, H)
  if (edges.length < 2) edges = [0, W]
  edges.slice(0, -1).forEach((e, i) => { ws.getColumn(i + 1).width = pt2w(edges[i + 1] - e) })

  let row = 1, prevBottom = null
  let firstTableBase = null
  const numCols = {} // col -> [{cell, n}] for decimal normalisation
  const spacer = (h) => { if (h > 14) ws.getRow(row++).height = Math.min(h, 120) }

  for (const b of blocks) {
    if (prevBottom !== null) spacer(b.top - prevBottom)
    if (b.type === 'line') {
      const fontSize = Math.min(Math.max(Math.round(b.size), 8), 22)
      const h = Math.max(b.size * 1.4, fontSize * 1.4, 16)
      ws.getRow(row).height = h
      const nCols = edges.length - 1
      const isTopBanner = row === 1 && nCols > 1 && b.segs[0].w >= W * 0.25 && b.segs.length <= 2
      let minCol = 0
      b.segs.forEach((s, si) => {
        let colIdx = isTopBanner ? (si === 0 ? 0 : nCols - 1) : Math.max(findIdx(edges, b.segs.length > 1 ? s.x + s.w / 2 : s.x), minCol)
        while (!isTopBanner && ws.getCell(row, colIdx + 1).value != null) colIdx++
        minCol = colIdx + 1
        let c = ws.getCell(row, colIdx + 1)
        const n = parseNum(s.text)
        const isPageCentered = b.segs.length === 1 && Math.abs(s.x - (W - (s.x + s.w))) < 40 && s.x > 25
        let mEnd = colIdx + 1
        if ((isTopBanner && si === 0) || isPageCentered) {
          mEnd = isTopBanner && b.segs.length === 2 ? nCols - 1 : nCols
          if (mEnd > 1) {
            try {
              ws.mergeCells(row, 1, row, mEnd)
              c = ws.getCell(row, 1)
            } catch (_) {}
          }
        }
        c.value = n ? n.v : s.text
        if (n) c.numFmt = numFmt(n)
        const nonSpaceItems = s.items.filter(i => i.str.trim())
        const isBold = nonSpaceItems.length > 0 && nonSpaceItems.some(i => i.bold)
        const tc = s.items.find((i) => i.color)?.color
        const fontColor = s.fill && lum(s.fill) < 0.4 ? { color: { argb: 'FFFFFFFF' } } : tc && (!s.fill || lum(tc) < 0.9) ? { color: { argb: argb(tc) } } : {}
        c.font = { name: fontName(s.items[0].font), size: fontSize, bold: isBold, italic: s.items.some((i) => i.italic), ...fontColor }
        if (s.fill) {
          const fillSpec = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(s.fill) } }
          for (let mc = (isTopBanner && si === 0) || isPageCentered ? 1 : colIdx + 1; mc <= mEnd; mc++) {
            ws.getCell(row, mc).fill = fillSpec
          }
        }
        c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
      })
      row++; prevBottom = b.top + h
      continue
    }
    // table
    const base = row, rowH = Array.from({ length: b.R }, (_, i) => b.ys[i + 1] - b.ys[i])
    if (firstTableBase === null) firstTableBase = row
    const colOf = (x) => nearest(edges, x)
    const need = Array(b.R).fill(0)
    for (const k of b.cells) {
      const c0 = colOf(k.l), c1 = colOf(k.r) - 1, r0 = base + k.r0, r1 = base + k.r1
      const cw = k.r - k.l, size = k.items ? Math.max(...k.items.map((i) => i.size)) : 8
      const fontSize = Math.min(Math.max(Math.round(size), 8), 20)
      const tx = k.items ? cellText(k.items, cw - 4) : null
      const single = tx && !tx.text.includes('\n')
      const n = single ? parseNum(tx.text) : null
      if (r1 > r0 || c1 > c0) ws.mergeCellsWithoutStyle(r0, c0 + 1, r1, c1 + 1) // keeps per-cell borders
      const m = ws.getCell(r0, c0 + 1)
      if (tx) {
        m.value = n ? n.v : tx.text
        if (n) { m.numFmt = numFmt(n); if (c1 === c0) (numCols[c0] ||= []).push({ cell: m, n }) }
        m.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
        const nonSpaceItems = k.items ? k.items.filter(i => i.str.trim()) : []
        const isBold = nonSpaceItems.length > 0 && nonSpaceItems.some(i => i.bold)
        const f = k.items.find((i) => i.size === size) || k.items[0]
        const tc = k.items.find((i) => i.color)?.color
        const fontColor = k.fill && lum(k.fill) < 0.4 ? { color: { argb: 'FFFFFFFF' } } : tc && (!k.fill || lum(tc) < 0.9) ? { color: { argb: argb(tc) } } : {}
        m.font = { name: fontName(f.font), size: fontSize, bold: isBold, italic: k.items.some((i) => i.italic), ...fontColor }
        if (k.r0 === k.r1) {
          const colChars = Math.max(8, (cw * 1.3333 - 5) / 7)
          const lines = tx.text.split('\n')
          let totalWrappedLines = 0
          for (const line of lines) {
            totalWrappedLines += Math.max(1, Math.ceil(line.length / (colChars * 0.78)))
          }
          const lineHeight = Math.max(fontSize * 1.45, 15)
          need[k.r0] = Math.max(need[k.r0], totalWrappedLines * lineHeight + 12)
        }
      }
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const cell = ws.getCell(r, c + 1)
        cell.border = {
          top: r === r0 ? (bStyle(k.borders.top) || gridBorder) : gridBorder,
          bottom: r === r1 ? (bStyle(k.borders.bottom) || gridBorder) : gridBorder,
          left: c === c0 ? (bStyle(k.borders.left) || gridBorder) : gridBorder,
          right: c === c1 ? (bStyle(k.borders.right) || gridBorder) : gridBorder,
        }
        if (k.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(k.fill) } }
      }
    }
    for (let i = 0; i < b.R; i++) {
      ws.getRow(base + i).height = Math.min(Math.max(rowH[i] * 1.3, need[i], 18), 409)
    }
    row += b.R; prevBottom = b.bottom
  }

  // per-column decimal consistency: 3060 next to 34,000.00 -> 3,060.00
  for (const list of Object.values(numCols)) {
    const maxDec = Math.max(...list.map((x) => x.n.dec))
    if (list.length >= 2 && maxDec >= 1) list.forEach(({ cell, n }) => { if (n.dec < maxDec) cell.numFmt = numFmt(n, maxDec) })
  }

  // Auto-fit column widths strictly to longest single-cell value
  ws.columns.forEach((col) => {
    let maxLen = 0
    col.eachCell({ includeEmpty: false }, (cell, rowNum) => {
      if (firstTableBase === null || rowNum >= firstTableBase) {
        const span = ws._merges?.[cell.address]?.model
        const spansMultipleCols = span ? span.right > span.left : cell.isMerged
        if (!spansMultipleCols) {
          let str = ''
          if (typeof cell.value === 'number') {
            const decMatch = cell.numFmt && cell.numFmt.match(/\.([0#]+)/)
            const dec = decMatch ? decMatch[1].length : 0
            str = (cell.numFmt && /[$€£₹]/.test(cell.numFmt) ? '$' : '') + cell.value.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })
          } else if (cell.value != null) {
            str = String(cell.value)
          }
          const lines = str.split('\n')
          for (const l of lines) {
            if (l.length > maxLen) maxLen = l.length
          }
        }
      }
    })
    col.width = maxLen > 0 ? Math.min(Math.max(maxLen + 2, 6), 50) : 8
  })
}

// ───────────────────────── 7. PUBLIC API ─────────────────────────
export async function pdfToExcel(file, onProgress, options = {}) {
  const exceljsMod = await import('exceljs')
  const ExcelJS = exceljsMod.default || exceljsMod // lazy: keeps main bundle small
  const buf = file.arrayBuffer ? await file.arrayBuffer() : file
  
  // Pre-scan bold fonts from raw PDF buffer
  const boldFonts = new Set()
  try {
    const rawPdfString = new TextDecoder('latin1').decode(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf)
    for (const m of rawPdfString.matchAll(/\/FontName\s*\/([A-Za-z0-9_\+\-]+)[\s\S]*?\/FontFile2\s*(\d+)\s+0\s+R/g)) {
      const fn = m[1], objNum = m[2]
      const objIdx = rawPdfString.indexOf(objNum + ' 0 obj')
      if (objIdx !== -1) {
        const chunk = rawPdfString.slice(objIdx, objIdx + 60000)
        if (/Bold|Black|Heavy|Semibold/i.test(chunk)) {
          boldFonts.add(fn)
          boldFonts.add(fn.replace(/^[A-Z0-9]{6}\+/, ''))
        }
      }
    }
    for (const m of rawPdfString.matchAll(/\/BaseFont\s*\/([A-Za-z0-9_\+\-]+)/g)) {
      if (/Bold|Black|Heavy|Semibold/i.test(m[1])) {
        boldFonts.add(m[1])
        boldFonts.add(m[1].replace(/^[A-Z0-9]{6}\+/, ''))
      }
    }
  } catch (_) {}

  const pdf = await pdfjs().getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise
  const wb = new ExcelJS.Workbook()
  const pages = []

  let totalTextItems = 0
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.({ done: i, total: pdf.numPages, label: `Extracting table from page ${i} of ${pdf.numPages}…` })
    const pageData = await pageToBlocks(await pdf.getPage(i), options, boldFonts, onProgress, i, pdf.numPages)
    totalTextItems += Math.max(pageData.itemsCount || 0, pageData.rawItemsCount || 0)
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
  return { data: new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }
}
