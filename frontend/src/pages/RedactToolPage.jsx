import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useDropzone } from 'react-dropzone'
import {
  Loader2, CheckCircle, AlertCircle,
  ChevronLeft, ChevronRight, Download,
  Plus, X, ShieldCheck, Eye, EyeOff,
  Lock, FileText
} from 'lucide-react'
import TopBar from '../components/TopBar'
import { downloadBlob } from '../utils/api'
import { getThumbnailsProgressive } from '../utils/thumbCache'
import { clientRedact } from '../utils/pdfClient'

/* ─── pdf.js helper ───────────────────────────────────────────────────── */
function getPdfjs() {
  const lib = window.pdfjsLib
  if (!lib) throw new Error('pdf.js not loaded')
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  }
  return lib
}

/**
 * Render a PDF page at a given scale, then overlay solid boxes
 * wherever any of `terms` match in the pdf.js text layer.
 * Returns a dataURL (JPEG).
 */
async function renderPageWithRedactions(pdfDoc, pageNum, terms, fillColor, regions = [], scale = 1.6) {
  const page     = await pdfDoc.getPage(pageNum)
  const viewport = page.getViewport({ scale })
  const canvas   = document.createElement('canvas')
  canvas.width   = Math.floor(viewport.width)
  canvas.height  = Math.floor(viewport.height)
  const ctx      = canvas.getContext('2d')

  // 1. Render the actual page
  await page.render({ canvasContext: ctx, viewport }).promise

  // 2. Pull the text layer
  const { items } = await page.getTextContent()

  // 3. Draw a box over every matching text item
  const FILL_MAP = { black: '#000000', white: '#ffffff', grey: '#888888' }
  const activeTerms = terms.filter(t => t.text.trim())
  if (activeTerms.length > 0) {
    ctx.fillStyle = FILL_MAP[fillColor] || '#000000'

    for (const term of activeTerms) {
      const raw = term.text.trim()
      let pattern
      try {
        const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const wrapped = term.wholeWord ? `\\b${escaped}\\b` : escaped
        pattern = new RegExp(wrapped, term.caseSensitive ? 'g' : 'gi')
      } catch { continue }

      for (const item of items) {
        if (!item.str) continue
        pattern.lastIndex = 0

        let match
        while ((match = pattern.exec(item.str)) !== null) {
          const [, , , sy, tx, ty] = item.transform
          const charW      = item.str.length > 0 ? Math.abs(item.width) / item.str.length : 0
          const xOffset    = match.index * charW
          const matchWidth = match[0].length * charW
          const h          = (Math.abs(sy) || 10) * scale * 1.25
          const pad        = 2

          const x = (tx + xOffset) * scale
          const y = canvas.height - ty * scale

          ctx.fillRect(x - pad, y - h - pad, matchWidth * scale + pad * 2, h + pad * 2)
        }
        pattern.lastIndex = 0
      }
    }
  }

  // 4. Draw user-drawn region boxes for this page
  const pageRegions = regions.filter(r => r.page === pageNum)
  if (pageRegions.length > 0) {
    ctx.fillStyle = FILL_MAP[fillColor] || '#000000'
    for (const r of pageRegions) {
      ctx.fillRect(r.xNorm * canvas.width, r.yNorm * canvas.height, r.wNorm * canvas.width, r.hNorm * canvas.height)
    }
  }

  page.cleanup()
  return canvas.toDataURL('image/jpeg', 0.88)
}

/* ─── constants ──────────────────────────────────────────────────────── */
const BADGE_COLORS = [
  '#e53935', '#8e24aa', '#1e88e5', '#00897b',
  '#f4511e', '#6d4c41', '#039be5', '#43a047',
]

const FILL_OPTIONS = [
  { value: 'black', label: 'Black', swatch: '#111111' },
  { value: 'white', label: 'White', swatch: '#e8e8e8' },
  { value: 'grey',  label: 'Grey',  swatch: '#888888' },
]

