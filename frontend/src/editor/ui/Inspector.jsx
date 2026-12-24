import React, { useRef, useState } from 'react'
import { AlertCircle, Lock, ShieldCheck, Check, Minimize2, Lightbulb, EyeOff, Trash2, ImagePlus, RefreshCw, RotateCw, Table as TableIcon, Plus, Minus } from 'lucide-react'
import { FAMILIES, canCoverLocked, readImageFile, hex, rgb } from '../ui-util.js'
import { FAMILY_LABEL, stripSubset } from '../core/fonts.ts'
import { fitToPage } from '../core/squeeze.ts'
import { auditATS } from '../core/ats.ts'

const KIND = { overflow: 'Overflow', collision: 'Overlap', encoding: 'Font' }
const FID = { exact: ['Original font', 'pe-ok'], 'metric-compatible': ['Metric-compatible standard font', 'pe-ok'], substituted: ['Substituted font', ''] }
const PagePick = ({ doc, page, onMove }) => doc.pages.length > 1 && (
  <div className="row">
    <span>Move to page</span>
    <select className="pe-sel" aria-label="Move to page" value={page} onChange={(e) => onMove(+e.target.value)}>
      {doc.pages.map((p) => <option key={p.index} value={p.index}>Page {p.index + 1}</option>)}
    </select>
  </div>
)

