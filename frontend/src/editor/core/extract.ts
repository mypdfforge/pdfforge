// Builds the document model from pdf.js text items + the content-stream analysis. The canvas is never the source of truth.
import type { PageAnalysis } from './engine.ts'
import type { DocState, PageModel, TextElement, TextStyle, Rect, Align, FlowObject, TableModel } from './types.ts'
import { mapFont } from './fonts.ts'
import { verticalOverlap } from './geometry.ts'
import { scanObjects } from './objects.ts'
import { detectTables } from './table.ts'

type Item = { str: string; x: number; y: number; w: number; size: number; font: string; skew: boolean; minorTilt: boolean; asc: number; desc: number }
export type ExtractResult = { doc: DocState; notes: string[] }
export const DEFAULT_LINE_HEIGHT = 1.2

export async function extractDocument(pdf: any, analyses: (i: number) => Promise<PageAnalysis>, name: string, onProgress?: (d: number, t: number) => void): Promise<ExtractResult> {
  const pages: PageModel[] = [], els: Record<string, TextElement> = {}, order: string[] = []
  const notes: string[] = []
  let textRuns = 0
  const pageToks = new Map<number, any[]>()
  for (let i = 0; i < pdf.numPages; i++) {
    const page = await pdf.getPage(i + 1)
    const [vx0, vy0, vx1, vy1] = page.view
    const rotated = (page.rotate ?? 0) % 360 !== 0
    const an = await analyses(i)
    if (an.toks) pageToks.set(i, an.toks)
    const pm: PageModel = { index: i, x0: vx0, y0: vy0, width: vx1 - vx0, height: vy1 - vy0, editable: !rotated && an.readable, reason: rotated ? 'Rotated pages are shown read-only.' : !an.readable ? 'This page uses a content encoding that cannot be edited safely.' : null, images: an.images, paints: an.paints }
    pages.push(pm)
    const tc = await page.getTextContent()
    const items: Item[] = []
    for (const it of tc.items) {
      if (typeof it.str !== 'string' || it.str.trim() === '') continue
      const [a, b, c, d, e, f] = it.transform
      const st = tc.styles?.[it.fontName] ?? {}
      const sx = Math.hypot(a, b) || 1, sy = Math.hypot(c, d) || 1
      items.push({ str: it.str, x: e, y: f, w: it.width, size: sy || Math.abs(d) || 10, font: it.fontName, skew: Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a < 0, minorTilt: a > 0 && Math.abs(b) / sx < 0.15 && Math.abs(c) / sy < 0.15, asc: st.ascent ?? 0.8, desc: st.descent ?? -0.2 })
    }
    // match item -> all drawing instructions covered by this item (by baseline + horizontal span)
    const opsOf = (it: Item): number[] => {
      const matches: number[] = []
      an.ops.forEach((o, k) => {
        if (Math.abs(o.y - it.y) > 1.2) return
        if (o.x >= it.x - 2 && o.x <= it.x + it.w + 2) matches.push(k)
      })
      return matches
    }
    type ItemWithOps = { it: Item; ops: number[] }
    const rows: ItemWithOps[][] = []
    const sorted: ItemWithOps[] = items.map((it) => ({ it, ops: opsOf(it) })).sort((p, q) => q.it.y - p.it.y || p.it.x - q.it.x)
    for (const p of sorted) {
      const row = rows.find((r) => Math.abs(r[0].it.y - p.it.y) < 0.35 * p.it.size)
      row ? row.push(p) : rows.push([p])
    }
    type Run = { parts: ItemWithOps[]; key: string }
    const runs: Run[] = []
    for (const row of rows) {
      row.sort((p, q) => p.it.x - q.it.x)
      let cur: Run | null = null
      for (const p of row) {
        const primaryOp = p.ops.length > 0 ? p.ops[0] : -1
        const op = primaryOp >= 0 ? an.ops[primaryOp] : null
        const key = op ? `${op.fontRes}|${p.it.size.toFixed(1)}|${op.color?.map((c) => c.toFixed(2)).join(',') ?? 'x'}|${op.tc}|${op.tw}` : `unmatched|${runs.length}`
        const last: ItemWithOps | undefined = cur?.parts[cur.parts.length - 1]
        const gap = last ? p.it.x - (last.it.x + last.it.w) : 0
        if (cur && cur.key === key && !key.startsWith('unmatched') && gap <= 1.2 * p.it.size) cur.parts.push(p)
        else { cur = { parts: [p], key }; runs.push(cur) }
      }
    }
    // an instruction that feeds more than one run cannot be removed for just one of them
    const opRuns = new Map<number, Set<Run>>()
    runs.forEach((r) => r.parts.forEach((p) => { p.ops.forEach((opK) => (opRuns.get(opK) ?? opRuns.set(opK, new Set()).get(opK)!).add(r)) }))
    let n = 0
    for (const r of runs) {
      const first = r.parts[0], lastP = r.parts[r.parts.length - 1]
      let text = ''
      r.parts.forEach((p, k) => {
        if (k) { const prev = r.parts[k - 1]; const gap = p.it.x - (prev.it.x + prev.it.w); if (gap > 0.12 * p.it.size && !/\s$/.test(text) && !/^\s/.test(p.it.str)) text += ' ' }
        text += p.it.str
      })
      const opK = [...new Set(r.parts.flatMap((p) => p.ops))]
      const primaryOp = opK.length > 0 ? opK[0] : -1
      const op0 = primaryOp >= 0 ? an.ops[primaryOp] : null
      const info = op0 ? an.fonts[op0.fontRes] ?? null : null
      const mapped = mapFont(info)
      let locked: string | null = null
      const isOcr = opK.some((k) => an.ops[k].tr === 3)
      if (!pm.editable) locked = pm.reason
      else if (isOcr && first.it.minorTilt) locked = 'Invisible text layer (scanned/OCR) — edit the image-based page instead.'
      else if (first.it.skew) locked = 'Rotated or mirrored text cannot be edited.'
      else if (r.parts.some((p) => p.ops.length === 0)) locked = 'This text is drawn inside a form, pattern or unsupported structure.'
      else if (opK.some((k) => (opRuns.get(k)?.size ?? 0) > 1)) locked = 'This text shares a drawing instruction with neighbouring text.'
      else if (isOcr) locked = 'Invisible text layer (scanned/OCR) — edit the image-based page instead.'
      const size = Math.round(first.it.size * 100) / 100
      const style: TextStyle = {
        family: mapped.family, bold: mapped.bold, italic: mapped.italic, underline: false, strike: false, size,
        color: (op0?.color ?? [0, 0, 0]) as [number, number, number], highlight: null,
        charSpacing: op0?.tc ?? 0, wordSpacing: op0?.tw ?? 0, align: 'left', lineHeight: DEFAULT_LINE_HEIGHT,
      }
      const x = first.it.x, w = lastP.it.x + lastP.it.w - x
      const box: Rect = { x, y: first.it.y + first.it.desc * size, w, h: (first.it.asc - first.it.desc) * size }
      const id = `p${i}-${n++}`
      els[id] = {
        id, page: i, text, originalText: text, style, originalStyle: style, origBox: box, x, baseline: first.it.y, origX: x, origBaseline: first.it.y,
        maxW: w, wrap: false, movable: opK.every((k) => an.ops[k].positioned && an.ops[k + 1]?.positioned !== false), ops: opK.map((k) => an.ops[k].idx), locked, cover: null,
        mappedFont: info?.baseFont ?? 'unknown', fidelity: mapped.fidelity, fontNote: mapped.note, deleted: false, created: false,
      }
      order.push(id); textRuns++
    }
    onProgress?.(i + 1, pdf.numPages)
  }
  // allowed width + visual alignment box per element (same-row bounds, refined by column gutters & table cells below)
  const docRight = Math.max(0, ...order.map((k) => els[k].origBox.x + els[k].origBox.w))
  const boxMap = new Map<string, [number, number]>()
  for (const pm of pages) {
    const ids = order.filter((k) => els[k].page === pm.index)
    if (!ids.length) continue
    const contentLeft = Math.max(pm.x0 + 18, Math.min(...ids.map((k) => els[k].origBox.x)))
    const contentRight = Math.min(docRight, pm.x0 + pm.width - 18)
    for (const k of ids) {
      const e = els[k]
      let left = Math.min(contentLeft, e.origBox.x)
      let limit = Math.max(contentRight, e.origBox.x + e.origBox.w)
      for (const o of ids) {
        const q = els[o]
        if (o === k || verticalOverlap(e.origBox, q.origBox) <= 0.4 * Math.min(e.origBox.h, q.origBox.h)) continue
        if (q.origBox.x + q.origBox.w <= e.origBox.x + 0.5) left = Math.max(left, q.origBox.x + q.origBox.w + 4)
        else if (q.origBox.x >= e.origBox.x + e.origBox.w - 0.5) limit = Math.min(limit, q.origBox.x - 4)
      }
      e.maxW = Math.max(limit - e.origBox.x, e.origBox.w)
      boxMap.set(k, [Math.min(left, e.origBox.x), Math.max(limit, e.origBox.x + e.origBox.w)])
    }
    // Clamp maxW and container box at column gutters (ignoring wide full-width banners)
    const spanMin = Math.min(...ids.map((k) => els[k].origBox.x)), spanMax = Math.max(...ids.map((k) => els[k].origBox.x + els[k].origBox.w))
    const colIds = spanMax > spanMin ? ids.filter((k) => els[k].origBox.w < 0.5 * (spanMax - spanMin)) : []
    if (colIds.length >= 2) {
      const W = Math.ceil(pm.width), cov = new Uint16Array(W + 1)
      let cMin = W, cMax = 0
      for (const k of colIds) {
        const a = Math.max(0, Math.floor(els[k].origBox.x - pm.x0)), b = Math.min(W, Math.ceil(els[k].origBox.x + els[k].origBox.w - pm.x0))
        if (b > a) { cMin = Math.min(cMin, a); cMax = Math.max(cMax, b); for (let x = a; x < b; x++) cov[x]++ }
      }
      const cuts: number[] = []
      let run = 0
      for (let x = cMin; x <= cMax; x++) {
        if (cov[x] === 0) run++
        else { if (run >= 12) cuts.push(pm.x0 + x - run / 2); run = 0 }
      }
      if (cuts.length) {
        const bounds = [pm.x0 + cMin, ...cuts, pm.x0 + cMax]
        const laneLeft = new Array(bounds.length - 1).fill(Infinity), laneRight = new Array(bounds.length - 1).fill(-Infinity)
        const laneOf = new Map<string, number>()
        for (const k of colIds) {
          const e = els[k]
          const li = bounds.slice(0, -1).findIndex((b0, i) => e.origBox.x >= b0 - 2 && e.origBox.x + e.origBox.w <= bounds[i + 1] + 2)
          if (li >= 0) {
            laneOf.set(k, li)
            laneLeft[li] = Math.min(laneLeft[li], e.origBox.x)
            laneRight[li] = Math.max(laneRight[li], e.origBox.x + e.origBox.w)
          }
        }
        for (const [k, li] of laneOf) {
          const e = els[k], cur = boxMap.get(k)!
          const rx = li < cuts.length ? cuts[li] - 4 : laneRight[li]
          const bx0 = Math.min(e.origBox.x, Math.max(cur[0], laneLeft[li]))
          const bx1 = Math.max(e.origBox.x + e.origBox.w, Math.min(cur[1], rx))
          boxMap.set(k, [bx0, bx1])
          e.maxW = Math.max(e.origBox.w, Math.min(e.maxW, bx1 - e.origBox.x))
        }
      }
    }
  }
  if (!textRuns) notes.push('No selectable text found. This looks like a scan or image-only PDF; use the OCR tool first.')
  const lowest = pages.map((p) => Math.min(Infinity, ...order.filter((k) => els[k].page === p.index).map((k) => els[k].origBox.y)))
  const limit = Math.max(36, Math.min(...lowest.filter(Number.isFinite), 1e9))
  const contentBottom = pages.map((p) => Math.max(p.y0 + 36, Number.isFinite(limit) && limit < 1e8 ? limit : p.y0 + 36))

  const objects: FlowObject[] = []
  const tables: TableModel[] = []
  const tempDoc: DocState = { name, pages, els, order, mode: 'design', blocks: null, contentBottom, flow: { enabled: true, squeeze: null } }
  for (let i = 0; i < pages.length; i++) {
    const toks = pageToks.get(i)
    if (toks) {
      const pageObjs = scanObjects(toks, tempDoc, i)
      objects.push(...pageObjs)
      const pageEls = order.filter((k) => els[k].page === i).map((k) => els[k])
      const pageTables = detectTables(pageObjs, pageEls, i, toks)
      for (const t of pageTables) {
        for (const cell of t.cells) {
          for (const id of cell.elIds) {
            const e = els[id]
            if (!e) continue
            const bx0 = Math.min(e.origBox.x, cell.rect.x + t.padX)
            const bx1 = Math.max(e.origBox.x + e.origBox.w, cell.rect.x + cell.rect.w - t.padX)
            boxMap.set(id, [bx0, bx1])
            e.maxW = Math.max(e.origBox.w, bx1 - e.origBox.x)
          }
        }
      }
      tables.push(...pageTables)
    }
  }

  for (const id of order) {
    const e = els[id], b = boxMap.get(id)
    if (!b) continue
    const [bx0, bx1] = b, bw = bx1 - bx0
    e.box = { x: bx0, w: bw }
    if (bw <= e.origBox.w + 12) continue
    const leftGap = e.origBox.x - bx0, rightGap = bx1 - (e.origBox.x + e.origBox.w)
    let align: Align = 'left'
    if (leftGap > 8 && rightGap <= Math.max(8, leftGap * 0.25)) align = 'right'
    else if (leftGap > 8 && rightGap > 8 && Math.abs(leftGap - rightGap) <= Math.max(12, bw * 0.15)) align = 'center'
    if (align !== 'left') { e.style = { ...e.style, align }; e.originalStyle = { ...e.originalStyle, align } }
  }

  return { doc: { ...tempDoc, objects, tables }, notes }
}
