import React, { useState, useCallback, useEffect, useRef } from 'react'
import { useDropzone } from 'react-dropzone'
import TopBar from '../components/TopBar'
import DropZone from '../components/DropZone'
import {
  Loader2, CheckCircle, AlertCircle,
  Bold, Italic, ChevronDown, Hash,
  FileText, X, BookOpen, ChevronLeft, ChevronRight, Download,
  ArrowUpLeft, ArrowUp, ArrowUpRight, ArrowLeft, Circle, ArrowRight, ArrowDownLeft, ArrowDown, ArrowDownRight,
} from 'lucide-react'
import { clientPageNumbers } from '../utils/editClient'
import { downloadBlob } from '../utils/api'
import { runSimpleBatch } from '../utils/batchClient'
import { SimpleFileList, DOC_COLORS } from '../components/BatchWorkspace'
import { getThumbnailsProgressive, getFullResPage } from '../utils/thumbCache'

const FONTS = ['Helvetica', 'Times New Roman', 'Courier', 'Arial', 'Georgia']

const POSITIONS = [
  'top-left',    'top-center',    'top-right',
  'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]
const POS_ICONS = {
  'top-left': ArrowUpLeft, 'top-center': ArrowUp, 'top-right': ArrowUpRight,
  'middle-left': ArrowLeft, 'middle-center': Circle, 'middle-right': ArrowRight,
  'bottom-left': ArrowDownLeft, 'bottom-center': ArrowDown, 'bottom-right': ArrowDownRight,
}

const FORMAT_OPTIONS = [
  { id: 'number_only',  label: 'Insert only page number (recommended)', template: '{n}' },
  { id: 'page_n',       label: 'Page {n}',                              template: 'Page {n}' },
  { id: 'page_n_total', label: 'Page {n} of {p}',                      template: 'Page {n} of {total}' },
  { id: 'custom',       label: 'Custom',                                template: '' },
]

/* ── Reusable atoms ───────────────────────────────────────────────────── */
function PositionGrid({ value, onChange, ink }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '8px' }}>
      {POSITIONS.map(pos => {
        const PosIcon = POS_ICONS[pos]
        return (
          <button
            key={pos}
            onClick={() => onChange(pos)}
            title={pos}
            aria-label={pos}
            style={{
              width: '36px', height: '36px', borderRadius: '6px',
              border: `1px solid ${value === pos ? 'var(--brand)' : 'var(--border)'}`,
              background: value === pos ? 'var(--brand)' : 'var(--bg3)',
              color: value === pos ? 'var(--ink-on-accent)' : ink,
              cursor: 'pointer', fontSize: '14px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              transition: 'background 0.12s, border-color 0.12s',
            }}
          >
            <PosIcon size={14} aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}

function SliderRow({ label, value, min, max, step, onChange, fmt, ink }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
        <label style={{ fontSize: '12px', color: ink, fontWeight: 600 }}>{label}</label>
        <span style={{ fontSize: '12px', color: 'var(--brand)', fontWeight: 700 }}>{fmt(value)}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={e => onChange(+e.target.value)}
        style={{ width: '100%', accentColor: 'var(--brand)', cursor: 'pointer' }}
      />
    </div>
  )
}

function Section({ title, children, ink, noBorder }) {
  return (
    <div style={{
      borderTop: noBorder ? 'none' : '1px solid var(--border)',
      paddingTop: noBorder ? '0' : '16px',
      display: 'flex', flexDirection: 'column', gap: '8px',
    }}>
      {title && (
        <p style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '.04em', color: ink, margin: 0 }}>
          {title}
        </p>
      )}
      {children}
    </div>
  )
}

