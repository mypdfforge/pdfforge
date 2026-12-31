import React, { useState, useEffect, useRef, useMemo } from 'react'
import { useDropzone } from 'react-dropzone'
import TopBar from '../components/TopBar'
import {
  Upload, Globe, Monitor, Tablet, Smartphone,
  Download, Loader2, CheckCircle, AlertCircle, RefreshCw,
  ZoomIn, ZoomOut, FileCode, ArrowRight, ArrowLeft, X,
  FileText
} from 'lucide-react'
import { htmlToPdf, batchHtmlToPdf } from '../utils/convertClient'
import { downloadBlob } from '../utils/api'

const VIEWPORTS = [
  { id: 'desktop', label: 'Desktop', width: 1280, icon: Monitor },
  { id: 'tablet',  label: 'Tablet',  width: 768,  icon: Tablet },
  { id: 'mobile',  label: 'Mobile',  width: 375,  icon: Smartphone },
]

const FORMATS = [
  { id: 'a4',     label: 'A4',     desc: 'Standard (210×297mm)' },
  { id: 'letter', label: 'Letter', desc: 'US Letter (8.5×11in)' },
  { id: 'single', label: 'Single Page', desc: 'Continuous Full Webpage' },
]

const MARGINS = [
  { id: 0,  label: 'None',   val: 0 },
  { id: 10, label: 'Small',  val: 10 },
  { id: 15, label: 'Normal', val: 15 },
]

// ── Baseline Security Rules ──────────────────────────────────────────────────
// URL-to-PDF feature stays behind URL_FEATURE = false. Works on localhost only.
const URL_FEATURE = false
const URL_PROXY_ENDPOINT = ''

/**
 * Single centralized function for URL fetching (standing rule).
 */
