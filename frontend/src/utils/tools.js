import {
  Layers, Scissors, FileOutput, RotateCw, Trash2, Copy, Crop, ImagePlus, FileText, Presentation,
  FileSpreadsheet, Globe, FileImage, Archive, Minimize2, Wrench, Droplets, Hash, Stamp, Replace,
  LayoutGrid, PenLine, ScanText, Lock, Unlock, EyeOff, Pencil, Eraser,
} from 'lucide-react'

export const APP_NAME = 'ChiselPDF'

export const CATEGORIES = [
  { id: 'all',      label: 'All tools' },
  { id: 'organize', label: 'Organize'  },
  { id: 'convert',  label: 'Convert'   },
  { id: 'optimize', label: 'Optimize'  },
  { id: 'enhance',  label: 'Edit'      },
  { id: 'security', label: 'Security'  },
]

// runs: 'browser' = file never leaves the device (verified: no network calls in its code path)
//       'server'  = file is uploaded to the PDFForge backend (OCR still uploads until on-device OCR ships)
export const TOOLS = [
  { id:'editor',       icon:Pencil,        label:'Resume Editor',    desc:'Edit text directly on the page in your browser, keeping fonts, colours and layout.', category:'enhance',  runs:'browser', featured:true, keywords:'edit text modify cv' },
  { id:'merge',        icon:Layers,        label:'Merge PDF',        desc:'Combine several PDFs into one.',                  category:'organize', runs:'browser', multi:true, keywords:'join append combine' },
  { id:'split',        icon:Scissors,      label:'Split PDF',        desc:'Cut one or many PDFs into parts, by range or every N pages.',  category:'organize', runs:'browser', multi:true, keywords:'separate divide break' },
  { id:'extract',      icon:FileOutput,    label:'Extract pages',    desc:'Keep chosen pages from one or many PDFs.',             category:'organize', runs:'browser', multi:true },
  { id:'rotate',       icon:RotateCw,      label:'Rotate pages',     desc:'Rotate pages across one or many PDFs.',           category:'organize', runs:'browser', multi:true, keywords:'turn orient flip' },
  { id:'delete',       icon:Trash2,        label:'Delete pages',     desc:'Remove unwanted pages from one or many PDFs.',                          category:'organize', runs:'browser', multi:true, keywords:'remove drop' },
  { id:'duplicate',    icon:Copy,          label:'Duplicate page',   desc:'Insert copies of any pages, across many PDFs.',   category:'organize', runs:'browser', multi:true, keywords:'clone copy' },
  { id:'organize',     icon:LayoutGrid,    label:'Organize pages',   desc:'Drag to reorder, rotate or delete pages.',        category:'organize', runs:'browser', keywords:'rearrange sort' },
  { id:'crop',         icon:Crop,          label:'Crop PDF',         desc:'Trim margins from one or many PDFs at once.',                        category:'organize', runs:'browser', multi:true, keywords:'resize margins cut' },
  { id:'image-to-pdf', icon:ImagePlus,     label:'Images to PDF',    desc:'Combine JPG and PNG images into one PDF.',        category:'convert',  runs:'browser', sub:'to', keywords:'photo picture' },
  { id:'word-to-pdf',  icon:FileText,      label:'Word to PDF',      desc:'Convert .docx documents to PDF.',                 category:'convert',  runs:'browser', sub:'to', keywords:'doc' },
  { id:'pptx-to-pdf',  icon:Presentation,  label:'PowerPoint to PDF',desc:'Convert .pptx presentations to PDF.',             category:'convert',  runs:'browser', sub:'to', keywords:'slides' },
  { id:'xlsx-to-pdf',  icon:FileSpreadsheet,label:'Excel to PDF',    desc:'Convert .xlsx spreadsheets to PDF.',              category:'convert',  runs:'browser', sub:'to', keywords:'csv sheet' },
  { id:'html-to-pdf',  icon:Globe,         label:'HTML to PDF',      desc:'Convert an HTML file to PDF.',                    category:'convert',  runs:'browser', sub:'to', keywords:'web page' },
  { id:'images',       icon:FileImage,     label:'PDF to PNG',       desc:'Export every page as PNG, downloaded as a ZIP.',  category:'convert',  runs:'browser', sub:'from', keywords:'image picture' },
  { id:'pdf-to-jpg',   icon:FileImage,     label:'PDF to JPG',       desc:'Export every page as JPG, downloaded as a ZIP.',  category:'convert',  runs:'browser', sub:'from', keywords:'jpeg image picture' },
  { id:'pdf-to-word',  icon:FileText,      label:'PDF to Word',      desc:'Extract text into an editable .docx.',            category:'convert',  runs:'browser', sub:'from', keywords:'doc' },
  { id:'pdf-to-pptx',  icon:Presentation,  label:'PDF to PowerPoint',desc:'Convert PDFs into editable PowerPoint (.pptx) slides.', category:'convert', runs:'browser', sub:'from', keywords:'slides' },
  { id:'pdf-to-xlsx',  icon:FileSpreadsheet,label:'PDF to Excel',    desc:'Extract page content into a spreadsheet.',        category:'convert',  runs:'browser', sub:'from', keywords:'xlsx csv' },
  { id:'pdf-to-pdfa',  icon:Archive,       label:'PDF to PDF/A',     desc:'Archive-compliant PDF/A-1b.',                     category:'convert',  runs:'browser', sub:'from', keywords:'archival' },
  { id:'compress',     icon:Minimize2,     label:'Compress PDF',     desc:'Reduce file size.',                               category:'optimize', runs:'browser', keywords:'shrink smaller optimize' },
  { id:'repair',       icon:Wrench,        label:'Repair PDF',       desc:'Try to fix a damaged PDF.',                       category:'optimize', runs:'browser', keywords:'recover corrupt broken' },
  { id:'watermark',    icon:Droplets,      label:'Watermark',        desc:'Add a text or image watermark with live preview.',category:'enhance',  runs:'browser' },
  { id:'pagenums',     icon:Hash,          label:'Page numbers',     desc:'Add page numbers with live preview.',             category:'enhance',  runs:'browser', keywords:'footer header' },
  { id:'stamp',        icon:Stamp,         label:'Stamp',            desc:'Add APPROVED, DRAFT or CONFIDENTIAL stamps.',     category:'enhance',  runs:'browser' },
  { id:'sign',         icon:PenLine,       label:'Sign PDF',         desc:'Draw, type or upload a signature and place it.',  category:'enhance',  runs:'browser', keywords:'signature' },
  { id:'findreplace',  icon:Replace,       label:'Find & replace',   desc:'Search and replace text across the PDF.',         category:'enhance',  runs:'browser' },
  { id:'ocr',          icon:ScanText,      label:'OCR',              desc:'Make scanned PDFs searchable or extract text.',   category:'enhance',  runs:'browser', keywords:'scan recognize text' },
  { id:'protect',      icon:Lock,          label:'Protect PDF',      desc:'Add a password to a PDF.',                        category:'security', runs:'browser', keywords:'lock secure encrypt' },
  { id:'unlock',       icon:Unlock,        label:'Unlock PDF',       desc:'Remove password protection.',                     category:'security', runs:'browser', keywords:'decrypt unprotect' },
  { id:'redact',       icon:EyeOff,        label:'Redact text',      desc:'Permanently black out sensitive text.',           category:'security', runs:'browser', keywords:'censor hide' },
  { id:'scrub-metadata', icon:Eraser,      label:'Scrub metadata',   desc:'Remove author, dates, and hidden XMP metadata.',  category:'security', runs:'browser', keywords:'clean strip privacy' },
]

