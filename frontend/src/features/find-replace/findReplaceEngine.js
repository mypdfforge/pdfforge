import { getPaddleOCREngine, ocrRawLines, buildPageResult, buildSearchablePdf } from '../../utils/paddleOcr.js'

const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
const FLATTEN_SCALE = 2
const FILL_MAP = { black: '#000000', white: '#ffffff', grey: '#808080' }

function getGlobals() {
  const L = window.PDFLib
  const pdfjs = window.pdfjsLib
  if (!L || !pdfjs) throw new Error('PDF libraries are still loading. Please try again in a moment.')
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER
  return { L, pdfjs }
}

/** Build a global RegExp for search, returning { pattern, error }. */
export function buildPattern(query, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!query) return { pattern: null, error: null }
  try {
    const body = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const wrapped = wholeWord ? `\\b(?:${body})\\b` : body
    const pattern = new RegExp(wrapped, caseSensitive ? 'g' : 'gi')
    return { pattern, error: null }
  } catch (e) {
    return { pattern: null, error: e?.message || 'Invalid regular expression' }
  }
}

/** Check if a document has virtually no selectable text (likely scanned). */
export function isScannedDoc(doc) {
  if (!doc || !doc.pages?.length) return false
  let chars = 0
  for (const id of doc.order || []) {
    const el = doc.els?.[id]
    if (el && !el.deleted) chars += (el.text || '').replace(/\s+/g, '').length
    if (chars >= 10) return false
  }
  return true
}

function makeSnippet(text, start, end) {
  const pad = 22
  const s0 = Math.max(0, start - pad)
  const e0 = Math.min(text.length, end + pad)
  return {
    before: (s0 > 0 ? '…' : '') + text.slice(s0, start),
    match: text.slice(start, end),
    after: text.slice(end, e0) + (e0 < text.length ? '…' : ''),
  }
}

function elMatchRect(el, start, end) {
  const box = el.origBox || { x: el.x, y: el.baseline - (el.style?.size || 10) * 0.2, w: Math.max(12, el.maxW || 60), h: (el.style?.size || 10) * 1.2 }
  const len = Math.max(1, (el.text || '').length)
  const r0 = Math.max(0, Math.min(1, start / len))
  const r1 = Math.max(r0 + 0.02, Math.min(1, end / len))
  return {
    x: box.x + box.w * r0,
    y: box.y,
    w: Math.max(6, box.w * (r1 - r0)),
    h: Math.max(8, box.h),
  }
}

function blockMatchRect(doc, block, start, end) {
  let pos = 0
  for (let i = 0; i < block.lineIds.length; i++) {
    const el = doc.els[block.lineIds[i]]
    if (!el) continue
    const lineLen = (el.text || '').length
    const lineEnd = pos + lineLen
    if (start <= lineEnd && end >= pos) {
      const localStart = Math.max(0, start - pos)
      const localEnd = Math.min(lineLen, end - pos)
      return elMatchRect(el, localStart, localEnd)
    }
    pos = lineEnd + 1 // +1 for joined space in block.text
  }
  const size = block.style?.size || 11
  return { x: block.x, y: block.bottom, w: Math.max(20, block.width), h: Math.max(12, size * 1.3) }
}

