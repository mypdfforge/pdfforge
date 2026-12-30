import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore, useCallback } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { TopBar, FormatBar } from './Toolbar.jsx'
import Inspector from './Inspector.jsx'
import { ExportDialog, FindDialog, VersionsDialog, Modal } from './Dialogs.jsx'
import { rectToCss, cssToPdf } from '../core/geometry.ts'
import { flowedGrid } from '../core/table.ts'
import { wrapText } from '../core/layout.ts'
import { saveDoc, addVersion, isStorageError } from '../core/projects.ts'
import { FONT_CSS, hex, sampleBackground, canCoverLocked } from '../ui-util.js'
import { samplePdfPageRectColors } from '../../utils/colorSample.js'
import { isScannedDoc } from '../../features/find-replace/findReplaceEngine.js'

const useStore = (s) => useSyncExternalStore(s.subscribe, s.getVersion)
const _imgUrlCache = new WeakMap()
const assetDataUrl = (a) => {
  if (!a?.bytes) return null
  if (_imgUrlCache.has(a.bytes)) return _imgUrlCache.get(a.bytes)
  let b = ''; for (let i = 0; i < a.bytes.length; i++) b += String.fromCharCode(a.bytes[i])
  const u = `data:${a.mime};base64,${btoa(b)}`; _imgUrlCache.set(a.bytes, u); return u
}

function useVisible(ref, margin = '200px') {
  const [v, setV] = useState(false)
  useEffect(() => {
    const el = ref.current; if (!el) return
    if (typeof IntersectionObserver === 'undefined') { setV(true); return }
    const io = new IntersectionObserver(([e]) => setV(e.isIntersecting), { rootMargin: margin })
    io.observe(el); return () => io.disconnect()
  }, [ref, margin])
  return v
}

const sameRunStyle = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function applySpanCss(el, s, zoom) {
  el.style.fontFamily = FONT_CSS[s.family]
  el.style.fontSize = `${s.size * zoom}px`
  el.style.fontWeight = s.bold ? '700' : '400'
  el.style.fontStyle = s.italic ? 'italic' : 'normal'
  el.style.color = hex(s.color)
  el.style.backgroundColor = s.highlight ? hex(s.highlight) : ''
  el.style.letterSpacing = `${s.charSpacing * zoom}px`
  el.style.textDecoration = [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' ') || 'none'
}

function renderRuns(root, runs, zoom) {
  root.textContent = ''
  const list = runs.length ? runs : [{ text: '', style: null }]
  for (const r of list) {
    const sp = document.createElement('span')
    if (r.style) { sp.dataset.st = JSON.stringify(r.style); applySpanCss(sp, r.style, zoom) }
    sp.textContent = r.text
    root.appendChild(sp)
  }
}

function domToRuns(root, baseStyle) {
  const out = []
  const push = (text, style) => {
    if (!text) return
    const prev = out[out.length - 1]
    if (prev && sameRunStyle(prev.style, style)) prev.text += text
    else out.push({ text, style })
  }
  const walk = (node, st) => {
    for (const ch of node.childNodes) {
      if (ch.nodeType === 3) push(ch.nodeValue || '', st)
      else if (ch.nodeType === 1) {
        if (ch.tagName === 'BR') { push('\n', st); continue }
        let nst = st
        try { if (ch.dataset?.st) nst = JSON.parse(ch.dataset.st) } catch {}
        if ((ch.tagName === 'DIV' || ch.tagName === 'P') && out.length) push('\n', st)
        walk(ch, nst)
      }
    }
  }
  walk(root, baseStyle)
  return out.length ? out : [{ text: '', style: baseStyle }]
}

function textNodesOf(root) {
  const nodes = []
  const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) nodes.push(c); else walk(c) } }
  walk(root)
  return nodes
}

