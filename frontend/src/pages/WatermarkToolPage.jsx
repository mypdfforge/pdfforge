import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useDropzone } from 'react-dropzone'
import TopBar from '../components/TopBar'
import DropZone from '../components/DropZone'
import { Loader2, CheckCircle, AlertCircle, Type, Image as ImageIcon, Download, ChevronLeft, ChevronRight, FileText, X, ArrowUpLeft, ArrowUp, ArrowUpRight, ArrowLeft, Circle, ArrowRight, ArrowDownLeft, ArrowDown, ArrowDownRight } from 'lucide-react'
import { clientWatermark } from '../utils/editClient'
import { downloadBlob } from '../utils/api'
import { runSimpleBatch } from '../utils/batchClient'
import { SimpleFileList, DOC_COLORS } from '../components/BatchWorkspace'
import { getThumbnailsProgressive, getFullResPage } from '../utils/thumbCache'

const PRESET_TEXTS = ['CONFIDENTIAL','DRAFT','COPY','SAMPLE','VOID','APPROVED']
const FONTS = ['Helvetica','Times New Roman','Courier','Arial','Georgia']
const POSITIONS = ['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right']
const POS_ICONS = {
  'top-left': ArrowUpLeft, 'top-center': ArrowUp, 'top-right': ArrowUpRight,
  'middle-left': ArrowLeft, 'middle-center': Circle, 'middle-right': ArrowRight,
  'bottom-left': ArrowDownLeft, 'bottom-center': ArrowDown, 'bottom-right': ArrowDownRight,
}

function Sec({ title, children, ink, noBorder }) {
  return (
    <div style={{ borderTop:noBorder?'none':'1px solid var(--border)', paddingTop:noBorder?'0':'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
      {title && <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>{title}</p>}
      {children}
    </div>
  )
}
function Slider({ label, value, min, max, step, onChange, fmt, ink }) {
  return (
    <div>
      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'8px' }}>
        <label style={{ fontSize:'12px', color:ink, fontWeight:600 }}>{label}</label>
        <span style={{ fontSize:'12px', color:'var(--brand)', fontWeight:700 }}>{fmt(value)}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={e=>onChange(+e.target.value)} style={{ width:'100%', accentColor:'var(--brand)', cursor:'pointer' }}/>
    </div>
  )
}
function PosGrid({ value, onChange, ink }) {
  return (
    <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:'8px' }}>
      {POSITIONS.map(pos=>{
        const PosIcon = POS_ICONS[pos]
        return (
          <button key={pos} onClick={()=>onChange(pos)} title={pos} aria-label={pos}
            style={{ width:'36px', height:'36px', borderRadius:'6px', border:`1px solid ${value===pos?'var(--brand)':'var(--border)'}`, background:value===pos?'var(--brand)':'var(--bg4)', color:value===pos?'var(--ink-on-accent)':ink, cursor:'pointer', fontSize:'14px', display:'flex', alignItems:'center', justifyContent:'center' }}>
            <PosIcon size={14} aria-hidden="true"/>
          </button>
        )
      })}
    </div>
  )
}

function isPageSelected(n, total, range) {
  const r=(range||'').trim().toLowerCase()
  if (!r||r==='all') return true
  if (r==='odd') return n%2===1
  if (r==='even') return n%2===0
  if (r==='first'||r==='1') return n===1
  if (r==='last') return n===total
  return r.split(',').some(p=>{const t=p.trim();if(t.includes('-')){const[a,b]=t.split('-').map(Number);return n>=a&&n<=b}return Number(t)===n})
}

