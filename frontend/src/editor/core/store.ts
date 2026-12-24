// Editor store: immutable document operations + undo/redo history. Framework-agnostic (React subscribes via useSyncExternalStore).
import type { DocState, TextElement, TextStyle, Block, Role, RGB, Squeeze, RedactFill, ImageAsset, TableModel } from './types.ts'
import type { Measurer } from './fonts.ts'
import { elementIssues, layoutElement } from './layout.ts'
import type { Issue } from './layout.ts'
import { reconstruct, layoutFlow, flowWarnings } from './reflow.ts'
import { isChanged } from './plan.ts'
import { cascadeVerticalShift } from './flow.ts'
import type { CascadeResult } from './flow.ts'
import { intersects } from './geometry.ts'
import type { Rect } from './geometry.ts'
import { findSections } from './sections.ts'

export type Target = { kind: 'el' | 'block' | 'redact' | 'image' | 'pdfimg' | 'table'; id: string }
const HISTORY_LIMIT = 100
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const title = (s: string) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase())

export class EditorStore {
  doc: DocState
  past: Array<{ label: string; doc: DocState }> = []
  future: Array<{ label: string; doc: DocState }> = []
  selection: Target | null = null
  painter: TextStyle | null = null
  version = 0
  dirty = false
  m: Measurer
  private listeners = new Set<() => void>()
  private issueCache: { doc: DocState; value: IssueReport } | null = null
  private preview: { target: Target; text: string } | null = null
  private flowCache: { doc: DocState; value: CascadeResult } | null = null
  lastLabel = ''