export default function Inspector({ session, store, doc, sel, target, issues, pageCount, cur, tool, setTool, redactFill, setRedactFill, tableDims, setTableDims, notify, onCover, onEdit, onSelect }) {
  const [fam, setFam] = useState('Helvetica')
  if (tool === 'redact' || sel?.kind === 'redact') {
    return <RedactPanel store={store} doc={doc} sel={sel} cur={cur} redactFill={redactFill} setRedactFill={setRedactFill}
      onDone={() => { setTool(null); if (sel?.kind === 'redact') store.select(null) }} onSelect={onSelect} />
  }
  if (tool === 'image' || sel?.kind === 'image' || sel?.kind === 'pdfimg') {
    return <ImagePanel store={store} doc={doc} sel={sel} cur={cur} notify={notify}
      onDone={() => { setTool(null); if (sel?.kind === 'image' || sel?.kind === 'pdfimg') store.select(null) }} onSelect={onSelect} />
  }
  if (tool === 'table' || sel?.kind === 'table') {
    return <TablePanel store={store} doc={doc} sel={sel} cur={cur} tableDims={tableDims} setTableDims={setTableDims} tool={tool} setTool={setTool}
      onDone={() => { setTool(null); if (sel?.kind === 'table') store.select(null) }} onSelect={onSelect} />
  }
  const isBlock = sel?.kind === 'block'
  const mine = sel ? (issues.byId[sel.id] || issues.all.filter((i) => i.id === sel.id)) : []
  const origPages = doc.pages.length
  const changed = store.changedCount()
  const pageIssues = issues.all.filter((i) => i.kind !== 'encoding' || true)
  const blocks = doc.mode === 'reflow' ? (doc.blocks || []).filter((b) => b.page === Math.min(cur, origPages - 1)) : []
  
  return (
    <>
      <section>
        <h4>Selection</h4>
        {!target && <div className="pe-muted">Click text to select it. Double-click (or press Enter) to edit. Use <b>Add text</b> in the toolbar to place new text.</div>}
        {target && !isBlock && <ElementInfo store={store} el={target} mine={mine} onCover={onCover} onEdit={() => onEdit(sel)} />}
        {target && isBlock && <BlockInfo store={store} b={target} onEdit={() => onEdit(sel)} />}
      </section>

      {(pageIssues.length > 0 || issues.flow.length > 0) && (
        <section>
          <h4>Layout &amp; warnings</h4>
          {issues.flow.map((m, i) => <div key={i} className="pe-card pe-warn" style={{ marginBottom: 6 }}><AlertCircle size={13} /> {m}</div>)}
          {pageIssues.map((it, i) => {
            const isB = !!doc.blocks?.some((b) => b.id === it.id)
            return <button key={i} className="pe-card pe-warn" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, cursor: 'pointer', font: 'inherit', color: 'inherit' }}
              onClick={() => onSelect({ kind: isB ? 'block' : 'el', id: it.id }, isB ? doc.blocks.find((b) => b.id === it.id).page : doc.els[it.id]?.page)}><b>{KIND[it.kind]}:</b> {it.message}</button>
          })}
        </section>
      )}

      {doc.mode === 'reflow' && (
        <section>
          <h4>Paragraphs on page {Math.min(cur, origPages - 1) + 1}</h4>
          <div className="pe-muted" style={{ marginBottom: 6 }}>Reflow rebuilt these blocks from the page text. Check the roles; change anything that was guessed wrong.</div>
          {blocks.map((b) => (
            <button key={b.id} className="pe-card" onClick={() => onSelect({ kind: 'block', id: b.id }, null)}
              style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 5, padding: '6px 8px', cursor: 'pointer', font: 'inherit', color: 'inherit', opacity: b.included ? 1 : 0.55, borderColor: sel?.id === b.id ? 'var(--brand)' : undefined }}>
              <span className="badge" style={{ marginRight: 6 }}>{b.included ? b.role : 'fixed'}</span>
              <span className="pe-muted">{b.text.slice(0, 54)}{b.text.length > 54 ? '…' : ''}</span>
            </button>
          ))}
        </section>
      )}

      <section>
        <h4>Whole document</h4>
        <div className="row"><span>Pages</span><b>{pageCount}{pageCount !== origPages ? ` (was ${origPages})` : ''}</b></div>
        <div className="row"><span>Edited items</span><b>{changed}</b></div>
        <div className="row"><span>Mode</span><b>Design Lock (Live Flow)</b></div>
        <div className="pe-actions" style={{ alignItems: 'center' }}>
          <select className="pe-sel" aria-label="Font for whole document" value={fam} onChange={(e) => setFam(e.target.value)}>{FAMILIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <button className="btn btn-ghost" onClick={async () => { await store.m?.loadFamily?.(fam); store.replaceFamilyEverywhere(fam) }}>Use everywhere</button>
        </div>
        <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 8px' }} onClick={() => {
            const r = fitToPage(store.effectiveDoc(), store.m, 1)
            if (!r.squeeze) { alert(r.pages <= 1 ? 'Already fits on one page.' : 'Cannot fit on one page even at maximum tightening.'); return }
            store.applySqueeze(r.squeeze)
          }} title="Smartly adjust gaps and leading to squeeze content onto 1 page">
            <Minimize2 size={12} aria-hidden="true" /> Fit to 1 Page
          </button>
          {doc.flow?.squeeze && (
            <button className="btn btn-ghost" style={{ fontSize: 12, padding: '4px 8px' }} onClick={() => store.applySqueeze(null)}>
              Reset Squeeze
            </button>
          )}
        </div>
        <div className="pe-muted" style={{ marginTop: 8 }}>
          Design Lock keeps original columns and tables aligned while pushing rows down automatically as you type.
        </div>
      </section>

      <ObjectsAndTablesSection store={store} doc={doc} cur={Math.min(cur, origPages - 1)} />
      <AtsSection store={store} onSelect={onSelect} />
      <section className="pe-muted"><ShieldCheck size={13} style={{ verticalAlign: -2 }} /> Processed entirely in your browser. Autosaved only in this browser’s storage.</section>
    </>
  )
}

const REDACT_FILLS = [
  ['black', 'Black', '#111111'],
  ['white', 'White', '#f4f4f5'],
  ['grey', 'Grey', '#808080'],
]