/** Find all matches across the document (respecting reflow blocks vs standalone elements). */
export function findMatches(doc, query, opts = {}, activePageIdx = null) {
  if (!doc || !query) return { matches: [], error: null }
  const { pattern, error } = buildPattern(query, opts)
  if (error || !pattern) return { matches: [], error }

  const matches = []
  const inBlock = new Set()
  if (doc.mode === 'reflow' && doc.blocks) {
    for (const b of doc.blocks) {
      if (b.included) for (const id of b.lineIds) inBlock.add(id)
    }
  }

  const pageOk = (p) => activePageIdx === null || activePageIdx === undefined || p === activePageIdx

  if (doc.mode === 'reflow' && doc.blocks) {
    for (const b of doc.blocks) {
      if (!b.included || !pageOk(b.page)) continue
      const text = b.text || ''
      pattern.lastIndex = 0
      let m, occ = 0
      while ((m = pattern.exec(text)) !== null) {
        if (m[0].length === 0) { pattern.lastIndex++; continue }
        const start = m.index, end = start + m[0].length
        const snip = makeSnippet(text, start, end)
        matches.push({
          id: `block:${b.id}:${occ}`,
          page: b.page,
          targetType: 'block',
          targetId: b.id,
          occurrenceIdx: occ,
          start,
          end,
          matchedText: m[0],
          ...snip,
          locked: false,
          lockReason: null,
          rect: blockMatchRect(doc, b, start, end),
        })
        occ++
      }
    }
  }

  for (const id of doc.order || []) {
    const el = doc.els?.[id]
    if (!el || el.deleted || (doc.mode === 'reflow' && inBlock.has(id)) || !pageOk(el.page)) continue
    const text = el.text || ''
    pattern.lastIndex = 0
    let m, occ = 0
    while ((m = pattern.exec(text)) !== null) {
      if (m[0].length === 0) { pattern.lastIndex++; continue }
      const start = m.index, end = start + m[0].length
      const snip = makeSnippet(text, start, end)
      matches.push({
        id: `el:${id}:${occ}`,
        page: el.page,
        targetType: 'el',
        targetId: id,
        occurrenceIdx: occ,
        start,
        end,
        matchedText: m[0],
        ...snip,
        locked: Boolean(el.locked),
        lockReason: el.locked || null,
        rect: elMatchRect(el, start, end),
      })
      occ++
    }
  }

  matches.sort((a, b) => a.page - b.page || b.rect.y - a.rect.y || a.rect.x - b.rect.x)
  return { matches, error: null }
}

/**
 * Refine match bounding boxes using pdf.js `getTextContent()` for unmodified elements
 * so merged/hidden text runs don't skew substring x-offsets.
 */
export async function refineMatchRectsFromPdfjs(pdfjsDoc, matches, doc) {
  if (!pdfjsDoc || !matches?.length) return matches
  const byPage = new Map()
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const el = m.targetType === 'el' ? doc?.els?.[m.targetId] : null
    if (el && el.text !== el.originalText) continue // keep store box for in-memory edits
    if (!byPage.has(m.page)) byPage.set(m.page, [])
    byPage.get(m.page).push(i)
  }

  const out = matches.slice()
  for (const [pageIdx, idxs] of byPage.entries()) {
    try {
      const page = await pdfjsDoc.getPage(pageIdx + 1)
      const { items } = await page.getTextContent()
      for (const i of idxs) {
        const m = out[i]
        const needle = (m.matchedText || '').toLowerCase()
        if (!needle) continue
        let best = null
        let bestDist = Infinity
        for (const item of items) {
          if (!item.str) continue
          const pos = item.str.toLowerCase().indexOf(needle)
          if (pos < 0) continue
          const [, , , sy, tx, ty] = item.transform
          const dist = Math.abs(ty - m.rect.y) * 4 + Math.abs(tx - m.rect.x)
          if (dist < bestDist) {
            bestDist = dist
            const charW = item.str.length > 0 ? Math.abs(item.width) / item.str.length : 0
            const h = Math.max(8, (Math.abs(sy) || 10) * 1.15)
            best = {
              x: tx + pos * charW,
              y: ty - h * 0.18,
              w: Math.max(6, m.matchedText.length * charW),
              h,
            }
          }
        }
        if (best) out[i] = { ...m, rect: best }
      }
      page.cleanup()
    } catch {
      // Keep fallback rect if pdf.js text extraction fails
    }
  }
  return out
}

const median = (arr) => {
  const s = arr.slice().sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)] ?? 255
}

const isBlack = (c) => !c || (c[0] === 0 && c[1] === 0 && c[2] === 0)

/**
 * Sample median background (`bg`) and rendered ink (`fg`) RGB (0..1) around/inside each
 * target's origBox so cover patches blend with the page and `[0,0,0]` fallback text matches old ink.
 */
