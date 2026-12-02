import React, { useState, useCallback, useRef, useEffect } from 'react'
import { useDropzone } from 'react-dropzone'
import { Loader2, CheckCircle, AlertCircle, ImageIcon, ChevronLeft, ChevronRight, Download, FileText, X } from 'lucide-react'
import TopBar from '../components/TopBar'
import { clientStamp } from '../utils/editClient'
import { downloadBlob } from '../utils/api'
import { getThumbnailsProgressive, getFullResPage } from '../utils/thumbCache'

const STAMP_LABELS = ['APPROVED','DRAFT','CONFIDENTIAL','REJECTED','FINAL','COPY','VOID','REVIEWED']
const STAMP_COLORS = { APPROVED:'#1a8a3a', DRAFT:'#cc7700', CONFIDENTIAL:'#cc0000', REJECTED:'#dd0000', FINAL:'#0033cc', COPY:'#3333bb', VOID:'#555555', REVIEWED:'#0077aa' }
const POS_ROWS = [['top-left','top-center','top-right'],['middle-left','middle-center','middle-right'],['bottom-left','bottom-center','bottom-right']]

function isPageSelected(n, total, range) {
  const r=(range||'').trim().toLowerCase()
  if (!r||r==='all') return true
  if (r==='first'||r==='1') return n===1
  if (r==='last') return n===total
  if (r==='odd') return n%2===1
  if (r==='even') return n%2===0
  return r.split(',').some(p=>{const t=p.trim();if(t.includes('-')){const[a,b]=t.split('-').map(Number);return n>=a&&n<=b}return Number(t)===n})
}

function drawStamp(imgSrc, stampText, stampColor, position, fontSize, customImageSrc, cvRef) {
  return new Promise(resolve=>{
    const cv=cvRef.current; if(!cv||!imgSrc) return resolve(null)
    const ctx=cv.getContext('2d'); const img=new Image()
    img.onload=()=>{
      cv.width=img.width; cv.height=img.height; ctx.drawImage(img,0,0)
      const W=img.width,H=img.height,k=W/595
      if (customImageSrc) {
        const s=new Image()
        s.onload=()=>{const sw=200*k,sh=100*k,mg=20*k,pm={'top-left':[mg,mg],'top-center':[(W-sw)/2,mg],'top-right':[W-sw-mg,mg],'middle-left':[mg,(H-sh)/2],'middle-center':[(W-sw)/2,(H-sh)/2],'middle-right':[W-sw-mg,(H-sh)/2],'bottom-left':[mg,H-sh-mg],'bottom-center':[(W-sw)/2,H-sh-mg],'bottom-right':[W-sw-mg,H-sh-mg]};const[sx,sy]=pm[position]||pm['top-right'];ctx.globalAlpha=0.8;ctx.drawImage(s,sx,sy,sw,sh);ctx.globalAlpha=1;resolve(cv.toDataURL('image/jpeg',0.85))}
        s.src=customImageSrc
      } else {
        const fs=Math.round(fontSize*k),pd={x:Math.round(14*k),y:Math.round(10*k)};ctx.font=`bold ${fs}px Arial`
        const tW=ctx.measureText(stampText).width,sW=tW+pd.x*2,sH=fs+pd.y*2,mg=Math.round(20*k)
        const pm={'top-left':[mg,mg],'top-center':[(W-sW)/2,mg],'top-right':[W-sW-mg,mg],'middle-left':[mg,(H-sH)/2],'middle-center':[(W-sW)/2,(H-sH)/2],'middle-right':[W-sW-mg,(H-sH)/2],'bottom-left':[mg,H-sH-mg],'bottom-center':[(W-sW)/2,H-sH-mg],'bottom-right':[W-sW-mg,H-sH-mg]}
        const[sx,sy]=pm[position]||pm['top-right']
        ctx.fillStyle=stampColor+'22';ctx.strokeStyle=stampColor;ctx.lineWidth=Math.max(2,Math.round(2.5*(W/595)))
        ctx.beginPath();ctx.roundRect(sx,sy,sW,sH,4);ctx.fill();ctx.stroke()
        ctx.fillStyle=stampColor;ctx.textBaseline='middle';ctx.fillText(stampText,sx+pd.x,sy+sH/2)
        resolve(cv.toDataURL('image/jpeg',0.85))
      }
    }; img.src=imgSrc
  })
}

