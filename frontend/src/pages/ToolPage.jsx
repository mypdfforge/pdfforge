import React, { useState, useCallback, useEffect, useRef } from 'react'
import { useDropzone } from 'react-dropzone'
import { Upload, Loader2, CheckCircle, AlertCircle, Info, X, Download,
         RotateCw, Trash2, Copy, ZoomIn, Undo2, FileText, ChevronUp, ChevronDown, Check, ChevronLeft, ChevronRight, Zap, Search, Target, Lock, AlertTriangle } from 'lucide-react'
import TopBar from '../components/TopBar'
import DropZone from '../components/DropZone'
import MergeToolPage from './MergeToolPage'
import BatchToolPage from './BatchToolPage'
import * as api from '../utils/api'
import { getThumbnailsProgressive, getFullResPage } from '../utils/thumbCache'
import { clientExtract, clientDuplicatePage, clientDeletePages, clientRepair, clientRedact, clientFindReplace, clientCrop, clientPageNumbers, clientScrubMetadata } from '../utils/pdfClient'
import { clientProtect, clientUnlock } from '../utils/protectClient'
import { clientPdfToImages, clientPdfToJpg, clientBatchPdfToImages, clientBatchPdfToJpg } from '../utils/pdfToImageClient'
import {
  pdfToWord, pdfToExcel, pdfToPptx, wordToPdf, pptxToPdf, xlsxToPdf, htmlToPdf, pdfToPdfa,
  batchWordToPdf, batchPptxToPdf, batchXlsxToPdf, batchHtmlToPdf,
  batchPdfToWord, batchPdfToPptx, batchPdfToExcel, batchPdfToPdfa,
} from '../utils/convertClient'
import JSZip from 'jszip'
import { inspectWordDocument, evaluatePreselection } from '../utils/wordInspection'
import WordToPdfTool from '../features/word-to-pdf/ui/WordToPdfTool'
import PdfToWordTool from '../features/pdf-to-word/ui/PdfToWordTool'
import { docxToPdfAccurate, isWasmEngineCached, isCrossOriginIsolated, warmEngine, canWarmEngine } from '../utils/libreofficeWasm'
import { clientImagesToPdf, applyPageModifications, clientOrganize, pageSelected } from '../utils/editClient'