function RedactPanel({ store, doc, sel, redactFill, setRedactFill, onDone, onSelect }) {
  const list = doc.redactions || []
  const selected = sel?.kind === 'redact' ? list.find((r) => r.id === sel.id) : null
  const activeFill = selected?.fill ?? redactFill
  const pickFill = (fill) => {
    setRedactFill(fill)
    if (selected) store.setRedactionFill(selected.id, fill)
  }
  
  return (
    <>
      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}><EyeOff size={13} /> Redact</h4>
          <button type="button" className="btn btn-ghost" style={{ height: 26, fontSize: 12, padding: '0 8px' }} onClick={onDone}>Done (Esc)</button>
        </div>
        <div className="pe-muted" style={{ marginBottom: 10 }}>
          Drag a rectangle anywhere on a page to mark it for permanent removal.
        </div>
        <div className="row" style={{ marginBottom: 6 }}>
          <span>Box colour</span>
          <div style={{ display: 'flex', gap: 4 }}>
            {REDACT_FILLS.map(([val, label, bg]) => (
              <button key={val} type="button" className={`pe-tb box${activeFill === val ? ' on' : ''}`}
                style={{ height: 26, padding: '0 8px', borderColor: activeFill === val ? 'var(--brand)' : undefined }}
                onClick={() => pickFill(val)}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: bg, border: '1px solid var(--border2)' }} />
                {label}
              </button>
            ))}
          </div>
        </div>
        {selected && (
          <>
            <PagePick doc={doc} page={selected.page} onMove={(p) => { store.updateRedactionRect(selected.id, selected.rect, p); onSelect({ kind: 'redact', id: selected.id }, p) }} />
            <div className="row"><span>Size</span><b>{Math.round(selected.rect.w)} × {Math.round(selected.rect.h)} pt</b></div>
          </>
        )}
      </section>

      <section>
        <h4>Redaction boxes ({list.length})</h4>
        {list.length === 0 ? (
          <div className="pe-muted">No redactions yet. Drag over text or images on the page.</div>
        ) : (
          list.map((r, i) => {
            const isSel = sel?.kind === 'redact' && sel.id === r.id
            
  return (
              <div key={r.id} className="pe-card" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 6, borderColor: isSel ? 'var(--brand)' : undefined }}>
                <button type="button" onClick={() => onSelect({ kind: 'redact', id: r.id }, r.page)}
                  style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
                  <b>Area #{i + 1}</b> <span className="pe-muted">· Page {r.page + 1} ({Math.round(r.rect.w)}×{Math.round(r.rect.h)} pt)</span>
                </button>
                <button type="button" className="icon-btn" aria-label={`Remove redaction ${i + 1}`} title="Remove" onClick={() => store.removeRedaction(r.id)}>
                  <Trash2 size={13} />
                </button>
              </div>
            )
          })
        )}
      </section>

      <section>
        <div className="pe-card pe-warn">
          <AlertCircle size={13} style={{ verticalAlign: -2 }} /> <b>Permanent on Export:</b> pages with redactions are flattened to images when exported so covered text cannot be copied or recovered.
        </div>
      </section>
    </>
  )
}