export default function StampToolPage({ onBack, dark, onToggleTheme, onGoHome, showCategories, activeCategory, onCategoryChange, search, onSearch }) {
  const [file,        setFile]         = useState(null)
  const [pages,       setPages]        = useState([])
  const [activePage,  setActivePage]   = useState(1)
  const [loading,     setLoading]      = useState(false)
  const [label,       setLabel]        = useState('APPROVED')
  const [color,       setColor]        = useState(STAMP_COLORS.APPROVED)
  const [customText,  setCustomText]   = useState('')
  const [customImage, setCustomImage]  = useState(null)
  const [pagesRange,  setPagesRange]   = useState('1')
  const [position,    setPosition]     = useState('top-right')
  const [fontSize,    setFontSize]     = useState(18)
  const [previewCache,setPreviewCache] = useState({})
  const [previewing,  setPreviewing]   = useState(false)
  const [hiResImg,    setHiResImg]     = useState(null)
  const [status,      setStatus]       = useState('idle')
  const [errMsg,      setErrMsg]       = useState('')
  const [pct, setPct] = useState(0)
  const cvRef  = useRef(null)
  const debRef = useRef(null)

  const stampColor = color || STAMP_COLORS[label] || '#555555'
  const stampText  = customText.trim()||label

  const onDrop=useCallback(accepted=>{
    const f=accepted[0]; setFile(f); setPages([]); setPreviewCache({}); setErrMsg(''); setLoading(true)
    let first=true
    getThumbnailsProgressive(f,(t)=>{if(first){setLoading(false);first=false}if(t.img)setPages(p=>[...p,t])},5)
  },[])
  const {getRootProps,getInputProps,isDragActive}=useDropzone({onDrop,accept:{'application/pdf':['.pdf']},maxFiles:1})

  const onImgDrop=useCallback(accepted=>{const r=new FileReader();r.onload=e=>{setCustomImage(e.target.result);setLabel('')};r.readAsDataURL(accepted[0])},[])
  const {getRootProps:getImgProps,getInputProps:getImgInput}=useDropzone({onDrop:onImgDrop,accept:{'image/*':[]},maxFiles:1})

  const activeThumb=pages.find(p=>p.page===activePage)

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
      const apply=isPageSelected(activePage,pages.length,pagesRange)
      const url=apply?await drawStamp(baseImg,stampText,stampColor,position,fontSize,customImage,cvRef):baseImg
      setPreviewCache(p=>({...p,[activePage]:url})); setPreviewing(false)
    },150)
    return()=>clearTimeout(debRef.current)
  },[activeThumb,hiResImg,label,color,customText,customImage,position,fontSize,pagesRange])

  const apply=async()=>{
    if (!file) return; setStatus('loading'); setErrMsg(''); setPct(0)
    try {
      const{data}=await clientStamp(file,{text:stampText,color:stampColor,position,fontSize,pagesRange,imageDataUrl:customImage},p => setPct(Math.round(p.done / p.total * 100)))
      downloadBlob(data,'stamped.pdf'); setStatus('done'); setTimeout(()=>setStatus('idle'),3000)
    }catch(e){setErrMsg(e.message||'Stamp failed');setStatus('idle')}
  }

  const preview=previewCache[activePage]
  const ink = 'var(--text)'

  return (
    <div style={{ height:'100vh', background:'var(--bg)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
      <canvas aria-hidden="true" ref={cvRef} style={{ display:'none' }}/>
      <TopBar onBack={onBack} title="◆ Add Stamp" subtitle="Stamp APPROVED, REJECTED, CONFIDENTIAL and more"
        dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory}
        onCategoryChange={onCategoryChange} search={search} onSearch={onSearch}/>

      {!file ? (
        <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', padding:'40px' }}>
          <div style={{ maxWidth:'460px', width:'100%' }}>
            <div {...getRootProps()} style={{ background:isDragActive?'rgba(249,115,22,0.08)':'var(--bg2)', border:`2px dashed ${isDragActive?'var(--brand)':'var(--border)'}`, borderRadius:'16px', padding:'56px 40px', textAlign:'center', cursor:'pointer' }}>
              <input {...getInputProps()}/><div style={{ fontSize:'38px', marginBottom:'14px', opacity:0.5 }}>◆</div>
              <p style={{ color:ink, fontWeight:600, fontSize:'15px', marginBottom:'7px' }}>Drop your PDF here</p>
              <p style={{ color:ink, fontSize:'12px', opacity:0.85 }}>or click to browse</p>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display:'flex', flex:1, overflow:'hidden', minHeight:0 }}>

          {/* ━━ Panel 1: Settings (312px, 8px grid) ━━ */}
          <div style={{ width:'312px', flexShrink:0, borderRight:'1px solid var(--border)', overflowY:'auto', padding:'16px', display:'flex', flexDirection:'column', gap:'16px', background:'var(--bg2)' }}>
            <div style={{ background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px' }}>
              <span style={{ display:'flex', alignItems:'center', gap:'8px', fontSize:'12px', fontWeight:500, color:ink, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', minWidth:0 }}>
                <FileText size={14} color="var(--brand)" style={{ flexShrink:0 }} />
                <span style={{ overflow:'hidden', textOverflow:'ellipsis' }}>{file.name}</span>
              </span>
              <button onClick={()=>{setFile(null);setPages([])}} style={{ background:'none', border:'none', color:ink, cursor:'pointer', padding:'4px', borderRadius:'6px', display:'flex', alignItems:'center' }} aria-label="Remove file"><X size={14}/></button>
            </div>

            {/* Stamp gallery */}
            <div style={{ display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Stamp Gallery</p>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(2,1fr)', gap:'8px' }}>
                {STAMP_LABELS.map(s=>(
                  <button key={s} onClick={()=>{setLabel(s);setColor(STAMP_COLORS[s]);setCustomImage(null)}}
                    style={{ height:'32px', padding:'0 8px', borderRadius:'6px', fontSize:'10px', fontWeight:700, background:label===s?stampColor+'28':'var(--bg4)', border:`1.5px solid ${label===s?stampColor:'var(--border)'}`, color:ink, cursor:'pointer', transition:'all 0.12s', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                    {s}
                  </button>
                ))}
              </div>
              {!customImage && (
                <div style={{ display:'flex', justifyContent:'center', paddingTop:'4px' }}>
                  <div style={{ display:'inline-flex', alignItems:'center', justifyContent:'center', padding:'6px 14px', border:`2.5px solid ${stampColor}`, borderRadius:'6px', background:`${stampColor}18` }}>
                    <span style={{ fontSize:`${Math.max(fontSize*0.55,10)}px`, fontWeight:800, color:stampColor, letterSpacing:'0.05em' }}>{stampText}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Custom text */}
            <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Custom Text</p>
              <input value={customText} onChange={e=>setCustomText(e.target.value)} placeholder="Override text…"
                style={{ background:'var(--bg4)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', fontSize:'12px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
              {!customImage && (
                <label style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', background:'var(--bg4)', border:'1px solid var(--border)', borderRadius:'6px', padding:'0 10px', height:'36px', cursor:'pointer' }}>
                  <span style={{ fontSize:'12px', fontWeight:600, color:ink }}>Choose or Change Color</span>
                  <span style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                    <span style={{ fontSize:'11px', color:ink, opacity:0.8, fontFamily:'monospace' }}>{stampColor}</span>
                    <input type="color" value={stampColor} onChange={e=>setColor(e.target.value)} style={{ width:'28px', height:'20px', padding:0, border:'none', borderRadius:'4px', cursor:'pointer', background:'none' }}/>
                  </span>
                </label>
              )}
            </div>

            {/* Custom image */}
            <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Custom Image</p>
              {!customImage
                ? <div {...getImgProps()} style={{ background:'var(--bg4)', border:'1px dashed var(--border)', borderRadius:'6px', padding:'16px', textAlign:'center', cursor:'pointer' }}><input {...getImgInput()}/><ImageIcon size={16} color={ink} style={{ margin:'0 auto 8px', display:'block' }}/><p style={{ fontSize:'12px', color:ink, margin:0 }}>PNG / JPG / SVG</p></div>
                : <div style={{ display:'flex', alignItems:'center', gap:'8px', background:'var(--bg4)', border:'1px solid var(--brand)', borderRadius:'6px', padding:'8px' }}><img src={customImage} alt="s" style={{ height:'24px', objectFit:'contain', background:'var(--paper)', borderRadius:'4px', padding:'2px' }}/><span style={{ fontSize:'12px', color:ink, flex:1 }}>Custom image</span><button onClick={()=>{setCustomImage(null);setLabel('APPROVED')}} style={{ background:'none', border:'none', color:ink, cursor:'pointer', borderRadius:'6px', padding:'4px' }}>×</button></div>
              }
            </div>

            {/* Font size */}
            {!customImage && (
              <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'8px' }}>
                  <span style={{ fontSize:'12px', color:ink, fontWeight:600 }}>Font Size</span>
                  <span style={{ fontSize:'12px', color:'var(--brand)', fontWeight:700 }}>{fontSize}pt</span>
                </div>
                <input type="range" min={12} max={36} value={fontSize} onChange={e=>setFontSize(+e.target.value)} style={{ width:'100%', accentColor:'var(--brand)', cursor:'pointer' }}/>
              </div>
            )}

            {/* Position grid */}
            <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Position</p>
              <div style={{ display:'inline-grid', gridTemplateColumns:'repeat(3,1fr)', gap:'8px', background:'var(--bg4)', border:'1px solid var(--border)', borderRadius:'6px', padding:'8px', alignSelf:'flex-start' }}>
                {POS_ROWS.map(row=>row.map(pos=>(
                  <button key={pos} onClick={()=>setPosition(pos)} title={pos}
                    style={{ width:'40px', height:'30px', borderRadius:'6px', background:position===pos?'var(--brand)':'var(--bg3)', border:`1px solid ${position===pos?'var(--brand)':'var(--border)'}`, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
                    <div style={{ width:'10px', height:'6px', borderRadius:'2px', background:position===pos?'var(--ink-on-accent)':ink }}/>
                  </button>
                )))}
              </div>
              <p style={{ fontSize:'11px', color:ink, margin:0 }}>Selected: <span style={{ color:'var(--brand)', fontWeight:600 }}>{position.replace('-',' ')}</span></p>
            </div>

            {/* Apply to pages */}
            <div style={{ borderTop:'1px solid var(--border)', paddingTop:'16px', display:'flex', flexDirection:'column', gap:'8px' }}>
              <p style={{ fontSize:'12px', fontWeight:700, letterSpacing:'.04em', color:ink, margin:0 }}>Apply to Pages</p>
              <div style={{ display:'flex', gap:'8px', flexWrap:'wrap' }}>
                {[['all','All'],['1','First'],['last','Last'],['odd','Odd'],['even','Even']].map(([v,l])=>(
                  <button key={v} onClick={()=>setPagesRange(v)} style={{ flex:1, height:'30px', fontSize:'11px', fontWeight:600, borderRadius:'6px', border:`1px solid ${pagesRange===v?'var(--brand)':'var(--border)'}`, background:pagesRange===v?'rgba(249,115,22,0.18)':'var(--bg4)', color:ink, cursor:'pointer' }}>{l}</button>
                ))}
              </div>
              <input value={pagesRange} onChange={e=>setPagesRange(e.target.value)} placeholder="e.g. 1, 3-5"
                style={{ background:'var(--bg4)', color:ink, border:'1px solid var(--border)', borderRadius:'6px', padding:'8px 12px', fontSize:'12px', outline:'none', width:'100%', boxSizing:'border-box' }}/>
            </div>

            {errMsg && <div style={{ display:'flex', gap:'8px', background:'rgba(229,83,75,0.1)', border:'1px solid rgba(229,83,75,0.3)', borderRadius:'6px', padding:'8px 12px', fontSize:'11px', color:'var(--red)' }}><AlertCircle size={12} style={{ flexShrink:0, marginTop:'1px' }}/> {errMsg}</div>}
            <button onClick={apply} disabled={!file||status==='loading'}
              style={{ width:'100%', height:'42px', flexShrink:0, marginTop:'auto', display:'flex', alignItems:'center', justifyContent:'center', gap:'8px', borderRadius:'6px', border:'none', background:status==='done'?'var(--green)':status==='loading'?'var(--bg3)':'var(--brand)', color:'var(--ink-on-accent)', fontWeight:700, fontSize:'13px', cursor:'pointer', transition:'background 0.2s, opacity 0.2s', opacity:!file?0.5:1, whiteSpace:'nowrap' }}>
              {status==='loading'?<><Loader2 size={14} className="spin"/> Processing {pct}%</>:status==='done'?<><CheckCircle size={14}/> Downloaded!</>:<><Download size={14}/> Download Stamped PDF</>}
            </button>
          </div>

          {/* ━━ Panel 2: Thumbnail strip (168px) — scrolls independently ━━ */}
          <div style={{ width:'168px', flexShrink:0, borderRight:'1px solid var(--border)', background:'var(--bg2)', overflowY:'auto', display:'flex', flexDirection:'column', gap:'8px', padding:'8px' }}>
            <div style={{ padding:'6px 4px', borderBottom:'1px solid var(--border)', fontSize:'11px', fontWeight:700, color:ink, textTransform:'uppercase', letterSpacing:'.06em', position:'sticky', top:0, background:'var(--bg2)', zIndex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
              Pages {loading && <Loader2 size={11} className="spin"/>}
            </div>
            {pages.map(p=>{
              const sel=isPageSelected(p.page,pages.length,pagesRange)
              const active=activePage===p.page
              return (
                <div key={p.page} onClick={()=>setActivePage(p.page)}
                  style={{ padding:'4px', borderRadius:'6px', cursor:'pointer', background:active?'rgba(249,115,22,0.12)':'transparent', position:'relative', transition:'background 0.1s' }}>
                  <div style={{ border:`2px solid ${active?'var(--brand)':'var(--border)'}`, borderRadius:'6px', overflow:'hidden' }}>
                    <img src={p.img} alt={`p${p.page}`} style={{ width:'100%', display:'block', opacity:sel?1:0.4 }}/>
                  </div>
                  <span style={{ fontSize:'11px', fontWeight:active?700:500, color:active?'var(--brand)':ink, display:'block', textAlign:'center', marginTop:'6px' }}>p.{p.page}</span>
                  {!sel && <div style={{ position:'absolute', top:'10px', right:'10px', background:'var(--scrim)', color:'var(--ink-on-accent)', fontSize:'9px', borderRadius:'4px', padding:'2px 4px' }}>skip</div>}
                </div>
              )
            })}
          </div>

          {/* ━━ Panel 3: Large preview workspace ━━ */}
          <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg3)' }}>
            <div style={{ padding:'8px 16px', borderBottom:'1px solid var(--border)', background:'var(--bg2)', display:'flex', alignItems:'center', gap:'12px', flexShrink:0 }}>
              <span style={{ fontSize:'13px', color:ink, fontWeight:600 }}>Page {activePage} of {pages.length}</span>
              <span style={{ fontSize:'12px', color:isPageSelected(activePage,pages.length,pagesRange)?'var(--green)':ink }}>
                {isPageSelected(activePage,pages.length,pagesRange)?'● stamp applied':'○ no stamp'}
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

            {/* Preview — only this div scrolls */}
            <div style={{ flex:1, overflowY:'auto', padding:'16px 24px', display:'flex', alignItems:'flex-start', justifyContent:'center', minHeight:0 }}>
              {!pages.length ? (
                <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', width:'100%', height:'100%', color:ink }}>
                  <Loader2 size={26} color="var(--brand)" className="spin" style={{ marginBottom:'10px' }}/><p style={{ fontSize:'13px', color:ink }}>Loading pages…</p>
                </div>
              ) : (
                <div style={{ textAlign:'center', width:'100%' }}>
                  <p style={{ fontSize:'12px', color:ink, marginBottom:'12px', fontWeight:500 }}>
                    Live preview: page {activePage}
                    {!isPageSelected(activePage,pages.length,pagesRange) && <span style={{ marginLeft:'6px' }}>(no stamp on this page)</span>}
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
