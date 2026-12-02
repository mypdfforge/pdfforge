import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useDropzone } from 'react-dropzone'
import {
  Search, Replace, Undo2, Download, ChevronLeft, ChevronRight,
  ZoomIn, ZoomOut, FileText, X, AlertTriangle, Loader2, ShieldAlert, SkipForward
} from 'lucide-react'
import TopBar from '../components/TopBar'
import { downloadBlob } from '../utils/api'
import { openSession, friendlyError } from '../editor/session'
import {
  findMatches, applyMatches, isScannedDoc, sampleElementColors,
  refineMatchRectsFromPdfjs, runOcrToSearchablePdf, redactMatchesInPdf,
} from '../features/find-replace/findReplaceEngine'

const makeWorker = () => new Worker(new URL('../editor/worker/exportWorker.ts', import.meta.url), { type: 'module' })

const DOC_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#06b6d4']

const FILL_OPTIONS = [
  { value: 'black', label: 'Black', swatch: '#111111' },
  { value: 'white', label: 'White', swatch: '#e8e8e8' },
  { value: 'grey',  label: 'Grey',  swatch: '#808080' },
]

export default function FindReplaceToolPage({
  onBack, dark, onToggleTheme, onGoHome, initialFiles,
  showCategories, activeCategory, onCategoryChange, search, onSearch,
}) {
  const [fileName, setFileName] = useState('')
  const [rawBytes, setRawBytes] = useState(null)
  const [redactUndoStack, setRedactUndoStack] = useState([])
  const [session, setSession] = useState(null)
  const [docRev, setDocRev] = useState(0)

  const [loading, setLoading] = useState(false)
  const [busyMsg, setBusyMsg] = useState('')
  const [errMsg, setErrMsg] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [overflowWarn, setOverflowWarn] = useState(0)

  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regex, setRegex] = useState(false)
  const [scope, setScope] = useState('all') // 'all' | 'current'
  const [coverLocked, setCoverLocked] = useState(false)
  const [fillColor, setFillColor] = useState('black')

  const [activePage, setActivePage] = useState(0) // 0-based
  const [activeMatchIdx, setActiveMatchIdx] = useState(0)
  const [uncheckedIds, setUncheckedIds] = useState(() => new Set())
  const [zoom, setZoom] = useState(1)

  const canvasRef = useRef(null)
  const sessionRef = useRef(null)

  const closeSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.dispose()
      sessionRef.current = null
    }
    setSession(null)
  }, [])

  useEffect(() => () => closeSession(), [closeSession])

  const loadBytes = useCallback(async (bytes, name) => {
    closeSession()
    setLoading(true)
    setErrMsg('')
    setStatusMsg('')
    setOverflowWarn(0)
    setBusyMsg('Analyzing PDF text & layout…')
    try {
      const s = await openSession({
        bytes,
        name,
        makeWorker,
        onProgress: (p) => {
          if (p?.page && p?.total) setBusyMsg(`Analyzing page ${p.page} of ${p.total}…`)
        },
      })
      sessionRef.current = s
      setSession(s)
      setRawBytes(bytes)
      setFileName(name)
      setActivePage(0)
      setActiveMatchIdx(0)
      setUncheckedIds(new Set())
      setDocRev((r) => r + 1)
    } catch (e) {
      setErrMsg(friendlyError(e))
    } finally {
      setLoading(false)
      setBusyMsg('')
    }
  }, [closeSession])

  const openFile = useCallback(async (file) => {
    if (!file) return
    setRedactUndoStack([])
    const buf = new Uint8Array(await file.arrayBuffer())
    await loadBytes(buf, file.name || 'document.pdf')
  }, [loadBytes])

  useEffect(() => {
    const f = initialFiles?.[0]
    if (f instanceof Blob) openFile(f)
  }, [initialFiles, openFile])

  const onDrop = useCallback((accepted) => {
    if (accepted?.[0]) openFile(accepted[0])
  }, [openFile])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'application/pdf': ['.pdf'] },
    multiple: false,
  })

  const doc = session ? session.doc : null
  void docRev

  const scanned = useMemo(() => (doc ? isScannedDoc(doc) : false), [doc])

  const searchOpts = useMemo(
    () => ({ query, caseSensitive, wholeWord, regex }),
    [query, caseSensitive, wholeWord, regex]
  )

  const { matches: rawMatches, error: regexError } = useMemo(() => {
    if (!doc || !query) return { matches: [], error: null }
    return findMatches(doc, query, searchOpts, scope === 'current' ? activePage : null)
  }, [doc, query, searchOpts, scope, activePage])

  const [matches, setMatches] = useState([])
  useEffect(() => {
    setMatches(rawMatches)
    if (!session?.pdf || !rawMatches.length) return
    let cancelled = false
    refineMatchRectsFromPdfjs(session.pdf, rawMatches, doc).then((refined) => {
      if (!cancelled) setMatches(refined)
    })
    return () => { cancelled = true }
  }, [session, doc, rawMatches])

  // Keep activeMatchIdx in bounds
  useEffect(() => {
    if (!matches.length) { setActiveMatchIdx(0); return }
    if (activeMatchIdx >= matches.length) setActiveMatchIdx(0)
  }, [matches.length, activeMatchIdx])

  const activeMatch = matches[activeMatchIdx] || null
  const checkedMatches = useMemo(
    () => matches.filter((m) => !uncheckedIds.has(m.id)),
    [matches, uncheckedIds]
  )

  // Group matches by page for Panel 2
  const groupedMatches = useMemo(() => {
    const map = new Map()
    matches.forEach((m, idx) => {
      if (!map.has(m.page)) map.set(m.page, [])
      map.get(m.page).push({ ...m, flatIdx: idx })
    })
    return Array.from(map.entries())
  }, [matches])

  // Render active page preview whenever docRev, activePage, or zoom changes
  useEffect(() => {
    if (!session || !canvasRef.current) return
    const task = session.renderPage(canvasRef.current, activePage, zoom)
    return () => task?.cancel?.()
  }, [session, docRev, activePage, zoom])

  const jumpToMatch = (idx) => {
    if (!matches.length) return
    const wrapped = ((idx % matches.length) + matches.length) % matches.length
    setActiveMatchIdx(wrapped)
    setActivePage(matches[wrapped].page)
  }

  const toggleMatchChecked = (id) => {
    setUncheckedIds((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const toggleAllChecked = () => {
    if (checkedMatches.length === matches.length) {
      setUncheckedIds(new Set(matches.map((m) => m.id)))
    } else {
      setUncheckedIds(new Set())
    }
  }

  const runReplace = async (targets, label, isSingle) => {
    if (!session || !targets.length) return
    setErrMsg('')
    const sampledColors = await sampleElementColors(session.pdf, session.doc, targets)
    const res = applyMatches(session.store, targets, replacement, { ...searchOpts, coverLocked, sampledColors }, label)
    setOverflowWarn(isSingle ? (w) => w + res.overflowCount : res.overflowCount)
    if (!res.replaced && res.skippedLocked) {
      setErrMsg(
        isSingle
          ? `${targets[0].lockReason || 'This text is locked.'} Enable "Cover & replace locked text" or use Redact.`
          : `Skipped ${res.skippedLocked} locked text element(s). Enable "Cover & replace locked text" to replace them.`
      )
      return
    }
    if (res.replaced) {
      setStatusMsg(
        `Replaced ${res.replaced} match${res.replaced === 1 ? '' : 'es'}` +
        (res.skippedLocked ? ` (${res.skippedLocked} locked skipped)` : '') + '.'
      )
      setDocRev((r) => r + 1)
    }
  }

  const handleReplaceOne = () => activeMatch && runReplace([activeMatch], 'Replace match', true)
  const handleReplaceAll = () => runReplace(checkedMatches, 'Replace all matches', false)

  const handleSkip = () => {
    if (!activeMatch) return
    setUncheckedIds((prev) => new Set(prev).add(activeMatch.id))
    jumpToMatch(activeMatchIdx + 1)
  }

  const handleUndo = async () => {
    if (!session) return
    setErrMsg('')
    if (session.store.canUndo) {
      session.store.undo()
      setOverflowWarn(0)
      setStatusMsg('Undid last replacement.')
      setDocRev((r) => r + 1)
      return
    }
    if (redactUndoStack.length > 0) {
      const prevBytes = redactUndoStack[redactUndoStack.length - 1]
      setRedactUndoStack((s) => s.slice(0, -1))
      await loadBytes(prevBytes, fileName)
      setStatusMsg('Undid last redaction.')
    }
  }

  const handleRunOcr = async () => {
    if (!rawBytes) return
    setLoading(true)
    setErrMsg('')
    try {
      const ocrBytes = await runOcrToSearchablePdf(rawBytes, (msg) => setBusyMsg(msg))
      await loadBytes(ocrBytes, fileName)
      setStatusMsg('OCR complete — text layer added.')
    } catch (e) {
      setErrMsg(e?.message || 'OCR failed.')
      setLoading(false)
      setBusyMsg('')
    }
  }

  const applyRedaction = async (targetMatches) => {
    if (!session || !targetMatches.length) return
    setLoading(true)
    setErrMsg('')
    setBusyMsg('Preparing redaction…')
    try {
      // Export any pending text replacements first so redaction applies on the latest text
      let baseBytes = rawBytes
      if (session.store.canUndo) {
        const exported = await session.exportPdf()
        baseBytes = exported.bytes
      }
      setRedactUndoStack((s) => [...s, rawBytes])
      const { bytes } = await redactMatchesInPdf(baseBytes, targetMatches, fillColor, (msg) => setBusyMsg(msg))
      await loadBytes(bytes, fileName)
      setStatusMsg(`Permanently redacted ${targetMatches.length} match${targetMatches.length === 1 ? '' : 'es'}.`)
    } catch (e) {
      setErrMsg(e?.message || 'Redaction failed.')
    } finally {
      setLoading(false)
      setBusyMsg('')
    }
  }

  const handleDownload = async () => {
    if (!session) return
    setLoading(true)
    setErrMsg('')
    setBusyMsg('Exporting PDF…')
    try {
      const { blob } = await session.exportPdf()
      const outName = fileName.replace(/\.pdf$/i, '') + '_updated.pdf'
      downloadBlob(blob, outName)
    } catch (e) {
      setErrMsg(e?.message || 'Export failed.')
    } finally {
      setLoading(false)
      setBusyMsg('')
    }
  }

  const pageMatches = useMemo(
    () => matches.filter((m) => m.page === activePage),
    [matches, activePage]
  )
  const pageBox = doc?.pages?.[activePage] || { width: 612, height: 792 }
  const canUndo = Boolean(session?.store?.canUndo) || redactUndoStack.length > 0

  return (
    <div style={{ height: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <TopBar
        onBack={onBack}
        title="Find & Replace"
        subtitle="Search, reflow-safe replace, OCR & redact in your browser"
        dark={dark}
        onToggleTheme={onToggleTheme}
        onGoHome={onGoHome}
        showCategories={showCategories}
        activeCategory={activeCategory}
        onCategoryChange={onCategoryChange}
        search={search}
        onSearch={onSearch}
      />

      {/* Yellow OCR banner when PDF has no text layer */}
      {doc && scanned && !loading && (
        <div style={{
          background: 'rgba(245, 158, 11, 0.14)', borderBottom: '1px solid rgba(245, 158, 11, 0.4)',
          padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
          fontSize: '12px', color: 'var(--text)',
        }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertTriangle size={15} color="#d97706" />
            <strong>No text layer found.</strong> This PDF appears scanned. Run in-browser OCR to make it searchable?
          </span>
          <button
            onClick={handleRunOcr}
            style={{
              background: 'var(--gold)', color: 'var(--ink-on-accent)', border: 'none', borderRadius: '6px',
              padding: '5px 12px', fontSize: '12px', fontWeight: 600, cursor: 'pointer', flexShrink: 0,
            }}
          >
            Run OCR
          </button>
        </div>
      )}

      {!doc && !loading ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px' }}>
          <div style={{ maxWidth: '460px', width: '100%' }}>
            <div
              {...getRootProps()}
              style={{
                background: isDragActive ? 'rgba(70,79,235,0.08)' : 'var(--bg2)',
                border: `2px dashed ${isDragActive ? 'var(--brand)' : 'var(--border)'}`,
                borderRadius: '16px', padding: '56px 40px', textAlign: 'center', cursor: 'pointer',
              }}
            >
              <input {...getInputProps()} />
              <div style={{
                width: '48px', height: '48px', borderRadius: '14px', background: 'var(--bg3)',
                border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                margin: '0 auto 14px', color: 'var(--brand)',
              }}>
                <Replace size={24} />
              </div>
              <p style={{ color: 'var(--text)', fontWeight: 600, fontSize: '15px', marginBottom: '7px' }}>Drop your PDF here</p>
              <p style={{ color: 'var(--text3)', fontSize: '12px' }}>or click to browse, 100% client-side</p>
            </div>
            {errMsg && <p style={{ color: 'var(--red)', fontSize: '12px', marginTop: '12px', textAlign: 'center' }}>{errMsg}</p>}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0, position: 'relative' }}>
          {loading && (
            <div style={{
              position: 'absolute', inset: 0, zIndex: 20, background: 'var(--scrim)',
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', color: 'var(--ink-on-accent)',
            }}>
              <Loader2 size={28} className="spin" />
              <span style={{ fontSize: '13px', fontWeight: 500 }}>{busyMsg || 'Working…'}</span>
            </div>
          )}

          {/* ═══ Panel 1: Find & Replace Controls (312px) ═══ */}
          <div style={{
            width: '312px', flexShrink: 0, borderRight: '1px solid var(--border)',
            overflowY: 'auto', padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px', background: 'var(--bg2)',
          }}>
            <div style={{
              background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '8px',
              padding: '6px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                <FileText size={13} color="var(--brand)" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{fileName}</span>
              </span>
              <button
                onClick={() => { closeSession(); setRawBytes(null); setFileName(''); setQuery(''); setReplacement('') }}
                style={{ background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer', padding: '2px', display: 'flex' }}
                aria-label="Close file"
              >
                <X size={13} />
              </button>
            </div>

            <div style={{ background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '10px', padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <label style={{ fontSize: '10px', fontWeight: 700, letterSpacing: '.07em', textTransform: 'uppercase', color: 'var(--text3)' }}>Find</label>
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: '9px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text3)' }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Text or pattern…"
                  style={{
                    width: '100%', boxSizing: 'border-box', padding: '7px 10px 7px 28px',
                    borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px',
                  }}
                />
              </div>

              <label style={{ fontSize: '10px', fontWeight: 700, letterSpacing: '.07em', textTransform: 'uppercase', color: 'var(--text3)', marginTop: '2px' }}>Replace With</label>
              <input
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                placeholder="New text…"
                style={{
                  width: '100%', boxSizing: 'border-box', padding: '7px 10px',
                  borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '12px',
                }}
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px', fontSize: '11px', color: 'var(--text)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Case
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={wholeWord} onChange={(e) => setWholeWord(e.target.checked)} /> Whole word
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regex
                </label>
              </div>

              {regexError && <p style={{ fontSize: '11px', color: 'var(--red)', margin: 0 }}>{regexError}</p>}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '4px' }}>
                <span style={{ fontSize: '11px', color: 'var(--text3)' }}>Scope</span>
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: '11px' }}
                >
                  <option value="all">All pages</option>
                  <option value="current">Current page ({activePage + 1})</option>
                </select>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', fontSize: '11px', color: 'var(--text)', cursor: 'pointer' }}
                title="Samples the background color behind locked text and covers it before drawing the replacement">
                <input type="checkbox" checked={coverLocked} onChange={(e) => setCoverLocked(e.target.checked)} />
                <span>Cover &amp; replace locked text (match bg)</span>
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginTop: '4px' }}>
                <ActionBtn onClick={handleReplaceOne} disabled={!activeMatch} primary label="Replace" />
                <ActionBtn onClick={handleReplaceAll} disabled={!checkedMatches.length} label={`Replace All (${checkedMatches.length})`} />
                <ActionBtn onClick={handleSkip} disabled={!activeMatch} icon={<SkipForward size={12} />} label="Skip" />
                <ActionBtn onClick={handleUndo} disabled={!canUndo} icon={<Undo2 size={12} />} label="Undo" />
              </div>
            </div>

            {/* Redact card */}
            <div style={{ background: 'var(--bg3)', border: '1px solid var(--border)', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: '11px', color: 'var(--text3)', fontWeight: 600 }}>Redact fill</span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {FILL_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      onClick={() => setFillColor(opt.value)}
                      title={opt.label}
                      style={{
                        width: '20px', height: '20px', borderRadius: '5px', background: opt.swatch, cursor: 'pointer',
                        border: fillColor === opt.value ? '2px solid var(--brand)' : '1px solid var(--border)',
                      }}
                    />
                  ))}
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                <ActionBtn onClick={() => applyRedaction(activeMatch ? [activeMatch] : [])} disabled={!activeMatch} danger icon={<ShieldAlert size={12} />} label="Redact" />
                <ActionBtn onClick={() => applyRedaction(checkedMatches)} disabled={!checkedMatches.length} danger label={`Redact All (${checkedMatches.length})`} />
              </div>
            </div>

            {overflowWarn > 0 && (
              <div style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)', borderRadius: '8px', padding: '8px 10px', fontSize: '11px', color: 'var(--text)' }}>
                Auto-fit applied; {overflowWarn} replacement(s) may still be tight for their original box. Check preview.
              </div>
            )}
            {statusMsg && <p style={{ fontSize: '11px', color: 'var(--brand)', margin: 0 }}>{statusMsg}</p>}
            {errMsg && <p style={{ fontSize: '11px', color: 'var(--red)', margin: 0 }}>{errMsg}</p>}

            <button
              onClick={handleDownload}
              disabled={!doc}
              style={{
                width: '100%', height: '42px', flexShrink: 0,
                marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                borderRadius: '6px', border: 'none', background: 'var(--brand)', color: 'var(--ink-on-accent)',
                fontSize: '13px', fontWeight: 700, cursor: 'pointer',
              }}
            >
              <Download size={14} /> Download PDF
            </button>
          </div>

          {/* ═══ Panel 2: Page-Grouped Results (250px) ═══ */}
          <div style={{
            width: '250px', flexShrink: 0, borderRight: '1px solid var(--border)',
            display: 'flex', flexDirection: 'column', background: 'var(--bg)',
          }}>
            <div style={{
              padding: '10px 12px', borderBottom: '1px solid var(--border)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px',
            }}>
              <span style={{ fontWeight: 700, color: 'var(--text)' }}>
                Results ({matches.length})
              </span>
              {matches.length > 0 && (
                <button
                  onClick={toggleAllChecked}
                  style={{ background: 'none', border: 'none', color: 'var(--brand)', fontSize: '11px', cursor: 'pointer', padding: 0 }}
                >
                  {checkedMatches.length === matches.length ? 'Uncheck all' : 'Check all'}
                </button>
              )}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '8px' }}>
              {!query ? (
                <p style={{ fontSize: '12px', color: 'var(--text3)', textAlign: 'center', marginTop: '24px' }}>
                  Enter a search term to see matches.
                </p>
              ) : matches.length === 0 ? (
                <p style={{ fontSize: '12px', color: 'var(--text3)', textAlign: 'center', marginTop: '24px' }}>
                  No matches found.
                </p>
              ) : (
                groupedMatches.map(([pageIdx, items]) => {
                  const pageColor = DOC_COLORS[pageIdx % DOC_COLORS.length]
                  return (
                  <div key={pageIdx} style={{ marginBottom: '12px', borderTop: `2px solid ${pageColor}`, paddingTop: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px 4px' }}>
                      <span style={{
                        fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em',
                        color: pageColor, display: 'inline-flex', alignItems: 'center', gap: '5px',
                      }}>
                        <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: pageColor, display: 'inline-block' }} />
                        Page {pageIdx + 1}
                      </span>
                      <span style={{ fontSize: '10px', fontWeight: 600, color: 'var(--text3)' }}>{items.length}</span>
                    </div>
                    {items.map((m) => {
                      const isActive = m.flatIdx === activeMatchIdx
                      const isChecked = !uncheckedIds.has(m.id)
                      return (
                        <div
                          key={m.id}
                          onClick={() => jumpToMatch(m.flatIdx)}
                          style={{
                            display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '6px',
                            borderRadius: '6px', cursor: 'pointer', fontSize: '11px', marginBottom: '2px',
                            background: isActive ? 'var(--bg3)' : 'transparent',
                            border: isActive ? '1px solid var(--brand)' : '1px solid transparent',
                            borderLeft: isActive ? `3px solid ${pageColor}` : '1px solid transparent',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleMatchChecked(m.id)}
                            onClick={(e) => e.stopPropagation()}
                            style={{ marginTop: '2px', cursor: 'pointer' }}
                          />
                          <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--text)' }}>
                            <span style={{ color: 'var(--text3)' }}>{m.before}</span>
                            <mark style={{ background: 'var(--tint-gold)', color: 'var(--text)', fontWeight: 600, borderRadius: '2px', padding: '0 2px' }}>{m.match}</mark>
                            <span style={{ color: 'var(--text3)' }}>{m.after}</span>
                            {m.locked && (
                              <div title={m.lockReason || 'Locked'} style={{ fontSize: '10px', color: 'var(--gold)', marginTop: '2px', whiteSpace: 'normal', lineHeight: 1.25 }}>
                                Locked{isActive && m.lockReason ? `: ${m.lockReason}` : ''}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  )
                })
              )}
            </div>
          </div>

          {/* ═══ Panel 3: Live Preview + Action Bar ═══ */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--bg3)' }}>
            {/* Top preview toolbar */}
            <div style={{
              height: '46px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 14px', fontSize: '12px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  onClick={() => setActivePage((p) => Math.max(0, p - 1))}
                  disabled={activePage <= 0}
                  style={navBtnStyle(activePage <= 0)}
                >
                  <ChevronLeft size={14} />
                </button>
                <span style={{ color: 'var(--text)', fontWeight: 600 }}>Page {activePage + 1} / {doc?.pages?.length || 1}</span>
                <button
                  onClick={() => setActivePage((p) => Math.min((doc?.pages?.length || 1) - 1, p + 1))}
                  disabled={!doc || activePage >= doc.pages.length - 1}
                  style={navBtnStyle(!doc || activePage >= doc.pages.length - 1)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>

              {matches.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button aria-label="Previous match" onClick={() => jumpToMatch(activeMatchIdx - 1)} style={navBtnStyle(false)}><ChevronLeft size={14} /></button>
                  <span style={{ color: 'var(--text)', fontWeight: 600 }}>{activeMatchIdx + 1} / {matches.length}</span>
                  <button aria-label="Next match" onClick={() => jumpToMatch(activeMatchIdx + 1)} style={navBtnStyle(false)}><ChevronRight size={14} /></button>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))} style={navBtnStyle(false)}>
                  <ZoomOut size={14} />
                </button>
                <span style={{ color: 'var(--text3)', minWidth: '40px', textAlign: 'center', fontWeight: 600 }}>{Math.round(zoom * 100)}%</span>
                <button onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.15).toFixed(2)))} style={navBtnStyle(false)}>
                  <ZoomIn size={14} />
                </button>
              </div>
            </div>

            {/* Scrollable page canvas + match highlight overlays */}
            <div style={{ flex: 1, overflow: 'auto', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '20px' }}>
              <div style={{ position: 'relative', display: 'inline-block', boxShadow: 'var(--shadow-page)', background: 'var(--paper)' }}>
                <canvas
                  aria-label={`PDF page ${activePage + 1}`}
                  ref={canvasRef}
                  style={{
                    display: 'block',
                    width: `${pageBox.width * zoom}px`,
                    height: `${pageBox.height * zoom}px`,
                  }}
                />
                {pageMatches.map((m) => {
                  const isCurrent = activeMatch?.id === m.id
                  const leftPct = (m.rect.x / pageBox.width) * 100
                  const topPct = ((pageBox.height - (m.rect.y + m.rect.h)) / pageBox.height) * 100
                  const widthPct = (m.rect.w / pageBox.width) * 100
                  const heightPct = (m.rect.h / pageBox.height) * 100
                  return (
                    <div
                      key={m.id}
                      style={{
                        position: 'absolute',
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        background: isCurrent ? 'rgba(255, 115, 0, 0.48)' : 'rgba(255, 213, 0, 0.35)',
                        border: isCurrent ? '2px solid var(--brand)' : '1px solid var(--tint-gold-border)',
                        borderRadius: '2px',
                        pointerEvents: 'none',
                      }}
                    />
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const navBtnStyle = (disabled) => ({
  width: '32px', height: '32px', borderRadius: '6px',
  border: '1px solid var(--border)', background: 'var(--bg3)', color: 'var(--text)',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1,
})

function ActionBtn({ onClick, disabled, label, icon, primary, danger }) {
  const bg = primary ? 'var(--brand)' : danger ? '#dc2626' : 'var(--bg)'
  const color = (primary || danger) ? '#fff' : 'var(--text)'
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        width: '100%', height: '38px',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
        padding: '0 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 600,
        border: (primary || danger) ? 'none' : '1px solid var(--border)',
        background: bg, color, opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {icon}
      {label}
    </button>
  )
}