function renderWatermark(imgSrc, s, canvasRef) {
  return new Promise(resolve=>{
    const cv=canvasRef.current; if(!cv||!imgSrc) return resolve(null)
    const ctx=cv.getContext('2d'); const img=new Image()
    img.onload=()=>{
      cv.width=img.width; cv.height=img.height; ctx.drawImage(img,0,0)
      const W=img.width,H=img.height
      if (s.mode==='image'&&s.imageDataUrl) {
        const stamp=new Image()
        stamp.onload=()=>{
          ctx.globalAlpha=s.opacity
          // scale: fontSize treated as % of page width (32 default → stamp ~30% wide)
          const sw=W*(s.fontSize/100), sh=sw*(stamp.height/stamp.width)
          if (s.tiled) {
            const spX=W/3, spY=H/4
            for(let r=-1;r<5;r++) for(let c=-1;c<4;c++){
              ctx.save();ctx.translate(c*spX+spX/2,r*spY+spY/2);ctx.rotate(s.rotation*Math.PI/180)
              ctx.drawImage(stamp,-sw/2,-sh/2,sw,sh);ctx.restore()
            }
          } else {
            const mg=40*(W/595)
            const pm={'top-left':[mg,mg],'top-center':[(W-sw)/2,mg],'top-right':[W-sw-mg,mg],'middle-left':[mg,(H-sh)/2],'middle-center':[(W-sw)/2,(H-sh)/2],'middle-right':[W-sw-mg,(H-sh)/2],'bottom-left':[mg,H-sh-mg],'bottom-center':[(W-sw)/2,H-sh-mg],'bottom-right':[W-sw-mg,H-sh-mg]}
            const[sx,sy]=pm[s.position]||pm['middle-center']
            ctx.save();ctx.translate(sx+sw/2,sy+sh/2);ctx.rotate(s.rotation*Math.PI/180);ctx.drawImage(stamp,-sw/2,-sh/2,sw,sh);ctx.restore()
          }
          ctx.globalAlpha=1; resolve(cv.toDataURL('image/jpeg',0.85))
        }; stamp.src=s.imageDataUrl
      } else if (s.text.trim()) {
        const fs=Math.round(s.fontSize*(W/595))
        let f=s.bold&&s.italic?`bold italic ${fs}px `:s.bold?`bold ${fs}px `:s.italic?`italic ${fs}px `:`${fs}px `
        f+=(s.font==='Times New Roman'?'serif':s.font==='Courier'?'monospace':'sans-serif')
        ctx.font=f; ctx.fillStyle=s.color; ctx.globalAlpha=s.opacity; ctx.textBaseline='middle'
        const txt=s.text.replace('{{date}}',new Date().toISOString().slice(0,10)).replace('{{page_number}}','?')
        const mg=Math.round(60*W/595),pm={'top-left':[mg,mg+fs/2],'top-center':[W/2,mg+fs/2],'top-right':[W-mg,mg+fs/2],'middle-left':[mg,H/2],'middle-center':[W/2,H/2],'middle-right':[W-mg,H/2],'bottom-left':[mg,H-mg],'bottom-center':[W/2,H-mg],'bottom-right':[W-mg,H-mg]}
        if (s.tiled){ctx.textAlign='center';const spX=W/3,spY=H/4;for(let r=-1;r<5;r++)for(let c=-1;c<4;c++){ctx.save();ctx.translate(c*spX+spX/2,r*spY+spY/2);ctx.rotate(45*Math.PI/180);ctx.fillText(txt,0,0);ctx.restore()}}
        else{const[cx,cy]=pm[s.position]||pm['middle-center'];ctx.textAlign=s.position.includes('center')?'center':s.position.includes('right')?'right':'left';ctx.save();ctx.translate(cx,cy);ctx.rotate(s.rotation*Math.PI/180);ctx.fillText(txt,0,0);ctx.restore()}
        ctx.globalAlpha=1; resolve(cv.toDataURL('image/jpeg',0.85))
      } else resolve(cv.toDataURL('image/jpeg',0.85))
    }; img.src=imgSrc
  })
}

let wmSeq = 0

