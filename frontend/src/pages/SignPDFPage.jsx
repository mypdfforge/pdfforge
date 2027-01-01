import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useDropzone } from 'react-dropzone'
import TopBar from '../components/TopBar'
import DropZone from '../components/DropZone'
import {
  Loader2, CheckCircle, AlertCircle,
  Trash2, PenTool, Type, Image as ImageIcon,
  ChevronLeft, ChevronRight, Download, Check, Lock, Plus,
  FileText, X, Maximize2,
} from 'lucide-react'
import { clientSign, pageSelected } from '../utils/editClient'
import { downloadBlob } from '../utils/api'
import { runSimpleBatch } from '../utils/batchClient'
import { SimpleFileList, DOC_COLORS } from '../components/BatchWorkspace'
import { getThumbnailsProgressive, getFullResPage } from '../utils/thumbCache'

const HANDWRITING_FONTS = [
  { name:'Dancing Script', css:"'Dancing Script', cursive",  url:'https://fonts.googleapis.com/css2?family=Dancing+Script:wght@700&display=swap' },
  { name:'Pacifico',       css:"'Pacifico', cursive",        url:'https://fonts.googleapis.com/css2?family=Pacifico&display=swap' },
  { name:'Caveat',         css:"'Caveat', sans-serif",        url:'https://fonts.googleapis.com/css2?family=Caveat:wght@700&display=swap' },
  { name:'Great Vibes',    css:"'Great Vibes', cursive",     url:'https://fonts.googleapis.com/css2?family=Great+Vibes&display=swap' },
  { name:'Sacramento',     css:"'Sacramento', cursive",      url:'https://fonts.googleapis.com/css2?family=Sacramento&display=swap' },
  { name:'Alex Brush',     css:"'Alex Brush', cursive",      url:'https://fonts.googleapis.com/css2?family=Alex+Brush&display=swap' },
  { name:'Allura',         css:"'Allura', cursive",          url:'https://fonts.googleapis.com/css2?family=Allura&display=swap' },
  { name:'Satisfy',        css:"'Satisfy', cursive",         url:'https://fonts.googleapis.com/css2?family=Satisfy&display=swap' },
]

function useGoogleFonts() {
  useEffect(() => {
    HANDWRITING_FONTS.forEach(f => {
      if (!document.querySelector(`link[href="${f.url}"]`)) {
        const link = document.createElement('link')
        link.rel = 'stylesheet'; link.href = f.url
        document.head.appendChild(link)
      }
    })
  }, [])
}