function getSelOffsets(root) {
  const sel = window.getSelection()
  if (!sel || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null
  const nodes = textNodesOf(root)
  const posOf = (container, offset) => {
    if (container.nodeType === 3) {
      let p = 0
      for (const n of nodes) { if (n === container) return p + offset; p += n.length }
      return p
    }
    let p = 0
    for (let i = 0; i < offset; i++) {
      const ch = container.childNodes[i]
      if (!ch) break
      if (ch.nodeType === 3) p += ch.length
      else for (const tn of textNodesOf(ch)) p += tn.length
    }
    return p
  }
  const a = posOf(r.startContainer, r.startOffset), b = posOf(r.endContainer, r.endOffset)
  return [Math.min(a, b), Math.max(a, b)]
}

function setSelOffsets(root, start, end) {
  const sel = window.getSelection()
  if (!sel) return
  const nodes = textNodesOf(root)
  const r = document.createRange()
  if (!nodes.length) { r.setStart(root, 0); r.setEnd(root, 0); sel.removeAllRanges(); sel.addRange(r); return }
  const find = (target) => {
    let p = 0
    for (const n of nodes) {
      if (target <= p + n.length) return [n, target - p]
      p += n.length
    }
    const last = nodes[nodes.length - 1]
    return [last, last.length]
  }
  const [sn, so] = find(Math.max(0, start)), [en, eo] = find(Math.max(0, end))
  r.setStart(sn, so); r.setEnd(en, eo)
  sel.removeAllRanges(); sel.addRange(r)
}

function sliceRuns(runs, start, end, patch) {
  const out = []
  let pos = 0
  const push = (text, style) => {
    if (!text) return
    const prev = out[out.length - 1]
    if (prev && sameRunStyle(prev.style, style)) prev.text += text
    else out.push({ text, style })
  }
  for (const r of runs) {
    const len = r.text.length, rEnd = pos + len
    if (rEnd <= start || pos >= end) push(r.text, r.style)
    else {
      if (pos < start) push(r.text.slice(0, start - pos), r.style)
      push(r.text.slice(Math.max(0, start - pos), Math.min(len, end - pos)), { ...r.style, ...patch })
      if (rEnd > end) push(r.text.slice(end - pos), r.style)
    }
    pos = rEnd
  }
  return out
}

function styleAtOffset(runs, pos, fallback) {
  let p = 0
  for (const r of runs) {
    if (pos <= p + r.text.length) return r.style
    p += r.text.length
  }
  return runs[runs.length - 1]?.style ?? fallback
}

function TextEditor({ store, doc, target, rect, pageBox, zoom, editBg, onDone, editorApiRef, onActiveStyle }) {
  const isBlock = target.kind === 'block'
  const obj = isBlock ? doc.blocks.find((b) => b.id === target.id) : doc.els[target.id]
  const orig = isBlock
    ? store.doc.blocks?.find((b) => b.id === target.id)?.text
    : store.doc.els[target.id]?.text
  const initText = orig ?? obj.text
  const [liveRuns, setLiveRuns] = useState(() => [{ text: initText, style: obj.style }])
  const ref = useRef(null), done = useRef(false)
  const styleRef = useRef(obj.style), selRef = useRef([initText.length, initText.length])
  styleRef.current = obj.style

  useEffect(() => {
    done.current = false
    const runs = [{ text: initText, style: obj.style }]
    setLiveRuns(runs)
    const el = ref.current
    if (el) {
      renderRuns(el, runs, zoom)
      el.focus()
      const selStart = obj.created && obj.originalText === '' && initText === 'New text' ? 0 : initText.length
      setSelOffsets(el, selStart, initText.length)
      selRef.current = [selStart, initText.length]
      onActiveStyle?.(obj.style)
    }
  }, [target.id])

  useEffect(() => {
    const el = ref.current
    if (el) {
      const off = getSelOffsets(el)
      renderRuns(el, domToRuns(el, styleRef.current), zoom)
      if (off) setSelOffsets(el, off[0], off[1])
    }
  }, [zoom])

  const syncSel = () => {
    const el = ref.current
    if (!el) return
    const off = getSelOffsets(el)
    if (off) {
      selRef.current = off
      const runs = domToRuns(el, styleRef.current)
      onActiveStyle?.(styleAtOffset(runs, off[0] < off[1] ? off[0] + 1 : off[0], styleRef.current))
    }
  }

  const onInput = () => {
    const el = ref.current
    if (!el) return
    const runs = domToRuns(el, styleRef.current)
    setLiveRuns(runs)
    syncSel()
  }

  const applyInlineStyle = useCallback((patch) => {
    const el = ref.current
    if (!el) return false
    const runs = domToRuns(el, styleRef.current)
    const [start, end] = getSelOffsets(el) ?? selRef.current
    const nextRuns = start < end
      ? sliceRuns(runs, start, end, patch)
      : runs.map((r) => ({ ...r, style: { ...r.style, ...patch } }))
    if (start === end) styleRef.current = { ...styleRef.current, ...patch }
    const hadFocus = document.activeElement === el
    renderRuns(el, nextRuns, zoom)
    setLiveRuns(nextRuns)
    selRef.current = [start, end]
    onActiveStyle?.(styleAtOffset(nextRuns, start < end ? start + 1 : start, styleRef.current))
    if (hadFocus) setSelOffsets(el, start, end)
    return true
  }, [zoom, onActiveStyle])

  useEffect(() => {
    if (!editorApiRef) return
    editorApiRef.current = { applyStyle: applyInlineStyle }
    return () => { editorApiRef.current = null }
  }, [editorApiRef, applyInlineStyle])

  const commit = useCallback(() => {
    if (done.current) return; done.current = true
    onActiveStyle?.(null)
    const el = ref.current
    const runs = el ? domToRuns(el, styleRef.current) : liveRuns
    const full = runs.map((r) => r.text).join('')
    if (isBlock) {
      const committed = store.doc.blocks?.find((b) => b.id === target.id)?.text
      if (full !== committed) store.setBlockText(obj.id, full)
    } else {
      store.commitRuns(obj.id, runs)
    }
    onDone()
  }, [isBlock, target.id, obj.id, store, onDone, onActiveStyle, liveRuns])

  const cancel = () => { done.current = true; onActiveStyle?.(null); onDone() }
  useEffect(() => {
    const down = (e) => { if (!e.target.closest?.('.pe-edit, .pe-bar.fmt')) commit() }
    window.addEventListener('mousedown', down); return () => window.removeEventListener('mousedown', down)
  }, [commit])

  const s = obj.style
  const val = liveRuns.map((r) => r.text).join('')
  const maxRunSize = Math.max(s.size, ...liveRuns.map((r) => r.style.size))
  const useBox = !isBlock && !!obj.box && (s.align !== 'left' || s.align !== obj.originalStyle?.align)
  const boxRect = useBox ? { ...rect, x: obj.box.x + (obj.x - obj.origX), w: Math.max(obj.box.w, rect.w) } : rect
  const css = rectToCss(pageBox, zoom, boxRect)
  const wrap = isBlock || obj.wrap || !!doc.flow?.enabled
  const regionW = (isBlock ? obj.width : (useBox ? Math.max(obj.box.w, rect.w) : Math.max(obj.maxW, rect.w))) * zoom

  const lineCount = useMemo(() => {
    if (!wrap) return val.split('\n').length
    return wrapText(val, Math.max(10, regionW / zoom), { ...s, size: maxRunSize }, store.m).length
  }, [val, wrap, regionW, zoom, s, maxRunSize, store.m])
  const lh = maxRunSize * zoom * s.lineHeight
  const width = wrap ? regionW : Math.max(regionW, css.width + 24)
  const measure = useMemo(() => {
    let w = 0, curW = 0
    for (const r of liveRuns) {
      for (const part of r.text.split('\n')) {
        curW += store.m.width(part, r.style)
        w = Math.max(w, curW)
      }
      if (r.text.includes('\n')) curW = 0
    }
    return w
  }, [liveRuns, store.m])
  const over = !wrap && !isBlock && measure > obj.maxW + 0.5

  return (
    <>
      <div ref={ref} contentEditable suppressContentEditableWarning role="textbox" aria-multiline={wrap}
        className={`pe-edit${wrap ? ' wrap' : ''}`} aria-label="Edit text" data-testid="text-editor"
        onInput={onInput} onKeyUp={syncSel} onMouseUp={syncSel}
        onBlur={(e) => { if (!e.relatedTarget?.closest?.('.pe-bar.fmt')) commit() }}
        onPaste={(e) => {
          e.preventDefault()
          const t = e.clipboardData?.getData('text/plain') || ''
          document.execCommand('insertText', false, t)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          const k = e.key.toLowerCase()
          if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u'].includes(k)) {
            e.preventDefault()
            const active = styleAtOffset(domToRuns(ref.current, styleRef.current), selRef.current[0] < selRef.current[1] ? selRef.current[0] + 1 : selRef.current[0], styleRef.current)
            applyInlineStyle(k === 'b' ? { bold: !active.bold } : k === 'i' ? { italic: !active.italic } : { underline: !active.underline })
          } else if (e.key === 'Escape') cancel()
          else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit() }
          else if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); document.execCommand('insertText', false, '\n') }
        }}
        style={{ left: css.left - 2, top: css.top - 2, width, minHeight: Math.max(css.height, lineCount * lh) + 4, backgroundColor: obj.cover ? hex(obj.cover) : editBg || ((0.2126 * s.color[0] + 0.7152 * s.color[1] + 0.0722 * s.color[2]) > 0.65 ? '#1e293b' : undefined), fontFamily: FONT_CSS[s.family], fontSize: s.size * zoom, lineHeight: `${lh}px`, whiteSpace: wrap ? 'pre-wrap' : 'pre', tabSize: 4, textAlign: s.align === 'justify' ? 'left' : s.align }} />
      <div className={`pe-hint${over ? ' bad' : ''}`} style={{ left: css.left, top: css.top + Math.max(css.height, lineCount * lh) + 8 }}>
        {over ? `Wider than its region by ${Math.round(measure - obj.maxW)} pt: it will be flagged` : 'Select words to style · Enter to apply · Shift+Enter new line · Esc to cancel'}
      </div>
    </>
  )
}