function ImagePanel({ store, doc, sel, cur, notify, onDone, onSelect }) {
  const fileRef = useRef(null)
  const modeRef = useRef({ mode: 'add', targetId: null })
  const [keepRatio, setKeepRatio] = useState(true)
  const added = doc.addedImages || []
  const removed = new Set(doc.removedObjects || [])
  const pdfImgs = (doc.objects || []).filter((o) => o.kind === 'image' && !removed.has(o.id))
  const selAdded = sel?.kind === 'image' ? added.find((im) => im.id === sel.id) : null
  const selPdf = sel?.kind === 'pdfimg' ? pdfImgs.find((o) => o.id === sel.id) : null

  const triggerPick = (mode, targetId = null) => {
    modeRef.current = { mode, targetId }
    if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click() }
  }
  const onFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const asset = await readImageFile(file)
      const { mode, targetId } = modeRef.current
      if (mode === 'replace-pdf' && targetId) store.replacePdfImage(targetId, asset)
      else if (mode === 'replace-added' && targetId) store.replaceImageAsset(targetId, asset)
      else {
        const pm = doc.pages[Math.min(cur, doc.pages.length - 1)]
        const w = Math.min(180, pm.width * 0.45)
        const h = w * (asset.h / asset.w)
        store.addImage(pm.index, { x: pm.x0 + (pm.width - w) / 2, y: pm.y0 + pm.height - 80 - h, w, h }, asset)
      }
    } catch (err) {
      notify?.(err?.message || 'Could not load image')
    }
  }
  const resizeRect = (r, dim, val) => {
    if (!Number.isFinite(val) || val < 8) return null
    const ratio = r.h / r.w
    const w = dim === 'w' ? val : (keepRatio ? val / ratio : r.w)
    const h = dim === 'h' ? val : (keepRatio ? val * ratio : r.h)
    return { x: r.x, y: r.y + (r.h - h), w, h }
  }
  const resizeAdded = (dim, val) => {
    const next = selAdded && resizeRect(selAdded.rect, dim, val)
    if (next) store.updateImageRect(selAdded.id, next)
  }
  const selPdfRect = selPdf ? (doc.objectRects?.[selPdf.id] ?? selPdf.rect) : null
  const resizePdf = (dim, val) => {
    const next = selPdf && selPdfRect && resizeRect(selPdfRect, dim, val)
    if (next) store.updatePdfImageRect(selPdf.id, next)
  }

  
  return (
    <>
      <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onFile} />
      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}><ImagePlus size={13} /> Images &amp; Logos</h4>
          <button type="button" className="btn btn-ghost" style={{ height: 26, fontSize: 12, padding: '0 8px' }} onClick={onDone}>Done (Esc)</button>
        </div>
        <button type="button" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => triggerPick('add')}>
          <ImagePlus size={14} /> Add image / logo
        </button>
        <div className="pe-muted" style={{ marginTop: 8 }}>
          Click any existing image on the page to move, resize, replace, or delete it. Text directly below moves down when space allows; side-by-side or locked items may overlap.
        </div>
      </section>

      {selAdded && (
        <section>
          <h4>Selected image</h4>
          <PagePick doc={doc} page={selAdded.page} onMove={(p) => { store.updateImageRect(selAdded.id, selAdded.rect, p); onSelect({ kind: 'image', id: selAdded.id }, p) }} />
          <div className="row"><span>Width (pt)</span><input className="pe-num" type="number" min="8" max="2000" value={Math.round(selAdded.rect.w)} onChange={(e) => resizeAdded('w', +e.target.value)} /></div>
          <div className="row"><span>Height (pt)</span><input className="pe-num" type="number" min="8" max="2000" value={Math.round(selAdded.rect.h)} onChange={(e) => resizeAdded('h', +e.target.value)} /></div>
          <div className="row"><span>Rotate (°)</span><div style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input className="pe-num" type="number" min="-360" max="360" value={selAdded.rotate ?? 0} onChange={(e) => store.updateImageRotation(selAdded.id, +e.target.value || 0)} /><button type="button" className="icon-btn" title="Rotate +90°" aria-label="Rotate 90 degrees" onClick={() => store.updateImageRotation(selAdded.id, (selAdded.rotate ?? 0) + 90)}><RotateCw size={13} /></button></div></div>
          <label className="pe-muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <input type="checkbox" checked={keepRatio} onChange={(e) => setKeepRatio(e.target.checked)} /> Keep aspect ratio
          </label>
          <div className="pe-actions">
            <button type="button" className="btn btn-ghost" onClick={() => triggerPick('replace-added', selAdded.id)}><RefreshCw size={12} /> Replace…</button>
            <button type="button" className="btn btn-ghost" onClick={() => store.removeImage(selAdded.id)}><Trash2 size={12} /> Delete</button>
          </div>
        </section>
      )}

      {selPdf && selPdfRect && (
        <section>
          <h4>Existing PDF image</h4>
          <PagePick doc={doc} page={doc.objectPages?.[selPdf.id] ?? selPdf.page} onMove={(p) => { store.updatePdfImageRect(selPdf.id, selPdfRect, p); onSelect({ kind: 'pdfimg', id: selPdf.id }, p) }} />
          <div className="row"><span>Width (pt)</span><input className="pe-num" type="number" min="8" max="2000" value={Math.round(selPdfRect.w)} onChange={(e) => resizePdf('w', +e.target.value)} /></div>
          <div className="row"><span>Height (pt)</span><input className="pe-num" type="number" min="8" max="2000" value={Math.round(selPdfRect.h)} onChange={(e) => resizePdf('h', +e.target.value)} /></div>
          <div className="row"><span>Rotate (°)</span><div style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input className="pe-num" type="number" min="-360" max="360" value={doc.objectRotations?.[selPdf.id] ?? 0} onChange={(e) => store.updatePdfImageRotation(selPdf.id, +e.target.value || 0)} /><button type="button" className="icon-btn" title="Rotate +90°" aria-label="Rotate PDF image 90 degrees" onClick={() => store.updatePdfImageRotation(selPdf.id, (doc.objectRotations?.[selPdf.id] ?? 0) + 90)}><RotateCw size={13} /></button></div></div>
          <label className="pe-muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <input type="checkbox" checked={keepRatio} onChange={(e) => setKeepRatio(e.target.checked)} /> Keep aspect ratio
          </label>
          <div className="pe-actions">
            <button type="button" className="btn btn-primary" onClick={() => triggerPick('replace-pdf', selPdf.id)}><RefreshCw size={12} /> Replace logo…</button>
            <button type="button" className="btn btn-ghost" onClick={() => store.removePdfImage(selPdf.id)}><Trash2 size={12} /> Delete</button>
          </div>
        </section>
      )}

      <section>
        <h4>Added images ({added.length})</h4>
        {added.length === 0 ? <div className="pe-muted">None added yet.</div> : added.map((im, i) => (
          <div key={im.id} className="pe-card" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 6, borderColor: selAdded?.id === im.id ? 'var(--brand)' : undefined }}>
            <button type="button" onClick={() => onSelect({ kind: 'image', id: im.id }, im.page)} style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
              <b>Image #{i + 1}</b> <span className="pe-muted">· Page {im.page + 1} ({Math.round(im.rect.w)}×{Math.round(im.rect.h)})</span>
            </button>
            <button type="button" className="icon-btn" aria-label={`Delete image ${i + 1}`} onClick={() => store.removeImage(im.id)}><Trash2 size={13} /></button>
          </div>
        ))}
      </section>

      {pdfImgs.length > 0 && (
        <section>
          <h4>Existing PDF images ({pdfImgs.length})</h4>
          {pdfImgs.map((o, i) => {
            const p = doc.objectPages?.[o.id] ?? o.page
            const r = doc.objectRects?.[o.id] ?? o.rect
            return (
              <div key={o.id} className="pe-card" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 6, borderColor: selPdf?.id === o.id ? 'var(--brand)' : undefined }}>
                <button type="button" onClick={() => onSelect({ kind: 'pdfimg', id: o.id }, p)} style={{ flex: 1, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
                  <b>PDF Logo #{i + 1}</b> <span className="pe-muted">· Page {p + 1} ({Math.round(r.w)}×{Math.round(r.h)})</span>
                </button>
              <button type="button" className="icon-btn" aria-label={`Replace PDF image ${i + 1}`} title="Replace" onClick={() => triggerPick('replace-pdf', o.id)}><RefreshCw size={13} /></button>
              <button type="button" className="icon-btn" aria-label={`Delete PDF image ${i + 1}`} title="Delete" onClick={() => store.removePdfImage(o.id)}><Trash2 size={13} /></button>
              </div>
            )
          })}
        </section>
      )}
    </>
  )
}