async function fetchWebpageHtml(rawUrl) {
  if (!URL_FEATURE) {
    throw new Error('URL conversion is disabled for security.')
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new Error('URL must start with http:// or https://')
  }
  const endpoint = URL_PROXY_ENDPOINT
    ? `${URL_PROXY_ENDPOINT}?url=${encodeURIComponent(rawUrl)}`
    : rawUrl
  const res = await fetch(endpoint)
  if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to load webpage`)
  const text = await res.text()
  if (!text || text.length < 50) throw new Error('Webpage returned empty content.')
  return text
}

/**
 * Single centralized function for HTML preview preparation (standing rule).
 */
function buildPreviewHtml(content, targetWidth, mediaMode, loadedUrl = '') {
  if (!content) return ''
  const baseTag = loadedUrl ? `<base href="${loadedUrl}">` : ''
  const mediaCss = mediaMode === 'print'
    ? `@media screen { body { background: #fff !important; } }`
    : ''
  const previewResetCss = `
    <style id="pdfforge-preview-style">
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        width: ${targetWidth}px !important;
        overflow-x: hidden !important;
      }
      ${mediaCss}
    </style>
  `
  if (/<head[^>]*>/i.test(content)) {
    return content.replace(/(<head[^>]*>)/i, `$1${baseTag}${previewResetCss}`)
  }
  return `<head>${baseTag}${previewResetCss}</head>${content}`
}

function Section({ title, children }) {
  return (
    <div style={{
      background: 'var(--bg2)',
      border: '1px solid var(--border)',
      borderRadius: '10px',
      padding: '14px 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
    }}>
      {title && (
        <p style={{
          fontSize: '11px',
          fontWeight: 700,
          letterSpacing: '.07em',
          textTransform: 'uppercase',
          color: 'var(--text3)',
          margin: 0,
        }}>{title}</p>
      )}
      {children}
    </div>
  )
}

export default function HtmlToPdfPage({ tool, onBack, initialFiles, pendingFiles }) {
  // Navigation view: 'initial' | 'studio'
  const [viewMode, setViewMode] = useState('initial')

  // File upload state (Path A)
  const [uploadedFiles, setUploadedFiles] = useState([])
  const [fileConverting, setFileConverting] = useState(false)
  const [fileProgress, setFileProgress] = useState(0)
  const [fileDownloadResult, setFileDownloadResult] = useState(null)
  const [fileError, setFileError] = useState('')

  // URL state (Path B)
  const [urlInput, setUrlInput] = useState('')
  const [urlError, setUrlError] = useState('')
  const [loadedUrl, setLoadedUrl] = useState('')
  const [htmlContent, setHtmlContent] = useState('')
  const [studioUrlName, setStudioUrlName] = useState('webpage.pdf')

  // Studio Options
  const [viewport, setViewport]       = useState('desktop')
  const [format, setFormat]           = useState('a4')
  const [orientation, setOrientation] = useState('portrait')
  const [margin, setMargin]           = useState(0)
  const [mediaMode, setMediaMode]     = useState('screen')
  
  // Studio Preview scale (null means auto-fit to container)
  const [userZoom, setUserZoom]         = useState(null)
  const [studioFetching, setStudioFetching] = useState(false)
  const [studioConverting, setStudioConverting] = useState(false)
  const [studioProgress, setStudioProgress] = useState(0)
  const [studioError, setStudioError]   = useState('')
  const [studioSuccess, setStudioSuccess] = useState(false)
  const [previewKey, setPreviewKey]     = useState(0)

  // Measure right preview pane width for responsive auto-fit
  const previewScrollWrapRef = useRef(null)
  const [workspaceWidth, setWorkspaceWidth] = useState(850)

  useEffect(() => {
    if (viewMode !== 'studio' || !previewScrollWrapRef.current) return
    const el = previewScrollWrapRef.current
    const update = () => {
      if (el) setWorkspaceWidth(el.clientWidth || 850)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [viewMode])

  // Handle incoming files from Home
  useEffect(() => {
    const incoming = initialFiles || pendingFiles
    if (incoming?.length) {
      const htmls = incoming.filter(f => f.name.match(/\.html?$/i) || f.type.includes('html'))
      if (htmls.length) {
        setUploadedFiles(htmls)
        setViewMode('initial')
      }
    }
  }, [initialFiles, pendingFiles])

  // Dropzone for File Upload (Path A)
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: { 'text/html': ['.html', '.htm'] },
    multiple: true,
    noClick: false,
    onDrop: (accepted) => {
      if (accepted.length > 0) {
        setUploadedFiles(prev => [...prev, ...accepted])
        setFileError('')
        setFileDownloadResult(null)
      }
    }
  })

  // Convert uploaded local HTML file(s)
  const handleConvertFile = async () => {
    if (!uploadedFiles.length) return
    setFileConverting(true)
    setFileError('')
    setFileProgress(5)

    try {
      const isBatch = uploadedFiles.length > 1
      const outName = isBatch ? 'html_to_pdf.zip' : uploadedFiles[0].name.replace(/\.html?$/i, '') + '.pdf'
      const onP = (p) => {
        if (p && p.total) setFileProgress(Math.round(((p.done ?? p.current ?? 0) / p.total) * 100))
      }
      const res = isBatch ? await batchHtmlToPdf(uploadedFiles, onP) : await htmlToPdf(uploadedFiles[0], onP)

      if (res && res.data) {
        downloadBlob(res.data, outName)
        const errs = res.errors || []
        if (errs.length) setFileError(`${errs.length} file(s) failed: ${errs.join('; ')}`)
        setFileDownloadResult({
          blob: res.data,
          name: outName,
          originalSize: uploadedFiles.reduce((s, f) => s + f.size, 0),
          fileCount: uploadedFiles.length,
          errorCount: errs.length,
        })
      } else {
        throw new Error('Conversion generated no output data.')
      }
    } catch (err) {
      console.error(err)
      setFileError(err.message || 'Failed to convert HTML file(s).')
    } finally {
      setFileConverting(false)
      setFileProgress(0)
    }
  }

  // Fetch URL and transition to Studio View (Path B, localhost only)
  const handleConvertUrl = async (e) => {
    e?.preventDefault()
    if (!URL_FEATURE) {
      setUrlError('URL conversion is disabled for security.')
      return
    }
    let raw = urlInput.trim()
    if (!raw) {
      setUrlError('Please enter a valid URL.')
      return
    }
    if (!/^https?:\/\//i.test(raw)) {
      raw = 'https://' + raw
      setUrlInput(raw)
    }

    setUrlError('')
    setStudioFetching(true)
    setViewMode('studio')
    setStudioError('')
    setUserZoom(null) // Reset to auto-fit for newly loaded webpage

    try {
      const fetchedHtml = await fetchWebpageHtml(raw)
      setHtmlContent(fetchedHtml)
      setLoadedUrl(raw)

      try {
        const u = new URL(raw)
        setStudioUrlName(`${u.hostname.replace(/[^a-z0-9]/gi, '_')}.pdf`)
      } catch (_) {
        setStudioUrlName('webpage.pdf')
      }

      setPreviewKey(k => k + 1)
    } catch (err) {
      setStudioError(err.message || 'Failed to load webpage.')
    } finally {
      setStudioFetching(false)
    }
  }

  // Viewport calculation & Auto-fitting scale logic
  const currentViewport = VIEWPORTS.find(v => v.id === viewport) || VIEWPORTS[0]
  const targetWidth = currentViewport.width

  // Auto-calculated fit scale ensuring Desktop 1280px or Tablet/Mobile fits 100% of workspace without getting cut in half
  const autoFitScale = useMemo(() => {
    const available = Math.max(300, workspaceWidth - 48) // 24px padding on each side
    const ratio = available / targetWidth
    return Math.min(1.0, Math.max(0.25, Number(ratio.toFixed(2))))
  }, [workspaceWidth, targetWidth])

  const effectiveScale = userZoom === null ? autoFitScale : userZoom

  // Generate safe HTML for the preview iframe using srcDoc (avoids doc.write wiping iframe)
  const previewSrcDoc = useMemo(() => {
    return buildPreviewHtml(htmlContent, targetWidth, mediaMode, loadedUrl)
  }, [htmlContent, loadedUrl, targetWidth, mediaMode])

  // Convert from Studio view
  const handleStudioConvert = async () => {
    if (!htmlContent) return
    setStudioConverting(true)
    setStudioError('')
    setStudioSuccess(false)
    setStudioProgress(5)

    try {
      const result = await htmlToPdf(
        htmlContent,
        (p) => {
          if (p && p.total) {
            setStudioProgress(Math.round((p.done / p.total) * 100))
          }
        },
        {
          viewportWidth: targetWidth,
          orientation,
          format,
          margin,
          mediaType: mediaMode,
          baseUrl: loadedUrl,
        }
      )

      if (result && result.data) {
        downloadBlob(result.data, studioUrlName)
        setStudioSuccess(true)
        setTimeout(() => setStudioSuccess(false), 4000)
      } else {
        throw new Error('PDF conversion returned no data.')
      }
    } catch (err) {
      console.error(err)
      setStudioError(err.message || 'Failed to convert HTML to PDF.')
    } finally {
      setStudioConverting(false)
      setStudioProgress(0)
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // VIEW A: Success panel after file conversion
  // ─────────────────────────────────────────────────────────────────────────────
  if (viewMode === 'initial' && fileDownloadResult) {
    const fmt = (b) => b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`
    return (
      <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
        <TopBar onBack={onBack} title={tool?.label || 'HTML to PDF'} subtitle={tool?.desc} />
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 24px' }}>
          <div style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: '16px', padding: '40px', maxWidth: '480px', width: '100%', textAlign: 'center' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(21,128,61,0.12)', border: '2px solid var(--green)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}>
              <CheckCircle size={28} color="var(--green)" />
            </div>
            <h2 style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text)', marginBottom: '8px' }}>
              {fileDownloadResult.fileCount > 1
                ? `Done! ${fileDownloadResult.fileCount - (fileDownloadResult.errorCount || 0)} of ${fileDownloadResult.fileCount} files converted.`
                : 'Done! File downloaded.'}
            </h2>
            <p style={{ fontSize: '13px', color: 'var(--text3)', marginBottom: fileDownloadResult.errorCount ? '12px' : '24px' }}>
              {fileDownloadResult.name} ({fmt(fileDownloadResult.blob.size)})
            </p>
            {fileDownloadResult.errorCount > 0 && (
              <div style={{ background: 'var(--tint-red)', border: '1px solid var(--tint-red-border)', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: 'var(--red)', marginBottom: '20px', textAlign: 'left' }}>
                {fileError}
              </div>
            )}
            <div style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
              <button
                onClick={() => downloadBlob(fileDownloadResult.blob, fileDownloadResult.name)}
                style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600, color: 'var(--ink-on-accent)', background: 'var(--accent)', border: 'none', borderRadius: '9px', padding: '10px 20px', cursor: 'pointer' }}
              >
                <Download size={14} /> Download Again
              </button>
              <button
                onClick={() => {
                  setFileDownloadResult(null)
                  setUploadedFiles([])
                  setFileError('')
                }}
                style={{ fontSize: '13px', color: 'var(--text3)', background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '9px', padding: '10px 20px', cursor: 'pointer' }}
              >
                Convert Another
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // VIEW B: Studio View (Live Preview on right + Options on left)
  // ─────────────────────────────────────────────────────────────────────────────
  if (viewMode === 'studio') {
    return (
      <div className="tp-page-root" style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg)', overflow: 'hidden' }}>
        <TopBar
          title={tool?.label || 'HTML to PDF'}
          subtitle="Live Webpage Conversion Studio"
          onBack={() => setViewMode('initial')}
        />

        <div className="tp-split-wrap" style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          
          {/* ── Left Sidebar (Options & Conversion) ── */}
          <div className="tp-controls-panel" style={{
            width: '350px',
            minWidth: '330px',
            background: 'var(--bg2)',
            borderRight: '1px solid var(--border)',
            display: 'flex',
            flexDirection: 'column',
            padding: '16px',
            gap: '12px',
            overflowY: 'auto',
          }}>
            {/* Back to main tool page */}
            <button
              onClick={() => setViewMode('initial')}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text3)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                padding: '0 0 4px',
                fontWeight: 600,
              }}
            >
              <ArrowLeft size={14} /> Back to Upload
            </button>

            {/* Current URL Bar */}
            <form onSubmit={handleConvertUrl} style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
                placeholder="https://example.com"
                style={{
                  flex: 1,
                  background: 'var(--bg3)',
                  color: 'var(--text)',
                  border: '1px solid var(--border)',
                  borderRadius: '7px',
                  padding: '7px 9px',
                  fontSize: '12px',
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                disabled={studioFetching}
                style={{
                  background: 'var(--bg3)',
                  border: '1px solid var(--border)',
                  borderRadius: '7px',
                  padding: '0 10px',
                  cursor: 'pointer',
                  color: 'var(--text2)',
                  display: 'flex',
                  alignItems: 'center',
                }}
                title="Reload URL"
              >
                {studioFetching ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
              </button>
            </form>

            {/* Viewport Selection */}
            <Section title="Screen Viewport">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                {VIEWPORTS.map(vp => {
                  const Icon = vp.icon
                  const isSelected = viewport === vp.id
                  return (
                    <button
                      key={vp.id}
                      onClick={() => {
                        setViewport(vp.id)
                        setUserZoom(null) // auto-fit smoothly to the new viewport
                      }}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '8px 4px',
                        borderRadius: '8px',
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`,
                        background: isSelected ? 'rgba(234,88,12,0.15)' : 'var(--bg3)',
                        color: isSelected ? 'var(--accent2)' : 'var(--text2)',
                        cursor: 'pointer',
                        transition: 'all 0.12s',
                      }}
                    >
                      <Icon size={15} />
                      <span style={{ fontSize: '11px', fontWeight: 700 }}>{vp.label}</span>
                      <span style={{ fontSize: '9px', color: 'var(--text3)' }}>{vp.width}px</span>
                    </button>
                  )
                })}
              </div>
            </Section>

            {/* Format & Orientation */}
            <Section title="Page Format">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                {FORMATS.map(f => {
                  const isSelected = format === f.id
                  return (
                    <button
                      key={f.id}
                      onClick={() => setFormat(f.id)}
                      style={{
                        padding: '7px 4px',
                        borderRadius: '7px',
                        border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--border)'}`,
                        background: isSelected ? 'rgba(234,88,12,0.15)' : 'var(--bg3)',
                        color: isSelected ? 'var(--accent2)' : 'var(--text2)',
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 700,
                        textAlign: 'center',
                      }}
                      title={f.desc}
                    >
                      {f.label}
                    </button>
                  )
                })}
              </div>

              {format !== 'single' && (
                <div style={{ display: 'flex', gap: '6px', marginTop: '2px' }}>
                  {['portrait', 'landscape'].map(o => (
                    <button
                      key={o}
                      onClick={() => setOrientation(o)}
                      style={{
                        flex: 1,
                        padding: '6px',
                        borderRadius: '6px',
                        border: `1px solid ${orientation === o ? 'var(--accent)' : 'var(--border)'}`,
                        background: orientation === o ? 'rgba(234,88,12,0.15)' : 'var(--bg3)',
                        color: orientation === o ? 'var(--accent2)' : 'var(--text2)',
                        cursor: 'pointer',
                        fontSize: '11px',
                        fontWeight: 600,
                        textTransform: 'capitalize',
                      }}
                    >
                      {o}
                    </button>
                  ))}
                </div>
              )}
            </Section>

            {/* Margins */}
            <Section title="Page Margins">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                {MARGINS.map(m => (
                  <button
                    key={m.id}
                    onClick={() => setMargin(m.val)}
                    style={{
                      padding: '6px 4px',
                      borderRadius: '6px',
                      border: `1px solid ${margin === m.val ? 'var(--accent)' : 'var(--border)'}`,
                      background: margin === m.val ? 'rgba(234,88,12,0.15)' : 'var(--bg3)',
                      color: margin === m.val ? 'var(--accent2)' : 'var(--text2)',
                      cursor: 'pointer',
                      fontSize: '11px',
                      fontWeight: 600,
                    }}
                  >
                    {m.label} ({m.val}mm)
                  </button>
                ))}
              </div>
            </Section>

            {/* Media Mode */}
            <Section title="Rendering Style">
              <div style={{ display: 'flex', gap: '6px' }}>
                {[
                  { id: 'screen', label: 'Screen CSS' },
                  { id: 'print',  label: 'Print CSS' },
                ].map(mode => (
                  <button
                    key={mode.id}
                    onClick={() => setMediaMode(mode.id)}
                    style={{
                      flex: 1,
                      padding: '6px',
                      borderRadius: '6px',
                      border: `1px solid ${mediaMode === mode.id ? 'var(--accent)' : 'var(--border)'}`,
                      background: mediaMode === mode.id ? 'rgba(234,88,12,0.15)' : 'var(--bg3)',
                      color: mediaMode === mode.id ? 'var(--accent2)' : 'var(--text2)',
                      cursor: 'pointer',
                      fontSize: '11px',
                      fontWeight: 600,
                    }}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </Section>

            {/* Studio Error Message */}
            {studioError && (
              <div style={{
                background: 'var(--tint-red)',
                border: '1px solid var(--tint-red-border)',
                borderRadius: '8px',
                padding: '8px 10px',
                fontSize: '11px',
                color: 'var(--red)',
                display: 'flex',
                gap: '6px',
              }}>
                <AlertCircle size={13} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>{studioError}</span>
              </div>
            )}

            {/* Convert to PDF button */}
            <div style={{ marginTop: 'auto', paddingTop: '10px' }}>
              <button
                onClick={handleStudioConvert}
                disabled={studioConverting || !htmlContent}
                style={{
                  width: '100%',
                  padding: '12px',
                  background: studioSuccess ? 'var(--green)' : studioConverting ? 'var(--bg3)' : 'var(--accent)',
                  color: studioConverting ? 'var(--text2)' : 'var(--ink-on-accent)',
                  border: 'none',
                  borderRadius: '9px',
                  cursor: studioConverting || !htmlContent ? 'not-allowed' : 'pointer',
                  fontWeight: 700,
                  fontSize: '13.5px',
                  whiteSpace: 'nowrap',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '7px',
                  boxShadow: '0 4px 16px rgba(234,88,12,0.25)',
                  opacity: !htmlContent ? 0.5 : 1,
                }}
              >
                {studioConverting ? (
                  <>
                    <Loader2 size={15} className="spin" />
                    Converting {studioProgress > 0 ? `${studioProgress}%` : '...'}
                  </>
                ) : studioSuccess ? (
                  <>
                    <CheckCircle size={15} /> Downloaded PDF!
                  </>
                ) : (
                  <>
                    <Download size={15} /> Convert to PDF
                  </>
                )}
              </button>
              <p style={{ textAlign: 'center', fontSize: '10px', color: 'var(--text3)', margin: '5px 0 0' }}>
                100% on-device &bull; zero server upload
              </p>
            </div>
          </div>

          {/* ── Right Panel (Live Preview) ── */}
          <div className="tp-preview-panel" style={{
            flex: 1,
            background: 'var(--bg3)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}>
            {/* Preview Toolbar */}
            <div className="tp-preview-head" style={{
              height: '42px',
              background: 'var(--bg2)',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0 16px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text2)' }}>
                  Live Web Preview
                </span>
                {loadedUrl && (
                  <span style={{
                    fontSize: '10.5px',
                    color: 'var(--text3)',
                    background: 'var(--bg3)',
                    padding: '2px 8px',
                    borderRadius: '10px',
                    maxWidth: '300px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}>
                    {loadedUrl}
                  </span>
                )}
              </div>

              {/* Zoom Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                <button
                  onClick={() => setUserZoom(z => Math.max(0.2, Number(((z ?? autoFitScale) - 0.1).toFixed(2))))}
                  style={{
                    background: 'var(--bg3)', border: '1px solid var(--border)',
                    borderRadius: '5px', padding: '3px 6px', cursor: 'pointer',
                    color: 'var(--text2)', display: 'flex', alignItems: 'center',
                  }}
                  title="Zoom Out"
                >
                  <ZoomOut size={12} />
                </button>
                <span style={{ fontSize: '11px', color: 'var(--text3)', width: '38px', textAlign: 'center', fontWeight: 600 }}>
                  {Math.round(effectiveScale * 100)}%
                </span>
                <button
                  onClick={() => setUserZoom(z => Math.min(1.5, Number(((z ?? autoFitScale) + 0.1).toFixed(2))))}
                  style={{
                    background: 'var(--bg3)', border: '1px solid var(--border)',
                    borderRadius: '5px', padding: '3px 6px', cursor: 'pointer',
                    color: 'var(--text2)', display: 'flex', alignItems: 'center',
                  }}
                  title="Zoom In"
                >
                  <ZoomIn size={12} />
                </button>
                <button
                  onClick={() => setUserZoom(null)}
                  style={{
                    background: 'var(--bg3)', border: '1px solid var(--border)',
                    borderRadius: '5px', padding: '3px 7px', cursor: 'pointer',
                    color: userZoom === null ? 'var(--accent)' : 'var(--text3)',
                    fontSize: '11px', fontWeight: 600,
                  }}
                  title="Auto Fit Preview"
                >
                  Fit
                </button>
              </div>
            </div>

            {/* Preview Frame Container with Auto-Fit geometry */}
            <div
              ref={previewScrollWrapRef}
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'center',
                padding: '24px',
                overflow: 'auto',
              }}
            >
              {studioFetching ? (
                <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text3)' }}>
                  <Loader2 size={32} color="var(--accent)" className="spin" style={{ margin: '0 auto 10px' }} />
                  <p style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text2)' }}>Loading webpage…</p>
                </div>
              ) : !htmlContent ? (
                <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--text3)' }}>
                  <Globe size={40} style={{ opacity: 0.25, margin: '0 auto 10px' }} />
                  <p style={{ fontSize: '13px', fontWeight: 600 }}>Enter a URL to see the live preview</p>
                </div>
              ) : (
                /* Auto-scaled container: matches exact scaled layout bounding box to eliminate overflow clipping */
                <div style={{
                  width: `${Math.round(targetWidth * effectiveScale)}px`,
                  height: `${Math.round(870 * effectiveScale)}px`,
                  boxShadow: 'var(--shadow-page)',
                  borderRadius: '8px',
                  background: 'var(--paper)',
                  overflow: 'hidden',
                  border: '1px solid var(--border)',
                  flexShrink: 0,
                  margin: '0 auto',
                }}>
                  <div style={{
                    width: `${targetWidth}px`,
                    height: '870px',
                    transform: `scale(${effectiveScale})`,
                    transformOrigin: 'top left',
                  }}>
                    {/* Preview URL Header */}
                    <div style={{
                      height: '30px',
                      background: 'var(--bg3)',
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      padding: '0 10px',
                      fontSize: '11px',
                      color: 'var(--text3)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                      {loadedUrl}
                    </div>

                    {/* Live Preview Iframe with Declarative srcDoc & Viewport Key for Instant Update */}
                    <iframe
                      key={`${viewport}-${previewKey}`}
                      srcDoc={previewSrcDoc}
                      title="Live Web Preview"
                      sandbox=""
                      style={{
                        width: `${targetWidth}px`,
                        height: '840px',
                        border: 'none',
                        display: 'block',
                        background: 'var(--paper)',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

          </div>

        </div>
      </div>
    )
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // VIEW C: Initial Clean Tool View (Two options in middle, exactly as requested)
  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      <TopBar
        onBack={onBack}
        title={tool?.label || 'HTML to PDF'}
        subtitle={tool?.desc || 'Convert HTML file or webpage to PDF.'}
      />

      <div style={{
        maxWidth: '560px',
        margin: '36px auto',
        padding: '0 24px',
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
      }}>

        {/* ── 1. Upload a File Section (Direct Convert just like before) ── */}
        <div style={{
          background: 'var(--bg2)',
          border: '1px solid var(--border)',
          borderRadius: '14px',
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <FileCode size={18} color="var(--accent)" />
            <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
              Convert Local HTML File
            </span>
          </div>

          <div
            {...getRootProps()}
            style={{
              background: isDragActive ? 'rgba(234,88,12,0.06)' : 'var(--bg3)',
              border: `2px dashed ${isDragActive ? 'var(--accent)' : 'var(--border)'}`,
              borderRadius: '10px',
              padding: '26px 16px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 0.15s',
            }}
          >
            <input {...getInputProps()} />
            <Upload size={22} color="var(--accent)" style={{ display: 'block', margin: '0 auto 8px' }} />
            {isDragActive ? (
              <p style={{ color: 'var(--accent)', fontWeight: 600, fontSize: '13px', margin: 0 }}>
                Drop the HTML file(s) here!
              </p>
            ) : (
              <>
                <p style={{ color: 'var(--text)', fontWeight: 600, fontSize: '13px', margin: '0 0 4px' }}>
                  Drop HTML files or <span style={{ color: 'var(--accent2)' }}>browse</span>
                </p>
                <p style={{ color: 'var(--text3)', fontSize: '11px', margin: 0 }}>
                  Supports .html and .htm files &bull; Multiple files supported &bull; 100% on-device
                </p>
              </>
            )}
          </div>

          {/* Uploaded Files List */}
          {uploadedFiles.length > 0 && (
            <div style={{ background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '8px', padding: '4px 12px', maxHeight: '220px', overflowY: 'auto' }}>
              {uploadedFiles.map((f, i) => (
                <div key={`${f.name}-${f.size}-${i}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: i < uploadedFiles.length - 1 ? '1px solid var(--border)' : 'none' }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                    <FileText size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                    <span style={{ fontSize: '11px', color: 'var(--text3)', flexShrink: 0 }}>({(f.size / 1024).toFixed(0)} KB)</span>
                  </span>
                  <button
                    onClick={() => setUploadedFiles(prev => prev.filter((_, j) => j !== i))}
                    style={{ background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer', padding: '2px', display: 'flex', flexShrink: 0 }}
                    aria-label={`Remove ${f.name}`}
                    title="Remove file"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {fileError && (
            <div style={{
              background: 'var(--tint-red)',
              border: '1px solid var(--tint-red-border)',
              borderRadius: '8px',
              padding: '8px 12px',
              fontSize: '12px',
              color: 'var(--red)',
              display: 'flex',
              gap: '6px',
            }}>
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{fileError}</span>
            </div>
          )}

          {/* Convert File(s) Button */}
          {uploadedFiles.length > 0 && (
            <button
              onClick={handleConvertFile}
              disabled={fileConverting}
              style={{
                background: 'var(--accent)',
                color: 'var(--ink-on-accent)',
                border: 'none',
                borderRadius: '9px',
                padding: '12px',
                fontSize: '13.5px',
                fontWeight: 700,
                cursor: fileConverting ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                whiteSpace: 'nowrap',
                boxShadow: '0 4px 14px rgba(234,88,12,0.25)',
              }}
            >
              {fileConverting ? (
                <>
                  <Loader2 size={16} className="spin" />
                  Converting to PDF {fileProgress > 0 ? `(${fileProgress}%)` : '...'}
                </>
              ) : (
                <>
                  <Download size={16} />
                  {uploadedFiles.length > 1 ? `Convert ${uploadedFiles.length} Files (.zip)` : 'Convert to PDF'}
                </>
              )}
            </button>
          )}
        </div>

        {/* ── 2. Paste a URL Section (Gated: localhost only behind URL_FEATURE) ── */}
        {URL_FEATURE && (
          <>
            {/* ── Visual Divider ── */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', margin: '2px 0' }}>
              <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--text3)', letterSpacing: '.06em', textTransform: 'uppercase' }}>
                or
              </span>
              <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
            </div>

            <div style={{
              background: 'var(--bg2)',
              border: '1px solid var(--border)',
              borderRadius: '14px',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Globe size={18} color="var(--accent)" />
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text)' }}>
                  Paste a Webpage URL
                </span>
              </div>

              <p style={{ margin: 0, fontSize: '12px', color: 'var(--text3)', lineHeight: 1.45 }}>
                Convert any live webpage with interactive preview, viewport switching, margins, and paper sizing.
              </p>

              <form onSubmit={handleConvertUrl} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="text"
                    value={urlInput}
                    onChange={e => setUrlInput(e.target.value)}
                    placeholder="https://example.com/article"
                    style={{
                      flex: 1,
                      background: 'var(--bg3)',
                      color: 'var(--text)',
                      border: '1px solid var(--border)',
                      borderRadius: '9px',
                      padding: '11px 12px',
                      fontSize: '13px',
                      outline: 'none',
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      background: 'var(--accent)',
                      color: 'var(--ink-on-accent)',
                      border: 'none',
                      borderRadius: '9px',
                      padding: '0 18px',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: 'var(--shadow)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Convert URL <ArrowRight size={14} />
                  </button>
                </div>
                {urlError && (
                  <span style={{ fontSize: '11px', color: 'var(--red)' }}>{urlError}</span>
                )}
              </form>
            </div>
          </>
        )}

      </div>
    </div>
  )
}