// ── Draw tab ──────────────────────────────────────────────────────────────────
function DrawTab({ onSig, ink }) {
  const cvRef      = useRef(null)
  const modalCvRef = useRef(null)
  const drawing    = useRef(false)
  const [hasStrokes, setHasStrokes] = useState(false)
  const [expanded,   setExpanded]   = useState(false)

  const pos = (e, c) => {
    const r = c.getBoundingClientRect(), s = e.touches ? e.touches[0] : e
    return [(s.clientX - r.left) * (c.width / r.width), (s.clientY - r.top) * (c.height / r.height)]
  }
  const start = (e, ref) => {
    drawing.current = true
    const c = ref.current, ctx = c.getContext('2d'), [x, y] = pos(e, c)
    ctx.beginPath(); ctx.moveTo(x, y); if (!e.touches) e.preventDefault()
  }
  const move = (e, ref, lineW) => {
    if (!drawing.current) return
    const c = ref.current, ctx = c.getContext('2d'), [x, y] = pos(e, c)
    ctx.lineWidth = lineW; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'
    ctx.lineTo(x, y); ctx.stroke(); setHasStrokes(true); if (!e.touches) e.preventDefault()
  }
  const stop = () => { drawing.current = false }

  const clear = () => {
    cvRef.current?.getContext('2d').clearRect(0, 0, cvRef.current.width, cvRef.current.height)
    modalCvRef.current?.getContext('2d').clearRect(0, 0, modalCvRef.current.width, modalCvRef.current.height)
    setHasStrokes(false)
  }

  useEffect(() => {
    if (!expanded || !modalCvRef.current || !cvRef.current || !hasStrokes) return
    const m = modalCvRef.current
    m.getContext('2d').drawImage(cvRef.current, 0, 0, m.width, m.height)
  }, [expanded])

  const finishModal = () => {
    if (modalCvRef.current && cvRef.current) {
      const c = cvRef.current, ctx = c.getContext('2d')
      ctx.clearRect(0, 0, c.width, c.height)
      if (hasStrokes) {
        ctx.drawImage(modalCvRef.current, 0, 0, c.width, c.height)
        onSig(modalCvRef.current.toDataURL('image/png'))
      }
    }
    setExpanded(false)
  }

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'8px' }}>
      <div onClick={() => setExpanded(true)} title="Click to open large signing pad"
        style={{ position:'relative', borderRadius:'6px', overflow:'hidden', border:'1.5px solid var(--border)', cursor:'pointer' }}>
        <canvas aria-label="Signature drawing pad" ref={cvRef} width={560} height={220}
          style={{ display:'block', background:'var(--paper)', touchAction:'none', width:'100%', height:'132px', pointerEvents:'none' }}/>
        <span style={{ position:'absolute', top:6, right:6, background:'var(--scrim)', color:'var(--ink-on-accent)', borderRadius:'4px', padding:'3px 6px', fontSize:'10px', fontWeight:600, display:'flex', alignItems:'center', gap:'4px', pointerEvents:'none' }}>
          <Maximize2 size={10}/> Expand
        </span>
        {!hasStrokes && <p style={{ position:'absolute', top:'50%', left:'50%', transform:'translate(-50%,-50%)', fontSize:'12px', color:'var(--text3)', pointerEvents:'none', textAlign:'center', width:'100%', margin:0 }}>Click to sign in large pad</p>}
      </div>
      <div style={{ display:'flex', gap:'8px' }}>
        <button onClick={clear} style={{ flex:1, height:'34px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg4)', color:ink, cursor:'pointer', fontSize:'12px', fontWeight:600, display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
          <Trash2 size={12}/> Clear
        </button>
        <button onClick={() => onSig(cvRef.current.toDataURL('image/png'))} disabled={!hasStrokes}
          style={{ flex:2, height:'34px', borderRadius:'6px', border:'none', background:hasStrokes?'var(--brand)':'var(--bg4)', color:hasStrokes?'var(--ink-on-accent)':ink, cursor:hasStrokes?'pointer':'not-allowed', fontSize:'12px', fontWeight:700 }}>
          Use This
        </button>
      </div>

      {expanded && (
        <div role="dialog" aria-modal="true" aria-label="Draw your signature" onClick={e => e.target === e.currentTarget && finishModal()}
          style={{ position:'fixed', inset:0, zIndex:9999, background:'rgba(0,0,0,0.68)', display:'flex', alignItems:'center', justifyContent:'center', padding:'10px' }}>
          <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'12px', padding:'12px', width:'min(760px, 100%)', boxShadow:'0 20px 60px rgba(0,0,0,0.55)', display:'flex', flexDirection:'column', gap:'12px' }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
              <span style={{ fontSize:'14px', fontWeight:700, color:ink }}>Draw Your Signature</span>
              <button onClick={() => setExpanded(false)} style={{ background:'none', border:'none', color:ink, cursor:'pointer', padding:'4px', display:'flex' }} aria-label="Close"><X size={16}/></button>
            </div>
            <div style={{ position:'relative', borderRadius:'8px', overflow:'hidden', border:'1.5px solid var(--border)' }}>
              <canvas aria-label="Expanded signature drawing pad" ref={modalCvRef} width={760} height={420}
                style={{ display:'block', background:'var(--paper)', cursor:'crosshair', touchAction:'none', width:'100%', height:'auto', minHeight:'180px', maxHeight:'60vh' }}
                onMouseDown={e => start(e, modalCvRef)} onMouseMove={e => move(e, modalCvRef, 4)} onMouseUp={stop} onMouseLeave={stop}
                onTouchStart={e => start(e, modalCvRef)} onTouchMove={e => move(e, modalCvRef, 4)} onTouchEnd={stop}/>
              {!hasStrokes && <p style={{ position:'absolute', top:'50%', left:'50%', transform:'translate(-50%,-50%)', fontSize:'14px', color:'var(--text3)', pointerEvents:'none', margin:0 }}>Sign here</p>}
            </div>
            <div style={{ display:'flex', gap:'10px', justifyContent:'flex-end' }}>
              <button onClick={clear} style={{ height:'38px', padding:'0 16px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg4)', color:ink, cursor:'pointer', fontSize:'13px', fontWeight:600, display:'flex', alignItems:'center', gap:'6px' }}>
                <Trash2 size={14}/> Clear
              </button>
              <button onClick={finishModal} style={{ height:'38px', padding:'0 22px', borderRadius:'6px', border:'none', background:'var(--brand)', color:'var(--ink-on-accent)', cursor:'pointer', fontSize:'13px', fontWeight:700, display:'flex', alignItems:'center', gap:'6px' }}>
                <Check size={14}/> Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Type tab ──────────────────────────────────────────────────────────────────
function TypeTab({ onSig, ink }) {
  useGoogleFonts()
  const [text, setText] = useState('')
  const [sel,  setSel]  = useState(0)

  const confirm = () => {
    if (!text.trim()) return
    const c=document.createElement('canvas'); c.width=380; c.height=90
    const ctx=c.getContext('2d'); ctx.clearRect(0,0,380,90)
    ctx.font=`55px ${HANDWRITING_FONTS[sel].css}`; ctx.fillStyle='#111'
    ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText(text,190,45)
    onSig(c.toDataURL('image/png'))
  }

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:'8px' }}>
      <input value={text} onChange={e=>setText(e.target.value)} placeholder="Type your name…"
        style={{ background:'var(--bg4)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', fontSize:'12px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
      <div style={{ maxHeight:'220px', overflowY:'auto', display:'flex', flexDirection:'column', gap:'6px' }}>
        {HANDWRITING_FONTS.map((f,i) => (
          <button key={f.name} onClick={() => setSel(i)}
            style={{ padding:'8px 12px', borderRadius:'6px', textAlign:'left', cursor:'pointer', border:`2px solid ${sel===i?'var(--brand)':'var(--border)'}`, background:sel===i?'var(--tint-brand)':'var(--paper)', color:'var(--text)', fontFamily:f.css, fontSize:'20px', flexShrink:0 }}>
            {text || 'Signature'}
          </button>
        ))}
      </div>
      <button onClick={confirm} disabled={!text.trim()}
        style={{ height:'34px', borderRadius:'6px', border:'none', background:text.trim()?'var(--brand)':'var(--bg4)', color:text.trim()?'var(--ink-on-accent)':ink, cursor:text.trim()?'pointer':'not-allowed', fontWeight:700, fontSize:'12px' }}>
        Use This
      </button>
    </div>
  )
}

// ── Upload tab ────────────────────────────────────────────────────────────────
function UploadTab({ onSig, ink }) {
  const onDrop = useCallback(a => { const r=new FileReader(); r.onload=e=>onSig(e.target.result); r.readAsDataURL(a[0]) }, [onSig])
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop, accept:{'image/*':[]}, maxFiles:1 })
  return (
    <div {...getRootProps()} style={{ background:isDragActive?'rgba(249,115,22,0.08)':'var(--bg4)', border:`2px dashed ${isDragActive?'var(--brand)':'var(--border)'}`, borderRadius:'6px', padding:'16px', textAlign:'center', cursor:'pointer' }}>
      <input {...getInputProps()}/>
      <ImageIcon size={16} color="var(--brand)" style={{ display:'block', margin:'0 auto 8px' }}/>
      <p style={{ fontSize:'12px', color:ink, fontWeight:600, margin:0 }}>PNG / JPG / SVG</p>
      <p style={{ fontSize:'11px', color:ink, marginTop:'4px', opacity:0.85 }}>Transparent bg preferred</p>
    </div>
  )
}