export const toolById = (id) => TOOLS.find(t => t.id === id)

const wordsOf = (s) => (s || '').toLowerCase().match(/[a-z0-9]+/g) || []

function editDist1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, diffs = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++diffs > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1
}

function scoreToken(token, words) {
  let best = 0
  for (const w of words) {
    if (w === token) return 4
    if (w.startsWith(token)) best = Math.max(best, 3)
    else if (token.length >= 3 && (w.includes(token) || editDist1(token, w))) best = Math.max(best, 1)
  }
  return best
}

// Score by word boundary before substring so "lock" ranks Protect PDF ahead of "un[lock]".
export function searchTools(query, list = TOOLS) {
  const tokens = wordsOf(query)
  if (tokens.length === 0) return list
  const ranked = []
  for (const t of list) {
    const labelW = wordsOf(t.label)
    const keyW   = wordsOf(t.keywords)
    const descW  = wordsOf(t.desc)
    let matched = 0, score = 0
    for (const tok of tokens) {
      const s = Math.max(scoreToken(tok, labelW) * 3, scoreToken(tok, keyW) * 2, scoreToken(tok, descW))
      if (s > 0) { matched++; score += s }
    }
    if (matched > 0) ranked.push({ t, matched, score })
  }
  if (ranked.length === 0) return []
  const topMatched = Math.max(...ranked.map(r => r.matched))
  return ranked
    .filter(r => r.matched === topMatched)
    .sort((a, b) => b.score - a.score)
    .map(r => r.t)
}

export const RUNS_LABEL = {
  browser: 'Runs in your browser',
  server:  'Uploads to server',
}
