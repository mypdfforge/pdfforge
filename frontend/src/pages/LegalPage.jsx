import React from 'react'
import TopBar from '../components/TopBar'
import { APP_NAME } from '../utils/tools'

const LAST_UPDATED = 'December 2, 2026'

export default function LegalPage({ page, onGoHome, onNavigate }) {
  const isPrivacy = page === 'privacy'
  const title = isPrivacy ? 'Privacy Policy' : 'Terms & Conditions'

  return (
    <>
      <TopBar title={title} onBack={onGoHome} />
      <div className="home" style={{ maxWidth: 740, lineHeight: 1.7, color: 'var(--text2)' }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>{title}</h1>
        <p style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 24 }}>
          Last updated: {LAST_UPDATED}
        </p>

        {isPrivacy ? (
          <>
            <Section title="1. How your files are processed">
              Most tools in {APP_NAME} run 100% locally in your browser using WebAssembly and JavaScript.
              For those browser-only tools, your files never leave your device.
            </Section>
            <Section title="2. Server-assisted tools">
              A few heavy conversion tools send your file to the {APP_NAME} server for processing.
              Uploaded files are processed in temporary session storage and deleted automatically once processing completes.
            </Section>
            <Section title="3. Browser storage & cookies">
              {APP_NAME} stores your theme preference and optional recent-file history locally in your browser
              (<code style={{ fontSize: 12 }}>localStorage</code> / <code style={{ fontSize: 12 }}>IndexedDB</code>).
              We do not use advertising or cross-site tracking cookies.
            </Section>
            <Section title="4. Your choices">
              You can clear recent-file history or browser storage at any time from your browser settings.
            </Section>
          </>
        ) : (
          <>
            <Section title="1. Acceptance of terms">
              By using {APP_NAME}, you agree to these Terms & Conditions. If you do not agree, please do not use the service.
            </Section>
            <Section title="2. Acceptable use">
              You are responsible for the documents you process and must have the legal right to view, edit, or convert them.
              Do not use {APP_NAME} to process unlawful content or attempt to disrupt or abuse the service.
            </Section>
            <Section title="3. No warranty">
              {APP_NAME} is provided &ldquo;as is&rdquo; without warranties of any kind. Always keep backups of important
              documents and verify converted or redacted output before sharing.
            </Section>
            <Section title="4. Limitation of liability">
              To the maximum extent permitted by law, {APP_NAME} and its maintainers are not liable for any data loss,
              formatting issues, or damages arising from use of the tools.
            </Section>
          </>
        )}

        <div style={{ marginTop: 32, paddingTop: 16, borderTop: '1px solid var(--border)', display: 'flex', gap: 16, fontSize: 13 }}>
          <button
            className="btn btn-ghost"
            onClick={() => onNavigate(isPrivacy ? 'terms' : 'privacy')}
          >
            Read {isPrivacy ? 'Terms & Conditions' : 'Privacy Policy'}
          </button>
          <button className="btn btn-primary" onClick={onGoHome}>
            Back to tools
          </button>
        </div>
      </div>
    </>
  )
}

function Section({ title, children }) {
  return (
    <section style={{ marginBottom: 20 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>{title}</h2>
      <p style={{ fontSize: 14 }}>{children}</p>
    </section>
  )
}
