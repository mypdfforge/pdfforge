import { FAMILY_META } from './core/fonts.ts'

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

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0 }

/** Dominant interior background and top-contrast ink colour, sampled inside rect (falls back to perimeter if needed). */
export function sampleBackground(canvas, rect, page, zoom) {
  try {
    if (!canvas?.width || !canvas?.height) return { color: [1, 1, 1], uniform: false, fg: null }
    const ctx = canvas.getContext('2d', { willReadFrequently: true }), k = canvas.width / (page.width * zoom)
    const L = (rect.x - page.x0) * zoom * k, T = (page.y0 + page.height - (rect.y + rect.h)) * zoom * k, W = rect.w * zoom * k, H = rect.h * zoom * k
    const ix0 = Math.max(0, Math.floor(L)), iy0 = Math.max(0, Math.floor(T))
    const iw = Math.max(1, Math.min(canvas.width - ix0, Math.ceil(L + W) - ix0))
    const ih = Math.max(1, Math.min(canvas.height - iy0, Math.ceil(T + H) - iy0))
    const data = ctx.getImageData(ix0, iy0, iw, ih).data
    const stride = Math.max(1, Math.floor((iw * ih) / 600)), samples = [], buckets = new Map()
    for (let p = 0; p < iw * ih; p += stride) {
      const o = p * 4, r = data[o], g = data[o + 1], b = data[o + 2]
      samples.push([r, g, b])
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      buckets.set(key, (buckets.get(key) ?? 0) + 1)
    }
    const topKey = [...buckets.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
    const cr = ((topKey >> 8) & 15) * 16 + 8, cg = ((topKey >> 4) & 15) * 16 + 8, cb = (topKey & 15) * 16 + 8
    const bgPx = samples.filter(([r, g, b]) => Math.max(Math.abs(r - cr), Math.abs(g - cg), Math.abs(b - cb)) <= 18)
    const bgSrc = bgPx.length ? bgPx : samples
    const bg255 = [0, 1, 2].map((i) => med(bgSrc.map((p) => p[i])))

    const ink = [], nonInk = []
    for (const [r, g, b] of samples) {
      const dist = Math.abs(r - bg255[0]) + Math.abs(g - bg255[1]) + Math.abs(b - bg255[2])
      if (dist > 24) ink.push({ r, g, b, dist })
      else nonInk.push([r, g, b])
    }
    let fg = null
    if (ink.length) {
      ink.sort((a, b) => b.dist - a.dist)
      const top = ink.slice(0, Math.max(1, Math.min(30, Math.ceil(ink.length * 0.2))))
      fg = [med(top.map((p) => p.r)) / 255, med(top.map((p) => p.g)) / 255, med(top.map((p) => p.b)) / 255]
    }
    const uniform = nonInk.length > 0 && bgPx.length / Math.max(1, nonInk.length) >= 0.75
    return { color: bg255.map((v) => v / 255), uniform, fg }
  } catch { return { color: [1, 1, 1], uniform: false, fg: null } }
}