function PageView({ session, store, doc, index, zoom, boxOf, overlays, issues, lanes, editing, setEditing, tool, setTool, redactFill, tableDims, onSelectTarget, canvasRefs, notify, onCover, editorApiRef, onActiveStyle }) {
  const wrap = useRef(null), canvas = useRef(null)
  const visible = useVisible(wrap)
  const pp = session.plan().pages[index]
  const sig = session.sig(index)
  const pageBox = boxOf(index)
  const [drag, setDrag] = useState(null)
  const dragRef = useRef(null)
  dragRef.current = drag
  const [imgDrag, setImgDrag] = useState(null)
  const imgDragRef = useRef(null)
  imgDragRef.current = imgDrag
  useEffect(() => { canvasRefs.current[index] = canvas.current; return () => { delete canvasRefs.current[index] } }, [index])
  useEffect(() => {
    const c = canvas.current
    if (!visible) { if (c) { c.width = 0; c.height = 0 } return }
    const t = session.renderPage(c, index, zoom)
    return () => t.cancel()
  }, [visible, sig, zoom, session, index])
  useEffect(() => {
    if (!drag) return
    const move = (e) => {
      const r = wrap.current?.getBoundingClientRect()
      if (!r) return
      const x1 = Math.max(0, Math.min(r.width, e.clientX - r.left))
      const y1 = Math.max(0, Math.min(r.height, e.clientY - r.top))
      setDrag((d) => (d ? { ...d, x1, y1 } : null))
    }
    const up = () => {
      const d = dragRef.current
      setDrag(null)
      if (!d) return
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1)
      const y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1)
      if (x1 - x0 < 4 || y1 - y0 < 4) return
      const [px0, pyTop] = cssToPdf(pageBox, zoom, x0, y0)
      const [px1, pyBot] = cssToPdf(pageBox, zoom, x1, y1)
      store.addRedaction(index, { x: px0, y: pyBot, w: px1 - px0, h: pyTop - pyBot }, redactFill)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up) }
  }, [!!drag, pageBox, zoom, index, redactFill, store])

  useEffect(() => {
    if (!imgDrag) return
    const move = (e) => {
      const d = imgDragRef.current
      if (!d) return
      const dx = e.clientX - d.sx, dy = e.clientY - d.sy
      setImgDrag((prev) => (prev ? { ...prev, dx, dy, shift: e.shiftKey } : null))
    }
    const up = (e) => {
      const d = imgDragRef.current
      setImgDrag(null)
      if (!d || (Math.abs(d.dx) < 2 && Math.abs(d.dy) < 2)) return
      const r = d.origRect
      let next, targetPage = index
      if (d.mode === 'move') {
        const hit = document.elementsFromPoint?.(e.clientX, e.clientY).find((el) => el.dataset?.page != null)
        const tp = hit ? Number(hit.dataset.page) : index
        const targetPm = doc.pages[tp]
        if (tp !== index && targetPm && wrap.current) {
          const sr = wrap.current.getBoundingClientRect()
          const tr = hit.getBoundingClientRect()
          const sc = rectToCss(pageBox, zoom, r)
          const [px, pyTop] = cssToPdf(targetPm, zoom, sr.left + sc.left + d.dx - tr.left, sr.top + sc.top + d.dy - tr.top)
          next = { ...r, x: px, y: pyTop - r.h }
          targetPage = tp
        } else {
          const nx = Math.max(pageBox.x0 - r.w + 16, Math.min(pageBox.x0 + pageBox.width - 16, r.x + d.dx / zoom))
          const ny = Math.max(pageBox.y0 - r.h + 16, Math.min(pageBox.y0 + pageBox.height - 16, r.y - d.dy / zoom))
          next = { ...r, x: nx, y: ny }
        }
      } else {
        const w = Math.max(d.kind === 'table' ? 40 : 8, r.w + d.dx / zoom)
        const h = d.shift || d.kind === 'table' || d.kind === 'redact' ? Math.max(d.kind === 'table' ? 24 : 8, r.h + d.dy / zoom) : w * (r.h / r.w)
        next = { x: r.x, y: r.y + r.h - h, w, h }
      }
      if (d.kind === 'pdfimg') store.updatePdfImageRect(d.id, next, targetPage)
      else if (d.kind === 'table') store.resizeTable(d.id, next, targetPage)
      else if (d.kind === 'redact') store.updateRedactionRect(d.id, next, targetPage)
      else store.updateImageRect(d.id, next, targetPage)
      if (targetPage !== index) onSelectTarget({ kind: d.kind === 'image' ? 'image' : d.kind, id: d.id })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up) }
  }, [!!imgDrag, pageBox, doc.pages, index, zoom, store])

  const sel = store.selection
  const onPageDown = (e) => {
    if (tool === 'redact' && !e.target.closest('.pe-ov.redact')) {
      e.preventDefault(); e.stopPropagation()
      const r = wrap.current.getBoundingClientRect()
      const x0 = Math.max(0, Math.min(r.width, e.clientX - r.left))
      const y0 = Math.max(0, Math.min(r.height, e.clientY - r.top))
      setDrag({ x0, y0, x1: x0, y1: y0 })
      return
    }
    if (tool !== 'add' && tool !== 'table' || e.target.closest('.pe-ov')) return
    e.preventDefault()
    e.stopPropagation()
  }
  const onPageClick = (e) => {
    if (tool === 'redact') { e.stopPropagation(); return }
    if (tool === 'table') {
      e.stopPropagation()
      const r = wrap.current.getBoundingClientRect()
      const [x, y] = cssToPdf(pageBox, zoom, e.clientX - r.left, e.clientY - r.top)
      store.insertTable(Math.min(index, doc.pages.length - 1), x, y, tableDims.rows, tableDims.cols)
      setTool(null)
      return
    }
    if (tool !== 'add' || e.target.closest('.pe-ov')) return
    e.stopPropagation()
    const r = wrap.current.getBoundingClientRect()
    const [x, y] = cssToPdf(pageBox, zoom, e.clientX - r.left, e.clientY - r.top)
    const id = store.addText(Math.min(index, doc.pages.length - 1), x, y)
    const added = store.doc.els[id]
    setTool(null); setEditing({ kind: 'el', id, rect: added.origBox, page: added.page })
  }
  const items = overlays[index] || []
  const redactions = (doc.redactions || []).filter((r) => r.page === index)
  const removedObjs = new Set(doc.removedObjects || [])
  const pdfImages = (doc.objects || []).filter((o) => {
    if ((doc.objectPages?.[o.id] ?? o.page) !== index || o.kind !== 'image' || removedObjs.has(o.id)) return false
    const fullBg = o.rect.w > pageBox.width * 0.85 && o.rect.h > pageBox.height * 0.85
    return tool === 'image' || !fullBg
  })
  const addedImages = (doc.addedImages || []).filter((im) => im.page === index)
  const cascadeRes = doc.flow?.enabled ? store.cascade() : null
  const pageTables = (doc.tables || []).flatMap((t) => {
    if (t.deleted) return []
    const segs = cascadeRes ? flowedGrid(t, doc, cascadeRes) : null
    if (segs) return segs.filter((g) => g.page === index).map((g) => ({ t, rect: { x: t.xs[0], y: g.ys[g.ys.length - 1], w: t.xs[t.xs.length - 1] - t.xs[0], h: g.ys[0] - g.ys[g.ys.length - 1] } }))
    return t.page === index ? [{ t, rect: t.rect }] : []
  })
  return (
    <div ref={wrap} className={`pe-page${pp.src === null ? ' added' : ''}${tool === 'add' ? ' tool-add' : ''}${tool === 'redact' ? ' tool-redact' : ''}${tool === 'table' ? ' tool-table' : ''}${tool === 'find' ? ' tool-find' : ''}`} data-page={index} data-testid={`page-${index}`}
      style={{ width: pp.w * zoom, height: pp.h * zoom }} onPointerDown={onPageDown} onClick={onPageClick}>
      <canvas ref={canvas} aria-label={`Page ${index + 1}`} />
      {visible && doc.flow?.enabled && (lanes || []).map((l, i) => (
        <div key={i} className="pe-lane" style={{ position: 'absolute', pointerEvents: 'none', borderLeft: '1px dashed rgba(59, 130, 246, 0.25)', borderRight: '1px dashed rgba(59, 130, 246, 0.25)', left: (l.x0 - pageBox.x0) * zoom, top: 0, width: (l.x1 - l.x0) * zoom, height: '100%', zIndex: 1 }} />
      ))}
      {visible && imgDrag && (imgDrag.dx || imgDrag.dy) && (() => {
        const sc = rectToCss(pageBox, zoom, imgDrag.origRect)
        return <div className="pe-drag-src" style={{ left: sc.left, top: sc.top, width: sc.width, height: sc.height }} />
      })()}
      {visible && items.map((o) => {
        const c = rectToCss(pageBox, zoom, o.rect)
        const bad = (issues.byId[o.id] || []).some((i) => i.kind === 'overflow' || i.kind === 'collision')
        const isSel = sel && sel.kind === o.kind && sel.id === o.id
        const text = o.kind === 'block' ? doc.blocks.find((b) => b.id === o.id)?.text : doc.els[o.id]?.text
        const lockReason = o.locked ? doc.els[o.id]?.locked : null
        const open = () => lockReason ? (canCoverLocked(lockReason) ? onCover(doc.els[o.id]) : notify(lockReason)) : setEditing({ kind: o.kind, id: o.id, rect: o.rect, page: index })
        return (
          <div key={o.key} role="button" tabIndex={0} data-testid="ov" data-id={o.id} aria-label={`${o.locked ? 'Locked text' : 'Text'}: ${text}`}
            className={`pe-ov${isSel ? ' sel' : ''}${o.changed ? ' chg' : ''}${bad ? ' bad' : ''}${o.locked ? ' lock' : ''}${store.painter ? ' paint' : ''}`}
            style={{ left: c.left - 1, top: c.top - 1, width: c.width + 2, height: c.height + 2, display: editing && editing.kind === o.kind && editing.id === o.id ? 'none' : undefined }}
            title={lockReason || undefined}
            onClick={(e) => {
              e.stopPropagation()
              if (tool === 'redact' || tool === 'image' || tool === 'table' || tool === 'find') return
              if (store.painter) {
                if (lockReason) notify(lockReason)
                else store.paintOn({ kind: o.kind, id: o.id })
              } else if (tool !== 'add') {
                if (isSel) {
                  if (!store.painter) open()
                } else {
                  store.select({ kind: o.kind, id: o.id })
                }
              }
            }}
            onDoubleClick={(e) => { e.stopPropagation(); if (!store.painter && tool !== 'redact' && tool !== 'image' && tool !== 'table' && tool !== 'find') open() }}
            onKeyDown={(e) => { if (tool === 'redact' || tool === 'image' || tool === 'table' || tool === 'find') return; if (e.key === 'Enter') { e.preventDefault(); store.select({ kind: o.kind, id: o.id }); open() } else if (e.key === ' ') { e.preventDefault(); store.select({ kind: o.kind, id: o.id }) } }} />
        )
      })}
      {visible && pageTables.map(({ t, rect }) => {
        const d = imgDrag?.kind === 'table' && imgDrag.id === t.id ? imgDrag : null
        const r = d
          ? (d.mode === 'move'
            ? { ...rect, x: rect.x + d.dx / zoom, y: rect.y - d.dy / zoom }
            : (() => { const w = Math.max(40, rect.w + d.dx / zoom); const h = Math.max(24, rect.h + d.dy / zoom); return { x: rect.x, y: rect.y + rect.h - h, w, h } })())
          : rect
        const c = rectToCss(pageBox, zoom, r)
        const isSel = sel?.kind === 'table' && sel.id === t.id
        return (
          <div key={t.id} role="button" tabIndex={0} aria-label={`Table on page ${index + 1}`}
            title="Drag border to move, or click to resize, edit, or delete table"
            className={`pe-ov table${isSel ? ' sel' : ''}${d ? ' dragging' : ''}`}
            style={{ left: c.left - 5, top: c.top - 5, width: c.width + 10, height: c.height + 10 }}
            onDragStart={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.target.closest('.pe-resize-handle')) return
              e.stopPropagation(); e.preventDefault()
              onSelectTarget({ kind: 'table', id: t.id })
              setImgDrag({ kind: 'table', id: t.id, mode: 'move', origRect: rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: false })
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); store.deleteTable(t.id) } }}>
            {isSel && (
              <div className="pe-resize-handle" style={{ background: '#059669' }} title="Drag to resize table"
                onPointerDown={(e) => {
                  e.stopPropagation(); e.preventDefault()
                  setImgDrag({ kind: 'table', id: t.id, mode: 'resize', origRect: rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: true })
                }} />
            )}
          </div>
        )
      })}
      {visible && pdfImages.map((o) => {
        const baseRect = doc.objectRects?.[o.id] ?? o.rect
        const d = imgDrag?.kind === 'pdfimg' && imgDrag.id === o.id ? imgDrag : null
        const r = d
          ? (d.mode === 'move'
            ? { ...baseRect, x: baseRect.x + d.dx / zoom, y: baseRect.y - d.dy / zoom }
            : (() => { const w = Math.max(12, baseRect.w + d.dx / zoom); const h = d.shift ? Math.max(12, baseRect.h + d.dy / zoom) : w * (baseRect.h / baseRect.w); return { x: baseRect.x, y: baseRect.y + baseRect.h - h, w, h } })())
          : baseRect
        const c = rectToCss(pageBox, zoom, r)
        const isSel = sel?.kind === 'pdfimg' && sel.id === o.id
        const rot = doc.objectRotations?.[o.id] ?? 0
        return (
          <div key={o.id} role="button" tabIndex={0} aria-label={`PDF image on page ${index + 1}`}
            title="Drag to move, or click to resize, replace, or delete"
            className={`pe-ov pdfimg${isSel ? ' sel' : ''}${d ? ' dragging' : ''}`}
            style={{ left: c.left - 2, top: c.top - 2, width: c.width + 4, height: c.height + 4, transform: rot ? `rotate(${rot}deg)` : undefined }}
            onDragStart={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.target.closest('.pe-resize-handle')) return
              e.stopPropagation(); e.preventDefault()
              onSelectTarget({ kind: 'pdfimg', id: o.id })
              setImgDrag({ kind: 'pdfimg', id: o.id, mode: 'move', origRect: baseRect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: false })
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); store.removePdfImage(o.id) } }}>
            {isSel && (
              <div className="pe-resize-handle" title="Drag to resize (hold Shift for free aspect)"
                onPointerDown={(e) => {
                  e.stopPropagation(); e.preventDefault()
                  setImgDrag({ kind: 'pdfimg', id: o.id, mode: 'resize', origRect: baseRect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: e.shiftKey })
                }} />
            )}
          </div>
        )
      })}
      {visible && addedImages.map((im) => {
        const d = imgDrag?.kind === 'image' && imgDrag.id === im.id ? imgDrag : null
        const r = d
          ? (d.mode === 'move'
            ? { ...im.rect, x: im.rect.x + d.dx / zoom, y: im.rect.y - d.dy / zoom }
            : (() => { const w = Math.max(12, im.rect.w + d.dx / zoom); const h = d.shift ? Math.max(12, im.rect.h + d.dy / zoom) : w * (im.rect.h / im.rect.w); return { x: im.rect.x, y: im.rect.y + im.rect.h - h, w, h } })())
          : im.rect
        const c = rectToCss(pageBox, zoom, r)
        const isSel = sel?.kind === 'image' && sel.id === im.id
        const previewUrl = d ? assetDataUrl(doc.assets?.[im.assetId]) : null
        const rot = im.rotate ?? 0
        return (
          <div key={im.id} role="button" tabIndex={0} aria-label={`Added image on page ${index + 1}`}
            className={`pe-ov img${isSel ? ' sel' : ''}${d ? ' dragging' : ''}`}
            style={{ left: c.left, top: c.top, width: c.width, height: c.height, transform: rot ? `rotate(${rot}deg)` : undefined }}
            onDragStart={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.target.closest('.pe-resize-handle')) return
              e.stopPropagation(); e.preventDefault()
              onSelectTarget({ kind: 'image', id: im.id })
              setImgDrag({ kind: 'image', id: im.id, mode: 'move', origRect: im.rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: false })
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); store.removeImage(im.id) } }}>
            {previewUrl && <img src={previewUrl} alt="" style={{ width: '100%', height: '100%', opacity: 0.85, pointerEvents: 'none', display: 'block' }} />}
            {isSel && (
              <div className="pe-resize-handle" title="Drag to resize (hold Shift for free aspect)"
                onPointerDown={(e) => {
                  e.stopPropagation(); e.preventDefault()
                  setImgDrag({ kind: 'image', id: im.id, mode: 'resize', origRect: im.rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: e.shiftKey })
                }} />
            )}
          </div>
        )
      })}
      {visible && redactions.map((r) => {
        const d = imgDrag?.kind === 'redact' && imgDrag.id === r.id ? imgDrag : null
        const rr = d
          ? (d.mode === 'move'
            ? { ...r.rect, x: r.rect.x + d.dx / zoom, y: r.rect.y - d.dy / zoom }
            : (() => { const w = Math.max(8, r.rect.w + d.dx / zoom); const h = Math.max(8, r.rect.h + d.dy / zoom); return { x: r.rect.x, y: r.rect.y + r.rect.h - h, w, h } })())
          : r.rect
        const c = rectToCss(pageBox, zoom, rr)
        const isSel = sel?.kind === 'redact' && sel.id === r.id
        return (
          <div key={r.id} role="button" tabIndex={0} aria-label={`Redaction box on page ${index + 1}`}
            className={`pe-ov redact${isSel ? ' sel' : ''}${d ? ' dragging' : ''}`}
            style={{ left: c.left, top: c.top, width: c.width, height: c.height }}
            onDragStart={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.target.closest('.pe-resize-handle')) return
              e.stopPropagation(); e.preventDefault()
              store.select({ kind: 'redact', id: r.id })
              setImgDrag({ kind: 'redact', id: r.id, mode: 'move', origRect: r.rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: true })
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); store.removeRedaction(r.id) } }}>
            {isSel && (
              <div className="pe-resize-handle" style={{ background: '#dc2626' }} title="Drag to resize redaction box"
                onPointerDown={(e) => {
                  e.stopPropagation(); e.preventDefault()
                  setImgDrag({ kind: 'redact', id: r.id, mode: 'resize', origRect: r.rect, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, shift: true })
                }} />
            )}
          </div>
        )
      })}
      {drag && (
        <div className="pe-marquee" style={{
          left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1),
          width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0),
        }} />
      )}
      {editing && editing.page === index && editing.rect && (
        <TextEditor store={store} doc={doc} target={editing} rect={editing.rect} pageBox={pageBox} zoom={zoom} editBg={editing.editBg} onDone={() => setEditing(null)} editorApiRef={editorApiRef} onActiveStyle={onActiveStyle} />
      )}
    </div>
  )
}