function PageRangeControl({ onChange, ink }) {
  const [mode, setMode] = useState('all')
  const [custom, setCustom] = useState('')
  const handleMode = m => { setMode(m); onChange(m !== 'custom' ? m : custom) }
  const handleCustom = v => { setCustom(v); onChange(v) }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ display: 'flex', gap: '8px' }}>
        {['all', 'odd', 'even', 'custom'].map(o => {
          const active = mode === o
          return (
            <button
              key={o}
              aria-pressed={active}
              onClick={() => handleMode(o)}
              style={{
                flex: 1, height: '32px', fontSize: '11px', fontWeight: active ? 700 : 600, borderRadius: '6px',
                border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
                background: active ? 'var(--accent)' : 'var(--bg3)',
                color: active ? 'var(--ink-on-accent)' : ink,
                cursor: 'pointer', textTransform: 'capitalize',
              }}
            >{o}</button>
          )
        })}
      </div>
      {mode === 'custom' && (
        <input
          value={custom}
          onChange={e => handleCustom(e.target.value)}
          placeholder="e.g. 1-3, 5, 8"
          style={{
            width: '100%', background: 'var(--bg3)', color: ink,
            border: '1px solid var(--border)', borderRadius: '6px',
            padding: '8px 12px', fontSize: '12px', outline: 'none', boxSizing: 'border-box',
          }}
        />
      )}
    </div>
  )
}

/* ── CSS position map for the HTML overlay (preview-only) ─────────────── */
function overlayStyle(position) {
  const isTop = position.startsWith('top'), isMid = position.startsWith('middle')
  const isCenterH = position.endsWith('center'), isRight = position.endsWith('right')
  return {
    position: 'absolute',
    top:    isTop ? '5%' : isMid ? '50%' : undefined,
    bottom: !isTop && !isMid ? '5%' : undefined,
    left:   !isRight ? (isCenterH ? '50%' : '5%') : undefined,
    right:  isRight ? '5%' : undefined,
    transform: isCenterH && isMid ? 'translate(-50%,-50%)' : isCenterH ? 'translateX(-50%)' : isMid ? 'translateY(-50%)' : undefined,
  }
}

function isPageSelected(n, total, range) {
  const r = (range || '').trim().toLowerCase()
  if (!r || r === 'all') return true
  if (r === 'odd') return n % 2 === 1
  if (r === 'even') return n % 2 === 0
  return r.split(',').some(p => { const t = p.trim(); if (t.includes('-')) { const [a, b] = t.split('-').map(Number); return n >= a && n <= b } return Number(t) === n })
}

/* ── Main component ───────────────────────────────────────────────────── */
let pnSeq = 0

