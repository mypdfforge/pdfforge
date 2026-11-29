import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useDropzone } from 'react-dropzone'
import TopBar from '../components/TopBar'
import {
  Upload, Loader2, CheckCircle, AlertCircle,
  Bold, Italic, ChevronDown, Hash,
  FileText, X, BookOpen
} from 'lucide-react'
import { clientPageNumbers, previewPageNumbers } from '../utils/editClient'
import { downloadBlob } from '../utils/api'

const FONTS = ['Helvetica', 'Times New Roman', 'Courier', 'Arial', 'Georgia']

const POSITIONS = [
  'top-left',    'top-center',    'top-right',
  'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]
const POS_ICONS = {
  'top-left':'↖', 'top-center':'↑', 'top-right':'↗',
  'middle-left':'←', 'middle-center':'·', 'middle-right':'→',
  'bottom-left':'↙', 'bottom-center':'↓', 'bottom-right':'↘',
}

const PRESETS = [
  { label: '{n}',               title: 'Number only' },
  { label: 'Page {n}',         title: 'Page N' },
  { label: 'Page {n} of {total}', title: 'Page N of Total' },
  { label: '{n} / {total}',    title: 'N / Total' },
  { label: '– {n} –',          title: 'Dashes' },
]

/* ── Reusable atoms ───────────────────────────────────────────────────── */
function PositionGrid({ value, onChange, ink }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '8px' }}>
      {POSITIONS.map(pos => (
        <button
          key={pos}
          onClick={() => onChange(pos)}
          title={pos}
          style={{
            width: '36px', height: '36px', borderRadius: '6px',
            border: `1px solid ${value === pos ? 'var(--brand)' : 'var(--border)'}`,
            background: value === pos ? 'var(--brand)' : 'var(--bg3)',
            color: value === pos ? '#fff' : ink,
            cursor: 'pointer', fontSize: '14px',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            transition: 'all 0.12s',
          }}
        >{POS_ICONS[pos]}</button>
      ))}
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
        {['all', 'odd', 'even', 'custom'].map(o => (
          <button
            key={o}
            onClick={() => handleMode(o)}
            style={{
              flex: 1, height: '32px', fontSize: '11px', fontWeight: 600, borderRadius: '6px',
              border: `1px solid ${mode === o ? 'var(--brand)' : 'var(--border)'}`,
              background: mode === o ? 'rgba(249,115,22,0.18)' : 'var(--bg3)',
              color: ink,
              cursor: 'pointer', textTransform: 'capitalize',
            }}
          >{o}</button>
        ))}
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