let _nextId = 1
function newTerm(text = '') {
  return { id: _nextId++, text, caseSensitive: false, wholeWord: false }
}

/* ══════════════════════════════════════════════════════════════════════ */
export default function RedactToolPage({
  onBack, dark, onToggleTheme, onGoHome,
  showCategories, activeCategory, onCategoryChange,
  search, onSearch, initialFiles,
}) {
  const [file,         setFile]         = useState(initialFiles?.[0] ?? null)
  const [pages,        setPages]        = useState([])
  const [activePage,   setActivePage]   = useState(1)
  const [loading,      setLoading]      = useState(false)
  const [terms,        setTerms]        = useState([newTerm()])
  const [regions,      setRegions]      = useState([]) // [{ id, page, xNorm, yNorm, wNorm, hNorm }]
  const [termCounts,   setTermCounts]   = useState({}) // { [pageNum]: number }
  const [dragBox,      setDragBox]      = useState(null)
  const [redactColor,  setRedactColor]  = useState('black')
  const [showPreview,  setShowPreview]  = useState(true)
  const [previewCache, setPreviewCache] = useState({})
  const [previewing,   setPreviewing]   = useState(false)
  const [status,       setStatus]       = useState('idle')
  const [errMsg,       setErrMsg]       = useState('')
  // Bug 2 fix: separate counter to fire preview only after pdfDocRef is set
  const [previewReady, setPreviewReady] = useState(0)

  const pdfDocRef = useRef(null)   // holds the live pdf.js document
  const debRef    = useRef(null)
  const imgRef    = useRef(null)

  /* ── file load ─────────────────────────────────────────────────────── */
  const loadFile = useCallback(async (f) => {
    setFile(f); setPages([]); setPreviewCache({}); setErrMsg(''); setLoading(true)
    setTerms([newTerm()]); setRegions([]); setTermCounts({}); setDragBox(null) // reset terms & regions on new file
    setActivePage(1)
    try {
      const pdfjs    = getPdfjs()
      const arrayBuf = await f.arrayBuffer()
      const doc      = await pdfjs.getDocument({ data: arrayBuf }).promise
      pdfDocRef.current = doc
      // Bug 2 fix: trigger preview immediately once doc is ready, not via effect race
      setPreviewReady(r => r + 1)
    } catch (e) { console.error('pdf.js load error', e) }
    let first = true
    getThumbnailsProgressive(f, (t) => {
      if (first) { setLoading(false); first = false }
      if (t.img) setPages(p => [...p, t])
    }, 5)
  }, [])

  const onDrop = useCallback(accepted => { if (accepted[0]) loadFile(accepted[0]) }, [loadFile])
  const { getRootProps, getInputProps, isDragActive } =
    useDropzone({ onDrop, accept: { 'application/pdf': ['.pdf'] }, maxFiles: 1 })

  useEffect(() => { if (initialFiles?.[0] && !file) loadFile(initialFiles[0]) }, []) // eslint-disable-line

  /* ── pixel-accurate live preview ────────────────────────────────────── */
  useEffect(() => {
    // Guard: pdfDocRef must be set before we try to render
    if (!pdfDocRef.current || !showPreview) return
    if (debRef.current) clearTimeout(debRef.current)
    debRef.current = setTimeout(async () => {
      setPreviewing(true)
      try {
        const dataUrl = await renderPageWithRedactions(
          pdfDocRef.current, activePage, terms, redactColor, regions
        )
        setPreviewCache(c => ({ ...c, [activePage]: dataUrl }))
      } catch (e) { console.error('Preview error', e) }
      setPreviewing(false)
    }, 220)
    return () => clearTimeout(debRef.current)
  // previewReady fires once doc is loaded; activePage/terms/regions/redactColor fire on user changes
  }, [activePage, terms, regions, redactColor, showPreview, previewReady])

  // Count term matches per page for the Pages strip badge
  useEffect(() => {
    const doc = pdfDocRef.current
    const active = terms.filter(t => t.text.trim())
    if (!doc || !active.length) { setTermCounts({}); return }
    let cancelled = false
    const timer = setTimeout(async () => {
      const counts = {}
      const patterns = active.map(t => {
        const esc = t.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp(t.wholeWord ? `\\b${esc}\\b` : esc, t.caseSensitive ? 'g' : 'gi')
      })
      for (let n = 1; n <= doc.numPages; n++) {
        if (cancelled) return
        try {
          const page = await doc.getPage(n)
          const { items } = await page.getTextContent()
          let c = 0
          for (const it of items) {
            if (!it.str) continue
            for (const p of patterns) {
              p.lastIndex = 0
              while (p.exec(it.str) !== null) { c++; if (p.lastIndex === 0) break }
            }
          }
          counts[n] = c
        } catch {}
      }
      if (!cancelled) setTermCounts(counts)
    }, 180)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [terms, previewReady])

  const activeThumb = pages.find(p => p.page === activePage)
  const previewSrc  = showPreview ? previewCache[activePage] : activeThumb?.img

  /* ── term management ─────────────────────────────────────────────────── */
  const addTerm    = ()           => setTerms(t => [...t, newTerm()])
  const removeTerm = id           => setTerms(t => t.filter(x => x.id !== id))
  const updateTerm = (id, patch)  => setTerms(t => t.map(x => x.id === id ? { ...x, ...patch } : x))
  const activeTerms = terms.filter(t => t.text.trim())
  const canRedact   = activeTerms.length > 0 || regions.length > 0
  const pageRegions = regions.filter(r => r.page === activePage)

  /* ── region box drawing ──────────────────────────────────────────────── */
  const normPoint = (e) => {
    const rect = imgRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return null
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    }
  }
  const onBoxDown = (e) => {
    if (e.button !== 0) return
    const pt = normPoint(e)
    if (!pt) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDragBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
  }
  const onBoxMove = (e) => {
    if (!dragBox) return
    const pt = normPoint(e)
    if (pt) setDragBox(b => b ? { ...b, x1: pt.x, y1: pt.y } : null)
  }
  const onBoxUp = () => {
    if (!dragBox) return
    const xNorm = Math.min(dragBox.x0, dragBox.x1)
    const yNorm = Math.min(dragBox.y0, dragBox.y1)
    const wNorm = Math.abs(dragBox.x1 - dragBox.x0)
    const hNorm = Math.abs(dragBox.y1 - dragBox.y0)
    setDragBox(null)
    if (wNorm > 0.01 && hNorm > 0.01) {
      setRegions(r => [...r, { id: _nextId++, page: activePage, xNorm, yNorm, wNorm, hNorm }])
    }
  }

  /* ── apply / download ────────────────────────────────────────────────── */
  const apply = async () => {
    if (!file || !canRedact) return
    setStatus('loading'); setErrMsg('')
    try {
      const { data } = await clientRedact(file, activeTerms, redactColor, null, regions)
      downloadBlob(data, 'redacted.pdf')
      setStatus('done')
      setTimeout(() => setStatus('idle'), 3000)
    } catch (e) {
      setErrMsg(e.message || 'Redaction failed')
      setStatus('idle')
    }
  }

  /* ════════════════════════════════════════════════════════════ render ══ */
  return (
    <div style={{ height: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

      <TopBar
        onBack={onBack} title="◆ Redact Text" subtitle="Permanently black out sensitive text"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}
      />

      {/* ── Drop zone ── */}
      {!file ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px' }}>
          <div style={{ maxWidth: '460px', width: '100%' }}>
            <div
              {...getRootProps()}
              style={{ background: isDragActive ? 'var(--tint-red)' : 'var(--bg2)', border: `2px dashed ${isDragActive ? 'var(--red)' : 'var(--border)'}`, borderRadius: '16px', padding: '56px 40px', textAlign: 'center', cursor: 'pointer' }}
            >
              <input {...getInputProps()} />
              <div style={{ width: '48px', height: '48px', borderRadius: '14px', background: 'var(--bg3)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px', color: 'var(--brand)' }}>
                <Lock size={24} />
              </div>
              <p style={{ color: 'var(--text)', fontWeight: 600, fontSize: '15px', marginBottom: '7px' }}>Drop your PDF here</p>
              <p style={{ color: 'var(--text3)', fontSize: '12px' }}>or click to browse</p>
            </div>
          </div>
        </div>

      ) : (
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

          {/* ════ Panel 1 — Settings (312px, matching WatermarkToolPage) ════ */}
          <div style={{ width: '312px', flexShrink: 0, borderRight: '1px solid var(--border)', overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px', background: 'var(--bg2)' }}>

            {/* File chip */}
            <div style={{ background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ display:'flex', alignItems:'center', gap:'8px', fontSize: '12px', fontWeight: 500, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth:0 }}>
                <FileText size={14} color="var(--brand)" style={{ flexShrink:0 }} />
                <span style={{ overflow:'hidden', textOverflow:'ellipsis' }}>{file.name}</span>
              </span>
              <button onClick={() => { setFile(null); setPages([]); pdfDocRef.current = null }} style={{ background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer', padding:'4px', borderRadius: '6px', display:'flex', alignItems:'center', flexShrink: 0 }} aria-label="Remove file"><X size={14} /></button>
            </div>

            {/* ── Redact Terms ── */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <p style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '.04em', color: 'var(--text)', margin: 0 }}>Redact Terms</p>
                <span style={{ fontSize: '11px', color: activeTerms.length ? 'var(--red)' : 'var(--text3)', fontWeight: 700 }}>{activeTerms.length} active</span>
              </div>

              {terms.map((term, idx) => {
                const col = BADGE_COLORS[idx % BADGE_COLORS.length]
                return (
                  <div key={term.id} style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: 'var(--bg4)', border: `1px solid ${term.text.trim() ? col + '55' : 'var(--border)'}`, borderRadius: '6px', padding: '8px 10px', transition: 'border-color 0.15s' }}>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: col, flexShrink: 0 }} />
                      <input
                        value={term.text}
                        onChange={e => updateTerm(term.id, { text: e.target.value })}
                        placeholder={`Term ${idx + 1}…`}
                        style={{ flex: 1, background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 12px', fontSize: '13px', outline: 'none', minWidth: 0 }}
                      />
                      {terms.length > 1 && (
                        <button onClick={() => removeTerm(term.id)} style={{ background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer', padding: '4px', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                          <X size={14} />
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '12px', paddingLeft: '16px' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', color: 'var(--text2)' }}>
                        <input type="checkbox" checked={term.caseSensitive} onChange={e => updateTerm(term.id, { caseSensitive: e.target.checked })} style={{ accentColor: col, width: '14px', height: '14px' }} />
                        Aa case
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px', color: 'var(--text2)' }}>
                        <input type="checkbox" checked={term.wholeWord} onChange={e => updateTerm(term.id, { wholeWord: e.target.checked })} style={{ accentColor: col, width: '14px', height: '14px' }} />
                        Whole word
                      </label>
                    </div>
                  </div>
                )
              })}

              <button
                onClick={addTerm}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', width: '100%', height: '36px', borderRadius: '6px', border: '1px dashed var(--border)', background: 'transparent', color: 'var(--text2)', cursor: 'pointer', fontSize: '12px', fontWeight: 600, transition: 'border-color 0.15s, color 0.15s' }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = 'var(--red)'; e.currentTarget.style.color = 'var(--red)' }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.color = 'var(--text2)' }}
              >
                <Plus size={14} /> Add another term
              </button>

              {activeTerms.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {activeTerms.map(t => {
                    const termIdx = terms.findIndex(x => x.id === t.id)
                    const col = BADGE_COLORS[termIdx % BADGE_COLORS.length]
                    return (
                      <span key={t.id} style={{ fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '6px', background: col + '22', color: col, border: `1px solid ${col}55` }}>
                        {t.text.length > 16 ? t.text.slice(0, 14) + '…' : t.text}
                      </span>
                    )
                  })}
                </div>
              )}
            </div>

            {/* ── Drawn Regions ── */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <p style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '.04em', color: 'var(--text)', margin: 0 }}>Drawn Boxes</p>
                <span style={{ fontSize: '11px', color: regions.length ? 'var(--red)' : 'var(--text3)', fontWeight: 700 }}>{regions.length} total</span>
              </div>
              <p style={{ fontSize: '11px', color: 'var(--text3)', margin: 0, lineHeight: 1.4 }}>
                Drag on any page preview to redact scans, images, or signatures.
              </p>
              {pageRegions.length > 0 && (
                <button
                  onClick={() => setRegions(r => r.filter(x => x.page !== activePage))}
                  style={{ height: '32px', padding: '0 10px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg4)', color: 'var(--text2)', cursor: 'pointer', fontSize: '12px', fontWeight: 600 }}
                >
                  Clear {pageRegions.length} box{pageRegions.length > 1 ? 'es' : ''} on p.{activePage}
                </button>
              )}
            </div>

            {/* ── Fill colour ── */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <p style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '.04em', color: 'var(--text)', margin: 0 }}>Redaction Fill</p>
              <div style={{ display: 'flex', gap: '8px' }}>
                {FILL_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => setRedactColor(opt.value)}
                    style={{ flex: 1, height: '48px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px', padding: '4px', borderRadius: '6px', cursor: 'pointer', border: `1px solid ${redactColor === opt.value ? 'var(--red)' : 'var(--border)'}`, background: redactColor === opt.value ? 'var(--tint-red)' : 'var(--bg4)', transition: 'border-color 0.12s, background 0.12s' }}
                  >
                    <div style={{ width: '26px', height: '14px', borderRadius: '3px', background: opt.swatch, border: '1px solid var(--border2)' }} />
                    <span style={{ fontSize: '11px', color: redactColor === opt.value ? 'var(--red)' : 'var(--text2)', fontWeight: 600 }}>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* ── Preview toggle ── */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <span style={{ fontSize: '12px', color: 'var(--text)', fontWeight: 600 }}>Live Preview</span>
                <p style={{ fontSize: '11px', color: 'var(--text3)', margin: '2px 0 0' }}>Shows exact redaction boxes</p>
              </div>
              <button
                onClick={() => setShowPreview(v => !v)}
                style={{ height: '32px', display: 'flex', alignItems: 'center', gap: '6px', padding: '0 12px', borderRadius: '6px', border: `1px solid ${showPreview ? 'var(--red)' : 'var(--border)'}`, background: showPreview ? 'var(--tint-red)' : 'var(--bg4)', color: showPreview ? 'var(--red)' : 'var(--text2)', cursor: 'pointer', fontSize: '12px', fontWeight: 600, transition: 'border-color 0.12s, background 0.12s' }}
              >
                {showPreview ? <Eye size={13} /> : <EyeOff size={13} />}
                {showPreview ? 'On' : 'Off'}
              </button>
            </div>

            {/* ── Warning ── */}
            <div style={{ display: 'flex', gap: '8px', background: 'var(--tint-red)', border: '1px solid var(--tint-red-border)', borderRadius: '6px', padding: '8px 12px', fontSize: '11px', color: 'var(--red)' }}>
              <ShieldCheck size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>Redaction is <strong>permanent</strong>: text is removed from the PDF and cannot be recovered.</span>
            </div>

            {errMsg && (
              <div style={{ display: 'flex', gap: '8px', background: 'rgba(229,83,75,0.1)', border: '1px solid rgba(229,83,75,0.3)', borderRadius: '6px', padding: '8px 12px', fontSize: '11px', color: 'var(--red)' }}>
                <AlertCircle size={12} style={{ flexShrink: 0, marginTop: '1px' }} /> {errMsg}
              </div>
            )}

            <button
              onClick={apply}
              disabled={!file || status === 'loading' || !canRedact}
              title={!canRedact ? 'Add a term or draw a redaction box' : ''}
              style={{
                width: '100%', height: '42px', flexShrink: 0, marginTop: 'auto',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                borderRadius: '6px', border: 'none',
                background: status === 'done' ? 'var(--green)' : status === 'loading' ? 'var(--bg3)' : !canRedact ? 'var(--bg4)' : 'var(--red)',
                color: status === 'loading' || !canRedact ? 'var(--text3)' : 'var(--ink-on-accent)',
                fontWeight: 700, fontSize: '13px',
                cursor: (!canRedact || status === 'loading') ? 'not-allowed' : 'pointer',
                transition: 'background 0.2s, opacity 0.2s', whiteSpace: 'nowrap',
              }}
            >
              {status === 'loading'
                ? <><Loader2 size={14} className="spin" /> Redacting…</>
                : status === 'done'
                  ? <><CheckCircle size={14} /> Downloaded!</>
                  : <><Download size={14} /> Redact &amp; Download</>}
            </button>
          </div>

          {/* ════ Panel 2 — Thumbnail strip (168px, matching WatermarkToolPage) ════ */}
          <div style={{ width: '168px', flexShrink: 0, borderRight: '1px solid var(--border)', background: 'var(--bg2)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px' }}>
            <div style={{ padding: '6px 4px', borderBottom: '1px solid var(--border)', fontSize: '11px', fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.06em', position: 'sticky', top: 0, background: 'var(--bg2)', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
              Pages {loading && <Loader2 size={11} className="spin" />}
            </div>
            {pages.map(p => {
              const active = activePage === p.page
              const boxCount = regions.filter(r => r.page === p.page).length
              const redactCount = (termCounts[p.page] || 0) + boxCount
              return (
                <div key={p.page} onClick={() => setActivePage(p.page)} style={{ padding: '4px', borderRadius: '6px', cursor: 'pointer', background: active ? 'var(--tint-red)' : 'transparent', transition: 'background 0.1s' }}>
                  <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '4px' }}>
                    <span style={{ fontSize: '10px', fontWeight: 700, padding: '1px 7px', borderRadius: '999px', background: redactCount > 0 ? 'var(--tint-red)' : 'var(--bg3)', color: redactCount > 0 ? 'var(--red)' : 'var(--text3)', border: `1px solid ${redactCount > 0 ? 'var(--tint-red-border)' : 'var(--border)'}` }}>
                      {redactCount} redact{redactCount === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div style={{ border: `2px solid ${active ? 'var(--red)' : 'var(--border)'}`, borderRadius: '6px', overflow: 'hidden' }}>
                    <img src={p.img} alt={`p${p.page}`} style={{ width: '100%', display: 'block' }} />
                  </div>
                  <span style={{ fontSize: '11px', fontWeight: active ? 700 : 500, color: active ? 'var(--red)' : 'var(--text)', display: 'block', textAlign: 'center', marginTop: '6px' }}>p.{p.page}</span>
                </div>
              )
            })}
          </div>

          {/* ════ Panel 3 — Preview workspace ════ */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--bg3)' }}>

            {/* Header bar */}
            <div style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
              <span style={{ fontSize: '13px', color: 'var(--text)', fontWeight: 600 }}>Page {activePage} of {pages.length}</span>
              <span style={{ fontSize: '12px', color: canRedact ? 'var(--red)' : 'var(--text3)' }}>
                {canRedact ? `● ${activeTerms.length} term${activeTerms.length === 1 ? '' : 's'}, ${regions.length} box${regions.length === 1 ? '' : 'es'}` : '○ no redactions set'}
              </span>
              {previewing && (
                <span style={{ fontSize: '12px', color: 'var(--red)', marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Loader2 size={12} className="spin" /> rendering…
                </span>
              )}
              <div style={{ display: 'flex', gap: '8px', marginLeft: previewing ? '0' : 'auto' }}>
                <button onClick={() => setActivePage(p => Math.max(1, p - 1))} disabled={activePage <= 1} style={{ width: '32px', height: '32px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg3)', color: 'var(--text)', cursor: activePage <= 1 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: activePage <= 1 ? 0.4 : 1 }}>
                  <ChevronLeft size={14} />
                </button>
                <button onClick={() => setActivePage(p => Math.min(pages.length, p + 1))} disabled={activePage >= pages.length} style={{ width: '32px', height: '32px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg3)', color: 'var(--text)', cursor: activePage >= pages.length ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: activePage >= pages.length ? 0.4 : 1 }}>
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            {/* Preview area */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', minHeight: 0 }}>
              {!pages.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', color: 'var(--text3)' }}>
                  <Loader2 size={26} color="var(--red)" className="spin" style={{ marginBottom: '10px' }} />
                  <p style={{ fontSize: '13px' }}>Loading pages…</p>
                </div>
              ) : (
                <div style={{ textAlign: 'center', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <p style={{ fontSize: '12px', color: 'var(--text3)', marginBottom: '12px', fontWeight: 500 }}>
                    {showPreview
                      ? 'Live preview: drag to draw redaction boxes'
                      : 'Preview off: showing original page'}
                  </p>

                  {/* Term legend */}
                  {activeTerms.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'center', marginBottom: '12px' }}>
                      {activeTerms.map(t => {
                        const termIdx = terms.findIndex(x => x.id === t.id)
                        const col = BADGE_COLORS[termIdx % BADGE_COLORS.length]
                        return (
                          <span key={t.id} style={{ fontSize: '11px', fontWeight: 700, padding: '3px 9px', borderRadius: '6px', background: col + '22', color: col, border: `1px solid ${col}55` }}>
                            ■ "{t.text}"
                            {t.caseSensitive && <span style={{ opacity: 0.7 }}> Aa</span>}
                            {t.wholeWord     && <span style={{ opacity: 0.7 }}> W</span>}
                          </span>
                        )
                      })}
                    </div>
                  )}

                  {/* Page image + drag-to-redact box overlay */}
                  {previewSrc ? (
                    <div
                      onPointerDown={onBoxDown}
                      onPointerMove={onBoxMove}
                      onPointerUp={onBoxUp}
                      style={{ position: 'relative', display: 'inline-block', maxWidth: '520px', cursor: 'crosshair', userSelect: 'none', touchAction: 'none' }}
                    >
                      <img
                        ref={imgRef}
                        src={previewSrc}
                        alt={`page ${activePage} preview`}
                        draggable={false}
                        style={{ maxWidth: '520px', maxHeight: 'calc(100vh - 210px)', width: '100%', objectFit: 'contain', boxShadow: 'var(--shadow-page)', borderRadius: '6px', background: 'var(--paper)', display: 'block', margin: '0 auto' }}
                      />
                      {dragBox && (
                        <div style={{
                          position: 'absolute', pointerEvents: 'none',
                          left: `${Math.min(dragBox.x0, dragBox.x1) * 100}%`,
                          top: `${Math.min(dragBox.y0, dragBox.y1) * 100}%`,
                          width: `${Math.abs(dragBox.x1 - dragBox.x0) * 100}%`,
                          height: `${Math.abs(dragBox.y1 - dragBox.y0) * 100}%`,
                          border: '2px dashed var(--red)', background: 'var(--tint-red)',
                        }} />
                      )}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '40px', gap: '10px' }}>
                      <Loader2 size={20} className="spin" color="#e53935" style={{ opacity: 0.6 }} />
                      <p style={{ fontSize: '12px', color: 'var(--text3)' }}>Rendering preview…</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