export default function PageNumberToolPage({
  onBack, initialFiles, dark, onToggleTheme, onGoHome,
  showCategories, activeCategory, onCategoryChange, search, onSearch,
}) {
  const [files,      setFiles]      = useState([])
  const [activeId,   setActiveId]   = useState(null)
  const [pages,      setPages]      = useState([])
  const [activePage, setActivePage] = useState(1)
  const [loading,    setLoading]    = useState(false)
  // Number options
  const [formatMode, setFormatMode] = useState('page_n_total')
  const [template,   setTemplate]   = useState('Page {n} of {total}')
  const [firstNum,   setFirstNum]   = useState(1)
  const [rangeFrom,  setRangeFrom]  = useState(1)
  const [rangeTo,    setRangeTo]    = useState('')

  // Layout
  const [position,    setPosition]    = useState('bottom-center')
  const [facingPages, setFacingPages] = useState(false)

  // Typography
  const [font,     setFont]     = useState('Helvetica')
  const [bold,     setBold]     = useState(true)
  const [italic,   setItalic]   = useState(false)
  const [color,    setColor]    = useState('#000000')
  const [fontSize, setFontSize] = useState(11)
  const [opacity,  setOpacity]  = useState(0.9)

  // Apply to
  const [pageRange, setPageRange] = useState('all')

  // Apply state
  const [state,  setState]  = useState('idle')
  const [errMsg, setErrMsg] = useState('')
  const [pct,    setPct]    = useState(0)


  const activeItem = files.find(x => x.id === activeId) || files[0] || null
  const file = activeItem?.file || null

  const onDrop = useCallback(accepted => {
    if (!accepted?.length) return
    const items = accepted.map(f => { const id = `pn${++pnSeq}`; return { id, file: f, color: DOC_COLORS[(pnSeq - 1) % DOC_COLORS.length] } })
    setFiles(prev => [...prev, ...items])
    setActiveId(prev => prev || items[0].id)
    setErrMsg('')
  }, [])
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop, accept: { 'application/pdf': ['.pdf'] },
  })
  const seededRef = useRef(false)
  useEffect(() => {
    if (!seededRef.current && initialFiles?.length) {
      seededRef.current = true
      onDrop(initialFiles)
    }
  }, [initialFiles, onDrop])

  const selectFile = (id) => {
    if (id === activeItem?.id) { setActivePage(1); return }
    setActiveId(id); setActivePage(1); setPages([]); setHiResImg(null)
  }
  const removeFile = (id) => {
    setFiles(prev => {
      const next = prev.filter(x => x.id !== id)
      if (id === activeItem?.id) { setActiveId(next[0]?.id ?? null); setActivePage(1); setPages([]); setHiResImg(null) }
      return next
    })
  }

  useEffect(() => {
    if (!file) { setPages([]); setLoading(false); return }
    let off = false
    setPages([]); setLoading(true)
    let first = true
    getThumbnailsProgressive(file, t => {
      if (off) return
      if (first) { setLoading(false); first = false }
      if (t.img) setPages(p => [...p, t])
    }, 5).catch(() => { if (!off) setLoading(false) })
    return () => { off = true }
  }, [file])

  const activeThumb = pages.find(p => p.page === activePage)
  const [hiResImg, setHiResImg] = useState(null)

  useEffect(() => {
    setHiResImg(null)
    if (!file || !activePage) return
    let off = false
    getFullResPage(file, activePage, 1.6).then(t => { if (!off && t?.img) setHiResImg(t.img) }).catch(() => {})
    return () => { off = true }
  }, [file, activePage])

  // page number text for the HTML overlay (re-computed on every render, no async needed)
  const pageNumText = template
    .replace('{n}', String(firstNum + activePage - 1))
    .replace('{total}', String(pages.length))
    .replace('{p}', String(pages.length))

  const buildOpts = () => ({
    template: template.replaceAll('{p}', '{total}'),
    firstNum, rangeFrom, rangeTo, position, facingPages,
    font, bold, italic, color, fontSize, opacity, pageRange,
  })

  const apply = async () => {
    if (!files.length) return
    setState('loading'); setErrMsg(''); setPct(0)
    try {
      const rawFiles = files.map(x => x.file)
      const isBatch = rawFiles.length > 1
      const opts = buildOpts()
      const response = await runSimpleBatch(rawFiles, (f, p) => clientPageNumbers(f, opts, p), 'numbered', p => setPct(Math.round((p.done / Math.max(1, p.total)) * 100)))
      downloadBlob(response.data, isBatch ? 'numbered_files.zip' : 'numbered.pdf')
      if (response.errors?.length) setErrMsg(`${response.errors.length} file(s) failed: ${response.errors.join('; ')}`)
      setState('done'); setTimeout(() => setState('idle'), 3000)
    } catch (e) {
      setErrMsg('Error: ' + (e.response?.data?.detail || e.message)); setState('idle')
    }
  }

  const ink = dark ? '#FFFFFF' : 'var(--text)'
  const thumbSrc = hiResImg || activeThumb?.img

  return (
    <div className="tp-page-root" style={{ height: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <TopBar
        onBack={onBack} title="# Add Page Numbers"
        subtitle="Flexible page numbering with live preview"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}
      />

      {!file ? (
        <DropZone
          getRootProps={getRootProps}
          getInputProps={getInputProps}
          isDragActive={isDragActive}
          subtitle="or click to browse — multiple PDFs supported"
          icon={<span style={{ fontSize: '20px', fontWeight: 700 }}>#</span>}
        />
      ) : (
        /* ── 3-panel layout: settings | thumbnail strip | large preview ── */
        <div className="tp-split-wrap" style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

          {/* ━━ Panel 1: Settings (312px) ━━ */}
          <div className="tp-controls-panel" style={{ width: 'clamp(312px, 28vw, 400px)', flexShrink: 0, borderRight: '1px solid var(--border)', overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px', background: 'var(--bg2)' }}>

            <SimpleFileList files={files} activeId={activeItem?.id} onSelect={selectFile} onRemove={removeFile}
              getRootProps={getRootProps} getInputProps={getInputProps} isDragActive={isDragActive} ink={ink} />

            {/* ── Page Number Options ── */}
            <Section title="Page Number Options" ink={ink} noBorder>
              <div>
                <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>Text</label>
                <div style={{ position: 'relative' }}>
                  <select
                    value={formatMode}
                    onChange={e => {
                      const val = e.target.value
                      setFormatMode(val)
                      const opt = FORMAT_OPTIONS.find(o => o.id === val)
                      if (opt && val !== 'custom') {
                        setTemplate(opt.template)
                      }
                    }}
                    style={{
                      width: '100%', height: '36px', background: 'var(--bg3)', color: ink,
                      border: '1px solid var(--border)', borderRadius: '6px',
                      padding: '0 28px 0 12px', fontSize: '13px', outline: 'none',
                      appearance: 'none', cursor: 'pointer',
                    }}
                  >
                    {FORMAT_OPTIONS.map(opt => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                  <ChevronDown size={13} color={ink} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
                </div>

                {formatMode === 'custom' && (
                  <div style={{ marginTop: '8px' }}>
                    <input
                      value={template}
                      onChange={e => setTemplate(e.target.value)}
                      placeholder="e.g. Page {n} of {p} or – {n} –"
                      style={{
                        width: '100%', background: 'var(--bg3)', color: ink,
                        border: `1px solid ${template.trim() ? 'var(--brand)' : 'var(--border)'}`, borderRadius: '6px',
                        padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box', fontFamily: 'monospace',
                      }}
                    />
                    <div style={{ marginTop: '8px' }}>
                      <p style={{ fontSize: '11px', color: ink, marginBottom: '8px' }}>Placeholders:</p>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        {[['{n}', 'Current page number'], ['{p}', 'Total page count']].map(([ph, tip]) => (
                          <button
                            type="button"
                            key={ph}
                            onClick={() => setTemplate(t => t + ph)}
                            title={tip}
                            style={{
                              fontSize: '11px', padding: '6px 10px', borderRadius: '6px', fontWeight: 600,
                              border: '1px solid var(--border)', background: 'var(--bg3)',
                              color: 'var(--brand)', cursor: 'pointer', fontFamily: 'monospace',
                            }}
                          >{ph}</button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div>
                  <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>First Number</label>
                  <input
                    type="number" min={0} value={firstNum}
                    onChange={e => setFirstNum(+e.target.value)}
                    style={{ width: '100%', background: 'var(--bg3)', color: ink, border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>From Page</label>
                  <input
                    type="number" min={1} value={rangeFrom}
                    onChange={e => setRangeFrom(+e.target.value)}
                    style={{ width: '100%', background: 'var(--bg3)', color: ink, border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box' }}
                  />
                </div>
              </div>
              <div>
                <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>
                  To Page <span style={{ color: ink, fontWeight: 400, opacity: 0.85 }}>(leave blank for last)</span>
                </label>
                <input
                  type="number" min={1} value={rangeTo}
                  onChange={e => setRangeTo(e.target.value)}
                  placeholder="Last page"
                  style={{ width: '100%', background: 'var(--bg3)', color: ink, border: '1px solid var(--border)', borderRadius: '6px', padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box' }}
                />
              </div>
            </Section>

            {/* ── Layout & Position ── */}
            <Section title="Layout & Position" ink={ink}>
              <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start' }}>
                <div>
                  <p style={{ fontSize: '12px', color: ink, fontWeight: 600, marginBottom: '8px' }}>Position</p>
                  <PositionGrid value={position} onChange={setPosition} ink={ink} />
                </div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <p style={{ fontSize: '12px', color: ink, fontWeight: 600, marginBottom: '0' }}>Page Mode</p>
                  {[['single', 'Single Page'], ['facing', 'Facing Pages']].map(([val, label]) => (
                    <button
                      key={val}
                      onClick={() => setFacingPages(val === 'facing')}
                      style={{
                        fontSize: '12px', fontWeight: 600, padding: '8px 10px', borderRadius: '6px', textAlign: 'left',
                        border: `1px solid ${facingPages === (val === 'facing') ? 'var(--brand)' : 'var(--border)'}`,
                        background: facingPages === (val === 'facing') ? 'rgba(249,115,22,0.18)' : 'var(--bg3)',
                        color: ink, cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        {val === 'facing' ? <BookOpen size={12} /> : <FileText size={12} />} {label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </Section>

            {/* ── Typography ── */}
            <Section title="Typography" ink={ink}>
              <div>
                <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>Font Family</label>
                <div style={{ position: 'relative' }}>
                  <select
                    value={font} onChange={e => setFont(e.target.value)}
                    style={{ width: '100%', height: '36px', background: 'var(--bg3)', color: ink, border: '1px solid var(--border)', borderRadius: '6px', padding: '0 12px', fontSize: '13px', outline: 'none', appearance: 'none', cursor: 'pointer' }}
                  >
                    {FONTS.map(f => <option key={f} value={f}>{f}</option>)}
                  </select>
                  <ChevronDown size={13} color={ink} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                {[[bold, setBold, <Bold size={14} />, 'B'], [italic, setItalic, <Italic size={14} />, 'I']].map(([val, set, icon, key]) => (
                  <button
                    key={key}
                    onClick={() => set(!val)}
                    style={{
                      width: '36px', height: '36px', flexShrink: 0, borderRadius: '6px',
                      border: `1px solid ${val ? 'var(--brand)' : 'var(--border)'}`,
                      background: val ? 'rgba(249,115,22,0.2)' : 'var(--bg3)',
                      color: ink, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                  >{icon}</button>
                ))}
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flex: 1, background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '6px', padding: '0 10px', height: '36px', cursor: 'pointer' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: ink }}>Color</span>
                  <input
                    type="color" value={color} onChange={e => setColor(e.target.value)}
                    style={{ width: '28px', height: '20px', padding: 0, border: 'none', borderRadius: '4px', cursor: 'pointer', background: 'none' }}
                  />
                </label>
              </div>

              <SliderRow label="Font Size" value={fontSize} min={6} max={36} step={1} onChange={setFontSize} fmt={v => `${v}pt`} ink={ink} />
            </Section>

            {/* ── Appearance ── */}
            <Section title="Appearance" ink={ink}>
              <SliderRow label="Opacity" value={opacity} min={0.05} max={1} step={0.05} onChange={setOpacity} fmt={v => `${Math.round(v * 100)}%`} ink={ink} />
            </Section>

            {/* ── Apply to Pages ── */}
            <Section title="Apply to Pages" ink={ink}>
              <PageRangeControl onChange={setPageRange} ink={ink} />
            </Section>

            {/* Error */}
            {errMsg && (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', background: 'rgba(229,83,75,0.1)', border: '1px solid rgba(229,83,75,0.3)', borderRadius: '6px', padding: '8px 12px', fontSize: '12px', color: 'var(--red)', lineHeight: 1.5 }}>
                <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '1px' }} /> {errMsg}
              </div>
            )}

            {/* Apply button */}
            <button
              onClick={apply}
              disabled={!file || state === 'loading'}
              style={{
                width: '100%', height: '42px', flexShrink: 0, marginTop: 'auto',
                background: state === 'done' ? 'var(--green)' : state === 'loading' ? 'var(--bg3)' : 'var(--brand)',
                color: 'var(--ink-on-accent)', border: 'none', borderRadius: '6px', cursor: 'pointer',
                fontWeight: 700, fontSize: '13px',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                opacity: !file ? 0.5 : 1, whiteSpace: 'nowrap',
              }}
            >
              {state === 'loading'
                ? <><Loader2 size={15} className="spin" /> Adding page numbers {pct}%</>
                : state === 'done'
                ? <><CheckCircle size={15} /> Downloaded!</>
                : <><Download size={14} /> {files.length > 1 ? `Download ${files.length} PDFs (.zip)` : 'Download with Page Numbers'}</>}
            </button>
          </div>

          {/* ━━ Panel 2: Thumbnail strip (168px) — scrolls independently ━━ */}
          <div className="tp-thumbs-strip" style={{ width: '168px', flexShrink: 0, borderRight: '1px solid var(--border)', background: 'var(--bg2)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px' }}>
            <div className="tp-thumbs-head" style={{ padding: '6px 4px', borderBottom: '1px solid var(--border)', fontSize: '11px', fontWeight: 700, color: ink, textTransform: 'uppercase', letterSpacing: '.06em', position: 'sticky', top: 0, background: 'var(--bg2)', zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
              Pages {loading && <Loader2 size={11} className="spin" />}
            </div>
            {pages.map(p => {
              const sel = isPageSelected(p.page, pages.length, pageRange)
              const active = activePage === p.page
              return (
                <div key={p.page} onClick={() => setActivePage(p.page)}
                  style={{ padding: '4px', borderRadius: '6px', cursor: 'pointer', background: active ? 'rgba(249,115,22,0.12)' : 'transparent', position: 'relative', transition: 'background 0.1s' }}>
                  <div style={{ border: `2px solid ${active ? 'var(--brand)' : 'var(--border)'}`, borderRadius: '6px', overflow: 'hidden' }}>
                    <img src={p.img} alt={`p${p.page}`} style={{ width: '100%', display: 'block', opacity: sel ? 1 : 0.4 }} />
                  </div>
                  <span style={{ fontSize: '11px', fontWeight: active ? 700 : 500, color: active ? 'var(--brand)' : ink, display: 'block', textAlign: 'center', marginTop: '6px' }}>p.{p.page}</span>
                  {!sel && <div style={{ position: 'absolute', top: '12px', right: '12px', background: 'var(--scrim)', color: 'var(--ink-on-accent)', fontSize: '9px', borderRadius: '4px', padding: '2px 4px' }}>skip</div>}
                </div>
              )
            })}
          </div>

          {/* ━━ Panel 3: Large preview workspace — scrolls independently ━━ */}
          <div className="tp-preview-panel" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--bg3)' }}>
            {/* Workspace header */}
            <div className="tp-preview-head" style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
              <span style={{ fontSize: '13px', color: ink, fontWeight: 600 }}>Page {activePage} of {pages.length}</span>
              <span style={{ fontSize: '12px', color: isPageSelected(activePage, pages.length, pageRange) ? 'var(--green)' : ink }}>
                {isPageSelected(activePage, pages.length, pageRange) ? '● number applied' : '○ no number'}
              </span>
              <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto' }}>
                <button onClick={() => setActivePage(p => Math.max(1, p - 1))} disabled={activePage <= 1}
                  style={{ width: '32px', height: '32px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg3)', color: ink, cursor: activePage <= 1 ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: activePage <= 1 ? 0.4 : 1 }}>
                  <ChevronLeft size={14} />
                </button>
                <button onClick={() => setActivePage(p => Math.min(pages.length, p + 1))} disabled={activePage >= pages.length}
                  style={{ width: '32px', height: '32px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg3)', color: ink, cursor: activePage >= pages.length ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: activePage >= pages.length ? 0.4 : 1 }}>
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            {/* Preview — fills available workspace cleanly */}
            <div className="tp-preview-body" style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', minHeight: 0 }}>
              {!pages.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', color: ink }}>
                  <Loader2 size={26} color="var(--brand)" className="spin" style={{ marginBottom: '10px' }} /><p style={{ fontSize: '13px', color: ink }}>Loading pages…</p>
                </div>
              ) : (
                <div style={{ textAlign: 'center', width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <p style={{ fontSize: '12px', color: ink, marginBottom: '12px', fontWeight: 500 }}>
                    Live preview: page {activePage}
                    {!isPageSelected(activePage, pages.length, pageRange) && <span style={{ marginLeft: '6px' }}>(not in range)</span>}
                  </p>
                  {thumbSrc ? (
                    /* position:relative wrapper lets the HTML pill overlay sit inside the image */
                    <div style={{ position: 'relative', maxWidth: '520px', width: '100%', margin: '0 auto', display: 'inline-block' }}>
                      <img src={thumbSrc} alt="preview"
                        style={{ width: '100%', display: 'block', objectFit: 'contain', boxShadow: 'var(--shadow-page)', borderRadius: '6px', background: 'var(--paper)' }} />
                      {isPageSelected(activePage, pages.length, pageRange) && pageNumText.trim() && (
                        <div style={{
                          ...overlayStyle(position),
                          background: 'rgba(255,255,255,0.93)',
                          border: '1px solid rgba(0,0,0,0.12)',
                          borderRadius: '4px',
                          padding: '3px 8px',
                          fontSize: `${Math.max(fontSize, 11)}px`,
                          fontWeight: bold ? 700 : 400,
                          fontStyle: italic ? 'italic' : 'normal',
                          color: color,
                          fontFamily: font === 'Times New Roman' ? 'serif' : font === 'Courier' ? 'monospace' : 'sans-serif',
                          boxShadow: '0 1px 6px rgba(0,0,0,0.18)',
                          pointerEvents: 'none',
                          whiteSpace: 'nowrap',
                          lineHeight: 1.4,
                        }}>
                          {pageNumText}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: '40px' }}><Loader2 size={20} className="spin" color="var(--brand)" style={{ opacity: 0.5 }} /></div>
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