export default function WatermarkToolPage({ onBack, initialFiles, dark, onToggleTheme, onGoHome, showCategories, activeCategory, onCategoryChange, search, onSearch }) {
  const [files,       setFiles]        = useState([])
  const [activeId,    setActiveId]     = useState(null)
  const [pages,       setPages]        = useState([])       // [{page,img,width,height}]
  const [activePage,  setActivePage]   = useState(1)
  const [loading,     setLoading]      = useState(false)
  const [imageFile,   setImageFile]    = useState(null)
  const [imageDataUrl,setImageDataUrl] = useState(null)
  const [mode,        setMode]         = useState('text')
  const [text,        setText]         = useState('SAMPLE')
  const [font,        setFont]         = useState('Helvetica')
  const [bold,        setBold]         = useState(true)
  const [italic,      setItalic]       = useState(false)
  const [underline,   setUnderline]    = useState(false)
  const [color,       setColor]        = useState('#000000')
  const [fontSize,    setFontSize]     = useState(32)
  const [position,    setPosition]     = useState('middle-center')
  const [tiled,       setTiled]        = useState(true)
  const [opacity,     setOpacity]      = useState(0.5)
  const [rotation,    setRotation]     = useState(45)
  const [layer,       setLayer]        = useState('over')
  const [rangePreset, setRangePreset] = useState('all')
  const [customRange, setCustomRange] = useState('')
  const pageRange = rangePreset === 'custom' ? (customRange.trim() || 'all') : rangePreset
  const [previewCache,setPreviewCache] = useState({})
  const [previewing,  setPreviewing]   = useState(false)
  const [hiResImg,    setHiResImg]     = useState(null)
  const [status,      setStatus]       = useState('idle')
  const [errMsg,      setErrMsg]       = useState('')
  const [pct, setPct] = useState(0)
  const cvRef  = useRef(null)
  const debRef = useRef(null)

  const activeItem = files.find(x => x.id === activeId) || files[0] || null
  const file = activeItem?.file || null

  const onDrop = useCallback(accepted => {
    if (!accepted?.length) return
    const items = accepted.map(f => { const id = `wm${++wmSeq}`; return { id, file: f, color: DOC_COLORS[(wmSeq - 1) % DOC_COLORS.length] } })
    setFiles(prev => [...prev, ...items])
    setActiveId(prev => prev || items[0].id)
    setErrMsg('')
  }, [])
  const {getRootProps,getInputProps,isDragActive}=useDropzone({onDrop,accept:{'application/pdf':['.pdf']}})
  const seededRef = useRef(false)
  useEffect(() => {
    if (!seededRef.current && initialFiles?.length) {
      seededRef.current = true
      onDrop(initialFiles)
    }
  }, [initialFiles, onDrop])

  const selectFile = (id) => {
    if (id === activeItem?.id) { setActivePage(1); return }
    setActiveId(id); setActivePage(1); setPages([]); setPreviewCache({}); setHiResImg(null)
  }
  const removeFile = (id) => {
    setFiles(prev => {
      const next = prev.filter(x => x.id !== id)
      if (id === activeItem?.id) { setActiveId(next[0]?.id ?? null); setActivePage(1); setPages([]); setPreviewCache({}); setHiResImg(null) }
      return next
    })
  }

  useEffect(() => {
    if (!file) { setPages([]); setLoading(false); return }
    let off = false
    setPages([]); setPreviewCache({}); setLoading(true)
    let first = true
    getThumbnailsProgressive(file, (t) => {
      if (off) return
      if (first) { setLoading(false); first = false }
      if (t.img) setPages(p => [...p, t])
    }, 5).catch(() => { if (!off) setLoading(false) })
    return () => { off = true }
  }, [file])

  const onImgDrop=useCallback(accepted=>{const f=accepted[0];setImageFile(f);const r=new FileReader();r.onload=e=>setImageDataUrl(e.target.result);r.readAsDataURL(f)},[])
  const {getRootProps:getImgProps,getInputProps:getImgInput}=useDropzone({onDrop:onImgDrop,accept:{'image/*':[]},maxFiles:1})

  const activeThumb=pages.find(p=>p.page===activePage)
  const settings={mode,text,font,bold,italic,color,fontSize,position,tiled,opacity,rotation,imageDataUrl}

  useEffect(()=>{
    setHiResImg(null)
    if (!file || !activePage) return
    let off = false
    getFullResPage(file, activePage, 1.6).then(t=>{ if(!off && t?.img) setHiResImg(t.img) }).catch(()=>{})
    return ()=>{ off = true }
  },[file,activePage])

  useEffect(()=>{
    const baseImg = hiResImg || activeThumb?.img
    if (!baseImg) return
    if (debRef.current) clearTimeout(debRef.current)
    debRef.current=setTimeout(async()=>{
      setPreviewing(true)
      const apply=isPageSelected(activePage,pages.length,pageRange)
      const url=apply?await renderWatermark(baseImg,settings,cvRef):baseImg
      setPreviewCache(p=>({...p,[activePage]:url})); setPreviewing(false)
    },150)
    return()=>clearTimeout(debRef.current)
  },[activeThumb,hiResImg,mode,text,font,bold,italic,color,fontSize,position,tiled,opacity,rotation,imageDataUrl,pageRange])

  const apply=async()=>{
    if (!files.length) return; if (mode==='text'&&!text.trim()) return
    setStatus('loading'); setErrMsg(''); setPct(0)
    try {
      const rawFiles = files.map(x => x.file)
      const isBatch = rawFiles.length > 1
      const opts = {mode,text,font,bold,italic,color,fontSize,position,tiled,opacity,rotation,layer,pageRange}
      const res = await runSimpleBatch(rawFiles, (f, p) => clientWatermark(f, opts, imageFile, p), 'watermarked', p => setPct(Math.round((p.done / Math.max(1, p.total)) * 100)))
      downloadBlob(res.data, isBatch ? 'watermarked_files.zip' : 'watermarked.pdf')
      if (res.errors?.length) setErrMsg(`${res.errors.length} file(s) failed: ${res.errors.join('; ')}`)
      setStatus('done'); setTimeout(()=>setStatus('idle'),3000)
    }catch(e){setErrMsg(e.response?.data?.detail||e.message);setStatus('idle')}
  }

  const preview=previewCache[activePage]
  const ink = 'var(--text)'

  return (
    <div className="tp-page-root" style={{ height:'100vh', background:'var(--bg)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
      <canvas aria-hidden="true" ref={cvRef} style={{ display:'none' }}/>
      <TopBar onBack={onBack} title="◈ Watermark" subtitle="Add text or image watermark with live preview"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}/>

      {!file ? (
        <DropZone
          getRootProps={getRootProps}
          getInputProps={getInputProps}
          isDragActive={isDragActive}
          subtitle="or click to browse — multiple PDFs supported"
          icon={<span style={{ fontSize:'20px' }}>◈</span>}
        />
      ) : (
        /* ── 3-panel layout: settings | thumbnail strip | large preview ── */
        <div className="tp-split-wrap" style={{ display:'flex', flex:1, overflow:'hidden', minHeight:0 }}>

          {/* ━━ Panel 1: Settings (312px, 8px grid) ━━ */}
          <div className="tp-controls-panel" style={{ width:'clamp(312px, 28vw, 400px)', flexShrink:0, borderRight:'1px solid var(--border)', overflowY:'auto', padding:'16px', display:'flex', flexDirection:'column', gap:'16px', background:'var(--bg2)' }}>
            <SimpleFileList files={files} activeId={activeItem?.id} onSelect={selectFile} onRemove={removeFile}
              getRootProps={getRootProps} getInputProps={getInputProps} isDragActive={isDragActive} ink={ink} />

            <Sec title="Apply to Pages" ink={ink}>
              <div style={{ display:'flex', gap:'8px', flexWrap:'wrap' }}>
                {['all','odd','even','first','last'].map(o=>{
                  const active = rangePreset === o
                  return (
                    <button key={o} aria-pressed={active} onClick={()=>{setRangePreset(o);setCustomRange('')}} style={{ padding:'6px 10px', fontSize:'11px', fontWeight:active?700:600, borderRadius:'6px', border:`1px solid ${active?'var(--accent)':'var(--border)'}`, background:active?'var(--accent)':'var(--bg4)', color:active?'var(--ink-on-accent)':ink, cursor:'pointer', textTransform:'capitalize' }}>{o}</button>
                  )
                })}
              </div>
              <input value={customRange} onChange={e=>{setCustomRange(e.target.value);setRangePreset(e.target.value.trim()?'custom':'all')}} placeholder="e.g. 1-3, 5"
                style={{ background:'var(--bg4)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', fontSize:'12px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
              <p style={{ fontSize:'11px', color:ink, margin:0 }}>Pages outside range show clean in preview</p>
            </Sec>

            {/* Equal-width Text / Image mode tabs */}
            <div style={{ display:'flex', gap:'8px' }}>
              {[['text',<Type size={14}/>,'Text'],['image',<ImageIcon size={14}/>,'Image']].map(([m,icon,label])=>(
                <button key={m} onClick={()=>setMode(m)} style={{ flex:1, height:'38px', display:'flex', alignItems:'center', justifyContent:'center', gap:'8px', padding:'0 12px', borderRadius:'6px', border:`1px solid ${mode===m?'var(--brand)':'var(--border)'}`, cursor:'pointer', fontSize:'13px', fontWeight:600, background:mode===m?'var(--brand)':'var(--bg3)', color:mode===m?'var(--ink-on-accent)':ink, transition:'background 0.15s, border-color 0.15s' }}>{icon} {label}</button>
              ))}
            </div>

            {mode==='text' && <>
              <Sec title="Text" ink={ink} noBorder>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:'8px' }}>
                  {PRESET_TEXTS.map(t=>(
                    <button key={t} onClick={()=>setText(t)} style={{ height:'32px', fontSize:'10px', fontWeight:600, padding:'0 4px', borderRadius:'6px', border:`1px solid ${text===t?'var(--brand)':'var(--border)'}`, background:text===t?'rgba(249,115,22,0.18)':'var(--bg4)', color:ink, cursor:'pointer', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{t}</button>
                  ))}
                </div>
                <input value={text} onChange={e=>setText(e.target.value)} placeholder="(Enter custom text)"
                  style={{ background:'var(--bg4)', color:ink, border:`1px solid ${text.trim()?'var(--brand)':'var(--border)'}`, borderRadius:'6px', padding:'8px 12px', fontSize:'13px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
              </Sec>
              <Sec title="Font & Style" ink={ink}>
                <select value={font} onChange={e=>setFont(e.target.value)} style={{ width:'100%', height:'36px', background:'var(--bg4)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'0 12px', fontSize:'13px', outline:'none' }}>
                  {FONTS.map(f=><option key={f} value={f}>{f}</option>)}
                </select>
                <div style={{ display:'flex', gap:'8px', alignItems:'center' }}>
                  {[[bold,setBold,'B'],[italic,setItalic,'I'],[underline,setUnderline,'U']].map(([v,s,k])=>(
                    <button key={k} onClick={()=>s(!v)} style={{ width:'36px', height:'36px', flexShrink:0, borderRadius:'6px', border:`1px solid ${v?'var(--brand)':'var(--border)'}`, background:v?'rgba(249,115,22,0.2)':'var(--bg4)', color:ink, cursor:'pointer', fontWeight:700, fontSize:'14px', display:'flex', alignItems:'center', justifyContent:'center' }}>{k}</button>
                  ))}
                  <label style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', flex:1, background:'var(--bg4)', border:'1px solid var(--border)', borderRadius:'6px', padding:'0 10px', height:'36px', cursor:'pointer' }}>
                    <span style={{ fontSize:'12px', fontWeight:600, color:ink }}>Color</span>
                    <input type="color" value={color} onChange={e=>setColor(e.target.value)} style={{ width:'28px', height:'20px', padding:0, border:'none', borderRadius:'4px', cursor:'pointer', background:'none' }}/>
                  </label>
                </div>
                <Slider label="Size" value={fontSize} min={18} max={100} step={2} onChange={setFontSize} fmt={v=>`${v}pt`} ink={ink}/>
              </Sec>
            </>}
            {mode==='image' && (
              <Sec title="Image" ink={ink} noBorder>
                {!imageFile
                  ? <div {...getImgProps()} style={{ background:'var(--bg4)', border:'1px dashed var(--border)', borderRadius:'6px', padding:'16px', textAlign:'center', cursor:'pointer' }}><input {...getImgInput()}/><ImageIcon size={16} color={ink} style={{ margin:'0 auto 8px', display:'block' }}/><p style={{ fontSize:'12px', color:ink, margin:0 }}>PNG / JPG / SVG</p></div>
                  : <div style={{ display:'flex', alignItems:'center', gap:'8px', background:'var(--bg4)', border:'1px solid var(--brand)', borderRadius:'6px', padding:'8px' }}><img src={imageDataUrl} alt="wm" style={{ height:'24px', objectFit:'contain', background:'var(--paper)', borderRadius:'4px', padding:'2px' }}/><span style={{ fontSize:'12px', color:ink, flex:1, overflow:'hidden', textOverflow:'ellipsis' }}>{imageFile.name}</span><button onClick={()=>{setImageFile(null);setImageDataUrl(null)}} style={{ background:'none', border:'none', color:ink, cursor:'pointer', borderRadius:'6px', padding:'4px' }}>×</button></div>
                }
                <Slider label="Size" value={fontSize} min={5} max={100} step={1} onChange={setFontSize} fmt={v=>`${v}%`} ink={ink}/>
                <Slider label="Rotation" value={rotation} min={-90} max={90} step={5} onChange={setRotation} fmt={v=>`${v}°`} ink={ink}/>
              </Sec>
            )}
            <Sec title="Position" ink={ink}>
              <div style={{ display:'flex', gap:'16px', alignItems:'flex-start' }}>
                <PosGrid value={tiled?null:position} onChange={p=>{setPosition(p);setTiled(false)}} ink={ink}/>
                <div style={{ display:'flex', flexDirection:'column', gap:'8px', flex:1 }}>
                  <label style={{ display:'flex', alignItems:'center', gap:'8px', cursor:'pointer', fontSize:'12px', fontWeight:600, color:ink, height:'36px' }}>
                    <input type="checkbox" checked={tiled} onChange={e=>setTiled(e.target.checked)} style={{ accentColor:'var(--brand)', width:'15px', height:'15px' }}/> Tile
                  </label>
                  <div style={{ display:'flex', gap:'8px' }}>
                    {[['over','↑'],['under','↓']].map(([v,icon])=>(
                      <button key={v} onClick={()=>setLayer(v)} style={{ flex:1, height:'32px', fontSize:'12px', fontWeight:600, borderRadius:'6px', border:`1px solid ${layer===v?'var(--brand)':'var(--border)'}`, background:layer===v?'rgba(249,115,22,0.18)':'var(--bg4)', color:ink, cursor:'pointer' }}>{icon} {v}</button>
                    ))}
                  </div>
                </div>
              </div>
            </Sec>
            <Sec title="Appearance" ink={ink}>
              <Slider label="Opacity" value={opacity} min={0.03} max={0.7} step={0.01} onChange={setOpacity} fmt={v=>`${Math.round(v*100)}%`} ink={ink}/>
              {!tiled && mode==='text' && <Slider label="Rotation" value={rotation} min={-90} max={90} step={5} onChange={setRotation} fmt={v=>`${v}°`} ink={ink}/>}
            </Sec>
            {errMsg && <div style={{ display:'flex', gap:'8px', background:'rgba(229,83,75,0.1)', border:'1px solid rgba(229,83,75,0.3)', borderRadius:'6px', padding:'8px 12px', fontSize:'11px', color:'var(--red)' }}><AlertCircle size={12} style={{ flexShrink:0, marginTop:'1px' }}/> {errMsg}</div>}
            <button onClick={apply}
              disabled={!file||(mode==='text'&&!text.trim())||(mode==='image'&&!imageFile)||status==='loading'}
              style={{ width:'100%', height:'42px', flexShrink:0, marginTop:'auto', display:'flex', alignItems:'center', justifyContent:'center', gap:'8px', borderRadius:'6px', border:'none', background:status==='done'?'var(--green)':status==='loading'?'var(--bg3)':'var(--brand)', color:'var(--ink-on-accent)', fontWeight:700, fontSize:'13px', cursor:'pointer', transition:'background 0.2s, opacity 0.2s', whiteSpace:'nowrap' }}>
              {status==='loading'?<><Loader2 size={14} className="spin"/> Processing {pct}%</>:status==='done'?<><CheckCircle size={14}/> Downloaded!</>:<><Download size={14}/> {files.length>1?`Download ${files.length} PDFs (.zip)`:'Download Watermarked PDF'}</>}
            </button>
          </div>

          {/* ━━ Panel 2: Thumbnail strip (168px) — scrolls independently ━━ */}
          <div className="tp-thumbs-strip" style={{ width:'168px', flexShrink:0, borderRight:'1px solid var(--border)', background:'var(--bg2)', overflowY:'auto', display:'flex', flexDirection:'column', gap:'8px', padding:'8px' }}>
            <div className="tp-thumbs-head" style={{ padding:'6px 4px', borderBottom:'1px solid var(--border)', fontSize:'11px', fontWeight:700, color:ink, textTransform:'uppercase', letterSpacing:'.06em', position:'sticky', top:0, background:'var(--bg2)', zIndex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
              Pages {loading && <Loader2 size={11} className="spin"/>}
            </div>
            {pages.map(p=>{
              const sel=isPageSelected(p.page,pages.length,pageRange)
              const active=activePage===p.page
              return (
                <div key={p.page} onClick={()=>setActivePage(p.page)}
                  style={{ padding:'4px', borderRadius:'6px', cursor:'pointer', background:active?'rgba(249,115,22,0.12)':'transparent', position:'relative', transition:'background 0.1s' }}>
                  <div style={{ border:`2px solid ${active?'var(--brand)':'var(--border)'}`, borderRadius:'6px', overflow:'hidden' }}>
                    <img src={p.img} alt={`p${p.page}`} style={{ width:'100%', display:'block', opacity:sel?1:0.4 }}/>
                  </div>
                  <span style={{ fontSize:'11px', fontWeight:active?700:500, color:active?'var(--brand)':ink, display:'block', textAlign:'center', marginTop:'6px' }}>p.{p.page}</span>
                  {!sel && <div style={{ position:'absolute', top:'12px', right:'12px', background:'var(--scrim)', color:'var(--ink-on-accent)', fontSize:'9px', borderRadius:'4px', padding:'2px 4px' }}>skip</div>}
                </div>
              )
            })}
          </div>

          {/* ━━ Panel 3: Large preview workspace — scrolls independently ━━ */}
          <div className="tp-preview-panel" style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg3)' }}>
            {/* Workspace header */}
            <div className="tp-preview-head" style={{ padding:'8px 16px', borderBottom:'1px solid var(--border)', background:'var(--bg2)', display:'flex', alignItems:'center', gap:'12px', flexShrink:0 }}>
              <span style={{ fontSize:'13px', color:ink, fontWeight:600 }}>Page {activePage} of {pages.length}</span>
              <span style={{ fontSize:'12px', color:isPageSelected(activePage,pages.length,pageRange)?'var(--green)':ink }}>
                {isPageSelected(activePage,pages.length,pageRange)?'● watermark applied':'○ no watermark'}
              </span>
              {previewing && <span style={{ fontSize:'12px', color:'var(--brand)', marginLeft:'auto' }}>● updating…</span>}
              <div style={{ display:'flex', gap:'8px', marginLeft:previewing?'0':'auto' }}>
                <button onClick={()=>setActivePage(p=>Math.max(1,p-1))} disabled={activePage<=1}
                  style={{ width:'32px', height:'32px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg3)', color:ink, cursor:activePage<=1?'not-allowed':'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity:activePage<=1?0.4:1 }}>
                  <ChevronLeft size={14}/>
                </button>
                <button onClick={()=>setActivePage(p=>Math.min(pages.length,p+1))} disabled={activePage>=pages.length}
                  style={{ width:'32px', height:'32px', borderRadius:'6px', border:'1px solid var(--border)', background:'var(--bg3)', color:ink, cursor:activePage>=pages.length?'not-allowed':'pointer', display:'flex', alignItems:'center', justifyContent:'center', opacity:activePage>=pages.length?0.4:1 }}>
                  <ChevronRight size={14}/>
                </button>
              </div>
            </div>

            {/* Preview — fills available workspace cleanly */}
            <div className="tp-preview-body" style={{ flex:1, overflowY:'auto', padding:'16px 24px', display:'flex', alignItems:'flex-start', justifyContent:'center', minHeight:0 }}>
              {!pages.length ? (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', width:'100%', height:'100%', color:ink }}>
                  <Loader2 size={26} color="var(--brand)" className="spin" style={{ marginBottom:'10px' }}/><p style={{ fontSize:'13px', color:ink }}>Loading pages…</p>
                </div>
              ) : (
                <div style={{ textAlign:'center', width:'100%', display:'flex', flexDirection:'column', alignItems:'center' }}>
                  <p style={{ fontSize:'12px', color:ink, marginBottom:'12px', fontWeight:500 }}>
                    Live preview: page {activePage}
                    {!isPageSelected(activePage,pages.length,pageRange) && <span style={{ marginLeft:'6px' }}>(not in range)</span>}
                  </p>
                  {preview
                    ? <img src={preview} alt="preview"
                        style={{ maxWidth:'520px', maxHeight:'calc(100vh - 210px)', width:'100%', objectFit:'contain', boxShadow:'var(--shadow-page)', borderRadius:'6px', background:'var(--paper)', display:'block', margin:'0 auto' }}/>
                    : <div style={{ display:'flex', justifyContent:'center', paddingTop:'40px' }}><Loader2 size={20} className="spin" color="var(--brand)" style={{ opacity:0.5 }}/></div>
                  }
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
