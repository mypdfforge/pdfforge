import { FAMILY_META } from './core/fonts.ts'
import { sampleBoxColors } from '../utils/colorSample.js'

export const hex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')
export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
export const FONT_CSS = Object.fromEntries(FAMILY_META.map((m) => [m.id, m.css]))
export const FAMILIES = FAMILY_META.map((m) => [m.id, m.label])
export const ago = (t) => { const s = Math.floor((Date.now() - t) / 1000); if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`; return new Date(t).toLocaleDateString() }
export const mb = (n) => (n / 1048576).toFixed(n > 1048576 * 10 ? 0 : 1) + ' MB'
export const canCoverLocked = (reason) => !!reason && /form|pattern|unsupported|invisible|ocr/i.test(reason)

export async function readImageFile(file) {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise((res, rej) => {
      const el = new Image()
      el.onload = () => res(el)
      el.onerror = () => rej(new Error('Could not decode this image file.'))
      el.src = url
    })
    const w = img.naturalWidth || 200, h = img.naturalHeight || 200
    if (file.type === 'image/png' || file.type === 'image/jpeg') {
      return { mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()), w, h }
    }
    const cv = document.createElement('canvas')
    cv.width = w; cv.height = h
    cv.getContext('2d').drawImage(img, 0, 0, w, h)
    const blob = await new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('Could not convert image to PNG.'))), 'image/png'))
    return { mime: 'image/png', bytes: new Uint8Array(await blob.arrayBuffer()), w, h }
  } finally { URL.revokeObjectURL(url) }
}

/** Dominant interior/perimeter background and top-contrast ink colour, sampled inside/around rect. */
export function sampleBackground(canvas, rect, page, zoom) {
  try {
    if (!canvas?.width || !canvas?.height) return { color: [1, 1, 1], uniform: false, fg: null }
    const ctx = canvas.getContext('2d', { willReadFrequently: true }), k = canvas.width / (page.width * zoom)
    const L = (rect.x - page.x0) * zoom * k, T = (page.y0 + page.height - (rect.y + rect.h)) * zoom * k, W = rect.w * zoom * k, H = rect.h * zoom * k
    const { bg, fg, uniform } = sampleBoxColors(ctx, canvas.width, canvas.height, L, T, L + W, T + H)
    return { color: bg, uniform, fg }
  } catch { return { color: [1, 1, 1], uniform: false, fg: null } }
}