function TablePanel({ store, doc, sel, cur, tableDims, setTableDims, tool, setTool, onDone, onSelect }) {
  const tables = (doc.tables || []).filter((t) => !t.deleted)
  const selTbl = sel?.kind === 'table' ? tables.find((t) => t.id === sel.id) : null
  const rows = selTbl ? selTbl.ys.length - 1 : 0
  const cols = selTbl ? selTbl.xs.length - 1 : 0
  const cellPreview = (r, c) => {
    const ids = selTbl?.cells.find((x) => x.r === r && x.c === c)?.elIds ?? []
    const txt = ids.map((id) => doc.els[id]).filter((e) => e && !e.deleted).map((e) => e.text).join(' ').trim()
    return txt.slice(0, 22) + (txt.length > 22 ? '…' : '')
  }

  const insertNow = () => {
    const pm = doc.pages[Math.min(cur, doc.pages.length - 1)]
    store.insertTable(pm.index, pm.x0 + 36, pm.y0 + pm.height - 90, tableDims.rows, tableDims.cols)
    setTool(null)
  }

  
  return (
    <>
      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}><TableIcon size={13} /> {selTbl ? `Table (${rows} × ${cols})` : 'Insert Table'}</h4>
          <button type="button" className="btn btn-ghost" style={{ height: 26, fontSize: 12, padding: '0 8px' }} onClick={onDone}>Done (Esc)</button>
        </div>

        {selTbl ? (
          <>
            <PagePick doc={doc} page={selTbl.page} onMove={(p) => { store.resizeTable(selTbl.id, selTbl.rect, p); onSelect({ kind: 'table', id: selTbl.id }, p) }} />
            <div className="row"><span>Header fill</span><input type="color" aria-label="Table header fill" value={hex((selTbl.fills || []).find((f) => f.rowIdx === 0)?.color || [0.92, 0.94, 0.97])} onChange={(e) => store.setTableColors(selTbl.id, { headerFill: rgb(e.target.value) })} /></div>
            <div className="row"><span>Border colour</span><input type="color" aria-label="Table border colour" value={hex(selTbl.ruleColor || [0.25, 0.25, 0.25])} onChange={(e) => store.setTableColors(selTbl.id, { ruleColor: rgb(e.target.value) })} /></div>
            <div className="pe-actions" style={{ marginTop: 4 }}>
              <button type="button" className="btn btn-ghost" onClick={() => store.addTableRow(selTbl.id)}><Plus size={12} /> Add Row</button>
              <button type="button" className="btn btn-ghost" onClick={() => store.addTableCol(selTbl.id)}><Plus size={12} /> Add Col</button>
              <button type="button" className="btn btn-ghost" style={{ color: 'var(--red)' }} onClick={() => store.deleteTable(selTbl.id)}><Trash2 size={12} /> Delete</button>
            </div>
            <div className="pe-muted" style={{ marginTop: 8 }}>
              Deleting a middle row or column shifts remaining cells automatically. Text directly below moves down when space allows; side-by-side or locked items may overlap.
            </div>
          </>
        ) : (
          <>
            <div className="row"><span>Rows</span><input className="pe-num" type="number" min="1" max="12" value={tableDims.rows} onChange={(e) => setTableDims((d) => ({ ...d, rows: Math.max(1, Math.min(12, +e.target.value || 1)) }))} /></div>
            <div className="row"><span>Columns</span><input className="pe-num" type="number" min="1" max="8" value={tableDims.cols} onChange={(e) => setTableDims((d) => ({ ...d, cols: Math.max(1, Math.min(8, +e.target.value || 1)) }))} /></div>
            <div className="pe-actions">
              <button type="button" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} onClick={insertNow}>
                <Plus size={14} /> Insert on page {cur + 1}
              </button>
              {tool !== 'table' && (
                <button type="button" className="btn btn-ghost" onClick={() => setTool('table')}>Click page…</button>
              )}
            </div>
          </>
        )}
      </section>

      {selTbl && (
        <>
          <section>
            <h4>Columns ({cols})</h4>
            {Array.from({ length: cols }, (_, c) => {
              const label = cellPreview(0, c) || cellPreview(1, c)
              
  return (
                <div key={c} className="pe-card" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', marginBottom: 5 }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <b>Col {c + 1}</b>{label ? <span className="pe-muted"> · {label}</span> : null}
                  </span>
                  <button type="button" className="icon-btn" disabled={cols <= 1} aria-label={`Delete column ${c + 1}`} title={cols <= 1 ? 'Keep at least 1 column (or delete table)' : `Delete column ${c + 1}`}
                    onClick={() => store.removeTableColAt(selTbl.id, c)}><Trash2 size={13} /></button>
                </div>
              )
            })}
          </section>

          <section>
            <h4>Rows ({rows})</h4>
            {Array.from({ length: rows }, (_, r) => {
              const label = cellPreview(r, 0) || cellPreview(r, 1)
              
  return (
                <div key={r} className="pe-card" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', marginBottom: 5 }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <b>Row {r + 1}</b>{label ? <span className="pe-muted"> · {label}</span> : null}
                  </span>
                  <button type="button" className="icon-btn" disabled={rows <= 1} aria-label={`Delete row ${r + 1}`} title={rows <= 1 ? 'Keep at least 1 row (or delete table)' : `Delete row ${r + 1}`}
                    onClick={() => store.removeTableRowAt(selTbl.id, r)}><Trash2 size={13} /></button>
                </div>
              )
            })}
          </section>
        </>
      )}
    </>
  )
}

