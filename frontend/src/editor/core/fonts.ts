// Font mapping (original BaseFont -> exportable standard/custom family) and exact-width measurement.
import fontkit from '@pdf-lib/fontkit'

export type StandardFamily = 'Helvetica' | 'Times' | 'Courier'
export type CustomFamily =
  | 'Inter' | 'Roboto' | 'OpenSans' | 'Lato' | 'Poppins' | 'Montserrat' | 'Carlito'
  | 'Merriweather' | 'Lora' | 'EBGaramond' | 'PTSerif' | 'PlayfairDisplay' | 'Caladea'
  | 'RobotoMono'
export type Family = StandardFamily | CustomFamily
export type Fidelity = 'exact' | 'metric-compatible' | 'substituted'
export type FontInfo = {
  baseFont: string; subtype: string; embedded: boolean
  flags: number; weight: number; italicAngle: number
  bytes: 1 | 2; widths: number[] | null; firstChar: number; missingWidth: number
  cidWidths: Array<[number, number, number]> | null; dw: number
}
export type Mapped = { family: Family; bold: boolean; italic: boolean; fidelity: Fidelity; note: string | null }

export const FAMILY_META: Array<{ id: Family; label: string; css: string; fallback: StandardFamily }> = [
  { id: 'Helvetica', label: 'Sans (Helvetica)', css: "Helvetica, Arial, 'Liberation Sans', sans-serif", fallback: 'Helvetica' },
  { id: 'Inter', label: 'Inter', css: "'Inter', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'Roboto', label: 'Roboto', css: "'Roboto', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'OpenSans', label: 'Open Sans', css: "'Open Sans', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'Lato', label: 'Lato', css: "'Lato', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'Poppins', label: 'Poppins', css: "'Poppins', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'Montserrat', label: 'Montserrat', css: "'Montserrat', Helvetica, Arial, sans-serif", fallback: 'Helvetica' },
  { id: 'Carlito', label: 'Carlito (Calibri)', css: "'Carlito', Calibri, Helvetica, sans-serif", fallback: 'Helvetica' },
  { id: 'Times', label: 'Serif (Times)', css: "'Times New Roman', Times, 'Liberation Serif', serif", fallback: 'Times' },
  { id: 'Merriweather', label: 'Merriweather', css: "'Merriweather', Georgia, Times, serif", fallback: 'Times' },
  { id: 'Lora', label: 'Lora', css: "'Lora', Georgia, Times, serif", fallback: 'Times' },
  { id: 'EBGaramond', label: 'EB Garamond', css: "'EB Garamond', Garamond, Times, serif", fallback: 'Times' },
  { id: 'PTSerif', label: 'PT Serif', css: "'PT Serif', Times, serif", fallback: 'Times' },
  { id: 'PlayfairDisplay', label: 'Playfair Display', css: "'Playfair Display', Georgia, serif", fallback: 'Times' },
  { id: 'Caladea', label: 'Caladea (Cambria)', css: "'Caladea', Cambria, Times, serif", fallback: 'Times' },
  { id: 'Courier', label: 'Mono (Courier)', css: "'Courier New', Courier, 'Liberation Mono', monospace", fallback: 'Courier' },
  { id: 'RobotoMono', label: 'Roboto Mono', css: "'Roboto Mono', 'Courier New', monospace", fallback: 'Courier' },
]

export const FAMILY_LABEL = Object.fromEntries(FAMILY_META.map((m) => [m.id, m.label])) as Record<Family, string>
export const isStandardFamily = (f: string): f is StandardFamily => f === 'Helvetica' || f === 'Times' || f === 'Courier'
export const fallbackFamily = (f: Family): StandardFamily => FAMILY_META.find((m) => m.id === f)?.fallback ?? 'Helvetica'
export const stripSubset = (n: string) => n.replace(/^[A-Z]{6}\+/, '')

export function mapFont(info: FontInfo | null): Mapped {
  const raw = stripSubset(info?.baseFont ?? '')
  const n = raw.toLowerCase().replace(/[\s_]/g, '')
  const flags = info?.flags ?? 0
  const bold = /bold|black|heavy|semibold|demi/.test(n) || (info?.weight ?? 0) >= 600 || !!(flags & (1 << 18))
  const italic = /italic|oblique/.test(n) || !!(flags & 64) || (info?.italicAngle ?? 0) !== 0
  let family: Family, std = false
  if (/^(arial|helvetica)/.test(n)) { family = 'Helvetica'; std = true }
  else if (/^(timesnewroman|times)/.test(n)) { family = 'Times'; std = true }
  else if (/^(couriernew|courier)/.test(n)) { family = 'Courier'; std = true }
  else family = flags & 1 ? 'Courier' : /mono|consolas|menlo|courier/.test(n) ? 'Courier' : flags & 2 || /serif$|georgia|garamond|palatino|cambria|book|minion/.test(n) && !/sans/.test(n) ? 'Times' : 'Helvetica'
  if (std) {
    const exact = /^(helvetica|times-|times$|courier)/.test(n) && !/newroman|mt$/.test(n)
    return { family, bold, italic, fidelity: exact && !info?.embedded ? 'exact' : 'metric-compatible', note: null }
  }
  const label = raw || 'unknown font'
  return { family, bold, italic, fidelity: 'substituted', note: `Original font "${label}" cannot be reproduced for new text; using ${FAMILY_LABEL[family]}. Unedited text keeps its original font.` }
}

const variantSuffix = (bold: boolean, italic: boolean) =>
  bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Regular'

export const standardName = (f: Family, bold: boolean, italic: boolean) => {
  if (f === 'Helvetica') return bold ? (italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : italic ? 'Helvetica-Oblique' : 'Helvetica'
  if (f === 'Times') return bold ? (italic ? 'Times-BoldItalic' : 'Times-Bold') : italic ? 'Times-Italic' : 'Times-Roman'
  if (f === 'Courier') return bold ? (italic ? 'Courier-BoldOblique' : 'Courier-Bold') : italic ? 'Courier-Oblique' : 'Courier'
  return `${f}-${variantSuffix(bold, italic)}`
}

const byteCache = new Map<string, Promise<Uint8Array | null>>()
const registeredCss = new Set<string>()

export function loadFontBytes(f: Family, bold: boolean, italic: boolean): Promise<Uint8Array | null> {
  if (isStandardFamily(f)) return Promise.resolve(null)
  const file = `${f}-${variantSuffix(bold, italic)}.ttf`
  const hit = byteCache.get(file)
  if (hit) return hit
  const p = (async (): Promise<Uint8Array | null> => {
    try {
      if (typeof fetch === 'function' && typeof location !== 'undefined') {
        const base = (import.meta as any).env?.BASE_URL ?? '/'
        const url = new URL(`${base.replace(/\/$/, '')}/fonts/${file}`, location.href).href
        const res = await fetch(url)
        if (res.ok) return new Uint8Array(await res.arrayBuffer())
      }
      if (typeof process !== 'undefined' && process.versions?.node) {
        const { readFile } = await import(/* @vite-ignore */ 'fs/promises')
        const buf = await readFile(new URL(`../../../public/fonts/${file}`, import.meta.url))
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      }
    } catch { /* fall back to standard font */ }
    return null
  })()
  byteCache.set(file, p)
  return p
}

function registerCssFace(f: Family, bold: boolean, italic: boolean, bytes: Uint8Array) {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return
  const key = `${f}-${variantSuffix(bold, italic)}`
  if (registeredCss.has(key)) return
  registeredCss.add(key)
  const cssName = FAMILY_META.find((m) => m.id === f)?.css.split(',')[0].replace(/['"]/g, '').trim() ?? FAMILY_LABEL[f]
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const face = new FontFace(cssName, copy.buffer, { weight: bold ? '700' : '400', style: italic ? 'italic' : 'normal' })
  face.load().then((loaded) => (document.fonts as any).add(loaded)).catch(() => {})
}

export type TextMetricsStyle = { family: Family; bold: boolean; italic: boolean; size: number; charSpacing: number; wordSpacing: number }

/** Un-kerned widths: exports emit plain Tj strings, so what we measure is exactly what viewers draw. */
export class Measurer {
  private fonts = new Map<string, any>()
  private charSets = new Map<string, Set<number>>()
  private cache = new Map<string, number>()
  private loading = new Map<Family, Promise<void>>()
  private fontkitReady = false
  private doc: any
  private constructor(doc: any) { this.doc = doc }
  static async create(PDFLib: any) { return new Measurer(await PDFLib.PDFDocument.create()) }

  async loadFamily(f: Family): Promise<void> {
    if (isStandardFamily(f)) return
    const pending = this.loading.get(f)
    if (pending) return pending
    const task = (async () => {
      if (!this.fontkitReady) { this.doc.registerFontkit(fontkit); this.fontkitReady = true }
      const combos: Array<[boolean, boolean]> = [[false, false], [true, false], [false, true], [true, true]]
      await Promise.all(combos.map(async ([b, it]) => {
        const name = standardName(f, b, it)
        if (this.fonts.has(name)) return
        const bytes = await loadFontBytes(f, b, it)
        if (!bytes) return
        registerCssFace(f, b, it, bytes)
        const font = await this.doc.embedFont(bytes)
        this.fonts.set(name, font)
        this.charSets.set(name, new Set(font.getCharacterSet()))
      }))
    })()
    this.loading.set(f, task)
    return task
  }

  private font(name: string, f: Family, bold: boolean, italic: boolean) {
    let font = this.fonts.get(name)
    if (!font) {
      if (!isStandardFamily(f)) {
        const fb = standardName(fallbackFamily(f), bold, italic)
        return this.font(fb, fallbackFamily(f), bold, italic)
      }
      font = this.doc.embedStandardFont(name)
      this.fonts.set(name, font)
      this.charSets.set(name, new Set(font.getCharacterSet()))
    }
    return font
  }
  private glyph(name: string, ch: string, f: Family, bold: boolean, italic: boolean) {
    const k = name + '|' + ch
    const hit = this.cache.get(k)
    if (hit !== undefined) return hit
    let w: number
    try {
      const font = this.font(name, f, bold, italic)
      const set = this.charSets.get(name)
      const cp = ch.codePointAt(0)
      if (!isStandardFamily(f) && set && cp !== undefined && !set.has(cp)) w = NaN
      else w = font.widthOfTextAtSize(ch, 1000)
    } catch { w = NaN }
    this.cache.set(k, w)
    return w
  }
  canEncode(family: Family, text: string): string[] {
    const bad = new Set<string>()
    const norm = text.replace(/[\u25cf\u25aa\u25b6\u25a0]/g, '\u2022')
    const name = standardName(family, false, false)
    for (const ch of norm) if (ch !== '\n' && Number.isNaN(this.glyph(name, ch, family, false, false))) bad.add(ch)
    return [...bad]
  }
  width(text: string, s: TextMetricsStyle): number {
    const name = standardName(s.family, s.bold, s.italic)
    let w = 0, spaces = 0, n = 0
    const norm = text.replace(/[\u25cf\u25aa\u25b6\u25a0]/g, '\u2022')
    for (const ch of norm) {
      const g = this.glyph(name, ch, s.family, s.bold, s.italic)
      w += Number.isNaN(g) ? this.glyph(name, '?', s.family, s.bold, s.italic) : g
      n++; if (ch === ' ') spaces++
    }
    return (w / 1000) * s.size + s.charSpacing * n + s.wordSpacing * spaces
  }
}
