import { Upload } from 'lucide-react'

/** Shared centered empty-state drop zone used across all PDF tools. */
export default function DropZone({
  getRootProps,
  getInputProps,
  isDragActive,
  icon,
  title = 'Drop your PDF here',
  subtitle = 'or click to browse',
  activeTitle = 'Drop it!',
  errors,
  children,
}) {
  const errList = Array.isArray(errors) ? errors.filter(Boolean) : errors ? [errors] : []
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px' }}>
      <div style={{ maxWidth: '460px', width: '100%', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div
          {...getRootProps()}
          style={{
            background: isDragActive ? 'rgba(249,115,22,0.08)' : 'var(--bg2)',
            border: `2px dashed ${isDragActive ? 'var(--brand)' : 'var(--border)'}`,
            borderRadius: '16px',
            padding: '56px 40px',
            textAlign: 'center',
            cursor: 'pointer',
            transition: 'all 0.15s',
          }}
        >
          <input {...getInputProps()} />
          <div style={{
            width: '48px', height: '48px', borderRadius: '14px',
            background: 'var(--bg3)', border: '1px solid var(--border)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            margin: '0 auto 14px', color: 'var(--brand)',
          }}>
            {icon || <Upload size={22} aria-hidden="true" />}
          </div>
          <p style={{ color: 'var(--text)', fontWeight: 600, fontSize: '15px', marginBottom: '7px' }}>
            {isDragActive ? activeTitle : title}
          </p>
          {!isDragActive && subtitle && (
            <p style={{ color: 'var(--text3)', fontSize: '12px' }}>{subtitle}</p>
          )}
        </div>
        {errList.length > 0 && (
          <div style={{ fontSize: '12px', color: 'var(--red)', textAlign: 'center' }}>
            {errList.map((m, i) => <div key={i}>{m}</div>)}
          </div>
        )}
        {children}
      </div>
    </div>
  )
}