function ElementInfo({ store, el, mine, onCover, onEdit }) {
  const f = FID[el.fidelity] || FID.substituted
  const edited = el.text !== el.originalText
  
  return (
    <div>
      <div className="pe-card" style={{ marginBottom: 8, wordBreak: 'break-word' }}>
        {el.deleted ? <i>Deleted</i> : el.text || <i>(empty)</i>}
        {edited && !el.created && <div className="pe-muted" style={{ marginTop: 4 }}>Original: {el.originalText}</div>}
      </div>
      {el.locked && !el.cover && !el.created && (
        <div className="pe-card pe-warn"><Lock size={13} style={{ verticalAlign: -2 }} /> <b>Locked.</b> {el.locked}
          {canCoverLocked(el.locked) && <div className="pe-actions"><button className="btn btn-ghost" onClick={() => onCover(el)}>Cover &amp; replace…</button></div>}
        </div>
      )}
      <div className="row"><span>Original font</span><b title={el.mappedFont}>{stripSubset(el.mappedFont) || 'unknown'}</b></div>
      <div className="row"><span>Export font</span><b>{FAMILY_LABEL[el.style.family]}{el.style.bold ? ' Bold' : ''}{el.style.italic ? ' Italic' : ''}</b></div>
      <div className="row"><span>Fidelity</span><b className={f[1]}>{f[0]}</b></div>
      {el.fontNote && <div className="pe-muted" style={{ margin: '4px 0 8px' }}>{el.fontNote}</div>}
      <div className="row"><span>Size</span><b>{+el.style.size.toFixed(2)} pt</b></div>
      <div className="row"><span>Position</span><b>{Math.round(el.x)}, {Math.round(el.baseline)} pt</b></div>
      <div className="row"><span>Available width</span><b>{Math.round(el.maxW)} pt</b></div>
      <div className="row"><span>Wrap</span><b>{el.wrap ? 'On' : 'Off'}</b></div>
      {mine.map((it, i) => (
        <div key={i} className="pe-card pe-warn" style={{ marginTop: 8 }}><AlertCircle size={13} style={{ verticalAlign: -2 }} /> {it.message}
          {it.kind === 'overflow' && <div className="pe-actions">
            <button className="btn btn-ghost" onClick={() => store.setWrap(el.id, true)}>Wrap onto extra lines</button>
            <button className="btn btn-ghost" onClick={() => store.shrinkToFit(el.id)}>Shrink to fit</button></div>}
          {it.kind === 'collision' && <div className="pe-actions"><button className="btn btn-ghost" onClick={() => store.shrinkToFit(el.id)}>Shrink to fit</button></div>}
        </div>
      ))}
      <div className="pe-actions">
        {!el.locked || el.cover || el.created ? <button className="btn btn-ghost" onClick={onEdit}>Edit text</button> : null}
        {el.wrap && <button className="btn btn-ghost" onClick={() => store.setWrap(el.id, false)}>Unwrap</button>}
        {el.deleted && <button className="btn btn-ghost" onClick={() => store.restoreDeleted(el.id)}>Restore</button>}
      </div>
    </div>
  )
}

