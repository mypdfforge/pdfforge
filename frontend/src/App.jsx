import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react'
import LandingPage from './pages/LandingPage'
import Sidebar from './components/Sidebar'
import CommandPalette from './components/CommandPalette'
import FileHistory from './components/FileHistory'
import { APP_NAME, toolById } from './utils/tools'
import './index.css'

// Heavy tool pages load on demand.
const STANDALONE = {
  editor:    lazy(() => import('./pages/EditorPage')),
  stamp:     lazy(() => import('./pages/StampToolPage')),
  watermark: lazy(() => import('./pages/WatermarkToolPage')),
  pagenums:  lazy(() => import('./pages/PageNumberToolPage')),
  crop:      lazy(() => import('./pages/CropToolPage')),
  rotate:    lazy(() => import('./pages/RotateToolPage')),
  organize:  lazy(() => import('./pages/OrganizePDFPage')),
  sign:      lazy(() => import('./pages/SignPDFPage')),
  // PaddleOCR engine (100% in-browser)
  ocr:       lazy(() => import('./pages/OCRToolPage')),
  redact:    lazy(() => import('./pages/RedactToolPage')),
  findreplace: lazy(() => import('./pages/FindReplaceToolPage')),
  'html-to-pdf': lazy(() => import('./pages/HtmlToPdfPage')),
  'pdf-to-pptx': lazy(() => import('./features/pdf-to-pptx/ui/PdfToPptxTool')),
}
const GenericTool = lazy(() => import('./pages/ToolPage'))
const LegalPage = lazy(() => import('./pages/LegalPage'))
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'))

const LEGAL_TITLES = { privacy: 'Privacy Policy', terms: 'Terms & Conditions' }

class PageErrorBoundary extends React.Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  componentDidUpdate(prev) { if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null }) }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" style={{ padding: 40, color: 'var(--text2)' }}>
        <p style={{ fontWeight: 600, marginBottom: 8 }}>Something went wrong loading this page.</p>
        <button type="button" onClick={this.props.onGoHome} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text)', cursor: 'pointer' }}>Back to Home</button>
      </div>
    )
  }
}
const THEME_KEY = 'pdfforge-theme'
const idFromHash = () => {
  const path = window.location.pathname
  if (path !== '/' && path !== '/index.html') return '404'
  const id = window.location.hash.replace(/^#\/?/, '')
  if (!id || id.startsWith('lp-')) return null
  return (id === 'workspace' || toolById(id) || LEGAL_TITLES[id]) ? id : '404'
}

export default function App() {
  const [toolId,       setToolId]       = useState(idFromHash)
  const [dark,         setDark]         = useState(() => document.documentElement.getAttribute('data-theme') === 'dark')
  const [collapsed,    setCollapsed]    = useState(() => !!idFromHash())
  const [drawer,       setDrawer]       = useState(false)
  const [palette,      setPalette]      = useState(false)
  const [history,      setHistory]      = useState(false)
  // Files chosen on the home page, carried into the tool the user picks.
  const [pendingFiles, setPendingFiles] = useState(null)

  // Browser back/forward and refresh work because the tool lives in the URL hash.
  useEffect(() => {
    const h = () => { setToolId(idFromHash()); setDrawer(false) }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])

  useEffect(() => {
    setCollapsed(!!toolId && toolId !== 'workspace')
    document.title = toolId === '404'
      ? `Page not found: ${APP_NAME}`
      : LEGAL_TITLES[toolId]
        ? `${LEGAL_TITLES[toolId]}: ${APP_NAME}`
        : toolId === 'workspace'
          ? `Workspace: ${APP_NAME}`
          : toolId
            ? `${toolById(toolId)?.label ?? toolId}: ${APP_NAME}`
            : `${APP_NAME}: PDF tools that run in your browser`
  }, [toolId])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light')
  }, [dark])

  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(p => !p) }
      if (e.key === 'Escape') setDrawer(false)
    }
    const openMenu   = () => setDrawer(true)
    const openSearch = () => setPalette(true)
    window.addEventListener('keydown', key)
    window.addEventListener('pdfforge:menu', openMenu)
    window.addEventListener('pdfforge:search', openSearch)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('pdfforge:menu', openMenu)
      window.removeEventListener('pdfforge:search', openSearch)
    }
  }, [])

  const toggleTheme = () => setDark(d => {
    try { localStorage.setItem(THEME_KEY, d ? 'light' : 'dark') } catch {}
    return !d
  })

  // handleTool keeps the (id, category, files) signature SmartUpload/ToolPage already call.
  const go = useCallback((id, _category, files) => {
    setPendingFiles(files || null)
    if (window.location.pathname !== '/') window.history.replaceState(null, '', '/')
    window.location.hash = id ? `/${id}` : '/'
    setToolId(id || null)
    setDrawer(false)
  }, [])

  const goHome = () => go(null)
  const shared = { dark, onToggleTheme: toggleTheme, onGoHome: goHome, onBack: goHome }
  const fileProps = pendingFiles ? { initialFiles: pendingFiles } : {}
  const Page = toolId && STANDALONE[toolId]

  if (!toolId || toolId === 'workspace') {
    return (
      <>
        <LandingPage
          onNavigate={go}
          onSearch={() => setPalette(true)}
          onHistory={() => setHistory(true)}
          dark={dark}
          onToggleTheme={toggleTheme}
        />
        {palette && <CommandPalette onClose={() => setPalette(false)} onSelect={id => go(id)}/>}
        {history && <FileHistory onClose={() => setHistory(false)}/>}
      </>
    )
  }

  return (
    <div className={`app${collapsed ? ' collapsed' : ''}${drawer ? ' drawer-open' : ''}`}>
      <Sidebar current={toolId} collapsed={collapsed} onToggle={() => setCollapsed(c => !c)}
        onNavigate={go} onSearch={() => { setDrawer(false); setPalette(true) }}
        onHistory={() => { setDrawer(false); setHistory(true) }}
        onClose={() => setDrawer(false)}
        dark={dark} onToggleTheme={toggleTheme}/>
      <div className="scrim" onClick={() => setDrawer(false)}/>
      <main className="main" id="main">
        <PageErrorBoundary resetKey={toolId} onGoHome={goHome}>
          <Suspense fallback={<p role="status" style={{ padding:40, color:'var(--text3)' }}>Loading…</p>}>
            {toolId === '404' ? <NotFoundPage onGoHome={goHome}/>
             : LEGAL_TITLES[toolId] ? <LegalPage page={toolId} onNavigate={go} {...shared}/>
             : Page  ? <Page {...shared} {...fileProps}/>
             : <GenericTool key={toolId} toolId={toolId} onSelectTool={go} {...shared} {...fileProps}/>}
          </Suspense>
        </PageErrorBoundary>
      </main>
      {palette && <CommandPalette onClose={() => setPalette(false)} onSelect={id => go(id)}/>}
      {history && <FileHistory onClose={() => setHistory(false)}/>}
    </div>
  )
}
