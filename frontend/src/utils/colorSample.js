/**
 * Shared background & ink color sampler for OCR / locked PDF text boxes.
 * Combines dominant-interior quantization (handles tight pill badges) with an
 * 8-point perimeter fallback (handles dense glyphs filling most of the box).
 */

const median = (arr) => {
  if (!arr.length) return 0
  const s = arr.slice().sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/**
 * Sample background (`bg`) and rendered ink (`fg`) RGB (0..1) inside/around a pixel rect.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width  canvas width in px
 * @param {number} height canvas height in px
 * @param {number} left
 * @param {number} top
 * @param {number} right
 * @param {number} bottom
 * @returns {{ bg: [number, number, number], fg: [number, number, number] | null, uniform: boolean }}
 */
export function sampleBoxColors(ctx, width, height, left, top, right, bottom) {
  const ix0 = Math.max(0, Math.floor(left))
  const iy0 = Math.max(0, Math.floor(top))
  const iw = Math.max(1, Math.min(width - ix0, Math.ceil(right) - ix0))
  const ih = Math.max(1, Math.min(height - iy0, Math.ceil(bottom) - iy0))
  const data = ctx.getImageData(ix0, iy0, iw, ih).data

  let stride = Math.max(1, Math.floor((iw * ih) / 600))
  if (stride > 1 && iw % stride === 0) stride += 1
  const samples = []
  const buckets = new Map()
  for (let p = 0; p < iw * ih; p += stride) {
    const o = p * 4
    const r = data[o], g = data[o + 1], b = data[o + 2]
    samples.push([r, g, b])
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    buckets.set(key, (buckets.get(key) ?? 0) + 1)
  }

  const topKey = [...buckets.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
  const cr = ((topKey >> 8) & 15) * 16 + 8
  const cg = ((topKey >> 4) & 15) * 16 + 8
  const cb = (topKey & 15) * 16 + 8
  const bgPx = samples.filter(([r, g, b]) => Math.max(Math.abs(r - cr), Math.abs(g - cg), Math.abs(b - cb)) <= 18)
  const bgSrc = bgPx.length ? bgPx : samples
  let bg255 = [0, 1, 2].map((i) => median(bgSrc.map((p) => p[i])))

  const inkCheck = samples.filter(([r, g, b]) => Math.abs(r - bg255[0]) + Math.abs(g - bg255[1]) + Math.abs(b - bg255[2]) > 24)
  const nonInkCount = samples.length - inkCheck.length
  const uniform = nonInkCount > 0 && bgPx.length / Math.max(1, nonInkCount) >= 0.75

  // Sample 8 perimeter points 3px outside the box; if they agree on a color present inside the box,
  // use it as bg so dense glyph strokes (e.g. >50% white ink on dark bg) never invert bg/fg,
  // while tight pill badges (whose outside page color is absent inside the pill) keep the pill bg.
  const mx = (left + right) / 2, my = (top + bottom) / 2
  const pts = [
    [left - 3, top - 3], [mx, top - 3], [right + 3, top - 3],
    [left - 3, bottom + 3], [mx, bottom + 3], [right + 3, bottom + 3],
    [left - 3, my], [right + 3, my],
  ]
  const brs = [], bgs = [], bbs = []
  for (const [px, py] of pts) {
    const sx = Math.max(0, Math.min(width - 1, Math.round(px)))
    const sy = Math.max(0, Math.min(height - 1, Math.round(py)))
    const d = ctx.getImageData(sx, sy, 1, 1).data
    brs.push(d[0]); bgs.push(d[1]); bbs.push(d[2])
  }
  const perim255 = [median(brs), median(bgs), median(bbs)]
  const perimDiff = Math.max(Math.abs(perim255[0] - bg255[0]), Math.abs(perim255[1] - bg255[1]), Math.abs(perim255[2] - bg255[2]))
  if (perimDiff > 24) {
    const perimInBox = samples.filter(([r, g, b]) => Math.max(Math.abs(r - perim255[0]), Math.abs(g - perim255[1]), Math.abs(b - perim255[2])) <= 24).length
    if (!uniform || perimInBox >= samples.length * 0.1) bg255 = perim255
  }

  const ink = []
  for (const [r, g, b] of samples) {
    const dist = Math.abs(r - bg255[0]) + Math.abs(g - bg255[1]) + Math.abs(b - bg255[2])
    if (dist > 24) ink.push({ r, g, b, dist })
  }
  let fg = null
  if (ink.length) {
    ink.sort((a, b) => b.dist - a.dist)
    const topK = ink.slice(0, Math.max(1, Math.min(30, Math.ceil(ink.length * 0.2))))
    fg = [
      median(topK.map((p) => p.r)) / 255,
      median(topK.map((p) => p.g)) / 255,
      median(topK.map((p) => p.b)) / 255,
    ]
  }

  return {
    bg: [bg255[0] / 255, bg255[1] / 255, bg255[2] / 255],
    fg,
    uniform,
  }
}

/** Attach sampled `bgColor` and `fgColor` (0..1 RGB) to OCR lines from an already-rendered page canvas. */
export function attachOcrLineColors(ctx, width, height, lines) {
  if (!ctx || !lines?.length || width <= 0 || height <= 0) return
  for (const line of lines) {
    if (!line?.box || line.box.length < 4 || line.source === 'native') continue
    const xs = line.box.map((p) => p[0])
    const ys = line.box.map((p) => p[1])
    const { bg, fg } = sampleBoxColors(ctx, width, height, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
    line.bgColor = bg
    if (fg) line.fgColor = fg
  }
}

/** Render one PDF page via pdf.js at 2x and sample colors for a PDF-space rect `{ x, y, w, h }`. */
export async function samplePdfPageRectColors(pdfjsDoc, pageIndex, rect) {
  if (!pdfjsDoc || !rect || typeof document === 'undefined') return { color: [1, 1, 1], uniform: false, fg: null }
  const page = await pdfjsDoc.getPage(pageIndex + 1)
  try {
    const vp = page.getViewport({ scale: 2 })
    const cv = document.createElement('canvas')
    cv.width = Math.max(1, Math.floor(vp.width))
    cv.height = Math.max(1, Math.floor(vp.height))
    const ctx = cv.getContext('2d', { willReadFrequently: true })
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, cv.width, cv.height)
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    const [x0, y0] = vp.convertToViewportPoint(rect.x, rect.y)
    const [x1, y1] = vp.convertToViewportPoint(rect.x + rect.w, rect.y + rect.h)
    const res = sampleBoxColors(ctx, cv.width, cv.height, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1))
    cv.width = 0
    return { color: res.bg, uniform: res.uniform, fg: res.fg }
  } catch {
    return { color: [1, 1, 1], uniform: false, fg: null }
  } finally {
    try { page.cleanup() } catch {}
  }
}