  constructor(doc: DocState, m: Measurer) {
    this.doc = { ...doc, mode: 'design', blocks: null, flow: { enabled: true, squeeze: doc.flow?.squeeze ?? null } }
    this.m = m
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  getVersion = () => this.version
  private emit() { this.version++; this.listeners.forEach((f) => f()) }

  /** Every mutation goes through here: one history entry per user action. */
  commit(label: string, fn: (d: DocState) => DocState) {
    const next = fn(this.doc)
    if (next === this.doc) return false
    this.past.push({ label, doc: this.doc })
    if (this.past.length > HISTORY_LIMIT) this.past.shift()
    this.future = []
    this.doc = next; this.dirty = true; this.lastLabel = label
    this.emit(); return true
  }
  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
  undo() { const h = this.past.pop(); if (!h) return; this.future.push({ label: h.label, doc: this.doc }); this.doc = h.doc; this.dirty = true; this.fixSelection(); this.emit() }
  redo() { const h = this.future.pop(); if (!h) return; this.past.push({ label: h.label, doc: this.doc }); this.doc = h.doc; this.dirty = true; this.fixSelection(); this.emit() }
  private fixSelection() {
    const s = this.selection
    if (!s) return
    const ok = s.kind === 'el' ? !!this.doc.els[s.id]
      : s.kind === 'block' ? !!this.doc.blocks?.some((b) => b.id === s.id)
      : s.kind === 'redact' ? !!this.doc.redactions?.some((r) => r.id === s.id)
      : s.kind === 'image' ? !!this.doc.addedImages?.some((im) => im.id === s.id)
      : s.kind === 'table' ? !!this.doc.tables?.some((t) => t.id === s.id && !t.deleted)
      : !!this.doc.objects?.some((o) => o.id === s.id && !(this.doc.removedObjects ?? []).includes(o.id))
    if (!ok) this.selection = null
  }
  select(t: Target | null) { this.selection = t; this.emit() }

  setPreview(target: Target, text: string) { this.preview = { target, text }; this.emit() }
  clearPreview() { if (this.preview) { this.preview = null; this.emit() } }

  effectiveDoc(): DocState {
    const p = this.preview
    if (!p) return this.doc
    const d = this.doc
    if (p.target.kind === 'el') {
      const e = d.els[p.target.id]
      return !e || e.text === p.text ? d : { ...d, els: { ...d.els, [p.target.id]: { ...e, text: p.text } } }
    }
    return d.blocks ? { ...d, blocks: d.blocks.map((b) => (b.id === p.target.id ? { ...b, text: p.text, edited: true } : b)) } : d
  }

  cascade(): CascadeResult {
    const d = this.effectiveDoc()
    if (this.flowCache?.doc === d) return this.flowCache.value
    const value = cascadeVerticalShift(d, this.m)
    this.flowCache = { doc: d, value }
    return value
  }

  setFlowEnabled(on: boolean) {
    return this.commit(on ? 'Enable Live Flow' : 'Disable Live Flow',
      (d) => (d.mode !== 'design' || !!d.flow?.enabled === on ? d : { ...d, flow: { enabled: on, squeeze: d.flow?.squeeze ?? null } }))
  }

  applySqueeze(sq: Squeeze | null) {
    return this.commit(sq ? 'Fit to page' : 'Clear squeeze',
      (d) => ({ ...d, flow: { enabled: true, squeeze: sq } }))
  }

  moveSection(sectionId: string, beforeSectionId: string | null) {
    return this.commit('Reorder section', (d) => {
      if (!d.blocks) return d
      const secs = findSections(d.blocks)
      const from = secs.findIndex((s) => s.id === sectionId)
      if (from < 0) return d
      const moved = secs.splice(from, 1)[0]
      const to = beforeSectionId ? secs.findIndex((s) => s.id === beforeSectionId) : secs.length
      secs.splice(to < 0 ? secs.length : to, 0, moved)
      const byId = new Map(d.blocks.map((b) => [b.id, b]))
      const targetPage = secs[to]?.page ?? moved.page
      const blocks: Block[] = []
      for (const s of secs) for (const id of s.blockIds) {
        const b = byId.get(id)!
        blocks.push(s.id === moved.id ? { ...b, page: targetPage } : b)
      }
      return { ...d, blocks }
    })
  }

  // ---- element ops --------------------------------------------------------------------------------------------
  private patchEl(d: DocState, id: string, f: (e: TextElement) => TextElement): DocState {
    const e = d.els[id]; if (!e) return d
    const n = f(e); if (n === e) return d
    return { ...d, els: { ...d.els, [id]: n } }
  }
  private editable(e: TextElement) { return !e.locked || !!e.cover || e.created }
  private resizeSplit(d: DocState, id: string, nextText: string, nextStyle: TextStyle, nextWrap: boolean): DocState {
    const cur = d.els[id]
    if (!cur || !this.editable(cur)) return d
    const els = { ...d.els }
    const oldW = this.m.width(cur.text, cur.style)
    const newW = this.m.width(nextText, nextStyle)
    const dx = newW - oldW
    const idx = d.order.indexOf(id)
    let shifted = false
    if (dx && !nextText.includes('\n') && !cur.text.includes('\n')) {
      let prevEnd = cur.x + oldW
      for (let k = idx + 1; k < d.order.length; k++) {
        const sid = d.order[k], sib = els[sid]
        if (!sib || !sib.created || Math.abs(sib.baseline - cur.baseline) >= 2 || Math.abs(sib.x - prevEnd) >= 8) break
        prevEnd = sib.x + this.m.width(sib.text, sib.style)
        els[sid] = { ...sib, x: sib.x + dx, origX: sib.origX + dx, origBox: { ...sib.origBox, x: sib.origBox.x + dx }, maxW: Math.max(20, sib.maxW - dx) }
        shifted = true
      }
    }
    els[id] = {
      ...cur,
      text: nextText,
      style: nextStyle,
      wrap: nextWrap,
      ...(shifted ? { origBox: { ...cur.origBox, w: Math.max(newW, 4) }, maxW: Math.max(cur.maxW + dx, newW) } : {}),
    }
    return { ...d, els }
  }
  setText(id: string, text: string) {
    return this.commit('Edit text', (d) => {
      const e = d.els[id]
      return !e || !this.editable(e) || e.text === text ? d : this.resizeSplit(d, id, text, e.style, d.flow?.enabled ? true : e.wrap)
    })
  }
  setStyle(patch: Partial<TextStyle>, label = 'Format') {
    const s = this.selection; if (!s || (s.kind !== 'el' && s.kind !== 'block')) return false
    if (s.kind === 'block') return this.setBlockStyle(s.id, patch, label)
    return this.commit(label, (d) => {
      const e = d.els[s.id]
      return !e || !this.editable(e) ? d : this.resizeSplit(d, s.id, e.text, { ...e.style, ...patch }, e.wrap)
    })
  }
  /** Commit styled inline runs from TextEditor, keeping 1 element if uniform or splitting into N inline pieces. */
  commitRuns(id: string, runs: Array<{ text: string; style: TextStyle }>, label = 'Edit text'): boolean {
    const e0 = this.doc.els[id]
    if (!e0 || !this.editable(e0)) return false
    const clean: Array<{ text: string; style: TextStyle }> = []
    for (const r of runs) {
      if (!r.text) continue
      const prev = clean[clean.length - 1]
      if (prev && same(prev.style, r.style)) prev.text += r.text
      else clean.push({ text: r.text, style: { ...r.style } })
    }
    const fullText = clean.map((r) => r.text).join('')
    if (clean.length <= 1 || fullText.includes('\n')) {
      const nextStyle = clean[0]?.style ?? e0.style
      if (fullText === e0.text && same(nextStyle, e0.style)) return false
      return this.commit(label, (d) => this.resizeSplit(d, id, fullText, nextStyle, d.flow?.enabled ? true : e0.wrap))
    }

    const line0 = layoutElement({ ...e0, text: fullText, wrap: false }, this.m).lines[0]
    const baseX = line0?.x ?? e0.x, baseY = line0?.baseline ?? e0.baseline
    return this.commit(label, (d) => {
      const cur = d.els[id]; if (!cur || !this.editable(cur)) return d
      const els = { ...d.els }, order = d.order.slice(), idx = order.indexOf(id), extra: string[] = []
      let cx = baseX
      clean.forEach((r, i) => {
        const st: TextStyle = { ...r.style, align: 'left' }
        const rawW = this.m.width(r.text, st)
        const txt = i < clean.length - 1 ? (r.text.trimEnd() || r.text) : r.text
        const pw = this.m.width(txt, st)
        if (i === 0) {
          els[id] = { ...cur, text: txt, style: st, x: cx, baseline: baseY, origBox: { ...cur.origBox, w: Math.max(pw, 4) }, maxW: Math.max(pw, 20), wrap: false }
        } else {
          let nid = `${id}_r${i}_${order.length}`
          while (els[nid]) nid += 'x'
          els[nid] = {
            id: nid, page: cur.page, text: txt, originalText: '', style: st, originalStyle: st,
            origBox: { x: cx, y: cur.origBox.y, w: Math.max(pw, 4), h: Math.max(st.size * 1.1, cur.origBox.h) },
            x: cx, baseline: baseY, origX: cx, origBaseline: baseY, maxW: Math.max(pw + 20, cur.maxW - (cx - baseX)),
            wrap: false, movable: false, ops: [], locked: null, cover: null,
            mappedFont: cur.mappedFont, fidelity: cur.fidelity, fontNote: cur.fontNote, deleted: false, created: true,
            ...(cur.pinned ? { pinned: true } : {}),
          }
          extra.push(nid)
        }
        cx += rawW
      })
      order.splice(idx + 1, 0, ...extra)
      return { ...d, els, order }
    })
  }
  moveElement(id: string, dx: number, dy: number) {
    return this.commit('Move text', (d) => this.patchEl(d, id, (e) => (this.editable(e) ? { ...e, x: e.x + dx, baseline: e.baseline + dy, maxW: Math.max(e.maxW - dx, e.origBox.w) } : e)))
  }
  deleteSelected() {
    const s = this.selection; if (!s) return false
    if (s.kind === 'redact') return this.removeRedaction(s.id)
    if (s.kind === 'image') return this.removeImage(s.id)
    if (s.kind === 'pdfimg') return this.removePdfImage(s.id)
    if (s.kind === 'table') return this.deleteTable(s.id)
    if (s.kind === 'block') return this.commit('Delete paragraph', (d) => ({ ...d, blocks: d.blocks!.map((b) => (b.id === s.id ? { ...b, included: false } : b)), els: this.markDeleted(d, d.blocks!.find((b) => b.id === s.id)!.lineIds) }))
    const target = this.doc.els[s.id]
    if (target?.created && !target.ops.length) {
      const ok = this.commit('Delete text', (d) => {
        if (!d.els[s.id]) return d
        const els = { ...d.els }
        delete els[s.id]
        return { ...d, els, order: d.order.filter((k) => k !== s.id) }
      })
      if (ok) { this.selection = null; this.emit() }
      return ok
    }
    return this.commit('Delete text', (d) => this.patchEl(d, s.id, (e) => (this.editable(e) ? { ...e, deleted: true } : e)))
  }
  private markDeleted(d: DocState, ids: string[]) { const els = { ...d.els }; for (const i of ids) if (this.editable(els[i])) els[i] = { ...els[i], deleted: true }; return els }
  restoreDeleted(id: string) { return this.commit('Restore text', (d) => this.patchEl(d, id, (e) => (e.deleted ? { ...e, deleted: false } : e))) }
  addText(page: number, x: number, baseline: number, text = 'New text') {
    const d0 = this.doc
    const freq = new Map<string, { n: number; s: TextStyle }>()
    const pool = d0.order.map((k) => d0.els[k]).filter((e) => !e.locked && !e.deleted && !e.pinned)
    const pagePool = pool.filter((e) => e.page === page)
    for (const e of (pagePool.length ? pagePool : pool)) {
      const key = `${e.style.family}|${Math.round(e.style.size * 2)}`
      const cur = freq.get(key)
      freq.set(key, { n: (cur?.n ?? 0) + e.text.length, s: cur?.s ?? e.style })
    }
    const base = [...freq.values()].sort((a, b) => b.n - a.n)[0]?.s
    const style: TextStyle = {
      family: base?.family ?? 'Helvetica', bold: false, italic: false, underline: false, strike: false,
      size: base?.size ?? 11, color: base?.color ?? [0, 0, 0], highlight: null,
      charSpacing: 0, wordSpacing: 0, align: 'left', lineHeight: 1.33,
    }
    const pm = d0.pages[page]
    const id = `n${Date.now().toString(36)}${d0.order.length}`
    const maxW = Math.max(40, pm.x0 + pm.width - 36 - x)
    const bl = baseline - style.size * 0.35
    const w = Math.max(40, this.m.width(text, style))
    const el: TextElement = {
      id, page, text, originalText: '', style, originalStyle: style,
      origBox: { x, y: bl - style.size * 0.22, w, h: style.size * 1.02 },
      x, baseline: bl, origX: x, origBaseline: bl, maxW, wrap: true, movable: false,
      ops: [], locked: null, cover: null, mappedFont: style.family, fidelity: 'exact', fontNote: null,
      deleted: false, created: true, pinned: true,
    }
    this.commit('Add text', (d) => ({ ...d, els: { ...d.els, [id]: el }, order: [...d.order, id] }))
    this.selection = { kind: 'el', id }; this.emit()
    return id
  }
  setWrap(id: string, wrap: boolean) { return this.commit(wrap ? 'Wrap text' : 'Unwrap text', (d) => this.patchEl(d, id, (e) => (this.editable(e) && e.wrap !== wrap ? { ...e, wrap } : e))) }
  /** Smallest reduction (down to 70%) that makes a single line fit its region. */
  shrinkToFit(id: string) {
    return this.commit('Shrink to fit', (d) => this.patchEl(d, id, (e) => {
      if (!this.editable(e)) return e
      const fits = (sz: number) => this.m.width(e.text, { ...e.style, size: sz }) <= e.maxW + 0.5
      let sz = e.style.size
      const floor = e.style.size * 0.7
      while (sz > floor && !fits(sz)) sz = Math.round((sz - 0.25) * 100) / 100
      return fits(sz) && sz !== e.style.size ? { ...e, style: { ...e.style, size: sz }, wrap: false } : e
    }))
  }
  /** User explicitly accepts covering the original of a locked element with a flat colour (sampled from the page). */
  coverLocked(id: string, color: RGB, fg?: RGB | null) {
    return this.commit('Cover & replace', (d) => this.patchEl(d, id, (e) => {
      if (!e.locked || e.cover) return e
      const style = fg ? { ...e.style, color: fg } : e.style
      const originalStyle = fg ? { ...e.originalStyle, color: fg } : e.originalStyle
      return { ...e, cover: color, style, originalStyle }
    }))
  }
  applyCase(mode: 'upper' | 'lower' | 'title') {
    const s = this.selection; if (!s || (s.kind !== 'el' && s.kind !== 'block')) return false
    const f = (t: string) => (mode === 'upper' ? t.toUpperCase() : mode === 'lower' ? t.toLowerCase() : title(t.toLowerCase()))
    return s.kind === 'block' ? this.setBlockText(s.id, f(this.doc.blocks!.find((b) => b.id === s.id)!.text)) : this.setText(s.id, f(this.doc.els[s.id].text))
  }

  // ---- Format Painter ---------------------------------------------------------------------------------------------
  startPainter() {
    const s = this.selection; if (!s || (s.kind !== 'el' && s.kind !== 'block')) return false
    this.painter = s.kind === 'block' ? { ...this.doc.blocks!.find((b) => b.id === s.id)!.style } : { ...this.doc.els[s.id].style }
    this.emit(); return true
  }
  cancelPainter() { if (this.painter) { this.painter = null; this.emit() } }
  /** Copies formatting only: never text or geometry. */
  paintOn(t: Target) {
    const st = this.painter; if (!st || (t.kind !== 'el' && t.kind !== 'block')) return false
    this.selection = t
    const ok = t.kind === 'block' ? this.setBlockStyle(t.id, st, 'Format painter') : this.commit('Format painter', (d) => this.patchEl(d, t.id, (e) => (this.editable(e) && !same(e.style, st) ? { ...e, style: { ...st } } : e)))
    this.painter = null; this.emit(); return ok
  }

  // ---- global operations --------------------------------------------------------------------------------------------
  /** Elements/blocks whose formatting is identical to the target's (family, size, weight, colour). */
  matchSelection(): { els: string[]; blocks: string[] } {
    const s = this.selection, d = this.doc
    if (!s || (s.kind !== 'el' && s.kind !== 'block')) return { els: [], blocks: [] }
    const ref = s.kind === 'block' ? d.blocks!.find((b) => b.id === s.id)!.style : d.els[s.id].style
    const sig = (x: TextStyle) => [x.family, x.bold, x.italic, x.size, x.color.join()].join('|')
    const inBlock = this.blockLineIds()
    return {
      els: d.order.filter((k) => this.editable(d.els[k]) && !d.els[k].deleted && (d.mode === 'design' || !inBlock.has(k)) && sig(d.els[k].style) === sig(ref)),
      blocks: d.mode === 'reflow' ? (d.blocks ?? []).filter((b) => b.included && sig(b.style) === sig(ref)).map((b) => b.id) : [],
    }
  }
  private blockLineIds() { const s = new Set<string>(); for (const b of this.doc.blocks ?? []) if (b.included) b.lineIds.forEach((i) => s.add(i)); return s }
  applyToAll(match: { els: string[]; blocks: string[] }, patch: Partial<TextStyle>, label: string) {
    return this.commit(label, (d) => {
      const els = { ...d.els }
      for (const id of match.els) els[id] = { ...els[id], style: { ...els[id].style, ...patch } }
      let blocks = d.blocks
      if (blocks && match.blocks.length) blocks = blocks.map((b) => (match.blocks.includes(b.id) ? this.reedit(d, { ...b, style: { ...b.style, ...patch } }) : b))
      return { ...d, els, blocks }
    })
  }
  replaceFamilyEverywhere(family: TextStyle['family']) {
    const d = this.doc, inBlock = this.blockLineIds()
    const els = d.order.filter((k) => this.editable(d.els[k]) && (d.mode === 'design' || !inBlock.has(k)))
    return this.applyToAll({ els, blocks: d.mode === 'reflow' ? (d.blocks ?? []).filter((b) => b.included).map((b) => b.id) : [] }, { family }, 'Change font everywhere')
  }
  /** Replace text across the document. Returns number of replacements (0 = nothing changed). */
  findReplace(find: string, repl: string, caseSensitive = false) {
    if (!find) return 0
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'g' : 'gi')
    let n = 0
    const d0 = this.doc, inBlock = this.blockLineIds()
    this.commit('Replace text', (d) => {
      const els = { ...d.els }
      for (const id of d.order) {
        const e = els[id]
        if (!this.editable(e) || e.deleted || (d.mode === 'reflow' && inBlock.has(id))) continue
        const t = e.text.replace(re, () => { n++; return repl })
        if (t !== e.text) els[id] = { ...e, text: t }
      }
      let blocks = d.blocks
      if (blocks && d.mode === 'reflow') blocks = blocks.map((b) => { if (!b.included) return b; const t = b.text.replace(re, () => { n++; return repl }); return t === b.text ? b : this.reedit(d, { ...b, text: t }) })
      return n ? { ...d, els, blocks } : d
    })
    void d0
    return n
  }