export async function sampleElementColors(pdfjsDoc, doc, matches) {
  const colors = new Map() // key: `el:${id}` or `block:${id}` -> { bg, fg }
  if (!pdfjsDoc || !doc) return colors

  const byPage = new Map()
  for (const m of matches) {
    const el = m.targetType === 'el'
      ? doc.els?.[m.targetId]
      : doc.els?.[doc.blocks?.find((b) => b.id === m.targetId)?.lineIds?.[0]]
    const styleColor = m.targetType === 'el'
      ? el?.style?.color
      : doc.blocks?.find((b) => b.id === m.targetId)?.style?.color
    if (!el?.origBox) continue
    if (!m.locked && !isBlack(styleColor)) continue
    const key = `${m.targetType}:${m.targetId}`
    if (!byPage.has(m.page)) byPage.set(m.page, [])
    byPage.get(m.page).push({ key, el })
  }

  for (const [pageIdx, items] of byPage.entries()) {
    try {
      const page = await pdfjsDoc.getPage(pageIdx + 1)
      const vp = page.getViewport({ scale: 2 })
      const cv = document.createElement('canvas')
      cv.width = Math.max(1, Math.floor(vp.width))
      cv.height = Math.max(1, Math.floor(vp.height))
      const ctx = cv.getContext('2d', { willReadFrequently: true })
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, cv.width, cv.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise

      for (const { key, el } of items) {
        if (colors.has(key)) continue
        const b = el.origBox
        const [x0, y0] = vp.convertToViewportPoint(b.x, b.y)
        const [x1, y1] = vp.convertToViewportPoint(b.x + b.w, b.y + b.h)
        const left = Math.min(x0, x1), right = Math.max(x0, x1)
        const top = Math.min(y0, y1), bottom = Math.max(y0, y1)
        const mx = (left + right) / 2, my = (top + bottom) / 2
        const pts = [
          [left - 3, top - 3], [mx, top - 3], [right + 3, top - 3],
          [left - 3, bottom + 3], [mx, bottom + 3], [right + 3, bottom + 3],
          [left - 3, my], [right + 3, my],
        ]
        const brs = [], bgs = [], bbs = []
        for (const [px, py] of pts) {
          const sx = Math.max(0, Math.min(cv.width - 1, Math.round(px)))
          const sy = Math.max(0, Math.min(cv.height - 1, Math.round(py)))
          const d = ctx.getImageData(sx, sy, 1, 1).data
          brs.push(d[0]); bgs.push(d[1]); bbs.push(d[2])
        }
        const bg255 = [median(brs), median(bgs), median(bbs)]

        // Sample interior pixels to find actual rendered glyph ink color
        const ix0 = Math.max(0, Math.floor(left))
        const iy0 = Math.max(0, Math.floor(top))
        const iw = Math.max(1, Math.min(cv.width - ix0, Math.ceil(right) - ix0))
        const ih = Math.max(1, Math.min(cv.height - iy0, Math.ceil(bottom) - iy0))
        const data = ctx.getImageData(ix0, iy0, iw, ih).data
        const stride = Math.max(1, Math.floor((iw * ih) / 500))
        const ink = []
        for (let p = 0; p < iw * ih; p += stride) {
          const o = p * 4
          const r = data[o], g = data[o + 1], bl = data[o + 2]
          const dist = Math.abs(r - bg255[0]) + Math.abs(g - bg255[1]) + Math.abs(bl - bg255[2])
          if (dist > 24) ink.push({ r, g, b: bl, dist })
        }
        let fg = null
        if (ink.length > 0) {
          ink.sort((a, c) => c.dist - a.dist)
          const topK = ink.slice(0, Math.max(1, Math.min(30, Math.ceil(ink.length * 0.2))))
          fg = [
            median(topK.map((p) => p.r)) / 255,
            median(topK.map((p) => p.g)) / 255,
            median(topK.map((p) => p.b)) / 255,
          ]
        }

        colors.set(key, {
          bg: [bg255[0] / 255, bg255[1] / 255, bg255[2] / 255],
          fg,
        })
      }
      cv.width = 0
      page.cleanup()
    } catch {
      // Fall back to defaults if page sampling fails
    }
  }
  return colors
}

