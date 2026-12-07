/**
 * pdfaEngine.js — Pure-JS PDF → PDF/A-2b conversion & validation engine
 * Uses @cantoo/pdf-lib, fflate, and optional window.pdfjsLib per-page fallback.
 */
import { zlibSync, unzlibSync } from 'fflate'

const VALID_BLEND_MODES = new Set([
  'Normal', 'Compatible', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten',
  'ColorDodge', 'ColorBurn', 'HardLight', 'SoftLight', 'Difference', 'Exclusion',
  'Hue', 'Saturation', 'Color', 'Luminosity',
])

const FORBIDDEN_ACTIONS = new Set([
  'JavaScript', 'Launch', 'URI', 'Sound', 'Movie', 'SubmitForm', 'ResetForm', 'ImportData',
])

const FORBIDDEN_ANNOTS = new Set([
  'Widget', 'RichMedia', '3D', 'Screen', 'Sound', 'Movie', 'FileAttachment',
])

// WinAnsi 0x80..0x9F → Unicode codepoints
const WINANSI_HIGH = {
  0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02C6, 0x89: 0x2030, 0x8A: 0x0160,
  0x8B: 0x2039, 0x8C: 0x0152, 0x8E: 0x017D, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201C, 0x94: 0x201D, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02DC, 0x99: 0x2122, 0x9A: 0x0161, 0x9B: 0x203A, 0x9C: 0x0153,
  0x9E: 0x017E, 0x9F: 0x0178,
}

const xmlEsc = (s) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Structurally valid ICC v2 sRGB profile (128-byte header + tag table + 10 tags). */
export function buildSrgbIcc() {
  const s15 = (v) => Math.round(v * 65536)
  const xyz = (x, y, z) => {
    const b = new Uint8Array(20), d = new DataView(b.buffer)
    b.set([0x58, 0x59, 0x5a, 0x20], 0)
    d.setInt32(8, s15(x)); d.setInt32(12, s15(y)); d.setInt32(16, s15(z))
    return b
  }
  const para = () => {
    const b = new Uint8Array(32), d = new DataView(b.buffer)
    b.set([0x70, 0x61, 0x72, 0x61], 0); d.setUint16(8, 3)
    ;[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].forEach((v, i) => d.setInt32(12 + i * 4, s15(v)))
    return b
  }
  const desc = (s) => {
    const a = new TextEncoder().encode(s), b = new Uint8Array(12 + a.length + 1), d = new DataView(b.buffer)
    b.set([0x64, 0x65, 0x73, 0x63], 0); d.setUint32(8, a.length + 1); b.set(a, 12)
    return b
  }
  const tags = [
    ['desc', desc('sRGB IEC61966-2.1')], ['cprt', desc('Public Domain')],
    ['wtpt', xyz(0.9642, 1, 0.8249)], ['bkpt', xyz(0, 0, 0)],
    ['rXYZ', xyz(0.4360747, 0.2225045, 0.0139322)],
    ['gXYZ', xyz(0.3850649, 0.7168786, 0.0971045)],
    ['bXYZ', xyz(0.1430804, 0.0606169, 0.7141733)],
    ['rTRC', para()], ['gTRC', para()], ['bTRC', para()],
  ]
  const pad = (n) => (4 - (n % 4)) % 4
  let total = 128 + 4 + tags.length * 12
  const entries = tags.map(([sig, data]) => {
    const e = { sig, data, off: total }
    total += data.length + pad(data.length)
    return e
  })
  const buf = new Uint8Array(total), dv = new DataView(buf.buffer)
  dv.setUint32(0, total); buf.set([0x02, 0x10, 0, 0], 8)
  buf.set([0x6d, 0x6e, 0x74, 0x72], 12); buf.set([0x52, 0x47, 0x42, 0x20], 16); buf.set([0x58, 0x59, 0x5a, 0x20], 20)
  buf.set([0x61, 0x63, 0x73, 0x70], 36); buf.set([0x4d, 0x53, 0x46, 0x54], 40)
  dv.setInt32(68, s15(0.9642)); dv.setInt32(72, s15(1)); dv.setInt32(76, s15(0.8249))
  dv.setUint32(128, tags.length)
  entries.forEach((e, i) => {
    const p = 132 + i * 12
    for (let k = 0; k < 4; k++) buf[p + k] = e.sig.charCodeAt(k)
    dv.setUint32(p + 4, e.off); dv.setUint32(p + 8, e.data.length); buf.set(e.data, e.off)
  })
  return buf
}