  // ---- reflow blocks ---------------------------------------------------------------------------------------------------
  private reedit(d: DocState, b: Block): Block {
    const first = d.els[b.lineIds[0]]
    const orig = b.lineIds.map((i) => d.els[i].text).join(' ')
    return { ...b, edited: b.text !== orig || !same(b.style, first.style) }
  }
  private patchBlock(id: string, label: string, f: (b: Block, d: DocState) => Block) {
    return this.commit(label, (d) => {
      if (!d.blocks) return d
      const i = d.blocks.findIndex((b) => b.id === id); if (i < 0) return d
      const nb = f(d.blocks[i], d); if (nb === d.blocks[i]) return d
      const blocks = d.blocks.slice(); blocks[i] = this.reedit(d, nb)
      return { ...d, blocks }
    })
  }
  setBlockText(id: string, text: string) { return this.patchBlock(id, 'Edit paragraph', (b) => (b.text === text ? b : { ...b, text })) }
  setBlockStyle(id: string, patch: Partial<TextStyle>, label = 'Format') { return this.patchBlock(id, label, (b) => (Object.entries(patch).every(([k, v]) => same((b.style as any)[k], v)) ? b : { ...b, style: { ...b.style, ...patch } })) }
  setBlockRole(id: string, role: Role) { return this.patchBlock(id, 'Change role', (b) => (b.role === role ? b : { ...b, role })) }
  setBlockSpacing(id: string, spacing: number) { return this.patchBlock(id, 'Paragraph spacing', (b) => (b.spacing === spacing ? b : { ...b, spacing })) }
  setBlockIncluded(id: string, included: boolean) { return this.patchBlock(id, included ? 'Include in flow' : 'Keep fixed', (b) => (b.included === included ? b : { ...b, included })) }
  mergeWithPrevious(id: string) {
    return this.commit('Merge paragraphs', (d) => {
      const bs = d.blocks; if (!bs) return d
      const i = bs.findIndex((b) => b.id === id)
      const p = bs[i - 1], b = bs[i]
      if (i < 1 || p.page !== b.page || p.role === 'heading' || b.role === 'heading') return d
      const merged: Block = { ...p, lineIds: [...p.lineIds, ...b.lineIds], text: p.text + ' ' + b.text, bottom: b.bottom, width: Math.min(p.width, b.width), followers: [...p.followers, ...b.followers.map((f) => ({ ...f, line: f.line + p.lineIds.length }))] }
      const nb = bs.slice(); nb.splice(i - 1, 2, this.reedit(d, merged))
      return { ...d, blocks: nb }
    })
  }
  /** Switch mode. Reflow reconstructs blocks on first use; returning to Design Lock discards reflow-only changes (undoable). */
  setMode(mode: 'design' | 'reflow'): { notes: string[] } {
    const notes: string[] = []
    this.commit(mode === 'reflow' ? 'Switch to Document Reflow' : 'Switch to Design Lock', (d) => {
      if (d.mode === mode) return d
      if (mode === 'reflow') { const r = reconstruct(d); notes.push(...r.notes); return { ...d, mode, blocks: r.blocks } }
      return { ...d, mode, blocks: null }
    })
    this.selection = null; this.emit()
    return { notes }
  }