/**
 * Replace only the specified matches in `store`, preserving styles/reflow and supporting undo.
 * Returns { replaced, skippedLocked, overflowCount }.
 */
export function applyMatches(store, selectedMatches, replacement, opts = {}, label = 'Replace text') {
  if (!store || !selectedMatches.length) return { replaced: 0, skippedLocked: 0, overflowCount: 0 }
  const { pattern, error } = buildPattern(opts.query, opts)
  if (error || !pattern) return { replaced: 0, skippedLocked: 0, overflowCount: 0 }

  const coverLocked = Boolean(opts.coverLocked)
  const sampledColors = opts.sampledColors || opts.coverColors // Map<key, { bg, fg }> or legacy Map<id, bg>

  // Group selected occurrence indices by target key (`block:id` or `el:id`)
  const byTarget = new Map()
  let skippedLocked = 0
  for (const m of selectedMatches) {
    if (m.locked && !coverLocked) { skippedLocked++; continue }
    const key = `${m.targetType}:${m.targetId}`
    if (!byTarget.has(key)) byTarget.set(key, new Set())
    byTarget.get(key).add(m.occurrenceIdx)
  }
  if (!byTarget.size) return { replaced: 0, skippedLocked, overflowCount: 0 }

  let replaced = 0
  let overflowCount = 0

  const replaceSelected = (text, occSet) => {
    pattern.lastIndex = 0
    let occ = 0
    return text.replace(pattern, (full, ...args) => {
      const idx = occ++
      if (!occSet.has(idx)) return full
      replaced++
      // Support $1, $2 capture groups in regex mode
      if (!opts.regex) return replacement
      const groups = args.slice(0, -2)
      return replacement.replace(/\$(\d+)/g, (_, n) => groups[Number(n) - 1] ?? '')
    })
  }

  store.commit(label, (d) => {
    const els = { ...d.els }
    let changed = false

    for (const id of d.order) {
      const occSet = byTarget.get(`el:${id}`)
      if (!occSet) continue
      const e = els[id]
      if (!e || e.deleted || (e.locked && !coverLocked)) continue
      const nextText = replaceSelected(e.text, occSet)
      if (nextText !== e.text) {
        const sampled = sampledColors?.get(`el:${id}`) ?? sampledColors?.get(id)
        const bg = Array.isArray(sampled) ? sampled : sampled?.bg
        const fg = Array.isArray(sampled) ? null : sampled?.fg
        const nextCover = e.locked ? (bg || e.cover || [1, 1, 1]) : e.cover
        const nextStyle = fg && (e.locked || isBlack(e.style?.color)) ? { ...e.style, color: fg } : e.style
        els[id] = { ...e, text: nextText, cover: nextCover, style: nextStyle }
        changed = true
        if (e.maxW && nextText.length > (e.originalText || e.text).length * 1.25 + 6) {
          overflowCount++
        }
      }
    }

    let blocks = d.blocks
    if (blocks && d.mode === 'reflow') {
      blocks = blocks.map((b) => {
        const occSet = byTarget.get(`block:${b.id}`)
        if (!occSet || !b.included) return b
        const nextText = replaceSelected(b.text, occSet)
        if (nextText === b.text) return b
        changed = true
        const sampled = sampledColors?.get(`block:${b.id}`)
        const nextStyle = sampled?.fg && isBlack(b.style?.color) ? { ...b.style, color: sampled.fg } : b.style
        const first = d.els[b.lineIds[0]]
        const orig = b.lineIds.map((i) => d.els[i]?.text ?? '').join(' ')
        return { ...b, text: nextText, style: nextStyle, edited: nextText !== orig || (first ? JSON.stringify(nextStyle) !== JSON.stringify(first.style) : true) }
      })
    }

    return changed ? { ...d, els, blocks } : d
  })

  return { replaced, skippedLocked, overflowCount }
}

