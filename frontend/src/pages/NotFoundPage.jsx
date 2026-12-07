import React from 'react'
import TopBar from '../components/TopBar'

export default function NotFoundPage({ onGoHome }) {
  return (
    <>
      <TopBar title="Page not found" onBack={onGoHome} />
      <div className="home" style={{ maxWidth: 520, textAlign: 'center', paddingTop: 72 }}>
        <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--brand)', letterSpacing: '0.06em', marginBottom: 8 }}>404</p>
        <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--text)', marginBottom: 10 }}>Page not found</h1>
        <p style={{ fontSize: 14, color: 'var(--text3)', lineHeight: 1.6, marginBottom: 24 }}>
          That tool or page doesn&apos;t exist. Head back to the workspace to pick a PDF tool.
        </p>
        <button className="btn btn-primary" onClick={onGoHome}>Back to tools</button>
      </div>
    </>
  )
}