/* ── Main component ───────────────────────────────────────────────────── */
export default function PageNumberToolPage({
  onBack, dark, onToggleTheme, onGoHome,
  showCategories, activeCategory, onCategoryChange, search, onSearch,
}) {
  // File
  const [file,       setFile]       = useState(null)

  // Number options
  const [template,   setTemplate]   = useState('Page {n} of {total}')
  const [firstNum,   setFirstNum]   = useState(1)
  const [rangeFrom,  setRangeFrom]  = useState(1)
  const [rangeTo,    setRangeTo]    = useState('')   // '' = last page

  // Layout
  const [position,   setPosition]   = useState('bottom-center')
  const [facingPages,setFacingPages]= useState(false)

  // Typography
  const [font,       setFont]       = useState('Helvetica')
  const [bold,       setBold]       = useState(false)
  const [italic,     setItalic]     = useState(false)
  const [color,      setColor]      = useState('#555555')
  const [fontSize,   setFontSize]   = useState(11)
  const [opacity,    setOpacity]    = useState(0.9)

  // Apply to
  const [pageRange,  setPageRange]  = useState('all')

  // Preview / state
  const [preview,    setPreview]    = useState(null)
  const [loading,    setLoading]    = useState(false)
  const [state,      setState]      = useState('idle')
  const [errMsg,     setErrMsg]     = useState('')
  const [pct, setPct] = useState(0)
  const debounceRef = useRef(null)

  const onDrop = useCallback(a => { setFile(a[0]); setPreview(null); setErrMsg('') }, [])
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop, accept: { 'application/pdf': ['.pdf'] }, maxFiles: 1,
  })

  // Auto-preview on any setting change
  useEffect(() => {
    if (!file) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(getPreview, 700)
    return () => clearTimeout(debounceRef.current)
  }, [file, template, firstNum, rangeFrom, rangeTo, position, facingPages,
      font, bold, italic, color, fontSize, opacity, pageRange])

  const buildOpts = () => ({
    template, firstNum, rangeFrom, rangeTo, position, facingPages,
    font, bold, italic, color, fontSize, opacity, pageRange,
  })

  const getPreview = async () => {
    if (!file) return
    setLoading(true)
    try {
      setPreview(await previewPageNumbers(file, buildOpts())); setErrMsg('')
    } catch (e) {
      setErrMsg('Preview error: ' + (e.response?.data?.detail || e.message))
    } finally {
      setLoading(false)
    }
  }

  const apply = async () => {
    if (!file) return
    setState('loading'); setErrMsg(''); setPct(0)
    try {
      const response = await clientPageNumbers(file, buildOpts(), p => setPct(Math.round(p.done / p.total * 100)))
      downloadBlob(response.data, 'numbered.pdf')
      setState('done'); setTimeout(() => setState('idle'), 3000)
    } catch (e) {
      setErrMsg('Error: ' + (e.response?.data?.detail || e.message)); setState('idle')
    }
  }

  const ink = dark ? '#FFFFFF' : 'var(--text)'

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      <TopBar
        onBack={onBack} title="# Add Page Numbers"
        subtitle="Flexible page numbering with live preview"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}
      />

      <div style={{ display: 'flex', flex: 1, height: 'calc(100vh - 52px)', overflow: 'hidden' }}>

        {/* ── Sidebar (320px, 8px grid) ── */}
        <div style={{
          width: '320px', flexShrink: 0, borderRight: '1px solid var(--border)',
          overflowY: 'auto', padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px',
          background: 'var(--bg2)',
        }}>

          {/* File drop / file pill */}
          {!file ? (
            <div
              {...getRootProps()}
              style={{
                background: isDragActive ? 'rgba(249,115,22,0.08)' : 'var(--bg3)',
                border: `2px dashed ${isDragActive ? 'var(--brand)' : 'var(--border)'}`,
                borderRadius: '12px', padding: '24px 16px', textAlign: 'center', cursor: 'pointer',
              }}
            >
              <input {...getInputProps()} />
              <Upload size={20} color="var(--brand)" style={{ margin: '0 auto 8px', display: 'block' }} />
              <p style={{ color: ink, fontWeight: 600, fontSize: '14px' }}>Drop PDF here</p>
              <p style={{ color: ink, fontSize: '12px', marginTop: '4px', opacity: 0.85 }}>or click to browse</p>
            </div>
          ) : (
            <div style={{
              background: 'var(--bg3)', border: '1px solid var(--border)',
              borderRadius: '6px', padding: '8px 12px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
            }}>
              <span style={{ display:'flex', alignItems:'center', gap:'8px', fontSize: '12px', fontWeight: 500, color: ink, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', minWidth:0 }}>
                <FileText size={14} color="var(--brand)" style={{ flexShrink:0 }} />
                <span style={{ overflow:'hidden', textOverflow:'ellipsis' }}>{file.name}</span>
              </span>
              <button
                onClick={() => { setFile(null); setPreview(null); setErrMsg('') }}
                style={{ background: 'none', border: 'none', color: ink, cursor: 'pointer', padding:'4px', borderRadius:'6px', display:'flex', alignItems:'center' }}
                aria-label="Remove file"
              ><X size={14} /></button>
            </div>
          )}

          {/* ── Page Number Options ── */}
          <Section title="Page Number Options" ink={ink} noBorder>
            {/* Template / presets */}
            <div>
              <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>
                Number Format
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                {PRESETS.map(p => (
                  <button
                    key={p.label}
                    onClick={() => setTemplate(p.label)}
                    title={p.title}
                    style={{
                      fontSize: '11px', padding: '6px 10px', borderRadius: '6px', fontFamily: 'monospace', fontWeight: 600,
                      border: `1px solid ${template === p.label ? 'var(--brand)' : 'var(--border)'}`,
                      background: template === p.label ? 'rgba(249,115,22,0.18)' : 'var(--bg3)',
                      color: ink,
                      cursor: 'pointer',
                    }}
                  >{p.label}</button>
                ))}
              </div>
              <input
                value={template}
                onChange={e => setTemplate(e.target.value)}
                placeholder="e.g. Page {n} of {total}"
                style={{
                  width: '100%', background: 'var(--bg3)', color: ink,
                  border: `1px solid ${template.trim() ? 'var(--brand)' : 'var(--border)'}`, borderRadius: '6px',
                  padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box',
                  fontFamily: 'monospace',
                }}
              />
              <div style={{ marginTop: '8px' }}>
                <p style={{ fontSize: '11px', color: ink, marginBottom: '8px' }}>Placeholders:</p>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {[
                    ['{n}', 'Current page number'],
                    ['{total}', 'Total page count'],
                  ].map(([ph, tip]) => (
                    <button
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

            {/* First number + Range */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>
                  First Number
                </label>
                <input
                  type="number" min={0} value={firstNum}
                  onChange={e => setFirstNum(+e.target.value)}
                  style={{
                    width: '100%', background: 'var(--bg3)', color: ink,
                    border: '1px solid var(--border)', borderRadius: '6px',
                    padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ fontSize: '12px', color: ink, fontWeight: 600, display: 'block', marginBottom: '8px' }}>
                  From Page
                </label>
                <input
                  type="number" min={1} value={rangeFrom}
                  onChange={e => setRangeFrom(+e.target.value)}
                  style={{
                    width: '100%', background: 'var(--bg3)', color: ink,
                    border: '1px solid var(--border)', borderRadius: '6px',
                    padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box',
                  }}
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
                style={{
                  width: '100%', background: 'var(--bg3)', color: ink,
                  border: '1px solid var(--border)', borderRadius: '6px',
                  padding: '8px 12px', fontSize: '13px', outline: 'none', boxSizing: 'border-box',
                }}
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
                {[
                  ['single', 'Single Page'],
                  ['facing', 'Facing Pages'],
                ].map(([val, label]) => (
                  <button
                    key={val}
                    onClick={() => setFacingPages(val === 'facing')}
                    style={{
                      fontSize: '12px', fontWeight: 600, padding: '8px 10px', borderRadius: '6px', textAlign: 'left',
                      border: `1px solid ${facingPages === (val === 'facing') ? 'var(--brand)' : 'var(--border)'}`,
                      background: facingPages === (val === 'facing') ? 'rgba(249,115,22,0.18)' : 'var(--bg3)',
                      color: ink,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ display:'inline-flex', alignItems:'center', gap:'6px' }}>
                      {val === 'facing' ? <BookOpen size={12} /> : <FileText size={12} />} {label}
                    </span>
                  </button>
                ))}
                {facingPages && (
                  <p style={{ fontSize: '11px', color: ink, lineHeight: 1.4 }}>
                    Odd pages → right side<br />Even pages → left side
                  </p>
                )}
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
                  style={{
                    width: '100%', height: '36px', background: 'var(--bg3)', color: ink,
                    border: '1px solid var(--border)', borderRadius: '6px',
                    padding: '0 12px', fontSize: '13px', outline: 'none',
                    appearance: 'none', cursor: 'pointer',
                  }}
                >
                  {FONTS.map(f => <option key={f} value={f}>{f}</option>)}
                </select>
                <ChevronDown size={13} color={ink} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
              </div>
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              {[
                [bold, setBold, <Bold size={14} />, 'B'],
                [italic, setItalic, <Italic size={14} />, 'I'],
              ].map(([val, set, icon, key]) => (
                <button
                  key={key}
                  onClick={() => set(!val)}
                  style={{
                    width: '36px', height: '36px', flexShrink: 0, borderRadius: '6px',
                    border: `1px solid ${val ? 'var(--brand)' : 'var(--border)'}`,
                    background: val ? 'rgba(249,115,22,0.2)' : 'var(--bg3)',
                    color: ink,
                    cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >{icon}</button>
              ))}
              <label style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flex: 1,
                background: 'var(--bg3)', border: '1px solid var(--border)',
                borderRadius: '6px', padding: '0 10px', height: '36px', cursor: 'pointer',
              }}>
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
            <div style={{
              display: 'flex', alignItems: 'flex-start', gap: '8px',
              background: 'rgba(229,83,75,0.1)', border: '1px solid rgba(229,83,75,0.3)',
              borderRadius: '6px', padding: '8px 12px', fontSize: '12px',
              color: 'var(--red)', lineHeight: 1.5,
            }}>
              <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '1px' }} /> {errMsg}
            </div>
          )}

          {/* Apply button */}
          <button
            onClick={apply}
            disabled={!file || state === 'loading'}
            style={{
              height: '42px', flexShrink: 0, marginTop: 'auto',
              background: state === 'done' ? 'var(--green)' : state === 'loading' ? 'var(--bg3)' : 'var(--brand)',
              color: '#fff',
              border: 'none', borderRadius: '6px', cursor: 'pointer',
              fontWeight: 700, fontSize: '13px',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              opacity: !file ? 0.5 : 1,
            }}
          >
            {state === 'loading'
              ? <><Loader2 size={15} className="spin" /> Adding page numbers {pct}%</>
              : state === 'done'
              ? <><CheckCircle size={15} /> Downloaded!</>
              : <><Hash size={15} /> Add Page Numbers</>}
          </button>
        </div>

        {/* ── Live Preview Panel ── */}
        <div style={{
          flex: 1, background: 'var(--bg3)',
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center',
          padding: '24px', overflowY: 'auto',
        }}>
          {!file ? (
            <div style={{ textAlign: 'center', color: ink }}>
              <div style={{ fontSize: '52px', marginBottom: '14px', opacity: 0.35 }}>#</div>
              <p style={{ fontSize: '15px', fontWeight: 600, color: ink }}>Upload a PDF to see live preview</p>
              <p style={{ fontSize: '13px', marginTop: '6px', color: ink, opacity: 0.85 }}>Changes update automatically as you adjust settings</p>
            </div>
          ) : loading ? (
            <div style={{ textAlign: 'center', color: ink }}>
              <Loader2 size={32} color="var(--brand)" className="spin" style={{ display: 'block', margin: '0 auto 12px' }} />
              <p style={{ fontSize: '13px', color: ink }}>Generating preview…</p>
            </div>
          ) : preview ? (
            <div style={{ textAlign: 'center', width: '100%' }}>
              <p style={{ fontSize: '12px', color: ink, marginBottom: '12px', fontWeight: 500 }}>
                Live preview (page 1) — updates automatically
              </p>
              <img
                src={preview}
                alt="Page number preview"
                style={{
                  maxWidth: '520px', maxHeight: '78vh', width: '100%', objectFit: 'contain',
                  boxShadow: '0 8px 48px rgba(0,0,0,0.6)',
                  borderRadius: '6px', background: '#fff', display: 'block', margin: '0 auto',
                }}
              />
            </div>
          ) : (
            <div style={{ textAlign: 'center', color: ink }}>
              <Loader2 size={20} className="spin" color="var(--brand)" style={{ display: 'block', margin: '0 auto 10px', opacity: 0.5 }} />
              <p style={{ fontSize: '13px', color: ink }}>Waiting for preview…</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
