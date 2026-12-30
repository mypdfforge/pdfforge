import { sampleBoxColors, attachOcrLineColors } from '../../utils/colorSample.js'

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

/** Map a match span [start, end) in `fullText` onto rendered `lines` using exact measurer widths. */
export function measureMatchRect(lines, style, fullText, start, end, widthFn) {
  if (!lines?.length || !widthFn) return null
  let cursor = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lt = line.text || ''
    // Advance past spaces/newlines that wrapText dropped at a line break.
    let idx = lt ? fullText.indexOf(lt, cursor) : cursor
    if (idx < 0) {
      while (cursor < fullText.length && /\s/.test(fullText[cursor])) cursor++
      idx = cursor
    }
    const lineEnd = idx + lt.length
    if (start < lineEnd && end > idx) {
      const localStart = Math.max(0, start - idx)
      const localEnd = Math.min(lt.length, end - idx)
      const ls = line.tw ? { ...style, wordSpacing: (style.wordSpacing || 0) + line.tw } : style
      const dx0 = localStart > 0 ? widthFn(lt.slice(0, localStart), ls) : 0
      const dx1 = widthFn(lt.slice(0, localEnd), ls)
      const sz = style?.size || 10
      return {
        x: line.x + dx0,
        y: line.baseline - sz * 0.22,
        w: Math.max(2, dx1 - dx0),
        h: Math.max(8, sz * 1.02),
      }
    }
    cursor = lineEnd
  }
  return null
}

/** Find all matches across the document (respecting reflow blocks vs standalone elements). */
export function findMatches(doc, query, opts = {}, activePageIdx = null, layoutOpts = null) {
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

  const sq = doc.flow?.squeeze ?? null
  for (const id of doc.order || []) {
    const el = doc.els?.[id]
    if (!el || el.deleted || (doc.mode === 'reflow' && inBlock.has(id))) continue
    const sh = layoutOpts?.cascade?.shifts?.get(id)
    const elPage = sh?.page ?? el.page
    if (!pageOk(elPage)) continue
    const useLayout = Boolean(
      layoutOpts?.measurer &&
      layoutOpts?.layoutElement &&
      (!el.locked || el.cover) &&
      (layoutOpts.isChanged ? layoutOpts.isChanged(el) : el.text !== el.originalText || (sh && (Math.abs(sh.dy) >= 0.01 || sh.page !== (el.origPage ?? el.page))))
    )
    let layoutStyle = el.style
    let placedLines = null
    const text = el.text || ''
    pattern.lastIndex = 0
    let m, occ = 0
    while ((m = pattern.exec(text)) !== null) {
      if (m[0].length === 0) { pattern.lastIndex++; continue }
      const start = m.index, end = start + m[0].length
      let rect = null
      if (useLayout) {
        if (!placedLines) {
          layoutStyle = sq ? { ...el.style, size: Math.max(6, el.style.size + sq.sizeDelta), lineHeight: el.style.lineHeight * sq.lineHeightK } : el.style
          const wrap = el.wrap || !!doc.flow?.enabled
          placedLines = layoutOpts.layoutElement(
            { ...el, style: layoutStyle, wrap, maxW: Math.max(20, el.maxW), baseline: sh?.baseline ?? el.baseline },
            layoutOpts.measurer
          ).lines
        }
        rect = measureMatchRect(placedLines, layoutStyle, text, start, end, (t, st) => layoutOpts.measurer.width(t, st))
      }
      const snip = makeSnippet(text, start, end)
      matches.push({
        id: `el:${id}:${occ}`,
        page: elPage,
        targetType: 'el',
        targetId: id,
        occurrenceIdx: occ,
        start,
        end,
        matchedText: m[0],
        ...snip,
        locked: Boolean(el.locked),
        lockReason: el.locked || null,
        rect: rect || elMatchRect(el, start, end),
        ...(rect ? { layoutExact: true } : {}),
      })
      occ++
    }
  }

  matches.sort((a, b) => a.page - b.page || b.rect.y - a.rect.y || a.rect.x - b.rect.x)
  return { matches, error: null }
}