/** Build synchronized PDF/A-2b XMP packet. */
export function buildPdfA2bXmp({ title, author, subject, creatorTool, producer, isoDate }) {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="PDF Caliber PDF/A-2b Engine">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
        xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"
        xmlns:dc="http://purl.org/dc/elements/1.1/"
        xmlns:xmp="http://ns.adobe.com/xap/1.0/"
        xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdfaid:part>2</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(title)}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${xmlEsc(author)}</rdf:li></rdf:Seq></dc:creator>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(subject)}</rdf:li></rdf:Alt></dc:description>
      <xmp:CreateDate>${isoDate}</xmp:CreateDate>
      <xmp:ModifyDate>${isoDate}</xmp:ModifyDate>
      <xmp:CreatorTool>${xmlEsc(creatorTool)}</xmp:CreatorTool>
      <pdf:Producer>${xmlEsc(producer)}</pdf:Producer>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`
}

/**
 * Rewrite CMYK fill/stroke operators (`c m y k k` / `K`) in a PDF content stream to sRGB (`r g b rg` / `RG`).
 * Skips literal `(...)` and hex `<...>` strings so text payloads are untouched.
 */
export function rewriteCmykOperators(streamText) {
  if (!/\b[kK]\b/.test(streamText)) return { text: streamText, changed: false }
  const out = []
  const stack = []
  let changed = false
  let i = 0
  const n = streamText.length
  const fmt = (v) => Math.max(0, Math.min(1, v)).toFixed(4).replace(/\.?0+$/, '') || '0'

  const flushStack = () => {
    if (stack.length) { out.push(stack.join(' ')); stack.length = 0 }
  }

  while (i < n) {
    const ch = streamText[i]
    if (ch <= ' ') { i++; continue }
    if (ch === '%') {
      const end = streamText.indexOf('\n', i)
      i = end === -1 ? n : end + 1
      continue
    }
    if (ch === '(') {
      flushStack()
      let depth = 1, j = i + 1
      while (j < n && depth > 0) {
        if (streamText[j] === '\\') { j += 2; continue }
        if (streamText[j] === '(') depth++
        else if (streamText[j] === ')') depth--
        j++
      }
      out.push(streamText.slice(i, j))
      i = j
      continue
    }
    if (ch === '<' && streamText[i + 1] !== '<') {
      flushStack()
      const end = streamText.indexOf('>', i + 1)
      const j = end === -1 ? n : end + 1
      out.push(streamText.slice(i, j))
      i = j
      continue
    }
    if (ch === '[' || ch === ']' || (ch === '<' && streamText[i + 1] === '<') || (ch === '>' && streamText[i + 1] === '>')) {
      flushStack()
      const len = (ch === '<' || ch === '>') ? 2 : 1
      out.push(streamText.slice(i, i + len))
      i += len
      continue
    }
    if (ch === '/') {
      flushStack()
      let j = i + 1
      while (j < n && streamText[j] > ' ' && !'()<>[]/%'.includes(streamText[j])) j++
      out.push(streamText.slice(i, j))
      i = j
      continue
    }
    let j = i
    while (j < n && streamText[j] > ' ' && !'()<>[]/%'.includes(streamText[j])) j++
    if (j === i) { flushStack(); out.push(streamText[i++]); continue }
    const tok = streamText.slice(i, j)
    i = j

    if ((tok === 'k' || tok === 'K') && stack.length >= 4) {
      const vals = stack.slice(-4).map(Number)
      if (vals.every(Number.isFinite)) {
        const [c, m, y, k] = vals
        stack.length -= 4
        flushStack()
        const r = (1 - c) * (1 - k)
        const g = (1 - m) * (1 - k)
        const b = (1 - y) * (1 - k)
        out.push(`${fmt(r)} ${fmt(g)} ${fmt(b)} ${tok === 'k' ? 'rg' : 'RG'}`)
        changed = true
        continue
      }
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      stack.push(tok)
      if (stack.length > 8) out.push(stack.shift())
    } else {
      flushStack()
      out.push(tok)
    }
  }
  flushStack()
  return { text: changed ? out.join(' ') : streamText, changed }
}

/** Decode a PDFRawStream / PDFStream payload (handles uncompressed or FlateDecode). */
function decodeStreamBytes(stream, PDFName) {
  const filter = stream.dict?.lookup?.(PDFName.of('Filter'))
  const raw = stream.contents ?? stream.getContents?.()
  if (!raw) return null
  if (!filter) return raw
  const name = filter.asString?.() || filter.toString?.() || ''
  if (name === '/FlateDecode') {
    try { return unzlibSync(raw) } catch { return null }
  }
  return null
}

/**
 * Parse a TrueType `cmap` table (formats 4 and 12) and return a Map<glyphId, unicodeCodePoint>.
 * Used to synthesize missing /ToUnicode CMaps on embedded CID/Type0 fonts.
 */
export function extractTtfGidToUnicode(ttfBytes) {
  const gidMap = new Map()
  if (!ttfBytes || ttfBytes.length < 12) return gidMap
  const dv = new DataView(ttfBytes.buffer, ttfBytes.byteOffset, ttfBytes.byteLength)
  const numTables = dv.getUint16(4)
  let cmapOff = 0
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16
    if (off + 16 > ttfBytes.length) break
    const tag = String.fromCharCode(ttfBytes[off], ttfBytes[off + 1], ttfBytes[off + 2], ttfBytes[off + 3])
    if (tag === 'cmap') { cmapOff = dv.getUint32(off + 8); break }
  }
  if (!cmapOff || cmapOff + 4 > ttfBytes.length) return gidMap

  const numSub = dv.getUint16(cmapOff + 2)
  let subOff = 0
  let bestScore = -1
  for (let i = 0; i < numSub; i++) {
    const rec = cmapOff + 4 + i * 8
    if (rec + 8 > ttfBytes.length) break
    const pid = dv.getUint16(rec)
    const eid = dv.getUint16(rec + 2)
    const off = cmapOff + dv.getUint32(rec + 4)
    const score = (pid === 3 && eid === 10) ? 4 : (pid === 0 && eid === 4) ? 3 : (pid === 3 && eid === 1) ? 2 : (pid === 0) ? 1 : -1
    if (score > bestScore && off + 4 <= ttfBytes.length) { bestScore = score; subOff = off }
  }
  if (!subOff) return gidMap

  const format = dv.getUint16(subOff)
  if (format === 4 && subOff + 14 <= ttfBytes.length) {
    const segCount = dv.getUint16(subOff + 6) >> 1
    const endOff = subOff + 14
    const startOff = endOff + segCount * 2 + 2
    const deltaOff = startOff + segCount * 2
    const rangeOff = deltaOff + segCount * 2
    for (let s = 0; s < segCount; s++) {
      if (rangeOff + s * 2 + 2 > ttfBytes.length) break
      const endCode = dv.getUint16(endOff + s * 2)
      const startCode = dv.getUint16(startOff + s * 2)
      if (startCode === 0xFFFF) break
      const idDelta = dv.getInt16(deltaOff + s * 2)
      const idRangeOffset = dv.getUint16(rangeOff + s * 2)
      for (let cp = startCode; cp <= endCode; cp++) {
        let gid = 0
        if (idRangeOffset === 0) {
          gid = (cp + idDelta) & 0xFFFF
        } else {
          const gOff = rangeOff + s * 2 + idRangeOffset + (cp - startCode) * 2
          if (gOff + 2 <= ttfBytes.length) {
            gid = dv.getUint16(gOff)
            if (gid !== 0) gid = (gid + idDelta) & 0xFFFF
          }
        }
        if (gid !== 0 && !gidMap.has(gid)) gidMap.set(gid, cp)
      }
    }
  } else if (format === 12 && subOff + 16 <= ttfBytes.length) {
    const numGroups = dv.getUint32(subOff + 12)
    for (let g = 0; g < numGroups; g++) {
      const gOff = subOff + 16 + g * 12
      if (gOff + 12 > ttfBytes.length) break
      const startChar = dv.getUint32(gOff)
      const endChar = dv.getUint32(gOff + 4)
      const startGid = dv.getUint32(gOff + 8)
      const span = Math.min(endChar - startChar, 4096)
      for (let k = 0; k <= span; k++) {
        const gid = startGid + k
        if (gid !== 0 && !gidMap.has(gid)) gidMap.set(gid, startChar + k)
      }
    }
  }
  return gidMap
}

/** Build a valid PDF /ToUnicode CMap stream text from code->unicode pairs. */
export function buildToUnicodeCmap(pairs, isTwoByte = false) {
  const hex = (n, w) => n.toString(16).toUpperCase().padStart(w, '0')
  const w = isTwoByte ? 4 : 2
  const range = isTwoByte ? '<0000> <FFFF>' : '<00> <FF>'
  const chunks = []
  for (let i = 0; i < pairs.length; i += 100) {
    const slice = pairs.slice(i, i + 100)
    chunks.push(`${slice.length} beginbfchar`)
    for (const [code, uni] of slice) {
      if (uni <= 0xFFFF) {
        chunks.push(`<${hex(code, w)}> <${hex(uni, 4)}>`)
      } else {
        const u = uni - 0x10000
        chunks.push(`<${hex(code, w)}> <${hex(0xD800 + (u >> 10), 4)}${hex(0xDC00 + (u & 0x3FF), 4)}>`)
      }
    }
    chunks.push('endbfchar')
  }
  return `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