function Thumb({ session, index, active, onClick, sigKey }) {
  const wrap = useRef(null), canvas = useRef(null)
  const visible = useVisible(wrap, '400px')
  const pp = session.plan().pages[index]
  useEffect(() => {
    if (!visible) return
    const t = session.renderPage(canvas.current, index, 0.17)
    return () => t.cancel()
  }, [visible, sigKey, session, index])
  return (
    <button ref={wrap} className={`pe-thumb${active ? ' on' : ''}`} onClick={onClick} aria-label={`Go to page ${index + 1}`} aria-current={active ? 'page' : undefined}>
      <canvas ref={canvas} style={{ width: pp.w * 0.17, height: pp.h * 0.17 }} /><span>{index + 1}</span>
    </button>
  )
}

export default function Workspace({ session, projectId, onClose, onRunOcr }) {
  const store = session.store
  useStore(store)
  const doc = store.effectiveDoc()
  const plan = session.plan()
  const { pages: overlays, pageCount } = session.overlays()
  const issues = store.issues()
  const [zoom, setZoom] = useState(1)
  const [editing, setEditing] = useState(null)
  const [tool, setTool] = useState(null)
  const [redactFill, setRedactFill] = useState('black')
  const [tableDims, setTableDims] = useState({ rows: 3, cols: 3 })
  const [cur, setCur] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [side, setSide] = useState(false)
  const activateTool = useCallback((next) => {
    setTool(next)
    if (next === 'redact' || next === 'image' || next === 'table' || next === 'find') {
      setEditing(null)
      if (next === 'find' || (next === 'redact' && store.selection?.kind !== 'redact')) store.select(null)
      setSide(true)
    }
  }, [store])
  const selectTool = useCallback((next) => {
    if (next === 'redact') { setEditing(null); setDialog('redact-warn'); return }
    activateTool(next)
  }, [activateTool])
  const selectTarget = useCallback((t) => {
    store.select(t)
    if (t && ['redact', 'image', 'pdfimg', 'table'].includes(t.kind)) { setEditing(null); setSide(true) }
  }, [store])
  const [toast, setToast] = useState('')
  const [ocrDismissed, setOcrDismissed] = useState(false)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrMsg, setOcrMsg] = useState('')
  useEffect(() => { setOcrDismissed(false); setOcrBusy(false); setOcrMsg('') }, [session])
  const scanned = useMemo(() => isScannedDoc(doc), [doc])
  const [save, setSave] = useState({ state: projectId ? 'saved' : 'off', detail: projectId ? '' : 'Local storage unavailable: work is not saved between visits.' })
  const canvasRefs = useRef({})
  const editorApiRef = useRef(null)
  const [activeStyle, setActiveStyle] = useState(null)
  const CHAR_KEYS = ['family', 'size', 'bold', 'italic', 'underline', 'strike', 'color', 'highlight', 'charSpacing', 'wordSpacing']
  const applyStyle = useCallback((patch, label) => {
    if (editing?.kind === 'el' && editorApiRef.current && Object.keys(patch).some((k) => CHAR_KEYS.includes(k))) {
      if (editorApiRef.current.applyStyle(patch)) return
    }
    store.setStyle(patch, label)
  }, [editing, store]), scroller = useRef(null), toastT = useRef(0)
  const notify = useCallback((m) => { setToast(m); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToast(''), 4500) }, [])

  const boxOf = (i) => { const p = doc.pages[Math.min(i, doc.pages.length - 1)]; const pp = plan.pages[i]; return { x0: p.x0, y0: p.y0, width: pp.w, height: pp.h } }
  useEffect(() => { // fit width on open
    const w = scroller.current?.clientWidth; if (w) setZoom(Math.max(0.5, Math.min(1.4, +((w - 48) / doc.pages[0].width).toFixed(2))))
  }, [])

  // ---- autosave (debounced, serialised, never reports success before the write finished) ----
  const seq = useRef(0), saving = useRef(Promise.resolve()), timer = useRef(0)
  const flush = useCallback(() => {
    if (!projectId) return Promise.resolve()
    const mine = ++seq.current
    const doc0 = store.doc, edits = store.changedCount()
    setSave((s) => ({ ...s, state: 'saving' }))
    saving.current = saving.current.then(async () => {
      try {
        await saveDoc(projectId, doc0, edits)
        if (mine === seq.current) { if (store.doc === doc0) store.dirty = false; setSave({ state: store.doc === doc0 ? 'saved' : 'unsaved', detail: '' }) }
      } catch (e) {
        setSave({ state: 'failed', detail: isStorageError(e) ? 'Browser storage is full. Free up space or delete old documents; you can still export.' : 'Could not save to this browser. You can still export.' })
      }
    })
    return saving.current
  }, [projectId, store])
  useEffect(() => {
    if (!projectId || !store.dirty) return
    setSave((s) => (s.state === 'failed' ? s : { state: 'unsaved', detail: '' }))
    clearTimeout(timer.current); timer.current = setTimeout(flush, 1200)
    return () => clearTimeout(timer.current)
  }, [store.version])
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden' && store.dirty) flush() }
    const leave = (e) => { if (store.dirty && projectId) { flush(); e.preventDefault(); e.returnValue = '' } }
    document.addEventListener('visibilitychange', hide); window.addEventListener('beforeunload', leave)
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('beforeunload', leave); if (store.dirty) flush() }
  }, [flush])

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target.tagName || '').toLowerCase()
      if (['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable) { if (!(e.ctrlKey || e.metaKey)) return }
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase()
      if (mod && k === 'z' && !['textarea'].includes(tag)) { e.preventDefault(); e.shiftKey ? store.redo() : store.undo() }
      else if (mod && k === 'y') { e.preventDefault(); store.redo() }
      else if (mod && k === 's') { e.preventDefault(); flush(); notify('Saved in this browser') }
      else if (mod && ['b', 'i', 'u'].includes(k) && store.selection && tag !== 'textarea') { e.preventDefault(); const t = store.selection; const s = t.kind === 'block' ? doc.blocks.find((b) => b.id === t.id)?.style : doc.els[t.id]?.style; if (s) store.setStyle(k === 'b' ? { bold: !s.bold } : k === 'i' ? { italic: !s.italic } : { underline: !s.underline }) }
      else if (mod && (k === '=' || k === '+')) { e.preventDefault(); setZoom((z) => Math.min(3, +(z + 0.1).toFixed(2))) }
      else if (mod && k === '-') { e.preventDefault(); setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2))) }
      else if (e.key === 'Escape') { store.cancelPainter(); setTool(null); if (!editing) store.select(null) }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && store.selection && !editing && !['input', 'select'].includes(tag)) { e.preventDefault(); store.deleteSelected() }
      else if (e.key.startsWith('Arrow') && e.altKey && store.selection?.kind === 'el' && !editing && doc.mode === 'design' && !['input', 'select', 'textarea'].includes(tag)) {
        const d = e.shiftKey ? 10 : 1
        const mv = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key]
        if (mv) { e.preventDefault(); store.moveElement(store.selection.id, mv[0], mv[1]) }
      }
    }
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey)
  }, [store, doc, editing, flush, notify])

  const sel = store.selection
  const editingObj = editing ? (editing.kind === 'block' ? doc.blocks?.find((b) => b.id === editing.id) : doc.els[editing.id]) : null
  const activeEditing = editing && editingObj && !editingObj.deleted ? editing : null
  useEffect(() => { if (editing && !activeEditing) { setActiveStyle(null); setEditing(null) } }, [editing, activeEditing])
  const target = sel ? (sel.kind === 'block' ? doc.blocks?.find((b) => b.id === sel.id)
    : sel.kind === 'redact' ? doc.redactions?.find((r) => r.id === sel.id)
    : sel.kind === 'image' ? doc.addedImages?.find((im) => im.id === sel.id)
    : sel.kind === 'pdfimg' ? doc.objects?.find((o) => o.id === sel.id)
    : sel.kind === 'table' ? doc.tables?.find((t) => t.id === sel.id && !t.deleted)
    : doc.els[sel.id]) : null
  const style = (activeEditing ? activeStyle : null) ?? (target && (sel.kind === 'el' || sel.kind === 'block') && (sel.kind === 'el' ? (!target.locked || target.cover || target.created ? target.style : null) : target.style))
  const match = useMemo(() => (sel ? store.matchSelection() : { els: [], blocks: [] }), [sel, doc])
  const matchCount = match.els.length + match.blocks.length

  const coverLocked = async (el) => {
    const pg = doc.pages[el.page], canvas = canvasRefs.current[el.page]
    const sampled = canvas?.width
      ? sampleBackground(canvas, el.origBox, pg, zoom)
      : await samplePdfPageRectColors(session.pdf, el.page, el.origBox)
    store.coverLocked(el.id, sampled.color, sampled.fg)
    setEditing({ kind: 'el', id: el.id, rect: el.origBox, page: el.page })
  }
  const openEditor = useCallback((next) => {
    if (!next || next.kind !== 'el') { setEditing(next); return }
    const el = doc.els[next.id], canvas = el ? canvasRefs.current[el.page] : null
    const pg = el ? doc.pages[el.page] : null
    const lum = el?.style?.color ? 0.2126 * el.style.color[0] + 0.7152 * el.style.color[1] + 0.0722 * el.style.color[2] : 0
    const editBg = !el?.cover && lum > 0.65 && canvas?.width && pg ? hex(sampleBackground(canvas, el.origBox, pg, zoom).color) : undefined
    setEditing({ ...next, editBg })
  }, [doc, zoom])
  // current page = first page whose bottom edge is still below the top of the scroll area
  const updateCur = useCallback(() => {
    const sc = scroller.current; if (!sc) return
    const top = sc.getBoundingClientRect().top + 60
    for (const el of sc.querySelectorAll('[data-page]')) { if (el.getBoundingClientRect().bottom > top) { setCur(+el.dataset.page); return } }
  }, [])
  const rafId = useRef(0)
  const onScroll = () => { cancelAnimationFrame(rafId.current); rafId.current = requestAnimationFrame(updateCur) }
  useEffect(() => { updateCur() }, [zoom, pageCount])
  const goto = (i) => { setCur(i); wrapScroll(i) }
  const wrapScroll = (i) => scroller.current?.querySelector(`[data-page="${i}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  useEffect(() => { if (session.notes?.[0] && !(scanned && onRunOcr)) notify(session.notes[0]) }, [session, scanned, onRunOcr])
  const handleRunOcr = async () => {
    if (!onRunOcr || ocrBusy) return
    setOcrBusy(true); setOcrMsg('Starting OCR…')
    try {
      await onRunOcr((msg) => setOcrMsg(typeof msg === 'string' ? msg : msg?.label || 'Running OCR…'))
      notify('OCR complete — click any text to cover & edit')
    } catch (e) {
      notify(e?.message || 'OCR failed.')
    } finally {
      setOcrBusy(false); setOcrMsg('')
    }
  }
  const sigs = plan.pages.map((_, i) => session.sig(i))
  const thumbSigsRef = useRef(sigs)
  if (!editing) thumbSigsRef.current = sigs
  const lanesByPage = useMemo(() => {
    if (!doc.flow?.enabled) return []
    const lanes = store.cascade().lanes
    const map = []
    for (const l of lanes) {
      if (!map[l.page]) map[l.page] = []
      map[l.page].push(l)
    }
    return map
  }, [doc.flow?.enabled, store.version, doc])

  return (
    <div className="pe" data-testid="workspace" data-engine={session.engine.mode}>
      <TopBar doc={doc} store={store} saveState={save.state} saveDetail={save.detail} zoom={zoom} setZoom={setZoom}
        onBack={async () => { await flush(); onClose() }} onRename={(n) => store.commit('Rename', (d) => ({ ...d, name: n }))}
        onExport={() => { setEditing(null); setDialog('export') }} onFind={() => setDialog('find')} onVersions={() => setDialog('versions')} canVersions={!!projectId}
        exporting={!!session.exporting} toggleSide={() => setSide((v) => !v)} />
      <FormatBar store={store} target={sel} style={style} tool={tool} setTool={selectTool} matchCount={matchCount} onStyle={applyStyle}
        onApplyAll={() => { const s = style; store.applyToAll(match, { family: s.family, bold: s.bold, italic: s.italic, size: s.size, color: s.color, underline: s.underline, strike: s.strike, highlight: s.highlight, align: s.align, lineHeight: s.lineHeight, charSpacing: s.charSpacing, wordSpacing: s.wordSpacing }, 'Apply to matching'); notify(`Applied to ${matchCount} items`) }} />
      {scanned && onRunOcr && !ocrDismissed && (
        <div role="region" aria-label="OCR suggestion" style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap',
          padding: '8px 14px', background: 'rgba(245, 158, 11, 0.14)', borderBottom: '1px solid rgba(245, 158, 11, 0.4)', fontSize: 12,
        }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} color="#d97706" />
            <span><strong>Flat images / non-selectable text detected.</strong> Do you want to run OCR so you can edit this PDF?</span>
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" className="btn btn-primary" style={{ height: 28, fontSize: 12, padding: '0 12px', display: 'inline-flex', alignItems: 'center', gap: 6 }}
              disabled={ocrBusy} onClick={handleRunOcr}>
              {ocrBusy ? <><Loader2 size={13} className="spin" /> {ocrMsg || 'Running OCR…'}</> : 'Run OCR'}
            </button>
            {!ocrBusy && <button type="button" className="btn btn-ghost" style={{ height: 28, fontSize: 12, padding: '0 10px' }} onClick={() => setOcrDismissed(true)}>Dismiss</button>}
          </div>
        </div>
      )}
      <div className="pe-body">
        <nav className="pe-thumbs" aria-label="Pages">
          {plan.pages.map((_, i) => <Thumb key={i} session={session} index={i} active={cur === i} sigKey={thumbSigsRef.current[i]} onClick={() => goto(i)} />)}
        </nav>
        <div className="pe-canvas" ref={scroller} onScroll={onScroll} onClick={() => !editing && !store.painter && store.select(null)}>
          {plan.pages.map((_, i) => (
            <PageView key={i} session={session} store={store} doc={doc} index={i} zoom={zoom} boxOf={boxOf} overlays={overlays} issues={issues}
              lanes={lanesByPage[i]} editing={activeEditing} setEditing={openEditor} tool={tool} setTool={selectTool} redactFill={redactFill} tableDims={tableDims} onSelectTarget={selectTarget} canvasRefs={canvasRefs} notify={notify} onCover={coverLocked}
              editorApiRef={editorApiRef} onActiveStyle={setActiveStyle} />
          ))}
        </div>
        <aside className={`pe-side${side ? ' open' : ''}`} aria-label="Properties">
          <Inspector session={session} store={store} doc={doc} sel={sel} target={target} issues={issues} pageCount={pageCount} cur={cur}
            tool={tool} setTool={selectTool} redactFill={redactFill} setRedactFill={setRedactFill} tableDims={tableDims} setTableDims={setTableDims} notify={notify}
            onCover={coverLocked} onEdit={(t) => { const o = overlays.flat().find((x) => x.kind === t.kind && x.id === t.id); if (o) openEditor({ ...t, rect: o.rect, page: overlays.findIndex((p) => p.includes(o)) }) }} onSelect={(t, page) => { selectTarget(t); if (page != null) goto(page) }} />
        </aside>
      </div>
      {toast && <div className="pe-toast" role="status">{toast}</div>}
      {dialog === 'export' && <ExportDialog session={session} projectId={projectId} issues={issues} onClose={() => setDialog(null)} onSelect={(t, page) => { setDialog(null); store.select(t); if (page != null) goto(page) }} />}
      {dialog === 'find' && <FindDialog store={store} onClose={() => setDialog(null)} notify={notify} />}
      {dialog === 'versions' && <VersionsDialog store={store} projectId={projectId} onClose={() => setDialog(null)} notify={notify} />}
      {dialog === 'redact-warn' && (
        <Modal title="Redact after finishing edits" onClose={() => setDialog(null)}>
          <p className="pe-muted">Please do the redact at the end of all the edits. Editing text or moving elements afterwards can shift content around redaction boxes.</p>
          <div className="pe-actions">
            <button type="button" className="btn btn-primary" onClick={() => { setDialog(null); activateTool('redact') }}>Confirm &amp; Redact</button>
            <button type="button" className="btn btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
          </div>
        </Modal>
      )}
    </div>
  )
}