/** Build baseline-grouped line runs from pdf.js text items so split words/kerning stay searchable. */
export function buildPdfjsLineRuns(items) {
  const raw = []
  for (const item of items || []) {
    if (!item?.str) continue
    const [, , , sy, tx, ty] = item.transform
    const size = Math.abs(sy) || 10
    const w = Math.abs(item.width) || 0
    raw.push({ str: item.str, fontName: item.fontName, tx, ty, size, w, h: Math.max(8, size * 1.15) })
  }
  const rows = []
  for (const it of raw) {
    const row = rows.find((r) => Math.abs(r.ty - it.ty) <= Math.max(1.5, Math.min(r.size, it.size) * 0.35))
    if (row) row.items.push(it)
    else rows.push({ ty: it.ty, size: it.size, items: [it] })
  }
  const runs = []
  for (const row of rows) {
    row.items.sort((a, b) => a.tx - b.tx)
    let cur = null
    for (const it of row.items) {
      const prev = cur?.segments[cur.segments.length - 1]
      const gap = prev ? it.tx - (prev.tx + prev.w) : 0
      if (!cur || gap > 1.2 * Math.max(prev.size, it.size)) {
        cur = { text: '', segments: [] }
        runs.push(cur)
      } else if (gap > 0.12 * it.size && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) {
        cur.segments.push({ text: ' ', start: cur.text.length, end: cur.text.length + 1, tx: prev.tx + prev.w, w: gap, ty: it.ty, h: it.h, size: it.size, fontName: it.fontName, isGap: true })
        cur.text += ' '
      }
      const start = cur.text.length
      cur.segments.push({ text: it.str, start, end: start + it.str.length, tx: it.tx, w: it.w, ty: it.ty, h: it.h, size: it.size, fontName: it.fontName, isGap: false })
      cur.text += it.str
    }
  }
  return runs
}

function segmentOffsetX(ctx, seg, localIdx, fontFor) {
  if (localIdx <= 0) return 0
  if (localIdx >= seg.text.length) return seg.w
  if (ctx && !seg.isGap) {
    ctx.font = fontFor(seg.fontName)
    const total = ctx.measureText(seg.text).width
    if (total > 0) return (ctx.measureText(seg.text.slice(0, localIdx)).width / total) * seg.w
  }
  return seg.w * (localIdx / Math.max(1, seg.text.length))
}

/**
 * Refine match bounding boxes using pdf.js `getTextContent()` + proportional glyph widths
 * (normalized to each item's PDF width) for unmodified elements.
 */
