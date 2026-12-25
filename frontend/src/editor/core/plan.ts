// Compiles the document model into a Plan the engine can apply. Preview and export share this, so they cannot disagree.
import type { DocState, TextElement, TextStyle, Plan, PlanPage, Draw, RedactFill, RGB, TableModel } from './types.ts'
import type { Measurer } from './fonts.ts'
import { layoutElement } from './layout.ts'
import type { Line } from './layout.ts'
import { reflowPlan } from './reflow.ts'
import { cascadeVerticalShift } from './flow.ts'
import { flowedGrid, tableRuleSet, isTableRule } from './table.ts'

const sameStyle = (a: TextStyle, b: TextStyle) => JSON.stringify(a) === JSON.stringify(b)
export const isChanged = (e: TextElement) =>
  e.created || e.deleted || e.text !== e.originalText || !sameStyle(e.style, e.originalStyle) || e.x !== e.origX || e.baseline !== e.origBaseline || e.wrap || (e.origPage !== undefined && e.origPage !== e.page)
export const shouldRemoveCoveredOps = (e: TextElement) =>
  !!e.cover && e.ops.length > 0 && e.movable && /invisible/i.test(e.locked ?? '')
const coverRect = (e: TextElement): Draw => {
  const ocr = /invisible|ocr/i.test(e.locked ?? '')
  const px = ocr ? 2 : 0.5, pb = ocr ? 1.5 : 0.5, pt = ocr ? 3 : 0.5
  return { kind: 'rect', x: e.origBox.x - px, y: e.origBox.y - pb, w: e.origBox.w + px * 2, h: e.origBox.h + pb + pt, color: e.cover! }
}
const REDACT_RGB: Record<RedactFill, RGB> = { black: [0, 0, 0], white: [1, 1, 1], grey: [0.5, 0.5, 0.5] }
const pushRedactions = (pages: PlanPage[], doc: DocState) => {
  for (const r of doc.redactions ?? []) {
    pages[r.page]?.draws.push({ kind: 'rect', x: r.rect.x, y: r.rect.y, w: r.rect.w, h: r.rect.h, color: REDACT_RGB[r.fill] ?? [0, 0, 0] })
  }
}
export const rotOrigin = (x: number, y: number, w: number, h: number, deg = 0) => {
  const t = (-deg * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t)
  return { cos, sin, ex: x + w / 2 - 0.5 * (cos * w - sin * h), ey: y + h / 2 - 0.5 * (sin * w + cos * h) }
}
const pushImages = (pages: PlanPage[], doc: DocState) => {
  const removed = new Set(doc.removedObjects ?? [])
  for (const id of removed) {
    const o = doc.objects?.find((x) => x.id === id)
    const doOp = o?.ops[o.ops.length - 1]
    if (o && doOp != null) pages[o.page]?.edits.push({ idx: doOp, action: 'remove' })
  }
  for (const im of doc.addedImages ?? []) {
    const a = doc.assets?.[im.assetId]
    if (a) pages[im.page]?.draws.push({ kind: 'image', x: im.rect.x, y: im.rect.y, w: im.rect.w, h: im.rect.h, assetId: im.assetId, mime: a.mime, bytes: a.bytes, ...(im.rotate ? { rotate: im.rotate } : {}) })
  }
}
const drawTableRules = (dest: PlanPage, t: TableModel, ys: number[], merged: Set<number>) => {
  const x0 = t.xs[0], w = t.xs[t.xs.length - 1] - x0, bottom = ys[ys.length - 1]
  for (const y of ys) dest.draws.push({ kind: 'rect', x: x0, y: y - 0.5, w, h: 1, color: t.ruleColor })
  for (let i = 0; i < t.xs.length; i++) {
    const x = t.xs[i]
    if (i === 0 || i === t.xs.length - 1) {
      dest.draws.push({ kind: 'rect', x: x - 0.5, y: bottom, w: 1, h: ys[0] - bottom, color: t.ruleColor })
    } else {
      for (let r = 0; r < ys.length - 1; r++) {
        if (!merged.has(r)) dest.draws.push({ kind: 'rect', x: x - 0.5, y: ys[r + 1], w: 1, h: ys[r] - ys[r + 1], color: t.ruleColor })
      }
    }
  }
}