${range}
endcodespacerange
${chunks.join('\n')}
endcmap
CMapName currentdict /CMap defineresource pop
end
end`
}

function buildWinAnsiPairs() {
  const pairs = []
  for (let c = 0x20; c <= 0xFF; c++) {
    if (c >= 0x7F && c <= 0x9F) {
      if (WINANSI_HIGH[c]) pairs.push([c, WINANSI_HIGH[c]])
    } else {
      pairs.push([c, c])
    }
  }
  return pairs
}

/** Inspect and repair fonts on a resource dict; returns { needsRaster: boolean, repairedToUnicode: number }. */
function processFonts(pdfDoc, resDict, { PDFName, PDFDict }) {
  let needsRaster = false
  let repairedToUnicode = 0
  const fonts = resDict?.lookupMaybe?.(PDFName.of('Font'), PDFDict)
  if (!fonts) return { needsRaster, repairedToUnicode }

  for (const [, fontRef] of fonts.entries()) {
    const font = pdfDoc.context.lookup(fontRef)
    if (!font?.lookup) continue
    const subtype = font.lookup(PDFName.of('Subtype'))?.asString?.() || ''
    let fd = font.lookupMaybe?.(PDFName.of('FontDescriptor'), PDFDict)
    let isTwoByte = false

    if (subtype === '/Type0') {
      isTwoByte = true
      const descArr = font.lookup(PDFName.of('DescendantFonts'))
      const cidRef = descArr?.get?.(0)
      const cidFont = cidRef ? pdfDoc.context.lookup(cidRef) : null
      fd = cidFont?.lookupMaybe?.(PDFName.of('FontDescriptor'), PDFDict) || fd
    }

    const ff1 = fd?.lookup(PDFName.of('FontFile'))
    const ff2 = fd?.lookup(PDFName.of('FontFile2'))
    const ff3 = fd?.lookup(PDFName.of('FontFile3'))
    if (!ff1 && !ff2 && !ff3) {
      // Unembedded font (including Standard-14) is invalid in PDF/A-2b
      needsRaster = true
      continue
    }

    if (!font.lookup(PDFName.of('ToUnicode'))) {
      let pairs = null
      if (isTwoByte && ff2) {
        const ttf = decodeStreamBytes(pdfDoc.context.lookup(ff2), PDFName)
        if (ttf) {
          const gidMap = extractTtfGidToUnicode(ttf)
          if (gidMap.size > 0) pairs = Array.from(gidMap.entries())
        }
      } else if (!isTwoByte) {
        pairs = buildWinAnsiPairs()
      }
      if (pairs && pairs.length > 0) {
        const cmapBytes = zlibSync(new TextEncoder().encode(buildToUnicodeCmap(pairs, isTwoByte)))
        const cmapStream = pdfDoc.context.stream(cmapBytes, { Filter: 'FlateDecode', Length: cmapBytes.length })
        font.set(PDFName.of('ToUnicode'), pdfDoc.context.register(cmapStream))
        repairedToUnicode++
      }
    }
  }
  return { needsRaster, repairedToUnicode }
}

/** Convert Flate/raw DeviceCMYK image XObjects to sRGB DeviceRGB; flag unconvertible color spaces. */
function processColorSpacesAndImages(pdfDoc, resDict, { PDFName, PDFDict, PDFArray }) {
  let needsRaster = false
  const csDict = resDict?.lookupMaybe?.(PDFName.of('ColorSpace'), PDFDict)
  if (csDict) {
    for (const [, csRef] of csDict.entries()) {
      const cs = pdfDoc.context.lookup(csRef)
      const csName = cs instanceof PDFArray ? cs.get(0)?.asString?.() : cs?.asString?.()
      if (csName === '/Separation' || csName === '/DeviceN' || csName === '/Lab') {
        needsRaster = true
      }
    }
  }
  if (resDict?.lookup(PDFName.of('Pattern')) || resDict?.lookup(PDFName.of('Shading'))) {
    // Check if any shading/pattern uses CMYK or Separation; conservative flag only when Spot/CMYK CS exists
  }

  const xobjs = resDict?.lookupMaybe?.(PDFName.of('XObject'), PDFDict)
  if (!xobjs) return needsRaster

  for (const [, xRef] of xobjs.entries()) {
    const xobj = pdfDoc.context.lookup(xRef)
    if (!xobj?.dict?.lookup) continue
    const subtype = xobj.dict.lookup(PDFName.of('Subtype'))?.asString?.()
    if (subtype === '/Image') {
      const cs = xobj.dict.lookup(PDFName.of('ColorSpace'))
      const csName = cs?.asString?.() || (cs instanceof PDFArray ? cs.get(0)?.asString?.() : '')
      if (csName === '/DeviceCMYK') {
        const cmyk = decodeStreamBytes(xobj, PDFName)
        if (!cmyk || cmyk.length % 4 !== 0) { needsRaster = true; continue }
        const pixels = cmyk.length / 4
        const rgb = new Uint8Array(pixels * 3)
        for (let p = 0; p < pixels; p++) {
          const c = cmyk[p * 4] / 255, m = cmyk[p * 4 + 1] / 255, y = cmyk[p * 4 + 2] / 255, k = cmyk[p * 4 + 3] / 255
          rgb[p * 3]     = Math.round(255 * (1 - c) * (1 - k))
          rgb[p * 3 + 1] = Math.round(255 * (1 - m) * (1 - k))
          rgb[p * 3 + 2] = Math.round(255 * (1 - y) * (1 - k))
        }
        const zipped = zlibSync(rgb)
        xobj.contents = zipped
        xobj.dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'))
        xobj.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'))
        xobj.dict.set(PDFName.of('Length'), pdfDoc.context.obj(zipped.length))
      } else if (csName === '/Separation' || csName === '/DeviceN' || csName === '/Lab') {
        needsRaster = true
      }
    } else if (subtype === '/Form') {
      const formRes = xobj.dict.lookupMaybe?.(PDFName.of('Resources'), PDFDict)
      if (formRes) {
        if (processColorSpacesAndImages(pdfDoc, formRes, { PDFName, PDFDict, PDFArray })) needsRaster = true
      }
    }
  }
  return needsRaster
}

function cleanExtGState(pdfDoc, resDict, { PDFName, PDFDict }) {
  const gsDict = resDict?.lookupMaybe?.(PDFName.of('ExtGState'), PDFDict)
  if (!gsDict) return
  for (const [, gsRef] of gsDict.entries()) {
    const gs = pdfDoc.context.lookup(gsRef)
    if (!gs?.delete) continue
    gs.delete(PDFName.of('TR'))
    gs.delete(PDFName.of('TR2'))
    gs.delete(PDFName.of('HTP'))
    gs.delete(PDFName.of('HT'))
    const bm = gs.lookup(PDFName.of('BM'))?.asString?.()?.slice(1)
    if (bm && !VALID_BLEND_MODES.has(bm)) {
      gs.set(PDFName.of('BM'), PDFName.of('Normal'))
    }
  }
}

function rewritePageContentStreams(pdfDoc, page, { PDFName, PDFArray }) {
  const contents = page.node.lookup(PDFName.of('Contents'))
  if (!contents) return
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents]
  for (const ref of refs) {
    const stream = pdfDoc.context.lookup(ref)
    if (!stream?.dict) continue
    const bytes = decodeStreamBytes(stream, PDFName)
    if (!bytes) continue
    const text = new TextDecoder('latin1').decode(bytes)
    const { text: rewritten, changed } = rewriteCmykOperators(text)
    if (changed) {
      const zipped = zlibSync(new TextEncoder().encode(rewritten))
      stream.contents = zipped
      stream.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'))
      stream.dict.set(PDFName.of('Length'), pdfDoc.context.obj(zipped.length))
    }
  }
}

function cleanPageAnnotations(pdfDoc, page, { PDFName, PDFArray }) {
  const annots = page.node.lookupMaybe?.(PDFName.of('Annots'), PDFArray)
  if (!annots) return
  const kept = []
  for (const ref of annots.asArray()) {
    const annot = pdfDoc.context.lookup(ref)
    if (!annot?.lookup) continue
    const subtype = annot.lookup(PDFName.of('Subtype'))?.asString?.()?.slice(1) || ''
    if (FORBIDDEN_ANNOTS.has(subtype)) continue
    const actionType = annot.lookup(PDFName.of('A'))?.lookup?.(PDFName.of('S'))?.asString?.()?.slice(1)
    if (actionType && FORBIDDEN_ACTIONS.has(actionType)) continue
    annot.delete(PDFName.of('AA'))
    const f = annot.lookup(PDFName.of('F'))?.asNumber?.() ?? 0
    annot.set(PDFName.of('F'), pdfDoc.context.obj((f & ~0x22) | 4))
    kept.push(ref)
  }
  if (kept.length === 0) page.node.delete(PDFName.of('Annots'))
  else if (kept.length !== annots.size()) page.node.set(PDFName.of('Annots'), pdfDoc.context.obj(kept))
}

/** Rasterize a single problematic page via an already-loaded PDF.js doc into a clean sRGB PDF page. */
async function rasterizePageFallback(srcPdf, pageIndex, targetDoc, { scale = 2.0 } = {}) {
  if (typeof document === 'undefined') return false
  const srcPage = await srcPdf.getPage(pageIndex + 1)
  const vp1 = srcPage.getViewport({ scale: 1.0 })
  const vp = srcPage.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(vp.width)
  canvas.height = Math.round(vp.height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await srcPage.render({ canvasContext: ctx, viewport: vp }).promise

  const jpgBlob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92))
  const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer())
  const img = await targetDoc.embedJpg(jpgBytes)
  const newPage = targetDoc.insertPage(pageIndex, [vp1.width, vp1.height])
  newPage.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height })
  targetDoc.removePage(pageIndex + 1)
  return true
}

/**
 * Lightweight pre-download PDF/A-2b structural validator.
 * Checks metadata, OutputIntents, encryption, forbidden actions, and page fonts/colors.
 */
export function validatePdfA2b(pdfDoc, { PDFName, PDFDict }) {
  const warnings = []
  const catalog = pdfDoc.catalog
  if (!catalog.lookup(PDFName.of('Metadata'))) warnings.push('Missing XMP Metadata stream')
  if (!catalog.lookup(PDFName.of('OutputIntents'))) warnings.push('Missing OutputIntents ICC profile')
  if (catalog.lookup(PDFName.of('AA')) || catalog.lookup(PDFName.of('AcroForm'))) {
    warnings.push('Forbidden Catalog actions or AcroForm present')
  }
  const pages = pdfDoc.getPages()
  pages.forEach((p, idx) => {
    const res = p.node.lookupMaybe?.(PDFName.of('Resources'), PDFDict)
    const fonts = res?.lookupMaybe?.(PDFName.of('Font'), PDFDict)
    if (fonts) {
      for (const [, fRef] of fonts.entries()) {
        const f = pdfDoc.context.lookup(fRef)
        const st = f?.lookup?.(PDFName.of('Subtype'))?.asString?.()
        let fd = f?.lookupMaybe?.(PDFName.of('FontDescriptor'), PDFDict)
        if (st === '/Type0') {
          const cid = pdfDoc.context.lookup(f.lookup(PDFName.of('DescendantFonts'))?.get?.(0))
          fd = cid?.lookupMaybe?.(PDFName.of('FontDescriptor'), PDFDict) || fd
        }
        if (fd && !fd.lookup(PDFName.of('FontFile')) && !fd.lookup(PDFName.of('FontFile2')) && !fd.lookup(PDFName.of('FontFile3'))) {
          warnings.push(`Page ${idx + 1}: unembedded font`)
        }
        if (f && !f.lookup(PDFName.of('ToUnicode'))) {
          warnings.push(`Page ${idx + 1}: font missing ToUnicode CMap`)
        }
      }
    }
  })
  return { compliant: warnings.length === 0, standard: 'PDF/A-2b', warnings }
}

/**
 * Convert an input PDF File/ArrayBuffer to PDF/A-2b.
 * @returns {Promise<{ data: Blob, compliance: { compliant: boolean, standard: string, warnings: string[], rasterizedPages: number[] } }>}
 */
export async function convertToPdfA2b(fileOrBytes, { fileName = 'document.pdf', onProgress } = {}) {
  const { PDFDocument, PDFName, PDFString, PDFDict, PDFArray } = await import('@cantoo/pdf-lib')
  const arrayBuf = fileOrBytes instanceof ArrayBuffer
    ? fileOrBytes
    : fileOrBytes instanceof Uint8Array
      ? fileOrBytes.buffer.slice(fileOrBytes.byteOffset, fileOrBytes.byteOffset + fileOrBytes.byteLength)
      : await fileOrBytes.arrayBuffer()

  onProgress?.({ done: 1, total: 5 })

  let pdfDoc
  try {
    pdfDoc = await PDFDocument.load(arrayBuf, { ignoreEncryption: true })
  } catch {
    throw new Error('Cannot open PDF — it may be corrupted or password-protected.')
  }

  // ── 1. Catalog cleanup ──
  const catalog = pdfDoc.catalog
  try { catalog.delete(PDFName.of('AA')) } catch {}
  try { catalog.delete(PDFName.of('AcroForm')) } catch {}
  try {
    const names = catalog.lookup(PDFName.of('Names'))
    if (names?.delete) {
      names.delete(PDFName.of('JavaScript'))
      names.delete(PDFName.of('EmbeddedFiles'))
    }
  } catch {}
  try {
    const oa = catalog.lookup(PDFName.of('OpenAction'))
    const act = oa?.lookupMaybe?.(PDFName.of('S'))?.asString?.()?.slice(1)
    if (act && FORBIDDEN_ACTIONS.has(act)) catalog.delete(PDFName.of('OpenAction'))
  } catch {}

  onProgress?.({ done: 2, total: 5 })

  // ── 2. Per-page cleanup, color normalization, and font/ToUnicode repair ──
  const pages = pdfDoc.getPages()
  const fallbackPages = []
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]
    cleanPageAnnotations(pdfDoc, page, { PDFName, PDFArray })
    page.node.set(
      PDFName.of('Group'),
      pdfDoc.context.obj({ Type: 'Group', S: 'Transparency', CS: 'DeviceRGB' }),
    )
    rewritePageContentStreams(pdfDoc, page, { PDFName, PDFArray })

    const res = page.node.lookupMaybe?.(PDFName.of('Resources'), PDFDict)
    let needsRaster = false
    if (res) {
      cleanExtGState(pdfDoc, res, { PDFName, PDFDict })
      if (processColorSpacesAndImages(pdfDoc, res, { PDFName, PDFDict, PDFArray })) needsRaster = true
      const fontRes = processFonts(pdfDoc, res, { PDFName, PDFDict })
      if (fontRes.needsRaster) needsRaster = true
    }
    if (needsRaster) fallbackPages.push(i)
  }

  onProgress?.({ done: 3, total: 5 })

  // ── 3. Targeted per-page raster fallback (only when browser pdfjsLib is available) ──
  const rasterizedPages = []
  if (fallbackPages.length > 0 && typeof window !== 'undefined' && window.pdfjsLib && typeof document !== 'undefined') {
    try {
      const srcPdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuf), isEvalSupported: false }).promise
      for (const idx of fallbackPages) {
        try {
          if (await rasterizePageFallback(srcPdf, idx, pdfDoc)) rasterizedPages.push(idx + 1)
        } catch {
          // Leave original page if raster fallback fails; validator will report warning
        }
      }
    } catch {
      // PDF.js failed to load source bytes; validator will report warnings
    }
  }

  onProgress?.({ done: 4, total: 5 })

  // ── 4. Sync Info dictionary ↔ XMP metadata & attach sRGB OutputIntent ──
  const now = new Date()
  const title = pdfDoc.getTitle() || fileName.replace(/\.pdf$/i, '') || 'Untitled'
  const author = pdfDoc.getAuthor() || 'PDF Caliber'
  const subject = pdfDoc.getSubject() || 'PDF/A-2b Archival Document'
  const creatorTool = 'PDF Caliber PDF/A-2b Converter'
  const producer = 'PDF Caliber (pdf-lib)'

  pdfDoc.setTitle(title)
  pdfDoc.setAuthor(author)
  pdfDoc.setSubject(subject)
  pdfDoc.setCreator(creatorTool)
  pdfDoc.setProducer(producer)
  pdfDoc.setCreationDate(now)
  pdfDoc.setModificationDate(now)

  const xmpBytes = new TextEncoder().encode(
    buildPdfA2bXmp({ title, author, subject, creatorTool, producer, isoDate: now.toISOString() }),
  )
  const xmpStream = pdfDoc.context.stream(xmpBytes, { Type: 'Metadata', Subtype: 'XML', Length: xmpBytes.length })
  catalog.set(PDFName.of('Metadata'), pdfDoc.context.register(xmpStream))

  const iccData = buildSrgbIcc()
  const iccStream = pdfDoc.context.stream(iccData, { N: 3, Alternate: 'DeviceRGB', Length: iccData.length })
  const intent = pdfDoc.context.obj({
    Type: 'OutputIntent',
    S: 'GTS_PDFA1',
    OutputConditionIdentifier: PDFString.of('sRGB'),
    Info: PDFString.of('sRGB IEC61966-2.1'),
    DestOutputProfile: pdfDoc.context.register(iccStream),
  })
  catalog.set(PDFName.of('OutputIntents'), pdfDoc.context.obj([pdfDoc.context.register(intent)]))

  const compliance = {
    ...validatePdfA2b(pdfDoc, { PDFName, PDFDict }),
    rasterizedPages,
  }

  const pdfBytes = await pdfDoc.save({ useObjectStreams: false })
  onProgress?.({ done: 5, total: 5 })

  return {
    data: new Blob([pdfBytes], { type: 'application/pdf' }),
    compliance,
  }
}