function BlockInfo({ store, b, onEdit }) {
  
  return (
    <div>
      <div className="pe-card" style={{ marginBottom: 8, wordBreak: 'break-word', maxHeight: 120, overflow: 'auto' }}>{b.text}</div>
      <div className="row"><span>Role</span>
        <select className="pe-sel" aria-label="Paragraph role" value={b.role} onChange={(e) => store.setBlockRole(b.id, e.target.value)}>
          <option value="heading">Heading</option><option value="paragraph">Paragraph</option><option value="bullet">Bullet item</option></select></div>
      <div className="row"><span>Space before</span>
        <select className="pe-sel" aria-label="Paragraph spacing" value={String(b.spacing)} onChange={(e) => store.setBlockSpacing(b.id, parseFloat(e.target.value))}>
          {[0, 0.5, 1, 1.5, 2].map((v) => <option key={v} value={v}>{v === 1 ? 'Original' : `× ${v}`}</option>)}</select></div>
      <div className="row"><span>Original lines</span><b>{b.lineIds.length}</b></div>
      <div className="row"><span>Column width</span><b>{Math.round(b.width)} pt</b></div>
      <div className="row"><span>Keeps row items</span><b>{b.followers.length}</b></div>
      <div className="pe-actions">
        <button className="btn btn-ghost" onClick={onEdit}>Edit paragraph</button>
        <button className="btn btn-ghost" onClick={() => store.mergeWithPrevious(b.id)} title="Join with the paragraph above">Merge up</button>
        <button className="btn btn-ghost" onClick={() => store.setBlockIncluded(b.id, !b.included)}>{b.included ? 'Keep fixed' : 'Include in flow'}</button>
      </div>
    </div>
  )
}