/** Run in-browser PaddleOCR on a scanned PDF and return searchable PDF bytes. */
export async function runOcrToSearchablePdf(bytes, onProgress) {
  const { pdfjs } = getGlobals()
  onProgress?.('Loading OCR engine…')
  const engineInfo = await getPaddleOCREngine((p) => {
    if (p?.msg) onProgress?.(p.msg)
  }, 'default')

  const pdfDoc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false }).promise
  const total = pdfDoc.numPages
  const pagesResults = []

  try {
    for (let p = 1; p <= total; p++) {
      onProgress?.(`Running OCR on page ${p} of ${total}…`)
      const page = await pdfDoc.getPage(p)
      const viewport = page.getViewport({ scale: 2.0 })
      const width = Math.floor(viewport.width)
      const height = Math.floor(viewport.height)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      await page.render({ canvasContext: ctx, viewport }).promise

      const rawOcr = await ocrRawLines(engineInfo.engine, ctx.getImageData(0, 0, width, height), {
        pack: engineInfo.fallback ? 'default' : engineInfo.pack,
      })
      canvas.width = 0
      canvas.height = 0
      page.cleanup()

      pagesResults.push(buildPageResult({
        nativeLines: [],
        ocrLines: rawOcr,
        width,
        height,
        viewportTransform: viewport.transform,
        ocrSkipped: false,
        pageNumber: p,
      }))
      await new Promise((r) => setTimeout(r, 10))
    }
  } finally {
    try { await pdfDoc.destroy() } catch {}
  }

  onProgress?.('Building searchable PDF…')
  return await buildSearchablePdf(bytes, pagesResults, (msg) => onProgress?.(msg))
}

/**
 * Permanently redact selected matches by drawing solid boxes and flattening only affected pages.
 * Adapted from pdfClient.js without modifying it.
 */
export async function redactMatchesInPdf(bytes, matches, fillColor = 'black', onProgress) {
  if (!matches.length) throw new Error('No matches selected to redact.')
  const { L, pdfjs } = getGlobals()
  const fill = FILL_MAP[fillColor] || '#000000'

  const byPage = new Map()
  for (const m of matches) {
    if (!byPage.has(m.page)) byPage.set(m.page, [])
    byPage.get(m.page).push(m.rect)
  }

  const pjsDoc = await pdfjs.getDocument({ data: bytes.slice(0), verbosity: 0, isEvalSupported: false }).promise
  const src = await L.PDFDocument.load(bytes)
  const out = await L.PDFDocument.create()
  const n = src.getPageCount()

  try {
    const keep = []
    for (let i = 0; i < n; i++) if (!byPage.has(i)) keep.push(i)
    const copied = keep.length ? await out.copyPages(src, keep) : []
    let ci = 0

    for (let i = 0; i < n; i++) {
      const rects = byPage.get(i)
      if (!rects) { out.addPage(copied[ci++]); continue }

      const page = await pjsDoc.getPage(i + 1)
      const vp = page.getViewport({ scale: FLATTEN_SCALE })
      const cv = document.createElement('canvas')
      cv.width = Math.floor(vp.width)
      cv.height = Math.floor(vp.height)
      const ctx = cv.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, cv.width, cv.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise

      ctx.fillStyle = fill
      const pad = 2 * FLATTEN_SCALE
      for (const r of rects) {
        const [x0, y0] = vp.convertToViewportPoint(r.x, r.y)
        const [x1, y1] = vp.convertToViewportPoint(r.x + r.w, r.y + r.h)
        const left = Math.min(x0, x1) - pad
        const top = Math.min(y0, y1) - pad
        const width = Math.abs(x1 - x0) + pad * 2
        const height = Math.abs(y1 - y0) + pad * 2
        ctx.fillRect(left, top, width, height)
      }

      const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.92))
      const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()))
      const v1 = page.getViewport({ scale: 1 })
      out.addPage([v1.width, v1.height]).drawImage(img, { x: 0, y: 0, width: v1.width, height: v1.height })
      cv.width = 0
      page.cleanup()
      onProgress?.(`Redacting page ${i + 1} of ${n}…`)
      await new Promise((r) => setTimeout(r, 0))
    }

    const outBytes = await out.save({ useObjectStreams: true })
    return { bytes: outBytes, blob: new Blob([outBytes], { type: 'application/pdf' }) }
  } finally {
    try { pjsDoc.destroy() } catch {}
  }
}