  // ---- diagnostics ------------------------------------------------------------------------------------------------------
  issues(): IssueReport {
    const d = this.effectiveDoc()
    if (this.issueCache?.doc === d) return this.issueCache.value
    const byId: Record<string, Issue[]> = {}, all: Issue[] = []
    const inBlock = this.blockLineIds()
    let flowMsgs: string[] = [], pageCount = d.pages.length

    if (d.mode === 'design' && d.flow?.enabled) {
      const res = this.cascade()
      for (const id of d.order) {
        const e = d.els[id]
        if (!isChanged(e) || e.deleted || !this.editable(e)) continue
        const is = elementIssues(d, e, this.m).filter((i) => i.kind !== 'collision')
        const r = res.rects.get(id)
        if (r) {
          const hits: string[] = []
          for (const [oid, or] of res.rects) {
            if (oid === id || res.shifts.get(oid)?.page !== res.shifts.get(id)?.page) continue
            if (intersects(r, or, 0.8)) hits.push(oid)
          }
          if (hits.length) is.push({ id, kind: 'collision', message: `Overlaps ${hits.length} neighbouring text item${hits.length > 1 ? 's' : ''}.`, with: hits })
        }
        if (is.length) { byId[id] = is; all.push(...is) }
      }
      flowMsgs = res.warnings; pageCount = res.pageCount
    } else {
      for (const id of d.order) {
        const e = d.els[id]
        if (!isChanged(e) || e.deleted || (d.mode === 'reflow' && inBlock.has(id))) continue
        const is = elementIssues(d, e, this.m)
        if (is.length) { byId[id] = is; all.push(...is) }
      }
      if (d.mode === 'reflow' && d.blocks) {
        const f = layoutFlow(d, this.m); flowMsgs = flowWarnings(d, f); pageCount = f.pageCount
        for (const pb of f.placed) { const bad = this.m.canEncode(pb.block.style.family, pb.block.text); if (bad.length && pb.from === 0) all.push({ id: pb.block.id, kind: 'encoding', message: `Characters not supported by the export font: ${bad.join(' ')}` }) }
      }
    }

    const value = { byId, all, flow: flowMsgs, pageCount }
    this.issueCache = { doc: d, value }
    return value
  }
  changedCount() {
    const d = this.doc
    return d.order.filter((k) => isChanged(d.els[k])).length + (d.blocks ?? []).filter((b) => b.edited).length
      + (d.redactions?.length ?? 0) + (d.addedImages?.length ?? 0) + (d.removedObjects?.length ?? 0) + Object.keys(d.objectRects ?? {}).length + Object.keys(d.objectRotations ?? {}).length
      + (d.tables ?? []).filter((t) => t.created || t.dirty || t.deleted).length
  }

  private makeCellEl(id: string, page: number, x: number, yTop: number, w: number, text: string, bold = false, pinned = true, sample?: TextElement | null, sampleTop?: number): TextElement {
    const style: TextStyle = sample
      ? { ...sample.style }
      : {
          family: 'Helvetica', bold, italic: false, underline: false, strike: false,
          size: 10, color: [0, 0, 0], highlight: null, charSpacing: 0, wordSpacing: 0, align: 'left', lineHeight: 1.2,
        }
    const topOff = sample && sampleTop !== undefined ? Math.max(style.size + 1, Math.min(20, sampleTop - sample.origBaseline)) : style.size + 3
    const bl = +(yTop - topOff).toFixed(2)
    const box = { x: x + 4, w: Math.max(16, w - 8) }
    return {
      id, page, text, originalText: '', style, originalStyle: style,
      origBox: { x: box.x, y: bl - style.size * 0.22, w: Math.max(12, this.m.width(text, style)), h: style.size * 1.1 },
      x: box.x, baseline: bl, origX: box.x, origBaseline: bl, maxW: box.w, box,
      wrap: true, movable: false, ops: [], locked: null, cover: null,
      mappedFont: style.family, fidelity: 'exact', fontNote: null, deleted: false, created: true, ...(pinned ? { pinned: true } : {}),
    }
  }

  private sampleCell(d: DocState, t: TableModel, prefR: number, prefC: number): { el: TextElement; top: number } | null {
    const pick = (r: number, c: number) => {
      const cell = t.cells.find((x) => x.r === r && x.c === c)
      for (const id of cell?.elIds ?? []) {
        const e = d.els[id]
        if (e && !e.deleted) return { el: e, top: t.ys[r] }
      }
      return null
    }
    return pick(prefR, prefC)
      ?? t.cells.filter((x) => x.r === prefR).map((x) => pick(x.r, x.c)).find(Boolean)
      ?? t.cells.filter((x) => x.c === prefC && x.r >= t.headerRows).map((x) => pick(x.r, x.c)).find(Boolean)
      ?? t.cells.map((x) => pick(x.r, x.c)).find(Boolean)
      ?? null
  }