function AtsSection({ store, onSelect }) {
  const [open, setOpen] = useState(false)
  const report = React.useMemo(() => auditATS(store.effectiveDoc(), store.m), [store.version, store.m])
  
  return (
    <section>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <h4 style={{ margin: 0 }}>ATS Resume Audit</h4>
        <span className={`badge ${report.score >= 80 ? 'badge-browser' : ''}`} style={{ fontWeight: 700, color: report.score >= 80 ? 'var(--green)' : report.score >= 55 ? 'var(--gold)' : 'var(--red)' }}>
          {report.score}/100
        </span>
      </div>
      <div className="pe-muted" style={{ marginTop: 4 }}>Analyzed locally in browser. 0 data sent to servers.</div>
      {open && (
        <div style={{ marginTop: 8 }}>
          {report.findings.length === 0 && <div className="pe-card pe-ok">No ATS formatting hazards detected!</div>}
          {report.findings.map((f) => (
            <button key={f.id} className="pe-card pe-warn" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, cursor: 'pointer', font: 'inherit', color: 'inherit' }}
              onClick={() => f.ids?.[0] && onSelect({ kind: 'el', id: f.ids[0] }, null)}>
              <b>{f.severity.toUpperCase()}:</b> {f.message}
              <div className="pe-muted" style={{ marginTop: 2, fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}><Lightbulb size={11} aria-hidden="true" /> Fix: {f.fix}</div>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

function ObjectsAndTablesSection({ store, doc, cur }) {
  const [open, setOpen] = useState(true)
  const pageTables = (doc.tables || []).filter((t) => t.page === cur)
  const pageObjs = (doc.objects || []).filter((o) => o.page === cur)

  if (!pageTables.length && !pageObjs.length) return null

  
  return (
    <section>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <h4 style={{ margin: 0 }}>Objects &amp; Tables</h4>
        <span className="badge">{pageTables.length} tables, {pageObjs.length} objs</span>
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          {pageTables.map((t) => (
            <div key={t.id} className="pe-card" style={{ marginBottom: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b>Table ({t.cells.length} cells)</b>
                <span className={`badge ${t.confidence === 'high' ? 'pe-ok' : ''}`} style={{ fontSize: 10 }}>
                  {t.confidence} confidence
                </span>
              </div>
              <div className="pe-muted" style={{ fontSize: 11, marginTop: 4 }}>
                {t.headerRows} header row{t.headerRows > 1 ? 's' : ''} (repeats on page breaks)
              </div>
              {t.confidence === 'low' && (
                <div className="pe-actions" style={{ marginTop: 4 }}>
                  <button className="btn btn-ghost" style={{ fontSize: 11 }} onClick={() => store.confirmTable(t.id)}>
                    Confirm table
                  </button>
                </div>
              )}
            </div>
          ))}

          {pageObjs.map((o) => (
            <div key={o.id} className="pe-card" style={{ marginBottom: 6, fontSize: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ textTransform: 'capitalize' }}><b>{o.kind}</b></span>
                <span className="badge" style={{ fontSize: 10 }}>{o.flow}</span>
              </div>
              {o.locked ? (
                <div className="pe-muted" style={{ fontSize: 11, color: 'var(--gold)', marginTop: 2 }}>{o.locked}</div>
              ) : (
                <div className="pe-actions" style={{ marginTop: 4 }}>
                  <button className="btn btn-ghost" style={{ fontSize: 11, padding: '2px 6px' }}
                    onClick={() => store.setObjectFlow(o.id, o.flow === 'pinned' ? 'inline' : 'pinned')}>
                    {o.flow === 'pinned' ? 'Make inline' : 'Pin in place'}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