export function drawsForLines(lines: Line[], s: TextStyle): Draw[] {
  const out: Draw[] = []
  for (const l of lines) {
    if (s.highlight && l.text) out.push({ kind: 'rect', x: l.x - 0.5, y: l.baseline - s.size * 0.22, w: l.width + 1, h: s.size * 1.1, color: s.highlight })
    const text = l.text.replace(/[\u25cf\u25aa\u25b6\u25a0]/g, '\u2022')
    out.push({ kind: 'text', x: l.x, y: l.baseline, text, family: s.family, bold: s.bold, italic: s.italic, size: s.size, color: s.color, tc: s.charSpacing, tw: s.wordSpacing + l.tw, underline: s.underline, strike: s.strike, width: l.width })
  }
  return out
}

/** Design Lock + Live Flow. Same fidelity policy as reflowPlan: move what we can, redraw what we must. */
export function cascadePlan(doc: DocState, m: Measurer): Plan {
  const res = cascadeVerticalShift(doc, m)
  const pages: PlanPage[] = res.pageBox.map((b) => ({ src: b.src, w: b.w, h: b.h, edits: [], draws: [] }))
  const sq = doc.flow?.squeeze ?? null
  const removeOps = (el: TextElement, p: number) => { if ((!el.locked || shouldRemoveCoveredOps(el)) && !el.created) for (const op of el.ops) pages[p].edits.push({ idx: op, action: 'remove' }) }
  const styled = (s: TextStyle): TextStyle => sq ? { ...s, size: Math.max(6, s.size + sq.sizeDelta), lineHeight: s.lineHeight * sq.lineHeightK } : s

  const dirtyTableEls = new Set<string>()
  for (const t of doc.tables ?? []) if (t.dirty && !t.deleted) for (const c of t.cells) for (const eid of c.elIds) dirtyTableEls.add(eid)

  for (const id of doc.order) {
    const el = doc.els[id]
    const sh = res.shifts.get(id) ?? { baseline: el.baseline, page: el.page, dy: 0 }
    const changed = isChanged(el) || dirtyTableEls.has(id)
    // Squeeze that alters glyph metrics forces redraw (move ops cannot resize original glyphs).
    const metricsTouched = !!sq && (sq.sizeDelta !== 0 || (sq.lineHeightK !== 1 && el.text.includes('\n')))
    if (el.deleted) { if (el.cover) pages[el.page].draws.unshift(coverRect(el)); removeOps(el, el.origPage ?? el.page); continue }
    const parts = res.chunks.get(id)
    if (parts) {
      removeOps(el, el.origPage ?? el.page)
      const s = styled(el.style)
      for (const c of parts) pages[c.page].draws.push(...drawsForLines(c.lines, s))
      continue
    }
    if (el.locked && !el.cover) {                      // cannot be re-drawn, but an untouched run can still travel (byte-identical)
      if (!changed && el.movable && sh.page === el.page && Math.abs(sh.dy) >= 0.01) for (const op of el.ops) pages[el.page].edits.push({ idx: op, action: 'move', dy: sh.dy })
      else if (!changed && Math.abs(sh.dy) >= 0.01) res.warnings.push(`Locked text on page ${el.page + 1} could not follow its table.`)
      continue
    }
    if (!changed && !metricsTouched && Math.abs(sh.dy) < 0.01 && sh.page === (el.origPage ?? el.page)) continue
    if (!changed && !metricsTouched && sh.page === (el.origPage ?? el.page) && el.movable) {
      for (const op of el.ops) pages[el.page].edits.push({ idx: op, action: 'move', dy: sh.dy }) // original font, byte-identical
      continue
    }
    if (el.cover) { pages[el.page].draws.unshift(coverRect(el)); if (shouldRemoveCoveredOps(el)) removeOps(el, el.origPage ?? el.page) }
    else removeOps(el, el.origPage ?? el.page)
    const s = styled(el.style)
    const wrap = el.wrap || !!doc.flow?.enabled
    pages[sh.page].draws.push(...drawsForLines(layoutElement({ ...el, style: s, wrap, maxW: Math.max(20, el.maxW), baseline: sh.baseline }, m).lines, s))
  }

  for (const rp of res.repeats) {
    const el = doc.els[rp.id]
    if (!el) continue
    const s = styled(el.style)
    pages[rp.page].draws.push(...drawsForLines(layoutElement({ ...el, style: s, baseline: rp.baseline }, m).lines, s))
  }

  // Horizontal rules travel with their anchor: remove the original vector op, redraw a crisp rect.
  for (const rule of doc.rules ?? []) {
    const sh = rule.anchorId ? res.shifts.get(rule.anchorId) : undefined
    if (!sh || (Math.abs(sh.dy) < 0.01 && sh.page === rule.page)) continue
    for (const op of rule.ops) pages[rule.page].edits.push({ idx: op, action: 'remove' })
    pages[sh.page].draws.push({ kind: 'rect', x: rule.rect.x, y: rule.rect.y + sh.dy, w: rule.rect.w, h: rule.rect.h, color: rule.color })
  }

  // Part B4: Objects (images, rules, vectors)
  const removedObjs = new Set(doc.removedObjects ?? [])
  for (const o of doc.objects ?? []) {
    if (removedObjs.has(o.id) || isTableRule(o, tableRuleSet(doc, o.page))) continue       // removed or owned by Part C
    const customRect = doc.objectRects?.[o.id]
    const customRot = doc.objectRotations?.[o.id] ?? 0
    const sh = res.objectShifts?.get(o.id) ?? (o.anchorId ? res.shifts.get(o.anchorId) : undefined)
    const moved = !!sh && (Math.abs(sh.dy) >= 0.01 || sh.page !== o.page)
    if (!customRect && !customRot && !moved) continue
    if (o.locked && moved && !customRect && !customRot) { res.warnings.push(`"${o.kind}" on page ${o.page + 1} could not move: ${o.locked}`); continue }
    const destPage = doc.objectPages?.[o.id] ?? o.page
    const targetPage = sh ? sh.page : destPage
    const doOp = o.ops[o.ops.length - 1]
    const tr = customRect ?? o.rect
    if ((customRect || customRot) && doOp != null && destPage !== o.page) {
      pages[o.page].edits.push({ idx: doOp, action: 'remove' })
      pages[destPage]?.draws.push({ kind: 'xobject', srcPage: o.page, opIdx: doOp, name: o.xobjName, x: tr.x, y: tr.y, w: tr.w, h: tr.h, ...(customRot ? { rotate: customRot } : {}) })
    } else if ((customRect || customRot) && doOp != null && o.rect.w > 0 && o.rect.h > 0) {
      const { cos, sin, ex, ey } = rotOrigin(tr.x, tr.y, tr.w, tr.h, customRot)
      pages[o.page].edits.push({
        idx: doOp, action: 'translate', span: 1,
        a: (cos * tr.w) / o.rect.w, b: (sin * tr.w) / o.rect.h,
        c: (-sin * tr.h) / o.rect.w, d: (cos * tr.h) / o.rect.h,
        dx: (ex - o.rect.x) / o.rect.w, dy: (ey - o.rect.y) / o.rect.h,
      })
    } else if (o.translatable && targetPage === o.page && sh) {
      pages[o.page].edits.push({ idx: o.ops[0], action: 'translate', dx: 0, dy: sh.dy, span: o.ops.length })
    } else if (o.kind === 'rule' && sh) {                       // cross-page or non-neutral: vector redraw
      for (const op of o.ops) pages[o.page].edits.push({ idx: op, action: 'remove' })
      pages[targetPage].draws.push({ kind: 'rect', x: o.rect.x, y: o.rect.y + sh.dy, w: o.rect.w, h: o.rect.h, color: o.color })
    } else if (moved) {
      res.warnings.push(`An image on page ${o.page + 1} cannot cross a page boundary; it stayed put.`)
    }
  }

  // Part C: tables. Borders and fills are redrawn or translated from where the cascade actually put the cell text.
  for (const t of doc.tables ?? []) {
    const tOrigPage = t.origPage ?? t.page
    if (t.deleted) {
      for (const op of t.ruleOps) pages[tOrigPage]?.edits.push({ idx: op, action: 'remove' })
      continue
    }
    const segs = flowedGrid(t, doc, res) ?? ((t.created || t.dirty) ? [{ page: t.page, ys: t.ys }] : null)
    if (!segs) continue
    const translatedOps = new Set<number>()
    const merged = new Set(t.mergedRows ?? [])

    for (const g of segs) {
      const dest = pages[g.page]; if (!dest) continue
      // 1. Shaded backgrounds (fills): translate in-stream if on same page & structure unchanged, else redraw clamped to table width
      for (const f of t.fills ?? []) {
        if (f.rowIdx >= 0 && f.rowIdx < g.ys.length - 1) {
          const fTop = g.ys[f.rowIdx], fBot = g.ys[f.rowIdx + 1]
          const dy = fTop - t.ys[f.rowIdx]
          if (f.translatable && g.page === tOrigPage && !t.dirty) {
            pages[tOrigPage]?.edits.push({ idx: f.from, action: 'translate', dx: 0, dy, span: f.span })
            for (let i = f.from; i < f.from + f.span; i++) translatedOps.add(i)
          } else {
            dest.draws.unshift({ kind: 'rect', x: f.x0, y: fBot, w: Math.max(0, Math.min(f.x1, t.xs[t.xs.length - 1]) - f.x0), h: fTop - fBot, color: f.color })
          }
        }
      }
      drawTableRules(dest, t, g.ys, merged)
    }

    // Remove old vector ops that were not translated in place
    for (const op of t.ruleOps) {
      if (!translatedOps.has(op)) pages[tOrigPage]?.edits.push({ idx: op, action: 'remove' })
    }
  }
  pushRedactions(pages, doc)
  pushImages(pages, doc)
  return { pages }
}

