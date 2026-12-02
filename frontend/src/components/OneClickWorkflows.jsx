/**
 * OneClickWorkflows.jsx
 * Bundled action workflows shown as large CTA buttons on the homepage.
 */
import React, { useState } from 'react'
import { Mail, Target, RefreshCw, PenTool, Zap } from 'lucide-react'

const WORKFLOWS = [
  {
    id:      'workflow-email',
    Icon:    Mail,
    label:   'Prepare for Email',
    desc:    'Compress and clean metadata for a smaller email attachment',
    steps:   ['Compress PDF', 'Strip metadata', 'Optimize for email'],
    toolIds: ['compress'],
  },
  {
    id:      'workflow-resume',
    Icon:    Target,
    label:   'Make Resume ATS Ready',
    desc:    'Analyze keywords and optimize formatting for applicant tracking systems',
    steps:   ['AI analysis', 'Keyword suggestions', 'ATS score check'],
    toolIds: ['editor'],
    hot:     true,
  },
  {
    id:      'workflow-convert',
    Icon:    RefreshCw,
    label:   'Convert & Compress',
    desc:    'Convert your file to PDF then reduce size, ready to share',
    steps:   ['Convert to PDF', 'Compress output', 'Download'],
    toolIds: ['word-to-pdf', 'compress'],
  },
  {
    id:      'workflow-sign',
    Icon:    PenTool,
    label:   'Sign & Send',
    desc:    'Add your signature, stamp, and protect with a password',
    steps:   ['Add signature', 'Stamp document', 'Password protect'],
    toolIds: ['sign'],
  },
]

export default function OneClickWorkflows({ onSelectTool }) {
  return (
    <div style={{ marginBottom: '48px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '20px' }}>
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: '6px',
          fontSize: '12px', fontWeight: 600, color: 'var(--brand)',
          background: 'var(--tint-brand)', border: '1px solid var(--spotlight-border)',
          borderRadius: '999px', padding: '4px 12px',
        }}>
          <Zap size={12} aria-hidden="true" />
          One-Click Workflows
        </span>
        <div style={{ flex: 1, height: '1px', background: 'var(--border)' }} />
      </div>

      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill,minmax(240px,1fr))',
        gap: '12px',
      }}>
        {WORKFLOWS.map(wf => (
          <WorkflowCard key={wf.id} wf={wf} onSelect={onSelectTool} />
        ))}
      </div>
    </div>
  )
}

function WorkflowCard({ wf, onSelect }) {
  const [hov, setHov] = useState(false)
  const Icon = wf.Icon

  return (
    <button
      type="button"
      onClick={() => onSelect(wf.toolIds[0], null)}
      onMouseEnter={() => setHov(true)}
      onMouseLeave={() => setHov(false)}
      style={{
        borderRadius:  'var(--radius-lg)',
        padding:       '20px',
        cursor:        'pointer',
        background:    hov ? 'var(--bg3)' : 'var(--bg2)',
        border:        `1px solid ${hov ? 'var(--border2)' : 'var(--border)'}`,
        transition:    'border-color 0.15s, background 0.15s, transform 0.15s, box-shadow 0.15s',
        transform:     hov ? 'translateY(-2px)' : 'none',
        boxShadow:     hov ? 'var(--shadow-lg)' : 'var(--shadow)',
        position:      'relative',
        textAlign:     'left',
        fontFamily:    'inherit',
      }}
    >
      {wf.hot && (
        <div style={{
          position: 'absolute', top: '12px', right: '12px',
          fontSize: '11px', fontWeight: 600, color: 'var(--ink-on-accent)',
          background: 'var(--accent)',
          padding: '2px 8px', borderRadius: '999px',
        }}>Popular</div>
      )}

      <div style={{
        width: 36, height: 36, borderRadius: 'var(--radius)',
        background: 'var(--bg3)', border: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--brand)', marginBottom: '12px',
      }}>
        <Icon size={18} aria-hidden="true" />
      </div>
      <h3 style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text)', marginBottom: '6px' }}>
        {wf.label}
      </h3>
      <p style={{ fontSize: '12px', color: 'var(--text3)', lineHeight: 1.6, marginBottom: '14px' }}>
        {wf.desc}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
        {wf.steps.map((step, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{
              width: '16px', height: '16px', borderRadius: '50%', flexShrink: 0,
              background: 'var(--tint-brand)',
              border: '1px solid var(--spotlight-border)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '10px', fontWeight: 700, color: 'var(--brand)',
            }}>{i + 1}</div>
            <span style={{ fontSize: '11px', color: 'var(--text2)' }}>{step}</span>
          </div>
        ))}
      </div>
    </button>
  )
}