const CONFIGS = {
  merge:        { title:'Merge PDFs',        desc:'Combine multiple PDFs into one.',       multi:true,  guide:'Upload 2+ PDFs. Drag arrows to reorder.', fields:[], action:(f)=>api.mergePDFs(f), out:'merged.pdf', clientSide:true },
  split:        { title:'Split PDF',         desc:'Extract a range of pages.',             guide:'Select pages visually or type a range like 1-3,5.', fields:[{id:'pages',label:'Page range',placeholder:'e.g. 1-3,5,7',tip:'Commas and dashes'}], useSelector:true, action:(f,v)=>api.splitPDF(f[0],v.pages||'1'), out:'split.pdf', clientSide:true },
  extract:      { title:'Extract Pages',     desc:'Pull specific pages into a new PDF.',   guide:'Click thumbnails or type page numbers.', fields:[{id:'pages',label:'Pages',placeholder:'e.g. 1,3,5'}], useSelector:true, action:(f,v)=>clientExtract(f[0],v.pages||'1'), out:'extracted.pdf', clientSide:true },
  rotate:       { title:'Rotate Pages',      desc:'Rotate PDF pages.',                     guide:'Select pages and choose angle. Leave blank to rotate all.', fields:[{id:'degrees',label:'Angle',type:'select',options:['90','180','270'],default:'90'},{id:'pages',label:'Pages (blank=all)',placeholder:'all',default:'all'}], useSelector:true, action:(f,v)=>api.rotatePDF(f[0],v.degrees||'90',v.pages||'all'), out:'rotated.pdf', clientSide:true },
  delete:       { title:'Delete Pages',      desc:'Remove unwanted pages.',                guide:'Click thumbnails or type page numbers to delete.', fields:[{id:'pages',label:'Pages to delete',placeholder:'e.g. 1,3'}], useSelector:true, action:(f,v)=>api.deletePages(f[0],v.pages||'1'), out:'output.pdf', clientSide:true },
  duplicate:    { title:'Duplicate Page',    desc:'Duplicate a page.',                     guide:'Enter the page number to duplicate.', fields:[{id:'page',label:'Page number',placeholder:'1',default:'1'}], action:(f,v)=>clientDuplicatePage(f[0],v.page||'1'), out:'duplicated.pdf', clientSide:true },
  compress:     { title:'Compress PDF',      desc:'Reduce file size.',                     guide:'Choose a quality preset or set a target max size in MB. Original file is kept if compression does not shrink it.', fields:[{id:'preset',label:'Compression preset',type:'select',options:['balanced','high-quality','extreme'],default:'balanced'},{id:'targetMB',label:'Target max size in MB (optional)',placeholder:'e.g. 2 or 5',default:''}], action:(f, v, onP) => api.compressPDF(f[0], onP, { preset: v.preset || 'balanced', targetMB: parseFloat(v.targetMB) || 0 }), out:'compressed.pdf', noPreview:true, clientSide:true },
  repair:       { title:'Repair PDF',        desc:'Fix corrupted PDF files.',              guide:'Upload your damaged PDF.', fields:[], action:(f)=>clientRepair(f[0]), out:'repaired.pdf', noPreview:true, clientSide:true },
  images:       { title:'PDF to Images',     desc:'Convert each page to PNG (ZIP).',       guide:'Each page becomes a PNG. Upload multiple PDFs to batch-convert all their pages into one ZIP.', multi:true, fields:[], action:(f,v,onP)=>clientBatchPdfToImages(f,onP), out:(f)=>'pdf_images.zip', mime:'application/zip', noPreview:true, clientSide:true },
  'image-to-pdf':{ title:'Images to PDF',   desc:'Convert images to a PDF.',              guide:'Upload images in order.', multi:true, accept:{'image/jpeg':['.jpg','.jpeg'],'image/png':['.png'],'image/webp':['.webp'],'image/gif':['.gif'],'image/bmp':['.bmp']}, fields:[], action:(f,v,onP)=>clientImagesToPdf(f,onP), out:'from_images.pdf', mime:'application/pdf', noPreview:true, clientSide:true },
  'pdf-to-word':{ title:'PDF to Word',       desc:'Convert to .docx (text only).',          guide:'Text only, one paragraph per line. No images or styling. Upload multiple PDFs to convert in batch.', multi:true, fields:[], action:(f,v,onP)=>batchPdfToWord(f,onP), out:(f)=>f.length>1?'pdf_to_word.zip':'converted.docx', mime:(f)=>f.length>1?'application/zip':'application/vnd.openxmlformats-officedocument.wordprocessingml.document', noPreview:true, clientSide:true },
  'word-to-pdf':{ title:'Word to PDF',       desc:'Convert .docx to PDF.',                 guide:'Preserves headings, bold, tables, lists, and images. 100% on-device. Upload multiple .docx files to batch-convert.', multi:true, accept:{'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['.docx'],'application/msword':['.doc']}, fields:[], action:(f,v,onP)=>batchWordToPdf(f,onP), out:(f)=>f.length>1?'word_to_pdf.zip':'converted.pdf', noPreview:true, clientSide:true },
  'pptx-to-pdf':{ title:'PowerPoint to PDF', desc:'Convert .pptx to PDF.',                guide:'Each slide becomes a landscape page. Titles, text, and backgrounds preserved. 100% on-device. Upload multiple .pptx files to batch-convert.', multi:true, accept:{'application/vnd.openxmlformats-officedocument.presentationml.presentation':['.pptx'],'application/vnd.ms-powerpoint':['.ppt']}, fields:[], action:(f,v,onP)=>batchPptxToPdf(f,onP), out:(f)=>f.length>1?'pptx_to_pdf.zip':'converted.pdf', noPreview:true, clientSide:true },
  'xlsx-to-pdf':{ title:'Excel to PDF',      desc:'Convert .xlsx to PDF.',                 guide:'Auto-fit columns, zebra rows, right-aligned numbers. Multi-sheet support. 100% on-device. Upload multiple spreadsheets to batch-convert.', multi:true, accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx'],'application/vnd.ms-excel':['.xls'],'text/csv':['.csv']}, fields:[], action:(f,v,onP)=>batchXlsxToPdf(f,onP), out:(f)=>f.length>1?'excel_to_pdf.zip':'converted.pdf', noPreview:true, clientSide:true },
  'html-to-pdf':{ title:'HTML to PDF',       desc:'Convert HTML file to PDF.',             guide:'Renders full CSS3, Flexbox, Grid. Sliced into A4 pages. Sandboxed iframe, zero network. 100% on-device. Upload multiple HTML files to batch-convert.', multi:true, accept:{'text/html':['.html','.htm']}, fields:[], action:(f,v,onP)=>batchHtmlToPdf(f,onP), out:(f)=>f.length>1?'html_to_pdf.zip':'converted.pdf', noPreview:true, clientSide:true },
  'pdf-to-jpg': { title:'PDF to JPG',        desc:'Convert pages to JPG (ZIP).',           guide:'Each page becomes a JPG. Upload multiple PDFs to batch-convert all their pages into one ZIP.', multi:true, fields:[], action:(f,v,onP)=>clientBatchPdfToJpg(f,onP), out:(f)=>'pdf_images_jpg.zip', mime:'application/zip', noPreview:true, clientSide:true },
  'pdf-to-pptx':{ title:'PDF to PowerPoint', desc:'Convert PDFs to editable slides.',       guide:'Extracts text, tables, and images into editable .pptx slides (with automatic image fallback for scanned pages).', multi:true, fields:[], action:(f,v,onP)=>batchPdfToPptx(f,onP), out:(f)=>f.length>1?'pdf_to_pptx.zip':'converted.pptx', mime:(f)=>f.length>1?'application/zip':'application/vnd.openxmlformats-officedocument.presentationml.presentation', noPreview:true, clientSide:true },
  'pdf-to-xlsx':{ title:'PDF to Excel',      desc:'Extract content to spreadsheet.',       guide:'Preserves column alignment, table grid, numbers, borders, fills, and headers. 100% on-device. Upload multiple PDFs to batch-convert.', multi:true, fields:[{ id:'singleSheet', label:'Combine all pages into a single sheet', type:'checkbox', default:false }], action:(f,v,onP)=>batchPdfToExcel(f,onP,{ singleSheet: !!v.singleSheet, useOcr: !!v.useOcr }), out:(f)=>f.length>1?'pdf_to_excel.zip':'converted.xlsx', mime:(f)=>f.length>1?'application/zip':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', noPreview:true, clientSide:true },
  'pdf-to-pdfa':{ title:'PDF to PDF/A',      desc:'Archive-compliant PDF/A-1b.',            guide:'Injects XMP metadata (pdfaid:part + pdfaid:conformance), sRGB OutputIntent, strips JS/launch actions. 100% on-device. Upload multiple PDFs to batch-convert.', multi:true, fields:[], action:(f,v,onP)=>batchPdfToPdfa(f,onP), out:(f)=>f.length>1?'pdf_to_pdfa.zip':'converted_pdfa.pdf', noPreview:true, clientSide:true },
  pagenums:     { title:'Add Page Numbers',  desc:'Add page numbers to every page.',       guide:'Choose position.', fields:[{id:'position',label:'Position',type:'select',options:['bottom-center','bottom-right','top-center','top-right'],default:'bottom-center'}], action:(f,v)=>clientPageNumbers(f[0],v.position||'bottom-center'), out:'numbered.pdf', mime:'application/pdf', clientSide:true },
  crop:         { title:'Crop PDF',          desc:'Trim margins from all pages.',          guide:'Enter margin amounts in points (1pt ≈ 0.35mm).', fields:[{id:'left',label:'Left',placeholder:'0',default:'0'},{id:'top',label:'Top',placeholder:'0',default:'0'},{id:'right',label:'Right',placeholder:'0',default:'0'},{id:'bottom',label:'Bottom',placeholder:'0',default:'0'}], action:(f,v)=>clientCrop(f[0],v), out:'cropped.pdf', mime:'application/pdf', clientSide:true },
  protect:      { title:'Protect PDF',       desc:'Lock with a password.',                 guide:'Enter a strong password — cannot be recovered.', fields:[{id:'password',label:'Password',placeholder:'Enter password',type:'password',tip:'Keep this safe'}], action:(f,v)=>clientProtect(f[0],v.password||''), out:'protected.pdf', mime:'application/pdf', noPreview:true, clientSide:true },
  unlock:       { title:'Unlock PDF',        desc:'Remove password protection.',           guide:'Enter the current password to unlock.', fields:[{id:'password',label:'Current password',placeholder:'Enter PDF password',type:'password'}], action:(f,v)=>clientUnlock(f[0],v.password||''), out:'unlocked.pdf', mime:'application/pdf', noPreview:true, clientSide:true },
  redact:       { title:'Redact Text',       desc:'Black out sensitive text permanently.', guide:'Text is removed from the file. Pages with matches become images.', fields:[{id:'text',label:'Text to redact',placeholder:'e.g. John Smith',tip:'Cannot be undone'}], action:(f,v,onP)=>clientRedact(f[0],[{text:v.text||'',caseSensitive:false,wholeWord:false}],'black',onP), out:'redacted.pdf', mime:'application/pdf', clientSide:true },
  'scrub-metadata': { title:'Scrub Metadata', desc:'Strip hidden author, dates, and XMP metadata.', guide:'Removes all document Info fields and embedded XMP metadata in your browser.', fields:[], action:(f)=>clientScrubMetadata(f[0]), out:'sanitized.pdf', mime:'application/pdf', noPreview:true, clientSide:true },
  findreplace:  { title:'Find & Replace',    desc:'Search and replace text across PDF.',   guide:'Pages with matches become images (text on them is no longer selectable).', fields:[{id:'find',label:'Find',placeholder:'Text to find'},{id:'replace',label:'Replace with',placeholder:'Replacement text'},{id:'match_case',label:'Match case',type:'checkbox'},{id:'whole_word',label:'Whole word only',type:'checkbox'}], action:(f,v,onP)=>clientFindReplace(f[0],v.find||'',v.replace||'',v.match_case||false,v.whole_word||false,onP), out:'replaced.pdf', mime:'application/pdf', noPreview:true, clientSide:true },
}


// ── Tools that get the new unified grid view ───────────────────────────
const GRID_TOOLS = new Set(['split','extract','delete','duplicate'])

// ── MultiFileSidebar ──────────────────────────────────────────────────
function MultiFileSidebar({ files, onReorder, onRemove, dropZoneJSX, onRun, status }) {
  return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column' }}>
      <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--border)', fontSize:'10px', fontWeight:700, color:'var(--text3)', textTransform:'uppercase', letterSpacing:'.06em' }}>Files to merge ({files.length})</div>
      <div style={{ flex:1, overflowY:'auto', padding:'10px', display:'flex', flexDirection:'column', gap:'8px' }}>
        {dropZoneJSX}
        {files.length === 0 ? (
          <div style={{ textAlign:'center', padding:'16px 12px', color:'var(--text3)', fontSize:'12px' }}>
            <FileText size={22} color="var(--text3)" style={{ margin:'0 auto 6px', display:'block', opacity:0.35 }} />
            Drop 2+ PDFs above to merge
          </div>
        ) : (
          files.map((f, i) => (
            <div key={i} style={{ background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:'7px', padding:'7px 8px', display:'flex', alignItems:'center', gap:'8px' }}>
              <FileText size={14} color="var(--brand)" style={{ flexShrink:0 }} />
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:'11px', color:'var(--text)', fontWeight:600, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{f.name}</div>
                <div style={{ fontSize:'9px', color:'var(--text3)' }}>{(f.size/1024).toFixed(0)} KB</div>
              </div>
              <div style={{ display:'flex', flexDirection:'column', gap:'1px' }}>
                <button onClick={()=>{ if(i>0){const n=[...files];[n[i-1],n[i]]=[n[i],n[i-1]];onReorder(n)} }} disabled={i===0} style={{ background:'none', border:'none', color:i===0?'var(--border)':'var(--text2)', cursor:i===0?'default':'pointer', padding:'1px', display:'flex', alignItems:'center' }} aria-label="Move up"><ChevronUp size={12}/></button>
                <button onClick={()=>{ if(i<files.length-1){const n=[...files];[n[i],n[i+1]]=[n[i+1],n[i]];onReorder(n)} }} disabled={i===files.length-1} style={{ background:'none', border:'none', color:i===files.length-1?'var(--border)':'var(--text2)', cursor:i===files.length-1?'default':'pointer', padding:'1px', display:'flex', alignItems:'center' }} aria-label="Move down"><ChevronDown size={12}/></button>
              </div>
              <button onClick={()=>onRemove(i)} style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer', padding:'2px', display:'flex', alignItems:'center' }} aria-label="Remove file"><X size={13}/></button>
            </div>
          ))
        )}
        {files.length >= 2 && (
          <button onClick={onRun} disabled={status==='loading'}
            style={{ width:'100%', padding:'10px', fontSize:'13px', fontWeight:600, borderRadius:'9px', border:'none',
              cursor:status==='loading'?'not-allowed':'pointer', marginTop:'4px',
              display:'flex', alignItems:'center', justifyContent:'center', gap:'7px',
              background:status==='done'?'var(--green)':status==='loading'?'var(--bg3)':'var(--accent)',
              color:status==='loading'?'var(--text2)':'var(--ink-on-accent)',
              boxShadow:status!=='loading'?'var(--shadow)':'none' }}>
            {status==='loading' ? (
              <><Loader2 size={14} className="spin"/> Merging…</>
            ) : status==='done' ? (
              <><Check size={14}/> Downloaded!</>
            ) : (
              'Merge '+files.length+' PDFs'
            )}
          </button>
        )}
        {files.length === 1 && (
          <p style={{ fontSize:'11px', color:'var(--text3)', textAlign:'center', margin:0 }}>Add at least one more PDF</p>
        )}
      </div>
    </div>
  )
}

// ── ZoomModal — full-screen high-res page view ─────────────────────────
function ZoomModal({ file, pageNum, onClose }) {
  const [imgSrc,  setImgSrc]  = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!file || !pageNum) return
    setLoading(true)
    getFullResPage(file, pageNum, 1.8)
      .then(t => { setImgSrc(t.img); setLoading(false) })
      .catch(() => setLoading(false))
  }, [file, pageNum])

  return (
    <div
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position:'fixed', inset:0, zIndex:9999, background:'rgba(0,0,0,0.85)',
        display:'flex', alignItems:'center', justifyContent:'center',
        backdropFilter:'blur(4px)', padding:'24px' }}>
      <div style={{ position:'relative', maxWidth:'90vw', maxHeight:'92vh', display:'flex', flexDirection:'column', gap:'10px' }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
          <span style={{ fontSize:'13px', color:'var(--text3)', fontWeight:600 }}>Page {pageNum} (Full Resolution)</span>
          <button onClick={onClose}
            style={{ background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:'8px',
              padding:'5px 12px', color:'var(--text3)', cursor:'pointer', fontSize:'12px', display:'flex', alignItems:'center', gap:'5px' }}>
            <X size={12}/> Close
          </button>
        </div>
        {loading
          ? <div style={{ width:'500px', height:'600px', display:'flex', alignItems:'center', justifyContent:'center', color:'var(--text3)' }}>
              <Loader2 size={28} color="var(--accent)" className="spin"/>
            </div>
          : <img src={imgSrc} alt={`Page ${pageNum}`}
              style={{ maxWidth:'85vw', maxHeight:'85vh', objectFit:'contain',
                boxShadow:'var(--shadow-page)', borderRadius:'4px', background:'var(--paper)' }}/>
        }
      </div>
    </div>
  )
}