export function buildPlan(doc: DocState, m: Measurer): Plan {
  if (doc.mode === 'reflow' && doc.blocks) return reflowPlan(doc, m)
  if (doc.mode === 'design' && doc.flow?.enabled) return cascadePlan(doc, m)
  const pages: PlanPage[] = doc.pages.map((p) => ({ src: p.index, w: p.width, h: p.height, edits: [], draws: [] }))
  const dirtyTableEls = new Set<string>()
  for (const t of doc.tables ?? []) if (t.dirty && !t.deleted) for (const c of t.cells) for (const eid of c.elIds) dirtyTableEls.add(eid)
  for (const id of doc.order) {
    const e = doc.els[id]
    if (!isChanged(e) && !dirtyTableEls.has(id)) continue
    const pg = pages[e.page]
    if (!e.created) {
      if (e.locked && !e.cover) continue
      if (e.cover) { pg.draws.unshift(coverRect(e)); if (shouldRemoveCoveredOps(e)) for (const op of e.ops) pg.edits.push({ idx: op, action: 'remove' }) }
      else for (const op of e.ops) pg.edits.push({ idx: op, action: 'remove' })
    }
    if (e.deleted) continue
    pg.draws.push(...drawsForLines(layoutElement(e, m).lines, e.style))
  }
  for (const t of doc.tables ?? []) {
    if (!t.deleted && !t.created && !t.dirty) continue
    for (const op of t.ruleOps) pages[t.page]?.edits.push({ idx: op, action: 'remove' })
    if (!t.deleted && pages[t.page]) drawTableRules(pages[t.page], t, t.ys, new Set(t.mergedRows ?? []))
  }
  pushRedactions(pages, doc)
  pushImages(pages, doc)
  return { pages }
}