export async function refineMatchRectsFromPdfjs(pdfjsDoc, matches, doc) {
  if (!pdfjsDoc || !matches?.length) return matches
  const byPage = new Map()
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    if (m.layoutExact) continue // keep exact layoutElement box for edited/shifted elements
    const el = m.targetType === 'el' ? doc?.els?.[m.targetId] : null
    if (el && el.text !== el.originalText) continue
    if (!byPage.has(m.page)) byPage.set(m.page, [])
    byPage.get(m.page).push(i)
  }

  const ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  const out = matches.slice()
  for (const [pageIdx, idxs] of byPage.entries()) {
    try {
      const page = await pdfjsDoc.getPage(pageIdx + 1)
      // Resolve page font objects so loadedName / bold / italic are available for measureText.
      try { await page.getOperatorList?.() } catch {}
      const { items, styles } = await page.getTextContent()
      const fontCache = new Map()
      const fontFor = (fontName) => {
        if (fontCache.has(fontName)) return fontCache.get(fontName)
        let fObj = null
        try { if (page.commonObjs?.has(fontName)) fObj = page.commonObjs.get(fontName) } catch {}
        const loaded = fObj?.loadedName && !fObj.missingFile ? `"${String(fObj.loadedName).replace(/["\\]/g, '')}", ` : ''
        const weight = fObj?.bold ? '700 ' : ''
        const italic = fObj?.italic ? 'italic ' : ''
        const fallback = styles?.[fontName]?.fontFamily || 'sans-serif'
        const spec = `${italic}${weight}100px ${loaded}${fallback}`
        fontCache.set(fontName, spec)
        return spec
      }
      const runs = buildPdfjsLineRuns(items)
      for (const i of idxs) {
        const m = out[i]
        const needle = (m.matchedText || '').toLowerCase()
        if (!needle) continue
        let best = null
        let bestDist = Infinity
        for (const run of runs) {
          const lower = run.text.toLowerCase()
          let pos = lower.indexOf(needle)
          while (pos !== -1) {
            const end = pos + needle.length
            const sSeg = run.segments.find((s) => pos >= s.start && pos < s.end)
            const eSeg = run.segments.find((s) => end > s.start && end <= s.end)
            if (sSeg && eSeg) {
              const x0 = sSeg.tx + segmentOffsetX(ctx, sSeg, pos - sSeg.start, fontFor)
              const x1 = eSeg.tx + segmentOffsetX(ctx, eSeg, end - eSeg.start, fontFor)
              const h = Math.max(sSeg.h, eSeg.h)
              const y = sSeg.ty - h * 0.18
              const dist = Math.abs(y - m.rect.y) * 4 + Math.abs(x0 - m.rect.x)
              if (dist < bestDist) {
                bestDist = dist
                best = { x: x0, y, w: Math.max(2, x1 - x0), h }
              }
            }
            pos = lower.indexOf(needle, pos + Math.max(1, needle.length))
          }
        }
        if (best) out[i] = { ...m, rect: best }
      }
    } catch {
      // Keep fallback rect if pdf.js text extraction fails
    }
  }
  return out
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
        const { bg, fg } = sampleBoxColors(ctx, cv.width, cv.height, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1))
        colors.set(key, { bg, fg })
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

  const canCover = typeof opts.coverLocked === 'function' ? opts.coverLocked : () => Boolean(opts.coverLocked)
  const sampledColors = opts.sampledColors || opts.coverColors // Map<key, { bg, fg }> or legacy Map<id, bg>

  // Group selected occurrence indices by target key (`block:id` or `el:id`)
  const byTarget = new Map()
  let skippedLocked = 0
  for (const m of selectedMatches) {
    if (m.locked && !canCover(m.lockReason)) { skippedLocked++; continue }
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
      if (!e || e.deleted || (e.locked && !canCover(e.locked))) continue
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
export async function runOcrToSearchablePdf(bytes, onProgress, language = 'eng') {
  const { pdfjs } = getGlobals()
  onProgress?.('Loading OCR engine…')
  const { getPaddleOCREngine, ocrRawLines, buildPageResult, buildSearchablePdf, recoverLowConfidence, recoverSymbolClusters, routeScriptPacks, packForLanguage } = await import('../../utils/paddleOcr.js')
  const pack = packForLanguage(language)
  const engineInfo = await getPaddleOCREngine((p) => {
    if (p?.msg) onProgress?.(p.msg)
  }, pack)
  const basePack = engineInfo.fallback ? 'default' : engineInfo.pack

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

      const rawOcr = await ocrRawLines(engineInfo.engine, ctx.getImageData(0, 0, width, height), { pack: basePack })
      await recoverLowConfidence(engineInfo.engine, canvas, rawOcr)
      recoverSymbolClusters(canvas, rawOcr)
      await routeScriptPacks(canvas, rawOcr, {
        basePack,
        hintPacks: [pack],
        getEngine: async (pk) => {
          const r = await getPaddleOCREngine(null, pk)
          return r.fallback ? null : r.engine
        },
      })
      attachOcrLineColors(ctx, width, height, rawOcr)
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
  const { bytes: outBytes } = await buildSearchablePdf(bytes, pagesResults, (msg) => onProgress?.(msg))
  return outBytes
}

function segmentCharBounds(ctx, seg, fontFor) {
  const len = seg.text.length
  if (!len) return []
  let ratios = null
  if (ctx && !seg.isGap && len > 1) {
    ctx.font = fontFor(seg.fontName)
    const total = ctx.measureText(seg.text).width
    // Ignore constant-width canvas mocks (e.g. headless tests) so chars keep distinct spans.
    if (total > 0 && ctx.measureText(seg.text.slice(0, 1)).width < total) {
      ratios = Array.from({ length: len + 1 }, (_, k) =>
        k === 0 ? 0 : k === len ? 1 : ctx.measureText(seg.text.slice(0, k)).width / total
      )
    }
  }
  return Array.from({ length: len }, (_, k) => ({
    ch: seg.text[k],
    x0: seg.tx + seg.w * (ratios ? ratios[k] : k / len),
    x1: seg.tx + seg.w * (ratios ? ratios[k + 1] : (k + 1) / len),
  }))
}

/** Collect unredacted, horizontal text chunks from pdf.js items for an invisible 3 Tr search layer. */
export function extractUnredactedTextSpans(items, rects, padX = 0.75, padY = 1, ctx = null, fontFor = () => '100px sans-serif') {
  const padded = (rects || []).map((r) => ({
    x0: Math.min(r.x, r.x + r.w) - padX,
    y0: Math.min(r.y, r.y + r.h) - padY,
    x1: Math.max(r.x, r.x + r.w) + padX,
    y1: Math.max(r.y, r.y + r.h) + padY,
  }))
  const horizontal = (items || []).filter((it) => {
    if (!it?.str) return false
    const [a, b, c] = it.transform
    return a > 0 && Math.abs(b) <= 0.01 && Math.abs(c) <= 0.01
  })
  const hitsBox = (x0, x1, y0, y1) =>
    padded.some((p) => x1 > p.x0 && x0 < p.x1 && y1 > p.y0 && y0 < p.y1)

  const spans = []
  for (const run of buildPdfjsLineRuns(horizontal)) {
    let cur = null
    const flush = () => {
      if (!cur) return
      const trimmed = cur.text.trim()
      if (trimmed) spans.push({ text: trimmed, x: cur.x0, y: cur.ty, w: Math.max(1, cur.x1 - cur.x0), size: cur.size })
      cur = null
    }
    for (const seg of run.segments) {
      const cy0 = seg.ty - seg.size * 0.2
      const cy1 = seg.ty + seg.size * 0.8
      if (seg.isGap) {
        if (cur && !hitsBox(seg.tx, seg.tx + seg.w, cy0, cy1)) cur.text += ' '
        else flush()
        continue
      }
      for (const ch of segmentCharBounds(ctx, seg, fontFor)) {
        if (hitsBox(ch.x0, ch.x1, cy0, cy1)) { flush(); continue }
        if (/\s/.test(ch.ch)) {
          if (cur) cur.text += ' '
          continue
        }
        if (!cur) cur = { text: ch.ch, x0: ch.x0, x1: ch.x1, ty: seg.ty, size: seg.size }
        else { cur.text += ch.ch; cur.x1 = Math.max(cur.x1, ch.x1) }
      }
    }
    flush()
  }
  return spans
}

/**
 * Permanently redact selected matches by drawing solid boxes and flattening only affected pages,
 * then re-adding an invisible 3 Tr text layer strictly for characters outside all redaction rects.
 */
export async function redactMatchesInPdf(bytes, matches, fillColor = 'black', onProgress) {
  if (!matches.length) throw new Error('No matches selected to redact.')
  const { L, pdfjs } = getGlobals()
  const fill = FILL_MAP[fillColor] || '#000000'
  const padXPt = 0.75
  const padYPt = 1

  const byPage = new Map()
  for (const m of matches) {
    if (!byPage.has(m.page)) byPage.set(m.page, [])
    byPage.get(m.page).push(m.rect)
  }

  const pjsDoc = await pdfjs.getDocument({ data: bytes.slice(0), verbosity: 0, isEvalSupported: false }).promise
  const src = await L.PDFDocument.load(bytes)
  const out = await L.PDFDocument.create()
  const n = src.getPageCount()
  const ctx2d = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
  let searchFont = null
  let searchChars = null

  try {
    const keep = []
    for (let i = 0; i < n; i++) if (!byPage.has(i)) keep.push(i)
    const copied = keep.length ? await out.copyPages(src, keep) : []
    let ci = 0

    for (let i = 0; i < n; i++) {
      const rects = byPage.get(i)
      if (!rects) { out.addPage(copied[ci++]); continue }

      const page = await pjsDoc.getPage(i + 1)
      let tcItems = []
      try { tcItems = (await page.getTextContent()).items || [] } catch {}
      const vp = page.getViewport({ scale: FLATTEN_SCALE })
      const cv = document.createElement('canvas')
      cv.width = Math.floor(vp.width)
      cv.height = Math.floor(vp.height)
      const ctx = cv.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, cv.width, cv.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise

      ctx.fillStyle = fill
      const padX = padXPt * FLATTEN_SCALE
      const padY = padYPt * FLATTEN_SCALE
      for (const r of rects) {
        const [x0, y0] = vp.convertToViewportPoint(r.x, r.y)
        const [x1, y1] = vp.convertToViewportPoint(r.x + r.w, r.y + r.h)
        const left = Math.min(x0, x1) - padX
        const top = Math.min(y0, y1) - padY
        const width = Math.abs(x1 - x0) + padX * 2
        const height = Math.abs(y1 - y0) + padY * 2
        ctx.fillRect(left, top, width, height)
      }

      const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.92))
      const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()))
      const v1 = page.getViewport({ scale: 1 })
      const outPage = out.addPage([v1.width, v1.height])
      outPage.drawImage(img, { x: 0, y: 0, width: v1.width, height: v1.height })

      const spans = extractUnredactedTextSpans(tcItems, rects, padXPt, padYPt, ctx2d)
      if (spans.length && L.PDFOperator && L.PDFName && L.PDFNumber && L.StandardFonts) {
        if (!searchFont) {
          searchFont = await out.embedFont(L.StandardFonts.Helvetica)
          searchChars = new Set(searchFont.getCharacterSet())
        }
        const fontKey = outPage.node.newFontDictionary(searchFont.name, searchFont.ref)
        const op = (name, ...args) => L.PDFOperator.of(name, args)
        const num = (v) => L.PDFNumber.of(Number.isFinite(v) ? v : 0)
        const ops = [op('q'), op('Tr', num(3))]
        for (const sp of spans) {
          let safe = ''
          for (const ch of sp.text) if (searchChars.has(ch.codePointAt(0))) safe += ch
          safe = safe.trim()
          if (!safe) continue
          const natural = searchFont.widthOfTextAtSize(safe, sp.size)
          if (natural <= 0) continue
          const tz = Math.max(10, Math.min(400, (sp.w / natural) * 100))
          ops.push(
            op('BT'),
            op('Tf', fontKey, num(sp.size)),
            op('Tz', num(tz)),
            op('Tm', num(1), num(0), num(0), num(1), num(sp.x), num(sp.y)),
            op('Tj', searchFont.encodeText(safe)),
            op('ET'),
          )
        }
        ops.push(op('Q'))
        outPage.pushOperators(...ops)
      }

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