  insertTable(page: number, x: number, yTop: number, rows = 3, cols = 3) {
    const pm = this.doc.pages[page]
    if (!pm || rows < 1 || cols < 1) return null
    let tid = ''
    this.commit('Insert table', (d) => {
      const totalW = Math.min(440, Math.max(120, pm.width - 72))
      const x0 = Math.max(pm.x0 + 24, Math.min(x, pm.x0 + pm.width - 24 - totalW))
      const colW = totalW / cols
      const rowH = 22
      const top = Math.min(pm.y0 + pm.height - 24, Math.max(pm.y0 + 24 + rows * rowH, yTop))
      const xs = Array.from({ length: cols + 1 }, (_, i) => +(x0 + i * colW).toFixed(2))
      const ys = Array.from({ length: rows + 1 }, (_, i) => +(top - i * rowH).toFixed(2))
      tid = `tbl_${Date.now().toString(36)}_${(d.tables ?? []).length}`
      const els = { ...d.els }, order = d.order.slice(), cells: TableModel['cells'] = []
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const eid = `${tid}_r${r}c${c}`
          const txt = r === 0 ? `Header ${c + 1}` : 'Cell'
          els[eid] = this.makeCellEl(eid, page, xs[c], ys[r], colW, txt, r === 0)
          order.push(eid)
          cells.push({ r, c, elIds: [eid], rect: { x: xs[c], y: ys[r + 1], w: colW, h: rowH } })
        }
      }
      const tbl: TableModel = {
        id: tid, page, rect: { x: xs[0], y: ys[rows], w: totalW, h: rows * rowH },
        xs, ys, cells, ruleOps: [], ruleColor: [0.25, 0.25, 0.25], headerRows: 1, padX: 4, padY: 3,
        confidence: 'high', created: true,
      }
      return { ...d, els, order, tables: [...(d.tables ?? []), tbl] }
    })
    if (tid) { this.selection = { kind: 'table', id: tid }; this.emit() }
    return tid || null
  }

  deleteTable(id: string) {
    const ok = this.commit('Delete table', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t) return d
      const els = { ...d.els }
      for (const cell of t.cells) for (const eid of cell.elIds) if (els[eid]) els[eid] = { ...els[eid], deleted: true }
      const tables = t.created
        ? (d.tables ?? []).filter((x) => x.id !== id)
        : (d.tables ?? []).map((x) => (x.id === id ? { ...x, deleted: true } : x))
      return { ...d, els, tables }
    })
    if (ok && this.selection?.kind === 'table' && this.selection.id === id) { this.selection = null; this.emit() }
    return ok
  }

  addTableRow(id: string) {
    return this.commit('Add table row', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t) return d
      const r = t.ys.length - 1
      const heights = t.ys.slice(0, -1).map((y, i) => y - t.ys[i + 1]).filter((h) => h >= 12)
      const bodyHeights = heights.slice(t.headerRows)
      const refHeights = bodyHeights.length ? bodyHeights : heights
      const sortedH = [...refHeights].sort((a, b) => a - b)
      const rowH = Math.max(16, sortedH.length ? sortedH[Math.floor(sortedH.length / 2)] : 22)
      const newY = +(t.ys[r] - rowH).toFixed(2)
      const ys = [...t.ys, newY]
      const els = { ...d.els }, order = d.order.slice(), cells = t.cells.slice()
      const refRow = r > t.headerRows ? r - 1 : Math.max(0, r - 1)
      for (let c = 0; c < t.xs.length - 1; c++) {
        const eid = `${t.id}_r${r}_${Date.now().toString(36)}c${c}`
        const smp = this.sampleCell(d, t, refRow, c)
        const sEl = smp ? { ...smp.el, style: { ...smp.el.style, bold: refRow >= t.headerRows ? smp.el.style.bold : false } } : null
        els[eid] = this.makeCellEl(eid, t.page, t.xs[c], t.ys[r], t.xs[c + 1] - t.xs[c], 'Cell', false, !!t.created, sEl, smp?.top)
        order.push(eid)
        cells.push({ r, c, elIds: [eid], rect: { x: t.xs[c], y: newY, w: t.xs[c + 1] - t.xs[c], h: rowH } })
      }
      const nt: TableModel = {
        ...t, ys, cells, rect: { ...t.rect, y: newY, h: t.ys[0] - newY }, dirty: true,
        origBottom: t.origBottom ?? t.ys[t.ys.length - 1],
      }
      return { ...d, els, order, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  removeTableRow(id: string) {
    const t = this.doc.tables?.find((x) => x.id === id && !x.deleted)
    return t ? this.removeTableRowAt(id, t.ys.length - 2) : false
  }

  removeTableRowAt(id: string, rowIdx: number) {
    return this.commit('Remove table row', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t || t.ys.length <= 2 || rowIdx < 0 || rowIdx >= t.ys.length - 1) return d
      const dh = t.ys[rowIdx] - t.ys[rowIdx + 1]
      const els = { ...d.els }
      const cells: TableModel['cells'] = []
      for (const cell of t.cells) {
        if (cell.r === rowIdx) {
          for (const eid of cell.elIds) if (els[eid]) els[eid] = { ...els[eid], deleted: true }
        } else if (cell.r > rowIdx) {
          for (const eid of cell.elIds) {
            const e = els[eid]
            if (e) els[eid] = { ...e, baseline: e.baseline + dh, origBaseline: e.origBaseline + dh, origBox: { ...e.origBox, y: e.origBox.y + dh } }
          }
          cells.push({ ...cell, r: cell.r - 1, rect: { ...cell.rect, y: cell.rect.y + dh } })
        } else {
          cells.push(cell)
        }
      }
      const ys = t.ys.filter((_, i) => i !== rowIdx + 1).map((y, i) => (i > rowIdx ? +(y + dh).toFixed(2) : y))
      const bot = ys[ys.length - 1]
      const fills = t.fills?.filter((f) => f.rowIdx !== rowIdx).map((f) => (f.rowIdx > rowIdx ? { ...f, rowIdx: f.rowIdx - 1, y0: f.y0 + dh, y1: f.y1 + dh } : f))
      const mergedRows = t.mergedRows?.filter((r) => r !== rowIdx).map((r) => (r > rowIdx ? r - 1 : r))
      const nt: TableModel = { ...t, ys, cells, fills, mergedRows, rect: { ...t.rect, y: bot, h: ys[0] - bot }, dirty: true }
      return { ...d, els, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  addTableCol(id: string) {
    return this.commit('Add table column', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t) return d
      const pm = d.pages[t.page], c = t.xs.length - 1
      const widths = t.xs.slice(0, -1).map((x, i) => t.xs[i + 1] - x)
      const lastW = widths[widths.length - 1] ?? 60
      const x0 = t.xs[0]
      const maxRight = pm.x0 + pm.width - 24
      const curW = t.xs[c] - x0
      const maxTableW = Math.max(curW, maxRight - x0)
      // If there's room on the right, append at the neighbor column's width; otherwise scale all columns to fit inside page margins.
      const scale = curW + lastW <= maxTableW ? 1 : maxTableW / (curW + lastW)
      const newXs = t.xs.map((x) => +(x0 + (x - x0) * scale).toFixed(2))
      const colW = +(lastW * scale).toFixed(2)
      if (colW < 20) return d
      const newRight = +(newXs[c] + colW).toFixed(2)
      const xs = [...newXs, newRight]

      const els = { ...d.els }, order = d.order.slice()
      const cells: TableModel['cells'] = t.cells.map((cell) => {
        if (scale < 1) {
          const [cL, cR] = this.cellSpan(t, cell, els)
          const oldL = t.xs[cL] + t.padX, oldR = t.xs[cR] - t.padX
          const newL = xs[cL] + t.padX, newR = xs[cR] - t.padX
          const newW = Math.max(12, newR - newL)
          for (const eid of cell.elIds) {
            const e = els[eid]
            if (!e) continue
            const tw = this.m.width(e.text, e.style)
            const rightGap = oldR - (e.x + tw), leftGap = e.x - oldL
            const nx = cR - cL > 1
              ? Math.max(newL, Math.min(newR - Math.min(tw, newW), x0 + (e.x - x0) * scale))
              : rightGap < leftGap && rightGap <= 14
                ? Math.max(newL, newR - Math.max(0, rightGap) - Math.min(tw, newW))
                : Math.max(newL, Math.min(newR - Math.min(tw, newW), newL + Math.max(0, leftGap) * scale))
            const nx2 = +nx.toFixed(2)
            els[eid] = {
              ...e, x: nx2, origX: nx2, maxW: +newW.toFixed(2), wrap: tw > newW ? true : e.wrap,
              origBox: { ...e.origBox, x: nx2, w: Math.min(e.origBox.w, newW) },
              box: { x: +newL.toFixed(2), w: +newW.toFixed(2) },
            }
          }
        }
        return { ...cell, rect: { ...cell.rect, x: xs[cell.c], w: xs[cell.c + 1] - xs[cell.c] } }
      })

      for (let r = 0; r < t.ys.length - 1; r++) {
        const eid = `${t.id}_r${r}c${c}_${Date.now().toString(36)}`
        const smp = this.sampleCell(d, t, r, Math.max(0, c - 1))
        els[eid] = this.makeCellEl(eid, t.page, xs[c], t.ys[r], colW, r === 0 ? `Header ${c + 1}` : 'Cell', r === 0, !!t.created, smp?.el, smp?.top)
        order.push(eid)
        cells.push({ r, c, elIds: [eid], rect: { x: xs[c], y: t.ys[r + 1], w: colW, h: t.ys[r] - t.ys[r + 1] } })
      }
      const fills = t.fills?.map((f) => ({
        ...f,
        x0: +(x0 + (f.x0 - x0) * scale).toFixed(2),
        x1: Math.abs(f.x1 - t.xs[c]) < 6 ? newRight : +(x0 + (f.x1 - x0) * scale).toFixed(2),
      }))
      const nt: TableModel = { ...t, xs, cells, fills, rect: { ...t.rect, w: newRight - x0 }, dirty: true }
      return { ...d, els, order, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  private cellSpan(t: TableModel, cell: TableModel['cells'][number], els: Record<string, TextElement>): [number, number] {
    const cols = t.xs.length - 1
    let cL = cell.c, cR = cell.c + 1
    const spansCols = (t.mergedRows ?? []).includes(cell.r) || cell.r < t.headerRows || cell.elIds.some((id) => {
      const e = els[id]
      return !!e && (e.origBox.x < t.xs[cell.c] + 1 || e.origBox.x + e.origBox.w > t.xs[cell.c + 1] - 1)
    })
    if (!spansCols) return [cL, cR]
    const hasText = (col: number) => (t.cells.find((x) => x.r === cell.r && x.c === col)?.elIds ?? []).some((id) => els[id] && !els[id].deleted)
    while (cL > 0 && !hasText(cL - 1)) cL--
    while (cR < cols && !hasText(cR)) cR++
    return [cL, cR]
  }

  removeTableCol(id: string) {
    const t = this.doc.tables?.find((x) => x.id === id && !x.deleted)
    return t ? this.removeTableColAt(id, t.xs.length - 2) : false
  }

  resizeTable(id: string, rect: Rect, targetPage?: number) {
    if (rect.w < 40 || rect.h < 24) return false
    return this.commit('Move or resize table', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t) return d
      const nextPage = targetPage != null && d.pages[targetPage] ? targetPage : t.page
      const movedPage = nextPage !== t.page
      const pm = d.pages[nextPage]
      const cols = t.xs.length - 1, rows = t.ys.length - 1
      const oldW = Math.max(1, t.xs[cols] - t.xs[0]), oldH = Math.max(1, t.ys[0] - t.ys[rows])
      const targetW = Math.min(movedPage ? pm.width - 16 : Infinity, Math.max(cols * 20, rect.w))
      const targetH = Math.min(movedPage ? pm.height - 16 : Infinity, Math.max(rows * 14, rect.h))
      const rx = movedPage ? Math.max(pm.x0 + 8, Math.min(pm.x0 + pm.width - 8 - targetW, rect.x)) : rect.x
      const ry = movedPage ? Math.max(pm.y0 + 8, Math.min(pm.y0 + pm.height - 8 - targetH, rect.y)) : rect.y
      const sx = targetW / oldW, sy = targetH / oldH
      const topY = +(ry + targetH).toFixed(2)
      const movedY = movedPage || Math.abs(topY - t.ys[0]) > 2
      const xs = t.xs.map((x) => +(rx + (x - t.xs[0]) * sx).toFixed(2))
      const ys = t.ys.map((y) => +(topY - (t.ys[0] - y) * sy).toFixed(2))
      const els = { ...d.els }
      const cells = t.cells.map((cell) => {
        const [cL, cR] = this.cellSpan(t, cell, els)
        const colL = xs[cL] + t.padX, colR = xs[cR] - t.padX
        const newW = Math.max(12, colR - colL)
        const dy = (ys[cell.r] - t.ys[cell.r])
        for (const eid of cell.elIds) {
          const e = els[eid]
          if (!e) continue
          const nx = +(xs[cL] + (e.x - t.xs[cL]) * sx).toFixed(2)
          const bl = +(e.baseline + dy).toFixed(2)
          const tw = this.m.width(e.text, e.style)
          els[eid] = {
            ...e, page: nextPage, origPage: e.origPage ?? e.page,
            x: nx, origX: nx, baseline: bl, origBaseline: bl,
            maxW: +newW.toFixed(2), wrap: tw > newW ? true : e.wrap,
            origBox: { ...e.origBox, x: nx, y: +(e.origBox.y + dy).toFixed(2), w: Math.min(e.origBox.w, newW) },
            box: { x: +colL.toFixed(2), w: +newW.toFixed(2) },
          }
        }
        return { ...cell, rect: { x: xs[cell.c], y: ys[cell.r + 1], w: xs[cell.c + 1] - xs[cell.c], h: ys[cell.r] - ys[cell.r + 1] } }
      })
      const fills = t.fills?.map((f) => ({
        ...f,
        x0: +(rx + (f.x0 - t.xs[0]) * sx).toFixed(2),
        x1: +(rx + (f.x1 - t.xs[0]) * sx).toFixed(2),
        y0: +(topY - (t.ys[0] - f.y0) * sy).toFixed(2),
        y1: +(topY - (t.ys[0] - f.y1) * sy).toFixed(2),
      }))
      const nt: TableModel = {
        ...t, page: nextPage, origPage: t.origPage ?? t.page,
        xs, ys, cells, fills, dirty: true,
        origBottom: movedY ? ys[rows] : (t.origBottom ?? t.ys[rows]),
        rect: { x: xs[0], y: ys[rows], w: xs[cols] - xs[0], h: ys[0] - ys[rows] },
      }
      return { ...d, els, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  setTableColors(id: string, patch: { ruleColor?: RGB; headerFill?: RGB }) {
    return this.commit('Change table colour', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t) return d
      let fills = t.fills ?? []
      if (patch.headerFill) {
        const hasR0 = fills.some((f) => f.rowIdx === 0)
        fills = hasR0
          ? fills.map((f) => (f.rowIdx === 0 ? { ...f, color: patch.headerFill! } : f))
          : [{ rowIdx: 0, x0: t.xs[0], x1: t.xs[t.xs.length - 1], y0: t.ys[1], y1: t.ys[0], color: patch.headerFill!, ops: [], translatable: false, from: 0, span: 0 }, ...fills]
      }
      const nt: TableModel = { ...t, ...(patch.ruleColor ? { ruleColor: patch.ruleColor } : {}), fills, dirty: true }
      return { ...d, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  removeTableColAt(id: string, colIdx: number) {
    return this.commit('Remove table column', (d) => {
      const t = (d.tables ?? []).find((x) => x.id === id && !x.deleted)
      if (!t || t.xs.length <= 2 || colIdx < 0 || colIdx >= t.xs.length - 1) return d
      const dw = t.xs[colIdx + 1] - t.xs[colIdx]
      const els = { ...d.els }
      const cells: TableModel['cells'] = []
      for (const cell of t.cells) {
        if (cell.c === colIdx) {
          for (const eid of cell.elIds) if (els[eid]) els[eid] = { ...els[eid], deleted: true }
        } else if (cell.c > colIdx) {
          for (const eid of cell.elIds) {
            const e = els[eid]
            if (e) els[eid] = { ...e, x: e.x - dw, origX: e.origX - dw, origBox: { ...e.origBox, x: e.origBox.x - dw }, ...(e.box ? { box: { ...e.box, x: e.box.x - dw } } : {}) }
          }
          cells.push({ ...cell, c: cell.c - 1, rect: { ...cell.rect, x: cell.rect.x - dw } })
        } else {
          cells.push(cell)
        }
      }
      const xs = t.xs.filter((_, i) => i !== colIdx + 1).map((x, i) => (i > colIdx ? +(x - dw).toFixed(2) : x))
      const newRight = xs[xs.length - 1]
      const cutX = t.xs[colIdx]
      const fills = t.fills?.map((f) => ({
        ...f,
        x0: f.x0 > cutX ? Math.max(xs[0], +(f.x0 - dw).toFixed(2)) : f.x0,
        x1: Math.min(newRight, f.x1 > cutX ? +(f.x1 - dw).toFixed(2) : f.x1),
      }))
      const nt: TableModel = { ...t, xs, cells, fills, rect: { ...t.rect, w: newRight - xs[0] }, dirty: true }
      return { ...d, els, tables: (d.tables ?? []).map((x) => (x.id === id ? nt : x)) }
    })
  }

  addImage(page: number, rect: Rect, asset: ImageAsset, replacedObjectId?: string) {
    if (rect.w < 2 || rect.h < 2) return null
    let id = ''
    this.commit(replacedObjectId ? 'Replace image' : 'Add image', (d) => {
      const list = d.addedImages ?? []
      const assetId = `ast_${Date.now().toString(36)}_${Object.keys(d.assets ?? {}).length}`
      id = `img_${Date.now().toString(36)}_${list.length}`
      const removed = replacedObjectId ? [...new Set([...(d.removedObjects ?? []), replacedObjectId])] : d.removedObjects
      return {
        ...d,
        assets: { ...(d.assets ?? {}), [assetId]: asset },
        addedImages: [...list, { id, page, rect, assetId, ...(replacedObjectId ? { replacedObjectId } : {}) }],
        ...(removed ? { removedObjects: removed } : {}),
      }
    })
    if (id) { this.selection = { kind: 'image', id }; this.emit() }
    return id || null
  }

  updateImageRect(id: string, rect: Rect, targetPage?: number) {
    if (rect.w < 4 || rect.h < 4) return false
    return this.commit('Move or resize image', (d) => {
      const im = (d.addedImages ?? []).find((x) => x.id === id)
      if (!im) return d
      const nextPage = targetPage != null && d.pages[targetPage] ? targetPage : im.page
      const pm = d.pages[nextPage]
      const r = nextPage !== im.page
        ? { ...rect, x: Math.max(pm.x0 + 8, Math.min(pm.x0 + pm.width - 8 - rect.w, rect.x)), y: Math.max(pm.y0 + 8, Math.min(pm.y0 + pm.height - 8 - rect.h, rect.y)) }
        : rect
      return { ...d, addedImages: (d.addedImages ?? []).map((x) => (x.id === id ? { ...x, page: nextPage, rect: r } : x)) }
    })
  }

  replaceImageAsset(id: string, asset: ImageAsset) {
    return this.commit('Replace image', (d) => {
      const im = (d.addedImages ?? []).find((x) => x.id === id)
      if (!im) return d
      const assetId = `ast_${Date.now().toString(36)}_${Object.keys(d.assets ?? {}).length}`
      const scale = Math.min(im.rect.w / asset.w, im.rect.h / asset.h)
      const w = Math.max(8, asset.w * scale), h = Math.max(8, asset.h * scale)
      const rect = { x: im.rect.x + (im.rect.w - w) / 2, y: im.rect.y + (im.rect.h - h) / 2, w, h }
      return {
        ...d,
        assets: { ...(d.assets ?? {}), [assetId]: asset },
        addedImages: (d.addedImages ?? []).map((x) => (x.id === id ? { ...x, assetId, rect } : x)),
      }
    })
  }

  removeImage(id: string) {
    const ok = this.commit('Delete image', (d) => {
      const target = (d.addedImages ?? []).find((im) => im.id === id)
      if (!target) return d
      const next = (d.addedImages ?? []).filter((im) => im.id !== id)
      const removed = target.replacedObjectId ? (d.removedObjects ?? []).filter((x) => x !== target.replacedObjectId) : d.removedObjects
      return { ...d, addedImages: next, ...(removed ? { removedObjects: removed } : {}) }
    })
    if (ok && this.selection?.kind === 'image' && this.selection.id === id) { this.selection = null; this.emit() }
    return ok
  }

  removePdfImage(objId: string) {
    const ok = this.commit('Delete PDF image', (d) => {
      const cur = d.removedObjects ?? []
      if (cur.includes(objId)) return d
      return { ...d, removedObjects: [...cur, objId] }
    })
    if (ok && this.selection?.kind === 'pdfimg' && this.selection.id === objId) { this.selection = null; this.emit() }
    return ok
  }

  updatePdfImageRect(objId: string, rect: Rect, targetPage?: number) {
    if (rect.w < 4 || rect.h < 4) return false
    return this.commit('Move or resize PDF image', (d) => {
      const o = (d.objects ?? []).find((x) => x.id === objId)
      if (!o) return d
      const nextPage = targetPage != null && d.pages[targetPage] ? targetPage : (d.objectPages?.[objId] ?? o.page)
      const pm = d.pages[nextPage]
      const r = nextPage !== (d.objectPages?.[objId] ?? o.page)
        ? { ...rect, x: Math.max(pm.x0 + 8, Math.min(pm.x0 + pm.width - 8 - rect.w, rect.x)), y: Math.max(pm.y0 + 8, Math.min(pm.y0 + pm.height - 8 - rect.h, rect.y)) }
        : rect
      return {
        ...d,
        objectRects: { ...(d.objectRects ?? {}), [objId]: r },
        objectPages: { ...(d.objectPages ?? {}), [objId]: nextPage },
      }
    })
  }

  replacePdfImage(objId: string, asset: ImageAsset) {
    const o = this.doc.objects?.find((x) => x.id === objId)
    if (!o) return null
    const base = this.doc.objectRects?.[objId] ?? o.rect
    const page = this.doc.objectPages?.[objId] ?? o.page
    const scale = Math.min(base.w / asset.w, base.h / asset.h)
    const w = Math.max(8, asset.w * scale), h = Math.max(8, asset.h * scale)
    const rect = { x: base.x + (base.w - w) / 2, y: base.y + (base.h - h) / 2, w, h }
    return this.addImage(page, rect, asset, objId)
  }

  updateImageRotation(id: string, deg: number) {
    const rot = ((Math.round(deg) % 360) + 360) % 360
    return this.commit('Rotate image', (d) => {
      const im = (d.addedImages ?? []).find((x) => x.id === id)
      if (!im || (im.rotate ?? 0) === rot) return d
      return { ...d, addedImages: (d.addedImages ?? []).map((x) => (x.id === id ? { ...x, rotate: rot || undefined } : x)) }
    })
  }

  updatePdfImageRotation(objId: string, deg: number) {
    const rot = ((Math.round(deg) % 360) + 360) % 360
    return this.commit('Rotate PDF image', (d) => {
      if (!(d.objects ?? []).some((o) => o.id === objId) || (d.objectRotations?.[objId] ?? 0) === rot) return d
      return { ...d, objectRotations: { ...(d.objectRotations ?? {}), [objId]: rot } }
    })
  }

  updateRedactionRect(id: string, rect: Rect, targetPage?: number) {
    if (rect.w < 4 || rect.h < 4) return false
    return this.commit('Move or resize redaction', (d) => {
      const r = (d.redactions ?? []).find((x) => x.id === id)
      if (!r) return d
      const nextPage = targetPage != null && d.pages[targetPage] ? targetPage : r.page
      const pm = d.pages[nextPage]
      const nr = nextPage !== r.page
        ? { ...rect, x: Math.max(pm.x0 + 4, Math.min(pm.x0 + pm.width - 4 - rect.w, rect.x)), y: Math.max(pm.y0 + 4, Math.min(pm.y0 + pm.height - 4 - rect.h, rect.y)) }
        : rect
      return { ...d, redactions: (d.redactions ?? []).map((x) => (x.id === id ? { ...x, page: nextPage, rect: nr } : x)) }
    })
  }

  addRedaction(page: number, rect: Rect, fill: RedactFill = 'black') {
    if (rect.w < 2 || rect.h < 2) return null
    let id = ''
    this.commit('Add redaction', (d) => {
      const list = d.redactions ?? []
      id = `red_${Date.now().toString(36)}_${list.length}`
      return { ...d, redactions: [...list, { id, page, rect, fill }] }
    })
    if (id) { this.selection = { kind: 'redact', id }; this.emit() }
    return id || null
  }

  removeRedaction(id: string) {
    const ok = this.commit('Remove redaction', (d) => {
      const next = (d.redactions ?? []).filter((r) => r.id !== id)
      return next.length === (d.redactions?.length ?? 0) ? d : { ...d, redactions: next }
    })
    if (ok && this.selection?.kind === 'redact' && this.selection.id === id) { this.selection = null; this.emit() }
    return ok
  }

  setRedactionFill(id: string, fill: RedactFill) {
    return this.commit('Change redaction colour', (d) => {
      const list = d.redactions ?? []
      if (!list.some((r) => r.id === id && r.fill !== fill)) return d
      return { ...d, redactions: list.map((r) => (r.id === id ? { ...r, fill } : r)) }
    })
  }

  setObjectFlow(id: string, flow: 'inline' | 'anchored' | 'pinned') {
    return this.commit(`Set object flow to ${flow}`, (d) => {
      const objs = (d.objects ?? []).map((o) => (o.id === id ? { ...o, flow } : o))
      return { ...d, objects: objs }
    })
  }

  pinObject(id: string) {
    return this.setObjectFlow(id, 'pinned')
  }

  confirmTable(id: string) {
    return this.commit('Confirm table', (d) => {
      const tables = (d.tables ?? []).map((t) => (t.id === id ? { ...t, confidence: 'high' as const } : t))
      return { ...d, tables }
    })
  }

  splitTableAt(id: string, rowIndex: number) {
    return this.commit(`Split table at row ${rowIndex + 1}`, (d) => {
      const t = (d.tables ?? []).find((tbl) => tbl.id === id)
      if (!t || rowIndex <= 0 || rowIndex >= t.ys.length - 1) return d
      const splitY = t.ys[rowIndex]
      const t1: typeof t = {
        ...t,
        id: `${t.id}_a`,
        rect: { ...t.rect, y: splitY, h: t.rect.y + t.rect.h - splitY },
        ys: t.ys.slice(0, rowIndex + 1),
        cells: t.cells.filter((c) => c.r < rowIndex)
      }
      const t2: typeof t = {
        ...t,
        id: `${t.id}_b`,
        rect: { ...t.rect, h: splitY - t.rect.y },
        ys: t.ys.slice(rowIndex),
        cells: t.cells.filter((c) => c.r >= rowIndex).map((c) => ({ ...c, r: c.r - rowIndex }))
      }
      const tables = (d.tables ?? []).filter((tbl) => tbl.id !== id).concat([t1, t2])
      return { ...d, tables }
    })
  }
}
export type IssueReport = { byId: Record<string, Issue[]>; all: Issue[]; flow: string[]; pageCount: number }

export function flowOverlays(doc: DocState, res: CascadeResult): { pages: Array<Array<{ key: string; id: string; kind: 'el'; rect: Rect; locked: boolean; changed: boolean }>>; pageCount: number } {
  const pages: Array<Array<{ key: string; id: string; kind: 'el'; rect: Rect; locked: boolean; changed: boolean }>> =
    res.pageBox.map(() => [])
  for (const id of doc.order) {
    const e = doc.els[id]; if (e.deleted) continue
    const sh = res.shifts.get(id)
    const rect = res.rects.get(id) ?? e.origBox
    pages[sh?.page ?? e.page]?.push({ key: id, id, kind: 'el', rect, locked: !!e.locked && !e.cover && !e.created, changed: isChanged(e) })
  }
  return { pages, pageCount: res.pageCount }
}