let sgSeq = 0

// ── Main ──────────────────────────────────────────────────────────────────────
export default function SignPDFPage({ onBack, initialFiles, dark, onToggleTheme, onGoHome, showCategories, activeCategory, onCategoryChange, search, onSearch }) {
  const [files,      setFiles]     = useState([])
  const [activeId,   setActiveId]  = useState(null)
  const [pages,      setPages]     = useState([])   // [{page, img, width, height}]
  const [activePage, setActivePage]= useState(1)
  const [loading,    setLoading]   = useState(false)
  const [tab,        setTab]       = useState('draw')
  const [sigData,    setSigData]   = useState(null)
  const [rangePreset, setRangePreset] = useState('last') // 'this' | 'first' | 'last' | 'all' | 'custom'
  const [customRange, setCustomRange] = useState('')
  const placeRule = rangePreset === 'this' ? String(activePage) : rangePreset === 'custom' ? (customRange.trim() || 'last') : rangePreset
  const placeLabel = rangePreset === 'all' ? 'All Pages' : rangePreset === 'first' ? 'First Page' : rangePreset === 'last' ? 'Last Page' : rangePreset === 'this' ? `Page ${activePage}` : `Pages ${placeRule}`
  const sigLabel = (r) => r === 'all' ? 'All' : r === 'first' ? 'First' : r === 'last' ? 'Last' : /^\d+$/.test(r) ? `Page ${r}` : `Pages ${r}`
  const [status,     setStatus]    = useState('idle')
  const [errMsg,     setErrMsg]    = useState('')
  const [pct, setPct] = useState(0)

  // Normalized 0–1 coordinates + per-signature target rule (works across mixed page sizes)
  const [sigs,       setSigs]      = useState([]) // [{ id, sigData, nx, ny, nw, nh, locked, rule }]
  const [hiResImg,   setHiResImg]  = useState(null)

  const activeOp = useRef(null)
  const imgRef   = useRef(null)
  const stopRef  = useRef(false)

  const activeItem = files.find(x => x.id === activeId) || files[0] || null
  const file = activeItem?.file || null

  const TABS = [
    { id:'draw',   label:'Draw',   icon:<PenTool size={11}/> },
    { id:'type',   label:'Type',   icon:<Type size={11}/> },
    { id:'upload', label:'Upload', icon:<ImageIcon size={11}/> },
  ]

  // ── Load PDFs ──────────────────────────────────────────────────────────────
  const onDrop = useCallback(accepted => {
    if (!accepted?.length) return
    const items = accepted.map(f => { const id = `sg${++sgSeq}`; return { id, file: f, color: DOC_COLORS[(sgSeq - 1) % DOC_COLORS.length] } })
    setFiles(prev => [...prev, ...items])
    setActiveId(prev => prev || items[0].id)
    setErrMsg('')
  }, [])
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop, accept:{'application/pdf':['.pdf']} })
  const seededRef = useRef(false)
  useEffect(() => {
    if (!seededRef.current && initialFiles?.length) {
      seededRef.current = true
      onDrop(initialFiles)
    }
  }, [initialFiles, onDrop])

  const selectFile = (id) => {
    setActivePage(1)
    if (id !== activeItem?.id) setActiveId(id)
  }
  const removeFile = (id) => {
    const next = files.filter(x => x.id !== id)
    setFiles(next)
    if (id === activeItem?.id) { setActiveId(next[0]?.id ?? null); setActivePage(1) }
    if (!next.length) { setSigData(null); setSigs([]) }
  }

  useEffect(() => {
    if (!file) { setPages([]); setLoading(false); return }
    let off = false
    setPages([]); setHiResImg(null); setLoading(true)
    let first = true
    getThumbnailsProgressive(file, thumb => {
      if (off) return
      if (first) { setLoading(false); first = false }
      if (thumb.img) setPages(prev => [...prev, thumb])
    }, 8).catch(() => { if (!off) setLoading(false) })
    return () => { off = true }
  }, [file])

  const activeThumb = pages.find(p=>p.page===activePage)
  const visibleSigs = pages.length > 0 ? sigs.filter(s => pageSelected(activePage, pages.length, s.rule)) : []

  const jumpToRule = (r) => {
    if (!pages.length) return
    if (r === 'first') setActivePage(1)
    else if (r === 'last') setActivePage(pages.length)
    else if (/^\d+$/.test(r)) setActivePage(Math.min(Math.max(1, Number(r)), pages.length))
    else if (!pageSelected(activePage, pages.length, r)) {
      const hit = pages.find(p => pageSelected(p.page, pages.length, r))
      if (hit) setActivePage(hit.page)
    }
  }
  const selectPreset = (preset) => {
    setRangePreset(preset)
    setCustomRange('')
    if (preset === 'first' || preset === 'last') jumpToRule(preset)
  }

  useEffect(() => {
    setHiResImg(null)
    if (!file || !activePage) return
    let off = false
    getFullResPage(file, activePage, 1.6).then(t => { if (!off && t?.img) setHiResImg(t.img) }).catch(() => {})
    return () => { off = true }
  }, [file, activePage])

  // ── Place new normalized sig pinned to the current rule / active page ──────
  const placeSignature = () => {
    if (!sigData || !imgRef.current) return
    const el = imgRef.current
    if (!el.offsetWidth || !el.offsetHeight) return
    if (rangePreset !== 'this' && pages.length > 0 && !pageSelected(activePage, pages.length, placeRule)) jumpToRule(placeRule)
    const nw = 0.28
    const nh = Math.min(0.25, (nw * el.offsetWidth * 0.35) / el.offsetHeight)
    const nx = (1 - nw) / 2
    const ny = (1 - nh) * 0.75
    const id = `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setSigs(prev => [...prev, { id, sigData, nx, ny, nw, nh, locked: false, rule: placeRule }])
  }

  // ── Drag / resize (normalized 0–1 coords) ──────────────────────────────────
  const onMouseMove = e => {
    const op = activeOp.current; if (!op || !imgRef.current) return
    const el = imgRef.current
    if (!el.offsetWidth || !el.offsetHeight) return
    const dx = e.clientX - op.startMx, dy = e.clientY - op.startMy
    setSigs(prev => prev.map(s => {
      if (s.id !== op.sigId || s.locked) return s
      if (op.op === 'move') {
        return {
          ...s,
          nx: Math.max(0, Math.min(1 - s.nw, op.startNx + dx / el.offsetWidth)),
          ny: Math.max(0, Math.min(1 - s.nh, op.startNy + dy / el.offsetHeight)),
        }
      }
      if (op.op === 'resize') {
        const nw = Math.max(50 / el.offsetWidth, Math.min(1 - s.nx, op.startNw + dx / el.offsetWidth))
        const nh = Math.max(18 / el.offsetHeight, Math.min(1 - s.ny, op.startNh + (dx * 0.35) / el.offsetHeight))
        return { ...s, nw, nh }
      }
      return s
    }))
  }
  const onMouseUp   = () => { activeOp.current = null }
  const startMove   = (e, id, nx, ny) => {
    if (e.target.closest?.('button')) return // let Done / Delete buttons receive click
    e.currentTarget.setPointerCapture?.(e.pointerId)
    activeOp.current = { sigId: id, op: 'move', startMx: e.clientX, startMy: e.clientY, startNx: nx, startNy: ny }
    e.preventDefault()
  }
  const startResize = (e, id, nw, nh) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    activeOp.current = { sigId: id, op: 'resize', startMx: e.clientX, startMy: e.clientY, startNw: nw, startNh: nh }
    e.stopPropagation(); e.preventDefault()
  }

  const lockSig   = (id) => setSigs(p => p.map(s => s.id === id ? { ...s, locked: true } : s))
  const unlockSig = (id) => setSigs(p => p.map(s => s.id === id ? { ...s, locked: false } : s))
  const deleteSig = (id) => setSigs(p => p.filter(s => s.id !== id))

  const lockedSigs = sigs.filter(s => s.locked)
  const totalLocked = lockedSigs.length

  // ── Download (sequential batch, 1 PDF = signed.pdf, 2+ = signed_files.zip) ──
  const apply = async () => {
    if (!files.length || !totalLocked) { setErrMsg('Lock at least one signature first.'); return }
    stopRef.current = false
    setStatus('loading'); setErrMsg(''); setPct(0)
    try {
      const payload = lockedSigs.map(s => ({
        norm: true, rule: s.rule, nx: s.nx, ny: s.ny, nw: s.nw, nh: s.nh, dataUrl: s.sigData,
      }))
      const rawFiles = files.map(x => x.file)
      const isBatch = rawFiles.length > 1
      const res = await runSimpleBatch(
        rawFiles,
        (f, p) => clientSign(f, payload, p),
        'signed',
        (p) => setPct(Math.round((p.done / Math.max(1, p.total)) * 100)),
        { shouldCancel: () => stopRef.current },
      )
      downloadBlob(res.data, isBatch ? 'signed_files.zip' : 'signed.pdf')
      if (res.errors?.length) setErrMsg(`${res.errors.length} file(s) failed: ${res.errors.join('; ')}`)
      setStatus('done'); setTimeout(() => setStatus('idle'), 3000)
    } catch (e) {
      if (e?.message !== 'cancelled') setErrMsg(e.response?.data?.detail || e.message || 'Sign failed')
      setStatus('idle')
    }
  }

  const ink = dark ? '#FFFFFF' : 'var(--text)'

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="tp-page-root" style={{ height:'100vh', background:'var(--bg)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
      <TopBar onBack={onBack} title="✍ Sign PDF" subtitle="Draw, type or upload — add multiple signatures"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}/>

      {!file ? (
        <DropZone
          getRootProps={getRootProps}
          getInputProps={getInputProps}
          isDragActive={isDragActive}
          subtitle="or click to browse — multiple PDFs supported"
          icon={<PenTool size={22} aria-hidden="true"/>}
        />
      ) : (
        /* 3-panel: settings | thumbnail strip | interactive preview */
        <div className="tp-split-wrap" style={{ display:'flex', flex:1, overflow:'hidden', minHeight:0 }}>

          {/* ━━ Panel 1: Settings (312px, 8px grid) — scrolls independently ━━ */}
          <div className="tp-controls-panel" style={{ width:'clamp(312px, 28vw, 400px)', flexShrink:0, borderRight:'1px solid var(--border)', overflowY:'auto', padding:'16px', display:'flex', flexDirection:'column', gap:'16px', background:'var(--bg2)' }}>

            <SimpleFileList files={files} activeId={activeItem?.id} onSelect={selectFile} onRemove={removeFile}
              getRootProps={getRootProps} getInputProps={getInputProps} isDragActive={isDragActive} ink={ink} />

            {/* Apply to Pages rule */}
            <div style={{ borderTop:'1px solid var(--border)', borderBottom:'1px solid var(--border)', padding:'14px 0', display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Apply to Pages</p>
              <div style={{ display:'flex', gap:'6px', flexWrap:'wrap' }}>
                {[['this','This page'],['first','First'],['last','Last'],['all','All']].map(([v, l]) => {
                  const active = rangePreset === v
                  return (
                    <button key={v} type="button" aria-pressed={active} onClick={() => selectPreset(v)}
                      style={{ flex:1, height:'32px', padding:'0 6px', fontSize:'11px', fontWeight:active?700:600, borderRadius:'6px', border:`1px solid ${active?'var(--accent)':'var(--border)'}`, background:active?'var(--accent)':'var(--bg3)', color:active?'var(--ink-on-accent)':ink, cursor:'pointer', whiteSpace:'nowrap' }}>
                      {l}
                    </button>
                  )
                })}
              </div>
              <input value={customRange} onChange={e => { setCustomRange(e.target.value); setRangePreset(e.target.value.trim() ? 'custom' : 'last') }} placeholder="e.g. 2, 4-5"
                style={{ background:'var(--bg3)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', fontSize:'12px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
            </div>

            {/* Signature creator */}
            <div style={{ display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Create Signature</p>
              <div style={{ display:'flex', gap:'8px' }}>
                {TABS.map(t=>(
                  <button key={t.id} onClick={()=>setTab(t.id)}
                    style={{ flex:1, height:'38px', display:'flex', alignItems:'center', justifyContent:'center', gap:'6px', padding:'0 8px', borderRadius:'6px', border:`1px solid ${tab===t.id?'var(--brand)':'var(--border)'}`, cursor:'pointer', fontSize:'12px', fontWeight:600, background:tab===t.id?'var(--brand)':'var(--bg3)', color:tab===t.id?'var(--ink-on-accent)':ink, transition:'background 0.15s, border-color 0.15s' }}>
                    {t.icon} {t.label}
                  </button>
                ))}
              </div>
              {tab==='draw'   && <DrawTab   onSig={setSigData} ink={ink}/>}
              {tab==='type'   && <TypeTab   onSig={setSigData} ink={ink}/>}
              {tab==='upload' && <UploadTab onSig={setSigData} ink={ink}/>}
            </div>

            {/* Signature ready + Place button */}
            {sigData && (
              <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                  <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:'var(--brand)', margin:0 }}>✓ Ready</p>
                  <button onClick={()=>setSigData(null)} style={{ background:'none', border:'none', color:ink, cursor:'pointer', fontSize:'14px', borderRadius:'6px', padding:'2px 6px' }}>×</button>
                </div>
                <img src={sigData} alt="sig" style={{ maxHeight:'36px', objectFit:'contain', background:'var(--paper)', borderRadius:'6px', padding:'4px' }}/>
                <button type="button" onClick={placeSignature}
                  style={{ height:'38px', display:'flex', alignItems:'center', justifyContent:'center', gap:'6px', padding:'0 12px', borderRadius:'6px', border:'none', background:'var(--brand)', color:'var(--ink-on-accent)', fontWeight:700, fontSize:'12px', cursor:'pointer', whiteSpace:'nowrap' }}>
                  <Plus size={14}/> Place on {placeLabel}
                </button>
                <p style={{ fontSize:'11px', color:ink, margin:0, lineHeight:1.4 }}>Drag to position, resize corner, then click Done to lock</p>
              </div>
            )}

            {/* Saved sigs summary */}
            {totalLocked > 0 && (
              <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
                <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:'var(--green)', margin:0 }}>
                  ✓ {totalLocked} Signature{totalLocked!==1?'s':''} Saved
                </p>
                {lockedSigs.map((s, idx) => (
                  <div key={s.id} style={{ display:'flex', alignItems:'center', gap:'8px', fontSize:'12px', color:ink }}>
                    <Lock size={11} color="var(--green)"/>
                    <span style={{ flex:1 }}>Sig {idx + 1} · {sigLabel(s.rule)}</span>
                    <button type="button" onClick={() => { jumpToRule(s.rule); unlockSig(s.id) }}
                      style={{ fontSize:'11px', fontWeight:600, background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:'6px', color:ink, cursor:'pointer', padding:'4px 8px' }}>Edit</button>
                    <button type="button" onClick={() => deleteSig(s.id)}
                      style={{ fontSize:'11px', fontWeight:600, background:'none', border:'1px solid rgba(229,83,75,0.4)', borderRadius:'6px', color:'var(--red)', cursor:'pointer', padding:'4px 8px' }}>×</button>
                  </div>
                ))}
              </div>
            )}

            {/* Steps */}
            <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:'0 0 8px' }}>Steps</p>
              <ol style={{ fontSize:'11px', color:ink, paddingLeft:'16px', margin:0, lineHeight:1.8 }}>
                <li>Pick <strong style={{ color:'var(--brand)' }}>This / First / Last / All</strong> or custom range</li>
                <li>Draw / type / upload signature</li>
                <li>Click <strong style={{ color:'var(--brand)' }}>Place</strong></li>
                <li>Drag to position · resize corner</li>
                <li>Click <strong style={{ color:'var(--green)' }}>✓ Done</strong> to lock</li>
                <li>Download when finished</li>
              </ol>
            </div>

            {errMsg && (
              <div style={{ display:'flex', gap:'8px', background:'rgba(229,83,75,0.1)', border:'1px solid rgba(229,83,75,0.3)', borderRadius:'6px', padding:'8px 12px', fontSize:'11px', color:'var(--red)', lineHeight:1.4 }}>
                <AlertCircle size={12} style={{ flexShrink:0, marginTop:'1px' }}/> {errMsg}
              </div>
            )}
            <button type="button" onClick={apply} disabled={!files.length || status==='loading' || !totalLocked}
              style={{ width:'100%', height:'42px', flexShrink:0, marginTop:'auto',
                display:'flex', alignItems:'center', justifyContent:'center', gap:'8px',
                borderRadius:'6px', border:'none',
                background: status==='done'?'var(--green)':status==='loading'?'var(--bg3)':totalLocked>0?'var(--brand)':'var(--bg3)',
                color: status==='loading' || !totalLocked ? 'var(--text3)' : 'var(--ink-on-accent)',
                fontWeight:700, fontSize:'13px',
                cursor: (!files.length || !totalLocked || status==='loading')?'not-allowed':'pointer',
                transition:'background 0.2s, opacity 0.2s', whiteSpace:'nowrap' }}>
              {status==='loading' ? <><Loader2 size={14} className="spin"/> Signing {pct}%</>
                : status==='done' ? <><CheckCircle size={14}/> Downloaded!</>
                : totalLocked > 0 ? <><Download size={14}/> {files.length > 1 ? `Sign ${files.length} PDFs (.zip)` : `Download (${totalLocked} sig${totalLocked!==1?'s':''})`}</>
                : <><Download size={14}/> Lock a signature first</>}
            </button>
            {status==='loading' && files.length > 1 && (
              <button type="button" onClick={() => { stopRef.current = true }}
                style={{ width:'100%', height:'34px', flexShrink:0, borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg3)', color:'var(--text2)', fontSize:'12px', fontWeight:600, cursor:'pointer' }}>
                Cancel Batch
              </button>
            )}
          </div>

          {/* ━━ Panel 2: Thumbnail strip (168px) — scrolls independently ━━ */}
          <div className="tp-thumbs-strip" style={{ width:'168px', flexShrink:0, borderRight:'1px solid var(--border)', background:'var(--bg2)', overflowY:'auto', display:'flex', flexDirection:'column', gap:'8px', padding:'8px' }}>
            <div className="tp-thumbs-head" style={{ padding:'6px 4px', borderBottom:'1px solid var(--border)', fontSize:'11px', fontWeight:700, color:ink, textTransform:'uppercase', letterSpacing:'.06em', position:'sticky', top:0, background:'var(--bg2)', zIndex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
              Pages {loading && <Loader2 size={11} className="spin"/>}
            </div>
            {pages.map(p => {
              const sigCount = lockedSigs.filter(s => pageSelected(p.page, pages.length, s.rule)).length
              const active = activePage===p.page
              return (
                <div key={p.page} onClick={()=>setActivePage(p.page)}
                  style={{ padding:'4px', borderRadius:'6px', cursor:'pointer', background:active?'rgba(249,115,22,0.12)':'transparent', position:'relative', transition:'background 0.1s' }}>
                  <div style={{ border:`2px solid ${active?'var(--brand)':'var(--border)'}`, borderRadius:'6px', overflow:'hidden' }}>
                    <img src={p.img} alt={`p${p.page}`} style={{ width:'100%', display:'block' }}/>
                  </div>
                  <span style={{ fontSize:'11px', fontWeight:active?700:500, color:active?'var(--brand)':ink, display:'block', textAlign:'center', marginTop:'6px' }}>p.{p.page}</span>
                  {/* Green badge showing how many sigs locked on this page */}
                  {sigCount > 0 && (
                    <div style={{ position:'absolute', top:'10px', right:'10px', background:'var(--green)', borderRadius:'50%', width:'18px', height:'18px', display:'flex', alignItems:'center', justifyContent:'center', fontSize:'10px', color:'var(--ink-on-accent)', fontWeight:700 }}>
                      {sigCount}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* ━━ Panel 3: Interactive preview — scrolls independently ━━ */}
          <div className="tp-preview-panel" style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg3)' }}>
            {/* Workspace header */}
            <div className="tp-preview-head" style={{ padding:'8px 16px', borderBottom:'1px solid var(--border)', background:'var(--bg2)', display:'flex', alignItems:'center', gap:'12px', flexShrink:0 }}>
              <span style={{ fontSize:'13px', color:ink, fontWeight:600 }}>Page {activePage} of {pages.length}</span>
              {visibleSigs.length > 0 && (
                <span style={{ fontSize:'12px', color:'var(--brand)', fontWeight:600 }}>
                  {visibleSigs.length} sig{visibleSigs.length!==1?'s':''} applied here
                </span>
              )}
              {sigData && visibleSigs.length===0 && (
                <span style={{ fontSize:'12px', color:ink }}>Click “Place on {placeLabel}”</span>
              )}
              <div style={{ display:'flex', gap:'8px', marginLeft:'auto' }}>
                <button aria-label="Previous page" onClick={()=>setActivePage(p=>Math.max(1,p-1))} disabled={activePage<=1}
                  style={{ width:'32px', height:'32px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg3)', color:ink, cursor:activePage<=1?'not-allowed':'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity:activePage<=1?0.4:1 }}>
                  <ChevronLeft size={14}/>
                </button>
                <button aria-label="Next page" onClick={()=>setActivePage(p=>Math.min(pages.length,p+1))} disabled={activePage>=pages.length}
                  style={{ width:'32px', height:'32px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg3)', color:ink, cursor:activePage>=pages.length?'not-allowed':'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity:activePage>=pages.length?0.4:1 }}>
                  <ChevronRight size={14}/>
                </button>
              </div>
            </div>

            {/* Preview area — only this scrolls */}
            <div
              className="tp-preview-body"
              style={{ flex:1, overflowY:'auto', padding:'16px 24px', display:'flex', alignItems:'flex-start', justifyContent:'center', minHeight:0, position:'relative', userSelect:'none' }}
              onPointerMove={onMouseMove} onPointerUp={onMouseUp} onPointerCancel={onMouseUp}
            >
              {!activeThumb ? (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', width:'100%', height:'100%', color:ink }}>
                  <Loader2 size={26} color="var(--brand)" className="spin" style={{ marginBottom:'10px' }}/>
                  <p style={{ fontSize:'13px', color:ink }}>Loading pages…</p>
                </div>
              ) : (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', width:'100%' }}>
                  {visibleSigs.some(s => !s.locked) && (
                    <p style={{ fontSize:'12px', color:ink, marginBottom:'12px', textAlign:'center', fontWeight:500 }}>
                      Drag sigs to position, corner to resize, Done to lock
                    </p>
                  )}
                  <div style={{ position:'relative', display:'inline-block', lineHeight:0 }}>
                    {/* Page image — natural aspect ratio so DOM box matches PDF page 1:1 (no letterboxing) */}
                    <img
                      ref={imgRef}
                      src={hiResImg || activeThumb.img}
                      alt={`Page ${activePage}`}
                      draggable={false}
                      style={{ maxWidth:'560px', maxHeight:'calc(100vh - 175px)', width:'auto', height:'auto', display:'block', boxShadow:'var(--shadow-page)', borderRadius:'6px', background:'var(--paper)' }}
                    />

                    {/* Render normalized sigs whose target rule includes this page */}
                    {visibleSigs.map(sig => (
                      <div key={sig.id}
                        onPointerDown={sig.locked ? undefined : e => startMove(e, sig.id, sig.nx, sig.ny)}
                        style={{ position:'absolute', left:`${sig.nx * 100}%`, top:`${sig.ny * 100}%`, width:`${sig.nw * 100}%`, height:`${sig.nh * 100}%`,
                          cursor:sig.locked?'default':'move', touchAction:sig.locked?'auto':'none',
                          border:`2px dashed ${sig.locked?'var(--green)':'var(--brand)'}`,
                          borderRadius:'4px', overflow:'visible', lineHeight:'normal' }}>

                        <img src={sig.sigData} alt="sig" draggable={false}
                          style={{ width:'100%', height:'100%', objectFit:'contain', background:'rgba(255,255,255,0.9)', borderRadius:'2px', display:'block' }}/>

                        {/* Resize handle */}
                        {!sig.locked && (
                          <div aria-label="Resize signature" onPointerDown={e => startResize(e, sig.id, sig.nw, sig.nh)}
                            style={{ position:'absolute', bottom:-12, right:-12, width:28, height:28, background:'var(--brand)', borderRadius:'6px', cursor:'se-resize', touchAction:'none', border:'2px solid var(--ink-on-accent)', zIndex:2 }}/>
                        )}

                        {/* ✓ Done button floats above sig box (stop pointerdown so parent doesn't capture pointer) */}
                        {!sig.locked && (
                          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={() => lockSig(sig.id)}
                            style={{ position:'absolute', top:-30, left:'50%', transform:'translateX(-50%)', display:'flex', alignItems:'center', gap:'4px', padding:'4px 10px', borderRadius:'6px', border:'none', background:'var(--green)', color:'var(--ink-on-accent)', fontSize:'11px', fontWeight:700, cursor:'pointer', whiteSpace:'nowrap', boxShadow:'var(--shadow)', zIndex:10 }}>
                            <Check size={10}/> Done
                          </button>
                        )}

                        {/* Delete × button */}
                        <button type="button" aria-label="Delete signature" onPointerDown={e => e.stopPropagation()} onClick={() => deleteSig(sig.id)}
                          style={{ position:'absolute', top:-8, right:-8, width:18, height:18, borderRadius:'50%', background:'var(--red)', border:'2px solid var(--ink-on-accent)', color:'var(--ink-on-accent)', fontSize:'11px', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', zIndex:10 }}>
                          ×
                        </button>

                        {/* Lock icon */}
                        {sig.locked && (
                          <div style={{ position:'absolute', top:-8, left:-8, background:'var(--green)', borderRadius:'50%', width:'16px', height:'16px', display:'flex', alignItems:'center', justifyContent:'center' }}>
                            <Lock size={8} color="var(--ink-on-accent)"/>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
