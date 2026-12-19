import React, { useState } from 'react'
import { Sun, Moon, Search, Clock, LayoutGrid, List, ShieldCheck, Server } from 'lucide-react'
import SmartUpload from '../components/SmartUpload'
import { APP_NAME, TOOLS, CATEGORIES } from '../utils/tools'
import './landing.css'

export default function LandingPage({ onNavigate, onSearch, onHistory, dark, onToggleTheme }) {
  const [cat, setCat] = useState('all')
  const [q, setQ] = useState('')
  const [list, setList] = useState(false)
  const [browserOnly, setBrowserOnly] = useState(false)
  const [uploadedFiles, setUploadedFiles] = useState([])
  const hasFiles = uploadedFiles.length > 0

  const nBrowser = TOOLS.filter(t => t.runs === 'browser').length
  const s = q.trim().toLowerCase()
  const shown = TOOLS.filter(t =>
    (cat === 'all' || t.category === cat) &&
    (!browserOnly || t.runs === 'browser') &&
    (!s || (t.label + ' ' + t.desc).toLowerCase().includes(s))
  )

  return (
    <div className="lp">
      <nav className="lp-nav">
        <div className="lp-wrap">
          <a
            className="lp-logo"
            href="#/"
            onClick={e => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
          >
            <img src="/favicon.svg" alt="" width={30} height={30} aria-hidden="true" />{APP_NAME}
          </a>

          <ul>
            <li><a href="#lp-editor">Editor</a></li>
            <li><a href="#lp-tools">All {TOOLS.length} Tools</a></li>
            <li><a href="#lp-trust">Privacy</a></li>
            <li><a href="#lp-faq">FAQ</a></li>
          </ul>

          <div className="lp-nav-actions">
            <button type="button" className="lp-icon-btn" onClick={onSearch} title="Search tools (Ctrl+K)">
              <Search size={15} />
              <span className="hide-sm">Search</span>
              <span className="lp-kbd hide-sm">Ctrl K</span>
            </button>
            <button type="button" className="lp-icon-btn" onClick={onHistory} title="Recent files">
              <Clock size={15} />
              <span className="hide-sm">Recent</span>
            </button>
            <button
              type="button"
              className="lp-icon-btn"
              onClick={onToggleTheme}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              title={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {dark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
            <button type="button" className="lp-btn sm" onClick={() => onNavigate('editor')}>
              Resume Editor
            </button>
          </div>
        </div>
      </nav>

      {/* Hero: Instant Dropzone + DevTools Network Proof */}
      <header className={`lp-hero${hasFiles ? ' has-files' : ''}`} id="lp-top">
        <div className="lp-wrap">
          <div>
            <h1>Your PDFs stay on your <mark>machine.</mark></h1>
            <p className="lp-hero-lead">
              The PDF workspace that runs in your browser. Drop a file below to start, or pick any of the {TOOLS.length} tools.
            </p>
            <div className="lp-hero-drop">
              <SmartUpload
                onSelectTool={onNavigate}
                onFilesReady={setUploadedFiles}
                brutalist
              />
            </div>
          </div>

          <div className="lp-proof">
            <div className="lp-sticker">0 uploads</div>
            <div className="lp-devtools mono" role="img" aria-label="Browser network panel showing your PDF files were not sent anywhere">
              <div className="lp-dt-tabs">
                <span>Elements</span>
                <span className="on">Network</span>
                <span>Console</span>
                <i>You can verify this yourself</i>
              </div>
              <div className="lp-dt-row head"><span>Name</span><span>Status</span><span>Size</span></div>
              <div className="lp-dt-row"><span>app.js</span><span>200</span><span>184 kB</span></div>
              <div className="lp-dt-row"><span>fonts.woff2</span><span>200</span><span>42 kB</span></div>
              <div className="lp-dt-row dead"><span>resume-final.pdf</span><span>not sent</span><span>0 B</span></div>
              <div className="lp-dt-row dead"><span>bank-statement.pdf</span><span>not sent</span><span>0 B</span></div>
              <div className="lp-dt-total">0 bytes of your files uploaded</div>
              <div className="lp-dt-foot">Open DevTools on any local tool and watch this tab stay quiet.</div>
            </div>
          </div>
        </div>
      </header>

      {/* Flagship Orange Resume & PDF Editor */}
      <section className="lp-editor" id="lp-editor">
        <div className="lp-wrap">
          <div>
            <h2>The resume &amp; PDF editor</h2>
            <ul>
              <li>Edit text right on the page</li>
              <li>Keeps original fonts, colors and layout</li>
              <li>Design Lock and Document Reflow</li>
              <li>Undo, redo and Format Painter</li>
              <li>Local autosave in your browser</li>
            </ul>
            <div style={{ marginTop: 24 }}>
              <button
                type="button"
                className="lp-btn"
                style={{ background: '#141414', color: '#fff', boxShadow: '5px 5px 0 #d4f53c' }}
                onClick={() => onNavigate('editor')}
              >
                Open Resume Editor →
              </button>
            </div>
          </div>

          <div className="lp-mock" role="img" aria-label="Editor showing a resume with one line being edited">
            <div className="lp-mock-bar">
              <span>Design Lock</span><span>Reflow</span><span>Format Painter</span><span>Undo</span><span>Redo</span>
            </div>
            <div className="lp-page">
              <b>John Doe</b>
              <div className="ln" style={{ width: '45%' }} />
              <div className="lp-edit">
                <em>Original font · Locked</em>
                Senior Developer, led platform migration
              </div>
              <div className="ln" />
              <div className="ln" style={{ width: '80%' }} />
              <div className="ln" style={{ width: '90%' }} />
            </div>
            <div className="lp-sticker">Keeps your fonts!</div>
          </div>
        </div>
      </section>

      {/* All 33 Tools — Interactive Workspace Grid */}
      <section id="lp-tools">
        <div className="lp-wrap">
          <h2>All {TOOLS.length} tools</h2>
          <p className="sub">{nBrowser} of {TOOLS.length} tools run 100% locally in your browser with zero uploads.</p>

          <div className="lp-filter-bar">
            <div className="lp-seg" role="group" aria-label="Filter by category">
              {CATEGORIES.map(c => (
                <button
                  type="button"
                  key={c.id}
                  aria-pressed={cat === c.id}
                  onClick={() => setCat(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="lp-icon-btn"
              aria-pressed={browserOnly}
              onClick={() => setBrowserOnly(b => !b)}
              style={browserOnly ? { background: 'var(--lime)', color: '#141414' } : undefined}
            >
              <ShieldCheck size={14} /> Browser only
            </button>

            <label className="lp-search-wrap">
              <Search size={14} style={{ position: 'absolute', left: 10, top: 11, pointerEvents: 'none', opacity: 0.6 }} />
              <input
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="Filter tools…"
                aria-label="Filter tools"
              />
            </label>

            <div className="lp-seg" role="group" aria-label="Layout">
              <button type="button" aria-pressed={!list} aria-label="Grid view" onClick={() => setList(false)}>
                <LayoutGrid size={14} />
              </button>
              <button type="button" aria-pressed={list} aria-label="List view" onClick={() => setList(true)}>
                <List size={14} />
              </button>
            </div>
          </div>

          {shown.length === 0 ? (
            <p className="sub" style={{ padding: '32px 0' }}>No tools found matching "{q}".</p>
          ) : (
            <div className={`lp-tools-grid${list ? ' list' : ''}`}>
              {shown.map(tool => {
                const isBrowser = tool.runs === 'browser'
                return (
                  <button
                    type="button"
                    key={tool.id}
                    className="lp-tool-card"
                    onClick={() => onNavigate(tool.id, tool.category, tool.sub !== 'to' && uploadedFiles.length ? uploadedFiles : undefined)}
                  >
                    <div>
                      <div className="lp-tool-top">
                        <tool.icon size={16} />
                        <span>{tool.label}</span>
                      </div>
                      <p className="lp-tool-desc" style={{ marginTop: 4 }}>{tool.desc}</p>
                    </div>
                    <span className="lp-tool-badge">
                      {isBrowser ? <ShieldCheck size={10} style={{ verticalAlign: 'middle', marginRight: 4 }} /> : <Server size={10} style={{ verticalAlign: 'middle', marginRight: 4 }} />}
                      {isBrowser ? 'Local' : 'Server'}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* Trust & Privacy */}
      <section id="lp-trust" style={{ paddingTop: 0 }}>
        <div className="lp-wrap">
          <h2>Why you can trust it</h2>
          <p className="sub">Most online PDF tools ask you to upload first. {APP_NAME} works the other way round.</p>
          <div className="lp-cards">
            <div className="lp-card">
              <div className="big">{nBrowser}/{TOOLS.length}</div>
              <h3>Tools run locally</h3>
              <p>Files are processed inside your browser tab, on your own device.</p>
            </div>
            <div className="lp-card">
              <div className="big">0</div>
              <h3>File uploads</h3>
              <p>Nothing to intercept, store or leak for local tools, because nothing is sent.</p>
            </div>
            <div className="lp-card">
              <div className="big">0</div>
              <h3>Accounts required</h3>
              <p>No sign-up walls, no watermarks, and no paywalls blocking your download.</p>
            </div>
          </div>

          <div className="lp-priv" style={{ marginTop: 24 }}>
            <div className="lp-card">
              <h3>On-device OCR &amp; Office WASM</h3>
              <p>Scanned pages and Word/Excel/PowerPoint conversions run locally in your browser.</p>
            </div>
            <div className="lp-card">
              <h3>Redact, scrub &amp; verify</h3>
              <p>Permanently remove sensitive text and hidden metadata. Open DevTools to verify zero uploads.</p>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="lp-faq" style={{ paddingTop: 0 }}>
        <div className="lp-wrap">
          <h2>Questions</h2>
          <div className="lp-faq" style={{ marginTop: 24 }}>
            <details>
              <summary>Are my files uploaded?</summary>
              <p>No — all {TOOLS.length} tools run in your browser with zero file uploads.</p>
            </details>
            <details>
              <summary>Do I need an account?</summary>
              <p>No. You can start straight away.</p>
            </details>
            <details>
              <summary>Will editing change my fonts?</summary>
              <p>The editor is built to keep original fonts, colors and layout.</p>
            </details>
            <details>
              <summary>Can I check your privacy claim?</summary>
              <p>Yes. Open DevTools, go to the Network tab and watch it while you use any local tool.</p>
            </details>
          </div>
        </div>
      </section>

      <div className="lp-final">
        <div className="lp-wrap">
          <h2>Try it on a real file.</h2>
          <a className="lp-btn" href="#lp-top" onClick={e => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>
            Drop a PDF above ↑
          </a>
        </div>
      </div>

      <footer className="lp-footer">
        <div className="lp-wrap">
          <span>© {APP_NAME}. Made for paranoid professionals.</span>
          <span>
            <a href="#/privacy" onClick={e => { e.preventDefault(); onNavigate('privacy') }}>Privacy</a>
            <a href="#/terms" onClick={e => { e.preventDefault(); onNavigate('terms') }}>Terms</a>
          </span>
        </div>
      </footer>
    </div>
  )
}