// ── UnifiedPageGrid — the new combined grid with hover actions ─────────
function UnifiedPageGrid({ file, toolId, selectedPages, onSelectionChange, onPageAction, pageRotations = {}, deletedPages = new Set(), duplicatedAfter = {}, onTotalPages }) {
  const [thumbs,  setThumbs]  = useState([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!file) { setThumbs([]); return }
    let cancelled = false
    setLoading(true); setThumbs([])
    let first = true
    getThumbnailsProgressive(file, (thumb) => {
      if (cancelled) return
      if (first) { setLoading(false); first = false }
      if (thumb.img) setThumbs(prev => {
        const next = [...prev, thumb]
        // Report total page count to parent as thumbs stream in
        onTotalPages?.(next.length)
        return next
      })
    }, 5).catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [file])

  const toggle = (page) => {
    const s = new Set(selectedPages)
    s.has(page) ? s.delete(page) : s.add(page)
    onSelectionChange(s)
  }
  // instance key of an original page is String(page); copies are `${page}-dupe-${n}`
  const live       = thumbs.filter(t => !deletedPages.has(String(t.page)))
  const selectAll  = () => onSelectionChange(new Set(live.map(t => t.page)))
  const selectNone = () => onSelectionChange(new Set())
  const selectOdd  = () => onSelectionChange(new Set(live.filter(t => t.page % 2 === 1).map(t => t.page)))
  const selectEven = () => onSelectionChange(new Set(live.filter(t => t.page % 2 === 0).map(t => t.page)))

  if (!file) return (
    <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', color:'var(--text3)' }}>
      <div style={{ textAlign:'center' }}>
        <FileText size={40} color="var(--text3)" style={{ opacity:0.25, margin:'0 auto 12px', display:'block' }} />
        <p style={{ fontSize:'13px', fontWeight:500 }}>Upload a PDF to view and select pages</p>
      </div>
    </div>
  )

  return (
    <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>
      <style>{`
        .pdf-card { transition: transform 0.12s; }
        .pdf-card:hover { transform: translateY(-2px); }

        .pdf-thumb {
          border-radius: 8px;
          overflow: hidden;
          background: var(--bg3);
          border: 2px solid var(--border);
          box-shadow: 0 2px 8px rgba(0,0,0,0.3);
          transition: border-color 0.12s, box-shadow 0.12s;
          position: relative;
        }
        .pdf-card:hover .pdf-thumb {
          border-color: rgba(234,88,12,0.6);
          box-shadow: 0 6px 20px rgba(0,0,0,0.4);
        }
        .pdf-thumb-selected {
          border-color: var(--accent) !important;
          box-shadow: 0 0 0 3px rgba(234,88,12,0.25) !important;
        }

        .pdf-actions {
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.1s;
        }
        .pdf-card:hover .pdf-actions {
          opacity: 1;
          pointer-events: all;
        }
      `}</style>
      {/* Selection toolbar */}
      <div style={{ padding:'8px 16px', borderBottom:'1px solid var(--border)', background:'var(--bg2)',
        display:'flex', alignItems:'center', gap:'6px', flexShrink:0 }}>
        <span style={{ fontSize:'11px', color:'var(--text3)', fontWeight:600, marginRight:'4px' }}>Select:</span>
        {[['All', selectAll],['None', selectNone],['Odd', selectOdd],['Even', selectEven]].map(([l, fn]) => (
          <button key={l} onClick={fn}
            style={{ fontSize:'11px', padding:'3px 9px', borderRadius:'5px',
              border:'1px solid var(--border)', background:'var(--bg3)', color:'var(--text2)', cursor:'pointer' }}>
            {l}
          </button>
        ))}
        {selectedPages.size > 0 && (
          <span style={{ fontSize:'11px', color:'var(--accent2)', marginLeft:'auto', fontWeight:600 }}>
            {selectedPages.size} selected
          </span>
        )}
        {loading && <Loader2 size={13} color="var(--accent)" className="spin" style={{ marginLeft:'auto' }}/>}
      </div>

      {/* Scrollable grid */}
      <div style={{ flex:1, overflowY:'auto', padding:'20px',
        display:'flex', flexWrap:'wrap', gap:'14px', alignContent:'flex-start' }}>
        {/* Visible list: every page + copies after original. Each card has a unique _key;
            rotation and soft-delete state live under that key, not the page number. */}
        {thumbs
          .flatMap(t => {
            const copies = duplicatedAfter[t.page] || 0
            const dupes  = Array.from({ length: copies }, (_, ci) => ({
              ...t,
              _isDupe: true,
              _key: `${t.page}-dupe-${ci}`,
              _dupeLabel: `${t.page} (copy ${ci + 1})`,
            }))
            return [{ ...t, _key: String(t.page) }, ...dupes]
          })
          .map((t, i) => {
          const isDeleted  = deletedPages.has(t._key)
          const rot        = pageRotations[t._key] || 0
          const isSelected = !t._isDupe && !isDeleted && selectedPages.has(t.page)
          return (
            <div key={t._key}
              className="pdf-card"
              style={{ position:'relative', width:'130px', flexShrink:0, cursor:'pointer' }}>

              {/* Thumbnail */}
              <div
                onClick={() => { if (!isDeleted) toggle(t.page) }}
                className={isSelected ? 'pdf-thumb pdf-thumb-selected' : 'pdf-thumb'}
                style={{ width:'130px', height:'170px' }}>
                <img src={t.img} alt={`Page ${t.page}`} loading="lazy"
                  style={{
                    width:'100%', height:'100%', objectFit:'contain', display:'block',
                    transform: rot ? `rotate(${rot}deg)` : 'none',
                    transition: 'transform 0.3s ease',
                    ...(isDeleted && { opacity: 0.4, filter: 'grayscale(100%) brightness(0.6)' }),
                  }}/>

                {/* Soft-deleted: dark overlay + Undo */}
                {isDeleted && (
                  <div style={{ position:'absolute', inset:0, background:'var(--scrim)',
                    display:'flex', alignItems:'center', justifyContent:'center', zIndex:5 }}>
                    <button
                      onClick={e => { e.stopPropagation(); onPageAction('undelete', t._key) }}
                      title="Undo delete"
                      style={{ display:'flex', alignItems:'center', gap:'5px', padding:'6px 10px',
                        borderRadius:'8px', border:'1px solid var(--border2)',
                        background:'var(--bg2)', color:'var(--text)', cursor:'pointer',
                        fontSize:'12px', fontWeight:700 }}>
                      <Undo2 size={14}/> Undo
                    </button>
                  </div>
                )}

                {/* Checkbox — always visible, filled when selected */}
                <div style={{
                  position:'absolute', top:'6px', left:'6px',
                  width:'20px', height:'20px', borderRadius:'50%',
                  background: isSelected ? 'var(--accent)' : 'transparent',
                  border: isSelected ? '2px solid var(--ink-on-accent)' : '2.5px solid var(--text)',
                  display:'flex', alignItems:'center', justifyContent:'center',
                  color:'var(--ink-on-accent)',
                  boxShadow: 'var(--shadow)',
                  transition:'background 0.12s, border-color 0.12s',
                  visibility: isDeleted ? 'hidden' : 'visible',
                }}>{isSelected ? <Check size={11} strokeWidth={3}/> : null}</div>
              </div>

              {/* Hover action icons — shown via CSS, zero JS overhead */}
              {!isDeleted && <div className="pdf-actions" style={{ position:'absolute', top:'6px', right:'6px',
                display:'flex', flexDirection:'column', gap:'4px', zIndex:10 }}>
                  <ActionIcon
                    title="Zoom — full resolution view"
                    color="rgba(30,30,50,0.9)"
                    border="rgba(234,88,12,0.6)"
                    icon={<ZoomIn size={12}/>}
                    onClick={() => onPageAction('zoom', t.page)}
                  />
                  <ActionIcon
                    title="Rotate 90°"
                    color="rgba(234,88,12,0.85)"
                    icon={<RotateCw size={12}/>}
                    onClick={() => onPageAction('rotate', t._key)}
                  />
                  {!t._isDupe && (
                    <ActionIcon
                      title="Duplicate — adds a copy after this page"
                      color="rgba(16,155,117,0.85)"
                      icon={<Copy size={12}/>}
                      onClick={() => onPageAction('duplicate', t.page)}
                    />
                  )}
                  <ActionIcon
                    title="Delete — can be undone before saving"
                    color="rgba(229,83,75,0.85)"
                    icon={<Trash2 size={12}/>}
                    onClick={() => onPageAction('delete', t._key)}
                  />
                </div>}

              {/* Page label */}
              <div style={{ textAlign:'center', marginTop:'5px' }}>
                <span style={{ fontSize:'11px', color: isSelected ? 'var(--accent2)' : t._isDupe ? 'var(--green)' : 'var(--text3)', fontWeight: isSelected ? 700 : 400 }}>
                  {t._isDupe ? t._dupeLabel : `Page ${t.page}`}
                </span>
                {rot > 0 && (
                  <span style={{ fontSize:'10px', color:'var(--accent2)', marginLeft:'4px' }}>
                    {rot}°
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ActionIcon({ title, color, border, icon, onClick }) {
  return (
    <button
      title={title}
      onClick={e => { e.stopPropagation(); onClick() }}
      style={{
        width:'26px', height:'26px', borderRadius:'6px', border: border ? `1px solid ${border}` : 'none',
        background: color, color:'var(--ink-on-accent)', cursor:'pointer',
        display:'flex', alignItems:'center', justifyContent:'center',
        backdropFilter:'blur(4px)', transition:'transform 0.1s',
      }}
      onMouseEnter={e => e.currentTarget.style.transform='scale(1.1)'}
      onMouseLeave={e => e.currentTarget.style.transform='scale(1)'}
    >
      {icon}
    </button>
  )
}

// ── Main ToolPage ──────────────────────────────────────────────────────
// Word to PDF and PDF to Word live in their dedicated features. Everything else uses the old page.
function ToolPageInner(props) {
  if (props.toolId === 'word-to-pdf') return <WordToPdfTool {...props} />
  if (props.toolId === 'pdf-to-word') return <PdfToWordTool {...props} />
  return <LegacyToolPageInner {...props} />
}

function LegacyToolPageInner({ toolId, initialFiles, onBack, dark, onToggleTheme, onGoHome, showCategories, activeCategory, onCategoryChange, search, onSearch }) {
  const cfg = CONFIGS[toolId]

  const [files,         setFiles]         = useState([])
  const [vals,          setVals]          = useState(() => { const d={}; cfg?.fields?.forEach(f=>{ if(f.default) d[f.id]=f.default }); return d })
  const [status,        setStatus]        = useState('idle')
  const [errMsg,        setErrMsg]        = useState('')
  const [guide,         setGuide]         = useState(true)
  const [selectedPages, setSelectedPages] = useState(new Set())
  const [totalPages,    setTotalPages]    = useState(0)
  const [progress,      setProgress]      = useState(null)
  const [zoomPage,      setZoomPage]      = useState(null)   // page num for zoom modal
  // Per-page local rotations (applied client-side before processing)
  const [pageRotations,  setPageRotations]  = useState({})  // { instanceKey: degrees } — key = '3' (original) or '3-dupe-0' (copy)
  const [deletedPages,   setDeletedPages]   = useState(new Set())  // instanceKeys soft-deleted (still shown, excluded on export)
  const [duplicatedAfter,setDuplicatedAfter]= useState({})  // { pageNum: count } — pages duplicated
  const [downloadResult, setDownloadResult] = useState(null) // { blob, name, originalSize }

  // ── Word to PDF dual-mode state ──────────────────────────────────────────
  const [wordMode, setWordMode] = useState('quick') // 'quick' | 'accurate'
  const [wordBlockers, setWordBlockers] = useState([])
  const [wordHasCjk, setWordHasCjk] = useState(false)
  const [wordRouteReason, setWordRouteReason] = useState('')
  const [isEngineCached, setIsEngineCached] = useState(false)
  const [isIsolated, setIsIsolated] = useState(true)
  const [lastConvertedMode, setLastConvertedMode] = useState(null)
  const [excelMode, setExcelMode] = useState('standard') // 'standard' | 'ocr'
  const [excelNoText, setExcelNoText] = useState(false)

  // Auto-inspect Word documents for complex layout blockers
  useEffect(() => {
    if (toolId !== 'word-to-pdf' || !files.length) {
      setWordBlockers([])
      setWordHasCjk(false)
      setWordRouteReason('')
      return
    }
    let cancelled = false
    const inspectDocx = async () => {
      try {
        const jszip = JSZip
        const cached = await isWasmEngineCached()
        const isolated = isCrossOriginIsolated()
        if (cancelled) return
        setIsEngineCached(cached)
        setIsIsolated(isolated)

        const result = await inspectWordDocument(files[0], jszip)
        if (cancelled) return
        setWordBlockers(result.blockers)
        setWordHasCjk(!!result.hasCjk)
        const routing = evaluatePreselection({
          blockers: result.blockers,
          isEngineCached: cached,
          crossOriginIsolated: isolated,
        })
        setWordMode(routing.recommendedMode)
        setWordRouteReason(routing.reason)

        // Early start warming if user selected a docx file and (toggled Accurate or Quick parser flagged complex content)
        if (canWarmEngine() && (routing.recommendedMode === 'accurate' || result.blockers.length > 0)) {
          warmEngine({ needsCjk: !!result.hasCjk })
        }
      } catch (err) {
        console.warn('[ToolPage] Word docx inspection failed:', err)
      }
    }
    inspectDocx()
    return () => { cancelled = true }
  }, [toolId, files])

  const accept = cfg?.accept || {'application/pdf':['.pdf']}
  const onDrop = useCallback(a => {
    setFiles(prev => cfg?.multi ? [...prev,...a] : a)
    setDownloadResult(null)
    setSelectedPages(new Set()); setPageRotations({}); setDeletedPages(new Set()); setDuplicatedAfter({})
  }, [cfg])
  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop, accept, maxFiles: cfg?.multi ? 20 : 1 })
  const seededRef = useRef(false)
  useEffect(() => {
    if (!seededRef.current && initialFiles?.length && accept['application/pdf']) {
      seededRef.current = true
      onDrop(cfg?.multi ? initialFiles : [initialFiles[0]])
    }
  }, [initialFiles, onDrop, accept, cfg])

  // Sync selected pages → vals.pages for tools that need it
  useEffect(() => {
    if (!cfg?.useSelector) return
    setVals(v => ({ ...v, pages: [...selectedPages].sort((a,b)=>a-b).join(',') }))
  }, [selectedPages])

  // Wake Render backend on mount so it's warm when the user clicks run
  useEffect(() => { if (!cfg?.clientSide) api.wakeRender() }, [])  // browser-only tools never need the server

  // Handle per-page context menu actions
  const handlePageAction = useCallback((action, pageNum) => {
    if (action === 'zoom') {
      setZoomPage(pageNum)
      return
    }
    // pageNum is the card's instance key: '3' (original) or '3-dupe-0' (copy), except zoom/duplicate = page number
    if (action === 'rotate') {
      setPageRotations(prev => ({ ...prev, [pageNum]: ((prev[pageNum] || 0) + 90) % 360 }))
      return
    }
    if (action === 'delete') {
      // soft delete: card stays, dimmed with Undo; dropped from the exported PDF
      setDeletedPages(prev => new Set(prev).add(pageNum))
      setSelectedPages(prev => { const s = new Set(prev); s.delete(Number(pageNum)); return s })
      return
    }
    if (action === 'undelete') {
      setDeletedPages(prev => { const s = new Set(prev); s.delete(pageNum); return s })
      return
    }
    if (action === 'duplicate') {
      setDuplicatedAfter(prev => ({ ...prev, [pageNum]: (prev[pageNum] || 0) + 1 }))
      return
    }
  }, [])

  const runWithMode = async (modeOverride) => {
    if (!files.length) return
    const activeMode = modeOverride || (toolId === 'word-to-pdf' ? wordMode : toolId === 'pdf-to-xlsx' ? excelMode : 'quick')
    setStatus('loading'); setErrMsg(''); setProgress(null); setDownloadResult(null); setExcelNoText(false)
    try {

      // Helper: resolve `out` / `mime` — may be a function (f) => string or a plain string
      const resolveOut  = (val) => typeof val === 'function' ? val(files) : val
      const outFilename = resolveOut(cfg.out)
      const outMime     = resolveOut(cfg.mime) || 'application/pdf'
      const originalSize = files.reduce((s, f) => s + (f?.size || 0), 0)

      // ── Dedicated Accurate Mode via LibreOffice WASM ──
      if (toolId === 'word-to-pdf' && activeMode === 'accurate') {
        const onP = (p) => {
          if (p && typeof p === 'object') {
            let label = p.message || 'Converting via LibreOffice WASM…'
            if (isEngineCached && (p.message?.includes('download') || p.message?.includes('Downloading'))) {
              label = 'Loading engine from local cache…'
            }
            setProgress({
              current: p.percent || 0,
              total: 100,
              label,
              phase: p.phase,
              bytesLoaded: p.bytesLoaded,
              bytesTotal: p.bytesTotal,
              speedMBs: p.speedMBs,
            })
          }
        }
        const blob = await docxToPdfAccurate(files[0], onP, { needsCjk: wordHasCjk })
        const url = URL.createObjectURL(blob)
        const a   = document.createElement('a')
        a.href = url; a.download = outFilename
        document.body.appendChild(a); a.click()
        document.body.removeChild(a)
        setTimeout(() => URL.revokeObjectURL(url), 1000)

        setIsEngineCached(true)
        setLastConvertedMode('accurate')
        setDownloadResult({ blob, name: outFilename, originalSize, fileCount: 1, errorCount: 0 })
        setProgress(null)
        setStatus('done')
        return
      }

      setLastConvertedMode('quick')

      if (cfg.clientSide) {
        // ── Client-side tools (compress, repair, merge, split, convert…) ──
        const originalSize = files.reduce((s, f) => s + (f?.size || 0), 0)
        const onP = (p) => {
          if (typeof p === 'object' && p.stage === 'compressing') {
            setProgress({ current: p.done, total: p.total, label: `Compressing page ${p.done} of ${p.total}…` })
          } else if (typeof p === 'object' && p.total) {
            setProgress({ current: p.done ?? p.current, total: p.total, label: p.label })
          } else if (typeof p === 'number') {
            setProgress({ current: p, total: 100 })
          }
        }

        // ── Pre-processing: compile preview modifications into the source file ──
        // If the user has deleted, rotated, or duplicated pages via the card
        // hover overlay, we must bake those changes into a new PDF first so that
        // downstream tools (split, extract, etc.) operate on the edited document.
        const hasModifications = isGridTool && (
          deletedPages.size > 0 ||
          Object.keys(pageRotations).length > 0 ||
          Object.keys(duplicatedAfter).length > 0
        )

        // Tools whose SOLE purpose is the page modification itself (delete / duplicate):
        // the compiled PDF is the final output — no secondary action needed.
        const modificationIsAction = toolId === 'delete' || toolId === 'duplicate'

        if (hasModifications) {
          setProgress({ current: 0, total: 1, label: 'Applying page changes…' })
          // totalPages omitted on purpose: thumbnails may still be loading, so read the real count from the PDF
          const modified = await applyPageModifications(files[0], {
            pageRotations, deletedPages, duplicatedAfter,
            onProgress: (p) => setProgress({ current: p.done, total: p.total, label: 'Applying page changes…' }),
          })

          // Typed / selected page numbers use ORIGINAL numbering. The compiled PDF is renumbered
          // (deleted pages gone, copies added), so remap them before running the tool's own action.
          const raw = cfg.useSelector ? String(vals.pages ?? '').trim() : ''
          const mapped = []
          if (raw) {
            for (let n = 1; n <= modified.srcTotal; n++) {
              if (pageSelected(n, modified.srcTotal, raw) && modified.map[n]) mapped.push(modified.map[n])
            }
          }

          // duplicate: card edits are the result (its form page defaults to 1, so it is ignored here).
          // delete: card edits are the result unless the form still names pages that survive.
          if (toolId === 'duplicate' || (toolId === 'delete' && !mapped.length)) {
            api.downloadBlob(modified.data, outFilename)
            setDownloadResult({ blob: modified.data, name: outFilename, originalSize })
            setProgress(null); setStatus('done')
            return
          }
          if (raw && !mapped.length) throw new Error('The selected pages were deleted in the preview.')

          const modifiedFile = new File([modified.data], files[0].name, { type: 'application/pdf' })
          const res = await cfg.action([modifiedFile, ...files.slice(1)], raw ? { ...vals, pages: mapped.join(',') } : vals, onP)
          const blob = res?.data
          if (blob && blob instanceof Blob) {
            api.downloadBlob(blob, outFilename)
            setDownloadResult({ blob, name: outFilename, originalSize })
          }
          setProgress(null); setStatus('done')
          return
        }

        const actionVals = toolId === 'pdf-to-xlsx' ? { ...vals, useOcr: activeMode === 'ocr' } : vals
        const res = await cfg.action(files, actionVals, onP)
        // res = { data: blob, errors?: string[] } from converters
        const blob   = res?.data
        const errors = res?.errors   // partial-failure list from batch converters
        if (blob && blob instanceof Blob) {
          // trigger download
          const url = URL.createObjectURL(blob)
          const a   = document.createElement('a')
          a.href = url; a.download = outFilename
          document.body.appendChild(a); a.click()
          document.body.removeChild(a)
          setTimeout(() => URL.revokeObjectURL(url), 1000)
          // show result panel; surface partial failures as a non-fatal warning
          if (errors?.length) {
            setErrMsg(`${errors.length} file(s) failed: ${errors.join('; ')}`)
          }
          setDownloadResult({ blob, name: outFilename, originalSize, fileCount: files.length, errorCount: errors?.length || 0 })
        }

      } else {
        // ── Server-side tools (OCR, translate etc.) ──
        const originalSize = files[0]?.size || 0
        const onProgress = (p) => {
          if (typeof p === 'object' && p.stage) {
            if (p.stage === 'uploading') setProgress({ current: p.done, total: p.total, label: 'Uploading…' })
            if (p.stage === 'processing') setProgress({ current: 1, total: 1, label: p.label || 'Processing on server…' })
          } else if (typeof p === 'number') {
            setProgress({ current: p, total: 100 })
          }
        }
        const res = await cfg.action(files, vals, onProgress)
        const blob = new Blob([res.data], { type: outMime })
        // trigger download
        const url = URL.createObjectURL(blob)
        const a   = document.createElement('a')
        a.href = url; a.download = outFilename
        document.body.appendChild(a); a.click()
        document.body.removeChild(a)
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        // show result panel
        setDownloadResult({ blob, name: outFilename, originalSize, fileCount: files.length, errorCount: 0 })
      }

      setProgress(null)
      setStatus('done')
    } catch(e) {
      const msg = e.message || e.response?.data?.detail || 'Processing failed'
      if (toolId === 'pdf-to-xlsx' && (e.code === 'NO_TEXT_LAYER' || /No selectable text was found/i.test(msg))) {
        setExcelNoText(true)
      }
      setErrMsg(msg)
      setStatus('error'); setProgress(null)
    }
  }

  const run = () => runWithMode()

  if (!cfg) return <div style={{ padding:'40px', color:'var(--red)' }}>Unknown tool: {toolId}</div>

  // ── Inline success panel shown after download ─────────────────
  if (downloadResult) {
    const outSize   = downloadResult.blob?.size || 0
    const origSize  = downloadResult.originalSize || 0
    const fileCount = downloadResult.fileCount || 1
    const errCount  = downloadResult.errorCount || 0
    const saved     = origSize > 0 && outSize < origSize
      ? Math.round((1 - outSize / origSize) * 100) : null
    const fmt = (b) => b < 1024*1024 ? `${(b/1024).toFixed(1)} KB` : `${(b/1024/1024).toFixed(2)} MB`
    const isBatch = fileCount > 1
    const successCount = fileCount - errCount
    return (
      <div style={{ minHeight:'100vh', background:'var(--bg)', display:'flex', flexDirection:'column' }}>
        <TopBar onBack={onBack} title={cfg.title} subtitle={cfg.desc} dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
          showCategories={showCategories} activeCategory={activeCategory} onCategoryChange={onCategoryChange}
          search={search} onSearch={onSearch}/>
        <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', padding:'40px 24px' }}>
          <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'16px', padding:'40px', maxWidth:'480px', width:'100%', textAlign:'center' }}>
            <div style={{ width:'64px', height:'64px', borderRadius:'50%', background:'rgba(21,128,61,0.12)', border:'2px solid var(--green)', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 20px' }}>
              <CheckCircle size={28} color="var(--green)"/>
            </div>
            <h2 style={{ fontSize:'20px', fontWeight:700, color:'var(--text)', marginBottom:'8px' }}>
              {isBatch ? `Done! ${successCount} of ${fileCount} file${fileCount!==1?'s':''} converted.` : 'Done! File downloaded.'}
            </h2>
            <p style={{ fontSize:'13px', color:'var(--text3)', marginBottom: errCount ? '10px' : '24px' }}>{downloadResult.name}</p>
            {errCount > 0 && (
              <div style={{ background:'rgba(229,72,77,0.08)', border:'1px solid rgba(229,72,77,0.25)', borderRadius:'8px', padding:'9px 13px', fontSize:'12px', color:'var(--red)', marginBottom:'20px', textAlign:'left' }}>
                <strong>{errCount} file{errCount!==1?'s':''} failed:</strong> {errMsg}
              </div>
            )}
            {origSize > 0 && (
              <div style={{ display:'flex', justifyContent:'center', gap:'32px', marginBottom:'24px' }}>
                <div>
                  <div style={{ fontSize:'11px', color:'var(--text3)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:'4px' }}>{isBatch ? 'Input total' : 'Original'}</div>
                  <div style={{ fontSize:'16px', fontWeight:600, color:'var(--text)' }}>{fmt(origSize)}</div>
                </div>
                {outSize > 0 && outSize !== origSize && (
                  <>
                    <div style={{ fontSize:'20px', color:'var(--text3)', alignSelf:'center' }}>→</div>
                    <div>
                      <div style={{ fontSize:'11px', color:'var(--text3)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:'4px' }}>Output</div>
                      <div style={{ fontSize:'16px', fontWeight:600, color: saved ? 'var(--green)' : 'var(--text)' }}>{fmt(outSize)}</div>
                    </div>
                    {saved && (
                      <div style={{ alignSelf:'center' }}>
                        <div style={{ fontSize:'13px', fontWeight:700, color:'var(--green)', background:'rgba(21,128,61,0.1)', border:'1px solid rgba(21,128,61,0.25)', borderRadius:'20px', padding:'4px 12px' }}>−{saved}%</div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
            <div style={{ display:'flex', gap:'10px', justifyContent:'center' }}>
              <button
                onClick={() => {
                  const url = URL.createObjectURL(downloadResult.blob)
                  const a = document.createElement('a'); a.href = url; a.download = downloadResult.name
                  document.body.appendChild(a); a.click(); document.body.removeChild(a)
                  setTimeout(() => URL.revokeObjectURL(url), 1000)
                }}
                style={{ display:'flex', alignItems:'center', gap:'6px', fontSize:'13px', fontWeight:600, color:'var(--ink-on-accent)', background:'var(--accent)', border:'none', borderRadius:'9px', padding:'10px 20px', cursor:'pointer' }}>
                <Download size={14}/> Download Again
              </button>
              <button
                onClick={() => { setDownloadResult(null); setStatus('idle'); setFiles([]); setErrMsg('') }}
                style={{ fontSize:'13px', color:'var(--text3)', background:'var(--bg3)', border:'1px solid var(--border)', borderRadius:'9px', padding:'10px 20px', cursor:'pointer' }}>
                Convert Another
              </button>
            </div>

            {/* Word to PDF: Layout not exact? Try Accurate prompt */}
            {toolId === 'word-to-pdf' && lastConvertedMode === 'quick' && files.length > 0 && (
              <div style={{ marginTop:'20px', padding:'16px', background:'var(--bg)', border:'1px solid var(--border)', borderRadius:'12px', textAlign:'center' }}>
                {wordBlockers.length > 0 && (
                  <div style={{ fontSize:'12px', color:'var(--gold)', background:'var(--tint-gold)', border:'1px solid var(--tint-gold-border)', borderRadius:'6px', padding:'6px 10px', marginBottom:'10px', display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
                    <AlertTriangle size={13} aria-hidden="true"/> Notice: Layout may differ from Word (file contains: {wordBlockers.join(', ')}).
                  </div>
                )}
                <div style={{ fontSize:'13px', fontWeight:700, color:'var(--text)', marginBottom:'3px' }}>
                  Layout not exact? Try Accurate
                </div>
                <div style={{ fontSize:'11.5px', color:'var(--text3)', marginBottom:'12px' }}>
                  Runs the full LibreOffice WASM engine inside your browser for 100% Word fidelity.
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDownloadResult(null)
                    setWordMode('accurate')
                    runWithMode('accurate')
                  }}
                  disabled={!isIsolated}
                  style={{ display:'inline-flex', alignItems:'center', gap:'6px', fontSize:'12.5px', fontWeight:600, color:'var(--ink-on-accent)', background:'var(--accent)', border:'none', borderRadius:'8px', padding:'8px 16px', cursor:isIsolated?'pointer':'not-allowed', opacity:isIsolated?1:0.5 }}
                >
                  <Zap size={14}/> Run Accurate Convert Now
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  const inputFields    = cfg.fields.filter(f => f.type !== 'checkbox')
  const checkboxFields = cfg.fields.filter(f => f.type === 'checkbox')
  const isMerge        = toolId === 'merge'
  const isGridTool     = GRID_TOOLS.has(toolId)   // tools that get the new unified grid
  const showSplit      = !cfg.noPreview

  const dropZoneJSX = (
    <div {...getRootProps()} style={{ background:isDragActive?'rgba(91,91,214,0.06)':'var(--bg2)', border:`2px dashed ${isDragActive?'var(--accent)':'var(--border2)'}`, borderRadius:'10px', padding:'24px 16px', textAlign:'center', cursor:'pointer', transition:'all 0.15s' }}>
      <input {...getInputProps()}/>
      <Upload size={16} color="var(--accent2)" style={{ display:'block', margin:'0 auto 7px'}}/>
      {isDragActive
        ? <p style={{ color:'var(--accent2)', fontWeight:600, fontSize:'13px' }}>Drop it!</p>
        : <><p style={{ color:'var(--text)', fontWeight:500, fontSize:'13px' }}>Drop {cfg.multi?'files':'file'} or <span style={{ color:'var(--accent2)' }}>browse</span></p>
           <p style={{ color:'var(--text3)', fontSize:'11px', marginTop:'3px' }}>{cfg.multi?'Multiple files supported':'PDF only'}</p></>}
    </div>
  )

  // ── Controls sidebar (left panel) ──────────────────────────────────
  const controlsJSX = (
    <div style={{ padding:'18px', display:'flex', flexDirection:'column', gap:'12px', overflowY:'auto', height:'100%' }}>
      {guide && cfg.guide && (
        <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'11px 13px', display:'flex', alignItems:'flex-start', gap:'8px' }}>
          <Info size={13} color="var(--accent2)" style={{ flexShrink:0, marginTop:'1px'}}/>
          <p style={{ fontSize:'12px', color:'var(--text2)', lineHeight:1.55, flex:1 }}>{cfg.guide}</p>
          <button onClick={()=>setGuide(false)} style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer' }}><X size={12}/></button>
        </div>
      )}
      {dropZoneJSX}
      {!isMerge && files.length>0 && (
        <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'8px 12px' }}>
          {files.map((f,i) => (
            <div key={i} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'5px 0', borderBottom:i<files.length-1?'1px solid var(--border)':'none' }}>
              <span style={{ display:'flex', alignItems:'center', gap:'6px', fontSize:'12px', color:'var(--text)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', flex:1 }}>
                <FileText size={13} color="var(--brand)" style={{ flexShrink:0 }} />
                <span style={{ overflow:'hidden', textOverflow:'ellipsis' }}>{f.name}</span>
              </span>
              <div style={{ display:'flex', gap:'8px', alignItems:'center', marginLeft:'8px', flexShrink:0 }}>
                <span style={{ fontSize:'11px', color:'var(--text3)' }}>{(f.size/1024).toFixed(0)}KB</span>
                <button onClick={()=>setFiles(p=>p.filter((_,j)=>j!==i))} style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer', padding:'2px', display:'flex', alignItems:'center' }} aria-label="Remove file"><X size={13}/></button>
              </div>
            </div>
          ))}
        </div>
      )}
      {cfg.useSelector && selectedPages.size>0 && !isGridTool && (
        <div style={{ background:'rgba(234,88,12,0.08)', border:'1px solid rgba(234,88,12,0.2)', borderRadius:'8px', padding:'8px 12px', fontSize:'12px', color:'var(--accent2)' }}>
          Selected: {[...selectedPages].sort((a,b)=>a-b).join(', ')}
        </div>
      )}
      {cfg.useSelector && selectedPages.size>0 && isGridTool && (
        <div style={{ background:'rgba(234,88,12,0.08)', border:'1px solid rgba(234,88,12,0.2)', borderRadius:'8px', padding:'8px 12px', fontSize:'12px', color:'var(--accent2)' }}>
          {selectedPages.size} page{selectedPages.size!==1?'s':''} selected
        </div>
      )}
      {inputFields.length>0 && (
        <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'13px', display:'flex', flexDirection:'column', gap:'11px' }}>
          {inputFields.map(field => (
            <div key={field.id}>
              <div style={{ display:'flex', alignItems:'center', gap:'5px', marginBottom:'4px' }}>
                <label style={{ fontSize:'12px', color:'var(--text2)', fontWeight:500 }}>{field.label}</label>
                {field.tip && <span style={{ fontSize:'11px', color:'var(--text3)' }}>({field.tip})</span>}
              </div>
              {field.type==='select'
                ? <select value={vals[field.id]||field.default||''} onChange={e=>setVals(v=>({...v,[field.id]:e.target.value}))} style={{ width:'100%' }}>{field.options.map(o=><option key={o} value={o}>{o}</option>)}</select>
                : <input type={field.type||'text'} value={vals[field.id]||''} placeholder={field.placeholder} onChange={e=>setVals(v=>({...v,[field.id]:e.target.value}))} style={{ width:'100%'}}/>}
            </div>
          ))}
        </div>
      )}
      {checkboxFields.length>0 && (
        <div style={{ display:'flex', gap:'12px' }}>
          {checkboxFields.map(f => (
            <label key={f.id} style={{ display:'flex', alignItems:'center', gap:'6px', cursor:'pointer', fontSize:'12px', color:'var(--text2)' }}>
              <input type="checkbox" checked={!!vals[f.id]} onChange={e=>setVals(v=>({...v,[f.id]:e.target.checked}))} style={{ width:'13px', height:'13px', accentColor:'var(--accent)' }}/>
              {f.label}
            </label>
          ))}
        </div>
      )}
      {status==='error' && (
        <div style={{ display:'flex', alignItems:'center', gap:'7px', background:'rgba(229,72,77,0.08)', border:'1px solid rgba(229,72,77,0.25)', borderRadius:'8px', padding:'9px 12px', fontSize:'12px', color:'var(--red)' }}>
          <AlertCircle size={12}/> {errMsg}
        </div>
      )}
      {progress && (
        <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'8px', padding:'12px' }}>
          <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'6px' }}>
            <span style={{ fontSize:'12px', color:'var(--text2)', fontWeight:600, flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', paddingRight:'6px' }}>{progress.label || 'Processing…'}</span>
            {progress.stage !== 'processing' && (
              <span style={{ fontSize:'12px', color:'var(--accent2)', fontWeight:700, flexShrink:0 }}>{Math.round((progress.current/progress.total)*100) || 0}%</span>
            )}
          </div>
          <div style={{ height:'5px', background:'var(--bg3)', borderRadius:'3px', overflow:'hidden' }}>
            <div style={{ height:'100%',
              width: progress.stage === 'processing' ? '100%' : `${Math.round((progress.current/progress.total)*100)}%`,
              background:'var(--accent)', borderRadius:'3px', transition:'width 0.4s ease',
              opacity: progress.stage === 'processing' ? undefined : 1 }}/>
          </div>
        </div>
      )}
      <button onClick={run} disabled={!files.length||status==='loading'}
        style={{ width:'100%', padding:'10px', fontSize:'13px', fontWeight:600, borderRadius:'9px', border:'none',
          cursor:!files.length?'not-allowed':'pointer', opacity:!files.length?0.45:1,
          display:'flex', alignItems:'center', justifyContent:'center', gap:'7px',
          background:status==='done'?'var(--green)':status==='loading'?'var(--bg3)':'var(--accent)',
          color:status==='loading'?'var(--text2)':'var(--ink-on-accent)', boxShadow:files.length?'var(--shadow)':'none' }}>
        {status==='loading'?<><Loader2 size={13} className="spin"/>Processing…</>:status==='done'?<><CheckCircle size={13}/>Downloaded!</>:<><Download size={13}/>{cfg.multi && files.length > 1 ? `Convert ${files.length} files` : cfg.title}</>}
      </button>
    </div>
  )

  return (
    <div style={{ minHeight:'100vh', background:'var(--bg)', display:'flex', flexDirection:'column' }}>
      <TopBar onBack={onBack} title={cfg.title} subtitle={cfg.desc} dark={dark} onToggleTheme={onToggleTheme} onGoHome={onGoHome}
        showCategories={showCategories} activeCategory={activeCategory} onCategoryChange={onCategoryChange}
        search={search} onSearch={onSearch}/>

      {/* Zoom modal */}
      {zoomPage && <ZoomModal file={files[0]} pageNum={zoomPage} onClose={() => setZoomPage(null)}/>}

      {files.length === 0 ? (
        <DropZone
          getRootProps={getRootProps}
          getInputProps={getInputProps}
          isDragActive={isDragActive}
          title={cfg.multi ? 'Drop your files here' : 'Drop your file here'}
          subtitle={cfg.multi ? 'or click to browse — multiple files supported' : 'or click to browse'}
        />
      ) : showSplit ? (
        <div className="tp-split-wrap" style={{ display:'flex', flex:1, height:'calc(100vh - 52px)', overflow:'hidden' }}>

          {/* ── Left controls panel ── */}
          <div className="tp-controls-panel" style={{ width:'280px', flexShrink:0, borderRight:'1px solid var(--border)', overflow:'hidden' }}>
            {isMerge
              ? <MultiFileSidebar files={files} onReorder={setFiles} onRemove={i=>setFiles(p=>p.filter((_,j)=>j!==i))} dropZoneJSX={dropZoneJSX} onRun={run} status={status}/>
              : controlsJSX}
          </div>

          {/* ── Right: unified grid for grid tools, classic preview for others ── */}
          {isGridTool ? (
            <UnifiedPageGrid
              file={files[0]}
              toolId={toolId}
              selectedPages={selectedPages}
              onSelectionChange={setSelectedPages}
              onPageAction={handlePageAction}
              pageRotations={pageRotations}
              deletedPages={deletedPages}
              duplicatedAfter={duplicatedAfter}
              onTotalPages={setTotalPages}
            />
          ) : (
            /* Classic 2-panel for split/rotate/merge etc */
            <div className="tp-preview-wrap" style={{ flex:1, display:'flex', overflow:'hidden' }}>
              {/* Mini page sidebar */}
              {!isMerge && (
                <div className="tp-mini-sidebar" style={{ width:'150px', flexShrink:0, borderRight:'1px solid var(--border)', background:'var(--bg2)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
                  <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--border)', fontSize:'10px', fontWeight:700, letterSpacing:'.06em', textTransform:'uppercase', color:'var(--text3)' }}>Pages</div>
                  <div style={{ flex:1, overflow:'hidden' }}>
                    <ClassicPageSidebar file={files[0]} selectedPages={selectedPages} onSelectionChange={setSelectedPages}/>
                  </div>
                </div>
              )}
              {/* Preview */}
              <div style={{ flex:1, overflow:'hidden' }}>
                <ClassicPreviewPanel file={files[0]} selectedPages={selectedPages}/>
              </div>
            </div>
          )}
        </div>

      ) : (
        /* No-preview tools (compress, convert, etc) */
        <div style={{ maxWidth:'560px', margin:'36px auto', padding:'0 24px', width:'100%', display:'flex', flexDirection:'column', gap:'12px' }}>
          {guide && cfg.guide && (
            <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'12px 16px', display:'flex', alignItems:'flex-start', gap:'10px' }}>
              <Info size={14} color="var(--accent2)" style={{ flexShrink:0, marginTop:'1px'}}/>
              <p style={{ fontSize:'13px', color:'var(--text2)', lineHeight:1.55, flex:1 }}>{cfg.guide}</p>
              <button onClick={()=>setGuide(false)} style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer' }}><X size={13}/></button>
            </div>
          )}
          {dropZoneJSX}
          {files.length>0 && (
            <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'8px 14px' }}>
              {files.map((f,i) => (
                <div key={i} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'6px 0', borderBottom:i<files.length-1?'1px solid var(--border)':'none' }}>
                  <span style={{ display:'flex', alignItems:'center', gap:'8px', fontSize:'13px', color:'var(--text)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', flex:1 }}>
                    <FileText size={14} color="var(--brand)" style={{ flexShrink:0 }} />
                    <span style={{ overflow:'hidden', textOverflow:'ellipsis' }}>{f.name}</span>
                  </span>
                  <div style={{ display:'flex', gap:'10px', alignItems:'center', marginLeft:'8px', flexShrink:0 }}>
                    <span style={{ fontSize:'12px', color:'var(--text3)' }}>{(f.size/1024).toFixed(0)} KB</span>
                    <button onClick={()=>setFiles(p=>p.filter((_,j)=>j!==i))} style={{ background:'none', border:'none', color:'var(--text3)', cursor:'pointer', padding:'2px', display:'flex', alignItems:'center' }} aria-label="Remove file"><X size={13}/></button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {inputFields.length>0 && (
            <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'16px', display:'flex', flexDirection:'column', gap:'14px' }}>
              {inputFields.map(field => (
                <div key={field.id}>
                  <div style={{ display:'flex', alignItems:'center', gap:'6px', marginBottom:'5px' }}>
                    <label style={{ fontSize:'12px', color:'var(--text2)', fontWeight:500 }}>{field.label}</label>
                    {field.tip && <span style={{ fontSize:'11px', color:'var(--text3)' }}>({field.tip})</span>}
                  </div>
                  {field.type==='select'
                    ? <select value={vals[field.id]||field.default||''} onChange={e=>setVals(v=>({...v,[field.id]:e.target.value}))} style={{ width:'100%' }}>{field.options.map(o=><option key={o} value={o}>{o}</option>)}</select>
                    : <input type={field.type||'text'} value={vals[field.id]||''} placeholder={field.placeholder} onChange={e=>setVals(v=>({...v,[field.id]:e.target.value}))} style={{ width:'100%'}}/>}
                </div>
              ))}
            </div>
          )}
          {status==='error' && (
            toolId === 'pdf-to-xlsx' && excelNoText ? (
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'12px', flexWrap:'wrap', background:'rgba(34,197,94,0.08)', border:'1px solid rgba(34,197,94,0.35)', borderRadius:'10px', padding:'12px 14px', fontSize:'13px', color:'var(--text)' }}>
                <div style={{ display:'flex', alignItems:'center', gap:'8px', flex:1, minWidth:'200px' }}>
                  <Info size={16} color="var(--green)" style={{ flexShrink:0 }}/>
                  <span>This PDF has no selectable text (scanned or image-based). Convert it with our on-device OCR for <strong>free</strong>?</span>
                </div>
                <button
                  type="button"
                  onClick={() => { setExcelMode('ocr'); runWithMode('ocr') }}
                  style={{ background:'var(--green)', color:'var(--ink-on-accent)', border:'none', borderRadius:'7px', padding:'7px 14px', fontSize:'12.5px', fontWeight:700, cursor:'pointer', flexShrink:0 }}
                >
                  Convert with OCR (Free)
                </button>
              </div>
            ) : (
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', background:'rgba(229,72,77,0.08)', border:'1px solid rgba(229,72,77,0.25)', borderRadius:'8px', padding:'10px 14px', fontSize:'13px', color:'var(--red)' }}>
              <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                <AlertCircle size={15}/> <span>{errMsg}</span>
              </div>
              {toolId === 'word-to-pdf' && (
                <button
                  type="button"
                  onClick={() => runWithMode(wordMode)}
                  style={{
                    background:'var(--red)',
                    color:'var(--ink-on-accent)',
                    border:'none',
                    borderRadius:'6px',
                    padding:'4px 12px',
                    fontSize:'12px',
                    fontWeight:600,
                    cursor:'pointer',
                    flexShrink:0
                  }}
                >
                  Retry
                </button>
              )}
            </div>
            )
          )}
          {progress && (
            <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'8px', padding:'12px' }}>
              <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'6px' }}>
                <div style={{ display:'flex', alignItems:'center', gap:'8px', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', paddingRight:'8px' }}>
                  <span style={{ fontSize:'12px', color:'var(--text2)', fontWeight:600 }}>{progress.label || 'Processing…'}</span>
                  {progress.speedMBs > 0 && (
                    <span style={{ fontSize:'11px', color:'var(--text3)', background:'var(--bg3)', padding:'2px 6px', borderRadius:'4px' }}>
                      {progress.speedMBs} MB/s
                    </span>
                  )}
                </div>
                <span style={{ fontSize:'12px', color:'var(--accent2)', fontWeight:700, flexShrink:0 }}>
                  {progress.total > 1 ? `${progress.current}/${progress.total}` : `${Math.round((progress.current / (progress.total || 100)) * 100) || 0}%`}
                </span>
              </div>
              <div style={{ height:'6px', background:'var(--bg3)', borderRadius:'3px', overflow:'hidden' }}>
                <div style={{ height:'100%', width:`${progress.total ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 100}%`, background:'var(--accent)', borderRadius:'3px', transition:'width 0.25s ease'}}/>
              </div>
            </div>
          )}
          {toolId === 'pdf-to-xlsx' && (
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'12px', marginTop:'4px' }}>
              <button
                type="button"
                onClick={() => setExcelMode('standard')}
                disabled={!files.length || status === 'loading'}
                style={{
                  padding:'14px', borderRadius:'12px',
                  border: excelMode === 'standard' ? '2px solid var(--accent)' : '1px solid var(--border)',
                  background: excelMode === 'standard' ? 'var(--bg2)' : 'var(--bg)',
                  cursor: !files.length || status === 'loading' ? 'not-allowed' : 'pointer',
                  opacity: !files.length ? 0.45 : 1, textAlign:'left', display:'flex', flexDirection:'column', gap:'5px',
                  transition:'all 0.15s ease',
                }}
              >
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', width:'100%' }}>
                  <span style={{ fontSize:'14px', fontWeight:700, color:'var(--text)', display:'inline-flex', alignItems:'center', gap:'6px', whiteSpace:'nowrap' }}><Zap size={14} aria-hidden="true"/> Standard (Fast)</span>
                  {excelMode === 'standard' && <span style={{ fontSize:'10px', fontWeight:700, color:'var(--accent)', background:'var(--tint-brand)', border:'1px solid var(--spotlight-border)', borderRadius:'12px', padding:'2px 8px' }}>Selected</span>}
                </div>
                <p style={{ margin:0, fontSize:'11.5px', color:'var(--text3)', lineHeight:1.4 }}>
                  Instant extraction for native PDFs with selectable text, colors &amp; tables.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setExcelMode('ocr')}
                disabled={!files.length || status === 'loading'}
                style={{
                  padding:'14px', borderRadius:'12px',
                  border: excelMode === 'ocr' ? '2px solid var(--accent)' : '1px solid var(--border)',
                  background: excelMode === 'ocr' ? 'var(--bg2)' : 'var(--bg)',
                  cursor: !files.length || status === 'loading' ? 'not-allowed' : 'pointer',
                  opacity: !files.length ? 0.45 : 1, textAlign:'left', display:'flex', flexDirection:'column', gap:'5px',
                  transition:'border-color 0.15s ease, background 0.15s ease',
                }}
              >
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', width:'100%', gap:'6px' }}>
                  <span style={{ fontSize:'14px', fontWeight:700, color:'var(--text)', display:'inline-flex', alignItems:'center', gap:'6px', whiteSpace:'nowrap' }}><Search size={14} aria-hidden="true"/> OCR Mode</span>
                  <span style={{ fontSize:'10px', fontWeight:700, color:'var(--green)', background:'var(--tint-green)', border:'1px solid var(--tint-green-border)', borderRadius:'12px', padding:'2px 8px', whiteSpace:'nowrap' }}>
                    {excelMode === 'ocr' ? 'Selected (Free)' : 'Free'}
                  </span>
                </div>
                <p style={{ margin:0, fontSize:'11.5px', color:'var(--text3)', lineHeight:1.4 }}>
                  For scanned or image-based PDFs. Runs 100% on-device for free, with no limits.
                </p>
              </button>
            </div>
          )}
          {toolId === 'word-to-pdf' ? (
            <div style={{ display:'flex', flexDirection:'column', gap:'12px', marginTop:'6px' }}>
              {wordRouteReason && (
                <div style={{ background:'var(--bg2)', border:'1px solid var(--border)', borderRadius:'10px', padding:'10px 14px', fontSize:'12.5px', color:'var(--text2)', display:'flex', alignItems:'center', gap:'8px' }}>
                  <Info size={15} color="var(--accent2)" style={{ flexShrink:0 }}/>
                  <span>{wordRouteReason}</span>
                </div>
              )}

              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'12px' }}>
                {/* 1. Quick Convert Card */}
                <button
                  type="button"
                  onClick={() => setWordMode('quick')}
                  disabled={!files.length || status === 'loading'}
                  style={{
                    padding:'16px 14px',
                    borderRadius:'12px',
                    border: wordMode === 'quick' ? '2px solid var(--accent)' : '1px solid var(--border)',
                    background: wordMode === 'quick' ? 'var(--bg2)' : 'var(--bg)',
                    cursor: !files.length || status === 'loading' ? 'not-allowed' : 'pointer',
                    opacity: !files.length ? 0.45 : 1,
                    textAlign:'left',
                    display:'flex',
                    flexDirection:'column',
                    gap:'6px',
                    boxShadow: wordMode === 'quick' ? '0 2px 10px rgba(91,91,214,0.18)' : 'none',
                    transition:'all 0.15s ease',
                  }}
                >
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', width:'100%' }}>
                    <span style={{ fontSize:'14.5px', fontWeight:700, color:'var(--text)', display:'inline-flex', alignItems:'center', gap:'6px', whiteSpace:'nowrap' }}>
                      <Zap size={14} aria-hidden="true"/> Quick convert
                    </span>
                    {wordMode === 'quick' && (
                      <span style={{ fontSize:'10px', fontWeight:700, color:'var(--green)', background:'var(--tint-green)', border:'1px solid var(--tint-green-border)', borderRadius:'12px', padding:'2px 8px' }}>
                        Selected
                      </span>
                    )}
                  </div>
                  <p style={{ margin:0, fontSize:'11.5px', color:'var(--text3)', lineHeight:1.45 }}>
                    Instant. Best for simple documents (resumes, letters, basic tables). Layout may differ on complex files.
                  </p>
                </button>

                {/* 2. Accurate Convert Card */}
                <button
                  type="button"
                  onClick={() => {
                    setWordMode('accurate')
                    if (canWarmEngine()) {
                      warmEngine({ needsCjk: wordHasCjk })
                    }
                  }}
                  disabled={!files.length || status === 'loading' || !isIsolated}
                  style={{
                    padding:'16px 14px',
                    borderRadius:'12px',
                    border: wordMode === 'accurate' ? '2px solid var(--accent)' : '1px solid var(--border)',
                    background: wordMode === 'accurate' ? 'var(--bg2)' : 'var(--bg)',
                    cursor: !files.length || status === 'loading' || !isIsolated ? 'not-allowed' : 'pointer',
                    opacity: !files.length || !isIsolated ? 0.45 : 1,
                    textAlign:'left',
                    display:'flex',
                    flexDirection:'column',
                    gap:'6px',
                    boxShadow: wordMode === 'accurate' ? 'var(--shadow)' : 'none',
                    transition:'border-color 0.15s ease, background 0.15s ease',
                  }}
                >
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', width:'100%', gap:'6px' }}>
                    <span style={{ fontSize:'14.5px', fontWeight:700, color:'var(--text)', display:'inline-flex', alignItems:'center', gap:'6px', whiteSpace:'nowrap' }}>
                      <Target size={14} aria-hidden="true"/> Accurate convert
                    </span>
                    {wordMode === 'accurate' ? (
                      <span style={{ fontSize:'10px', fontWeight:700, color:'var(--accent)', background:'var(--tint-brand)', border:'1px solid var(--spotlight-border)', borderRadius:'12px', padding:'2px 8px', whiteSpace:'nowrap' }}>
                        Selected
                      </span>
                    ) : (
                      <span style={{ fontSize:'10px', fontWeight:700, color:'var(--accent)', background:'var(--tint-brand)', border:'1px solid var(--spotlight-border)', borderRadius:'12px', padding:'2px 8px', whiteSpace:'nowrap' }}>
                        Recommended
                      </span>
                    )}
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:'6px' }}>
                    <span style={{ fontSize:'11px', fontWeight:600, color: !isIsolated ? 'var(--red)' : isEngineCached ? 'var(--green)' : 'var(--accent2)' }}>
                      {!isIsolated ? 'Unavailable (headers not isolated)' : isEngineCached ? '✓ Ready (Engine cached)' : '● Fast download (~54MB Brotli)'}
                    </span>
                  </div>
                  <p style={{ margin:0, fontSize:'11.5px', color:'var(--text3)', lineHeight:1.45 }}>
                    {isEngineCached
                      ? 'Engine cached in browser. Converts directly on-device with exact Word layout.'
                      : 'Exact Word layout. First use downloads engine (~54MB compressed), cached permanently. Works offline.'}
                  </p>
                </button>
              </div>

              {/* Dedicated Convert Action Button */}
              <button
                type="button"
                onClick={() => runWithMode(wordMode)}
                disabled={!files.length || status === 'loading' || (wordMode === 'accurate' && !isIsolated)}
                style={{
                  width: '100%',
                  padding: '13px',
                  fontSize: '15px',
                  fontWeight: 600,
                  borderRadius: '10px',
                  border: 'none',
                  background: 'var(--accent)',
                  color: 'var(--ink-on-accent)',
                  cursor: !files.length || status === 'loading' || (wordMode === 'accurate' && !isIsolated) ? 'not-allowed' : 'pointer',
                  opacity: !files.length || (wordMode === 'accurate' && !isIsolated) ? 0.5 : 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  marginTop: '4px',
                  boxShadow: 'var(--shadow)',
                  transition: 'opacity 0.15s ease',
                  whiteSpace: 'nowrap',
                }}
              >
                {status === 'loading' ? (
                  <>
                    <Loader2 size={16} className="spin" aria-hidden="true" />
                    <span>Converting to PDF…</span>
                  </>
                ) : (
                  <span>Convert to PDF ({wordMode === 'accurate' ? 'Accurate' : 'Quick'})</span>
                )}
              </button>

              <div style={{ textAlign:'center', marginTop:'4px', fontSize:'11.5px', color:'var(--text3)', display:'flex', alignItems:'center', justifyContent:'center', gap:'6px' }}>
                <Lock size={12} aria-hidden="true"/> Files never leave your device. Works offline after first load.
              </div>
            </div>
          ) : (
            <button onClick={run} disabled={!files.length||status==='loading'}
              style={{ width:'100%', minHeight:'48px', padding:'12px 14px', fontSize:'15px', fontWeight:600, borderRadius:'9px', border:'none',
                cursor:!files.length?'not-allowed':'pointer', opacity:!files.length?0.45:1,
                display:'flex', alignItems:'center', justifyContent:'center', gap:'8px',
                background:status==='done'?'var(--green)':'var(--accent)', color:'var(--ink-on-accent)',
                boxShadow:files.length?'var(--shadow)':'none', whiteSpace:'nowrap' }}>
              {status==='loading'?<><Loader2 size={14} className="spin"/>Processing…</>:status==='done'?<><CheckCircle size={14}/>Downloaded!</>:<><Upload size={14}/>{cfg.multi && files.length > 1 ? `Convert ${files.length} files` : cfg.title}</>}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ── Classic sidebar/preview for non-grid tools ─────────────────────────
function ClassicPageSidebar({ file, selectedPages, onSelectionChange }) {
  const [thumbs,  setThumbs]  = useState([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!file) { setThumbs([]); return }
    setLoading(true); setThumbs([])
    let first = true
    getThumbnailsProgressive(file, (thumb) => {
      if (first) { setLoading(false); first = false }
      if (thumb.img) setThumbs(prev => [...prev, thumb])
    }, 5).catch(() => setLoading(false))
  }, [file])
  const toggle    = n => { const s=new Set(selectedPages); s.has(n)?s.delete(n):s.add(n); onSelectionChange(s) }
  const selectAll  = () => onSelectionChange(new Set(thumbs.map(t=>t.page)))
  const selectNone = () => onSelectionChange(new Set())
  const selectOdd  = () => onSelectionChange(new Set(thumbs.filter(t=>t.page%2===1).map(t=>t.page)))
  const selectEven = () => onSelectionChange(new Set(thumbs.filter(t=>t.page%2===0).map(t=>t.page)))
  if (!file) return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100%', color:'var(--text3)', padding:'20px', textAlign:'center' }}>
      <FileText size={28} color="var(--text3)" style={{ opacity:0.3, marginBottom:'8px' }} />
      <p style={{ fontSize:'12px' }}>Upload PDF to see pages</p>
    </div>
  )
  return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column' }}>
      <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--border)', display:'flex', gap:'4px', flexWrap:'wrap' }}>
        {[['All',selectAll],['None',selectNone],['Odd',selectOdd],['Even',selectEven]].map(([l,fn])=>(
          <button key={l} onClick={fn} style={{ fontSize:'10px', padding:'3px 7px', borderRadius:'5px', border:'1px solid var(--border)', background:'var(--bg3)', color:'var(--text2)', cursor:'pointer' }}>{l}</button>
        ))}
        {selectedPages.size>0 && <span style={{ fontSize:'10px', color:'var(--accent2)', marginLeft:'auto', alignSelf:'center' }}>{selectedPages.size} sel.</span>}
      </div>
      <div style={{ flex:1, overflowY:'auto', padding:'8px', display:'flex', flexDirection:'column', gap:'6px' }}>
        {loading ? <div style={{ textAlign:'center', padding:'16px', color:'var(--text3)', fontSize:'12px' }}><Loader2 size={16} className="spin" style={{ display:'block', margin:'0 auto 6px'}}/>Loading…</div>
        : thumbs.map(t => {
          const sel = selectedPages.has(t.page)
          return (
            <div key={t.page} onClick={()=>toggle(t.page)} style={{ cursor:'pointer', position:'relative', borderRadius:'7px', overflow:'hidden', border:`2px solid ${sel?'var(--accent)':'var(--border)'}`, boxShadow:sel?'0 0 0 2px rgba(234,88,12,0.3)':'none', transition:'all 0.12s' }}>
              <img src={t.img} alt={`p${t.page}`} style={{ width:'100%', display:'block'}}/>
              <div style={{ position:'absolute', top:'3px', right:'3px', width:'16px', height:'16px', borderRadius:'50%', background:sel?'var(--accent)':'var(--scrim)', border:'2px solid var(--ink-on-accent)', display:'flex', alignItems:'center', justifyContent:'center', color:'var(--ink-on-accent)' }}>{sel?<Check size={9} strokeWidth={3}/>:null}</div>
              <div style={{ textAlign:'center', fontSize:'9px', color:'var(--text3)', padding:'2px 0', background:'var(--bg2)' }}>p.{t.page}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ClassicPreviewPanel({ file, selectedPages }) {
  const [thumbs,      setThumbs]      = useState([])
  const [loading,     setLoading]     = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages,  setTotalPages]  = useState(0)
  useEffect(() => {
    if (!file) { setThumbs([]); setTotalPages(0); return }
    setLoading(true); setThumbs([])
    let first = true
    getThumbnailsProgressive(file, (thumb) => {
      if (first) { setLoading(false); first = false }
      if (thumb.img) { setThumbs(prev => [...prev, thumb]); setTotalPages(thumb.page) }
    }, 5).catch(() => setLoading(false))
  }, [file])
  const thumb = thumbs.find(t => t.page === currentPage)
  if (!file) return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', color:'var(--text3)', background:'var(--bg3)' }}>
      <FileText size={44} color="var(--text3)" style={{ opacity:0.25, marginBottom:'14px' }} />
      <p style={{ fontSize:'14px', fontWeight:600, color:'var(--text2)' }}>Upload a PDF to preview</p>
    </div>
  )
  return (
    <div style={{ height:'100%', display:'flex', flexDirection:'column' }}>
      {totalPages>1 && (
        <div style={{ padding:'8px 16px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'center', gap:'12px', background:'var(--bg2)' }}>
          <button onClick={()=>setCurrentPage(p=>Math.max(1,p-1))} disabled={currentPage<=1} style={{ background:'none', border:'1px solid var(--border)', borderRadius:'6px', padding:'4px 6px', cursor:'pointer', color:'var(--text2)', opacity:currentPage<=1?0.4:1, display:'flex', alignItems:'center' }} aria-label="Previous page"><ChevronLeft size={13}/></button>
          <span style={{ fontSize:'12px', color:'var(--text2)' }}>Page {currentPage} of {totalPages}</span>
          <button onClick={()=>setCurrentPage(p=>Math.min(totalPages,p+1))} disabled={currentPage>=totalPages} style={{ background:'none', border:'1px solid var(--border)', borderRadius:'6px', padding:'4px 6px', cursor:'pointer', color:'var(--text2)', opacity:currentPage>=totalPages?0.4:1, display:'flex', alignItems:'center' }} aria-label="Next page"><ChevronRight size={13}/></button>
        </div>
      )}
      <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', padding:'24px', overflowY:'auto', background:'var(--bg3)' }}>
        {loading ? <div style={{ textAlign:'center', color:'var(--text3)' }}><Loader2 size={24} className="spin" color="var(--accent)" style={{ display:'block', margin:'0 auto 10px'}}/><p style={{ fontSize:'13px' }}>Loading preview…</p></div>
        : thumb ? <img src={thumb.img} alt={`Page ${currentPage}`} style={{ maxWidth:'100%', maxHeight:'100%', boxShadow:'var(--shadow-page)', borderRadius:'3px', background:'var(--paper)'}}/>
        : <p style={{ color:'var(--text3)', fontSize:'13px' }}>No preview available</p>}
      </div>
    </div>
  )
}

// merge + the page-selection tools get a multi-file visual workspace; every other tool keeps the old flow
const BATCH_TOOLS = ['split', 'extract', 'delete', 'duplicate']
export default function ToolPage(props) {
  if (props.toolId === 'merge') return <MergeToolPage onBack={props.onBack} initialFiles={props.initialFiles} />
  if (BATCH_TOOLS.includes(props.toolId)) return <BatchToolPage key={props.toolId} {...props} />
  return <ToolPageInner {...props} />
}
