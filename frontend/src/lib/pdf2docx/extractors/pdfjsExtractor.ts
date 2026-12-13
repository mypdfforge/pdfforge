import type {
  ExtractedImage,
  LinkAnnot,
  PageIR,
  StructRole,
  TextSpan,
} from '../types';
import { normalizePdfText, normalizeSpans, toTopLeftPoint, toTopLeftRect } from './pageNormalizer';
import { parseOperatorList } from './operatorListParser';
import { encodeRgbaToPng } from './pdfiumRasterizer';
import { estimateWordWidthPt } from '../layout/fontMetrics';

const VALID_ROLES = new Set<StructRole>([
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'P', 'Table', 'TR', 'TH', 'TD',
  'L', 'LI', 'Lbl', 'LBody', 'Figure', 'Artifact',
]);

function walkStructTree(node: any, role: StructRole | null, out: Map<number, StructRole>) {
  if (!node) return;
  const r = VALID_ROLES.has(node.role) ? (node.role as StructRole) : role;
  if (typeof node.id === 'string') {
    const m = node.id.match(/(\d+)$/);
    if (m && r) out.set(Number(m[1]), r);
  }
  if (typeof node.mcid === 'number' && r) out.set(node.mcid, r);
  if (Array.isArray(node.children)) {
    for (const c of node.children) walkStructTree(c, r, out);
  }
}

function getObj<T = any>(page: any, id: string): Promise<T | null> {
  return new Promise((res) => {
    try {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; res(null); } }, 1500);
      page.objs.get(id, (d: T) => {
        if (!done) { done = true; clearTimeout(timer); res(d); }
      });
    } catch {
      res(null);
    }
  });
}

function imgObjToPng(img: any, isMask = false): Uint8Array | null {
  if (!img?.width || !img?.height) return null;
  const w = img.width, h = img.height;
  let src: Uint8Array | Uint8ClampedArray | null = img.data ?? null;
  if (!src && img.bitmap && typeof OffscreenCanvas !== 'undefined') {
    const oc = new OffscreenCanvas(w, h);
    const ctx = oc.getContext('2d');
    if (ctx) {
      ctx.drawImage(img.bitmap, 0, 0);
      src = ctx.getImageData(0, 0, w, h).data;
    }
  }
  if (!src) return null;
  const rgba = new Uint8Array(w * h * 4);
  if (src.length === w * h * 4) {
    rgba.set(src);
  } else if (src.length === w * h * 3) {
    for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
      rgba[j] = src[i]; rgba[j + 1] = src[i + 1]; rgba[j + 2] = src[i + 2]; rgba[j + 3] = 255;
    }
  } else if (src.length === w * h) {
    for (let i = 0, j = 0; i < src.length; i++, j += 4) {
      const v = isMask ? (src[i] ? 0 : 255) : src[i];
      rgba[j] = v; rgba[j + 1] = v; rgba[j + 2] = v; rgba[j + 3] = 255;
    }
  } else {
    return null;
  }
  return encodeRgbaToPng(rgba, w, h);
}

/** Extract full geometric + structural PageIR from a PDF.js page object. */
export async function extractPageIR(
  page: any,
  pageIndex: number,
  opsMap?: Record<string, number>
): Promise<PageIR> {
  const cropBox: [number, number, number, number] = page.view || [0, 0, 595.28, 841.89];
  const rotation: number = page.rotate || 0;
  const rot = ((rotation % 360) + 360) % 360;
  const rawW = cropBox[2] - cropBox[0];
  const rawH = cropBox[3] - cropBox[1];
  const width = rot === 90 || rot === 270 ? rawH : rawW;
  const height = rot === 90 || rot === 270 ? rawW : rawH;

  const [opList, tc, structTree, anns] = await Promise.all([
    page.getOperatorList().catch(() => ({ fnArray: [], argsArray: [] })),
    page.getTextContent({ includeMarkedContent: true }).catch(() => ({ items: [] })),
    typeof page.getStructTree === 'function' ? page.getStructTree().catch(() => null) : Promise.resolve(null),
    typeof page.getAnnotations === 'function' ? page.getAnnotations().catch(() => []) : Promise.resolve([]),
  ]);

  const structRoles = new Map<number, StructRole>();
  if (structTree) walkStructTree(structTree, null, structRoles);

  const parsed = parseOperatorList(opList, cropBox, rotation, opsMap);

  const rawSpans: TextSpan[] = [];
  const usedColorIdx = new Set<number>();
  const mcidStack: Array<number | null> = [];
  for (const it of tc.items || []) {
    if (it.type === 'beginMarkedContent' || it.type === 'beginMarkedContentProps') {
      const m = typeof it.id === 'string' ? it.id.match(/(\d+)$/) : null;
      mcidStack.push(m ? Number(m[1]) : null);
      continue;
    }
    if (it.type === 'endMarkedContent') {
      mcidStack.pop();
      continue;
    }
    if (typeof it.str !== 'string') continue;
    const text = normalizePdfText(it.str);
    if (!text.trim()) continue;

    const [a, b, c, d, e, f] = it.transform || [1, 0, 0, 1, 0, 0];
    const fontSize = Math.round((Math.hypot(c, d) || Math.abs(d) || 11) * 10) / 10;
    const angle = Math.round(Math.atan2(b, a) * (180 / Math.PI));
    const base = toTopLeftPoint(e, f, cropBox, rotation);
    const w = Math.max(0, it.width || 0);
    const h = Math.max(fontSize, it.height || fontSize);
    const rotNorm = ((rotation % 360) + 360) % 360;
    const x = rotNorm === 180 ? base.x - w : base.x;
    const y = rotNorm === 180 ? base.y - h * 0.15 : base.y - h * 0.85;

    let fontName = it.fontName || 'Helvetica';
    let fontClass: 'sans' | 'serif' | 'mono' | undefined;
    try {
      if (page.commonObjs?.has(it.fontName)) {
        const fObj = page.commonObjs.get(it.fontName);
        if (fObj?.name) fontName = fObj.name;
        if (fObj?.isMonospace || fObj?.fallbackName === 'monospace') fontClass = 'mono';
        else if (fObj?.isSerifFont || fObj?.fallbackName === 'serif') fontClass = 'serif';
        else if (fObj?.fallbackName === 'sans-serif') fontClass = 'sans';
      }
    } catch { /* ignore */ }
    // Monospace is a Latin-text notion: CJK/Indic/Arabic text is never mapped to Courier New
    if (/[^\u0000-\u024F\u2000-\u206F\u20A0-\u20CF]/.test(text) && fontClass === 'mono') fontClass = 'sans';
    // Width-uniformity test: fixed-pitch text has ~0.6em advance even for i/l/1 glyphs
    if (!fontClass || fontClass === 'sans') {
      const narrow = (text.match(/[il1I.,:;|!']/g) || []).length;
      // Fixed pitch = ~0.6em for every glyph AND clearly not the proportional (Helvetica-like) width
      if (narrow >= 3 && text.length >= 8 && w > 0 && Math.abs(w / (text.length * fontSize) - 0.6) < 0.02) {
        const est = estimateWordWidthPt(text, 'Arial', fontSize, /bold/i.test(it.fontName || ''));
        if (est > 0 && Math.abs(w - est) / est > 0.12) fontClass = 'mono';
      }
    }
    const cleanFont = fontName.replace(/^[A-Z0-9]{6}\+/, '');
    const bold = /bold|black|heavy|semibold|demi/i.test(cleanFont) || /bold/i.test(it.fontName || '');
    const italic = /italic|oblique/i.test(cleanFont) || /italic/i.test(it.fontName || '');

    const mcid = mcidStack.length ? mcidStack[mcidStack.length - 1] : null;
    // Check if pdf.js merged multiple differently-colored showText runs into one tc.item on this baseline
    const lineSamples = parsed.textColors
      .map((s, ci) => ({ s, ci }))
      .filter(({ s, ci }) => !usedColorIdx.has(ci) && Math.abs(s.y - base.y) <= 6 && s.text && s.text.trim().length > 0);
    const lineDistinctColors = new Set(lineSamples.map(({ s }) => s.color));

    let splitDone = false;
    if (lineSamples.length >= 2 && lineDistinctColors.size >= 2) {
      let cursor = 0;
      const parts: Array<{ sub: string; color: string; ci: number }> = [];
      for (const { s, ci } of lineSamples) {
        const needle = s.text!.trim();
        const found = text.indexOf(needle, cursor);
        if (found < 0) continue;
        if (found > cursor) {
          parts.push({ sub: text.slice(cursor, found), color: parts.length ? parts[parts.length - 1].color : s.color, ci: -1 });
        }
        parts.push({ sub: text.slice(found, found + needle.length), color: s.color, ci });
        cursor = found + needle.length;
      }
      if (parts.length >= 2 && cursor > 0) {
        if (cursor < text.length) {
          parts.push({ sub: text.slice(cursor), color: parts[parts.length - 1].color, ci: -1 });
        }
        let curX = x;
        const totalChars = Math.max(1, text.length);
        for (const part of parts) {
          if (part.ci >= 0) usedColorIdx.add(part.ci);
          if (!part.sub) continue;
          const subW = (w * part.sub.length) / totalChars;
          rawSpans.push({
            text: part.sub,
            x: curX,
            y,
            w: subW,
            h,
            baselineY: base.y,
            fontName: cleanFont,
            fontClass,
            fontSize,
            bold,
            italic,
            underline: false,
            strike: false,
            color: part.color,
            angle,
            mcid,
            isRtl: /[\u0590-\u05FF\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(part.sub),
          });
          curX += subW;
        }
        splitDone = true;
      }
    }
    if (splitDone) continue;

    // Match nearest unused textColorSample on the same baseline (preserves multi-colored runs on one line)
    let spanColor = '000000';
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let ci = 0; ci < parsed.textColors.length; ci++) {
      if (usedColorIdx.has(ci)) continue;
      const tcSample = parsed.textColors[ci];
      const dy = Math.abs(tcSample.y - base.y);
      if (dy > 6) continue;
      const dx = Math.abs(tcSample.x - base.x);
      const score = dy * 4 + dx * 0.25;
      if (score < bestScore) { bestScore = score; bestIdx = ci; spanColor = tcSample.color; }
    }
    if (bestIdx >= 0) usedColorIdx.add(bestIdx);
    else {
      // Fallback: nearest sample by distance even if already used
      let bestDist = 18;
      for (const tcSample of parsed.textColors) {
        const d = Math.hypot(tcSample.x - base.x, tcSample.y - base.y);
        if (d < bestDist) { bestDist = d; spanColor = tcSample.color; }
      }
    }

    rawSpans.push({
      text,
      x,
      y,
      w,
      h,
      baselineY: base.y,
      fontName: cleanFont,
      fontClass,
      fontSize,
      bold,
      italic,
      underline: false,
      strike: false,
      color: spanColor,
      angle,
      mcid,
      isRtl: /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text),
    });
  }

  for (const sg of parsed.smallGlyphs) {
    rawSpans.push({
      text: sg.char,
      x: sg.x,
      y: sg.y,
      w: sg.w,
      h: sg.h,
      baselineY: sg.y + sg.h * 0.85,
      fontName: 'Arial',
      fontSize: 10,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: sg.color,
      angle: 0,
    });
  }

  // Extract Link & AcroForm Widget annotations
  const links: LinkAnnot[] = [];
  for (const ann of anns || []) {
    if (!Array.isArray(ann?.rect) || ann.rect.length < 4) continue;
    const box = toTopLeftRect(ann.rect[0], ann.rect[1], ann.rect[2], ann.rect[3], cropBox, rotation);
    if (ann.subtype === 'Link' && ann.url) {
      links.push({ ...box, uri: String(ann.url) });
    } else if (ann.subtype === 'Widget') {
      let val = '';
      if (ann.checkBox || ann.radioButton) {
        if (ann.fieldValue && ann.fieldValue !== 'Off') val = '✓';
      } else if (ann.fieldValue != null) {
        val = Array.isArray(ann.fieldValue) ? ann.fieldValue.join(', ') : String(ann.fieldValue);
      }
      val = normalizePdfText(val).trim();
      if (!val) continue;
      if (rawSpans.some((s) => s.text.trim() === val && Math.abs(s.x - box.x) < 20 && Math.abs(s.y - box.y) < 15)) continue;
      rawSpans.push({
        text: val,
        x: box.x + 2,
        y: box.y + Math.max(0, (box.h - 11) * 0.2),
        w: box.w,
        h: 11,
        baselineY: box.y + Math.max(11, box.h * 0.75),
        fontName: 'Helvetica',
        fontSize: 11,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        color: '000000',
        angle: 0,
      });
    }
  }

  // Cross-reference underlines / strikethroughs & links onto spans
  const spans = normalizeSpans(rawSpans, width, height);
  for (const sp of spans) {
    for (const ln of parsed.lines) {
      if (!ln.isHorizontal) continue;
      const overlapX = Math.min(sp.x + sp.w, ln.x2) - Math.max(sp.x, ln.x1);
      if (overlapX < Math.min(sp.w * 0.5, 6)) continue;
      if (Math.abs(ln.y1 - sp.baselineY) <= 2.5) sp.underline = true;
      else if (Math.abs(ln.y1 - (sp.baselineY - sp.fontSize * 0.35)) <= 2.2) sp.strike = true;
    }
    for (const lk of links) {
      const cx = sp.x + sp.w / 2;
      const cy = sp.y + sp.h / 2;
      if (cx >= lk.x - 2 && cx <= lk.x + lk.w + 2 && cy >= lk.y - 2 && cy <= lk.y + lk.h + 2) {
        sp.linkUri = lk.uri;
        break;
      }
    }
  }

  // Decode embedded raster images
  const images: ExtractedImage[] = [];
  for (const pl of parsed.imagePlacements.slice(0, 16)) {
    const imgObj = pl.inlineData ?? (pl.id ? await getObj(page, pl.id) : null);
    const png = imgObjToPng(imgObj, pl.isMask);
    if (png) {
      images.push({ ...pl.box, data: png, ext: 'png', pxW: imgObj.width, pxH: imgObj.height });
    }
  }

  const charCount = spans.reduce((s, sp) => s + sp.text.trim().length, 0);
  const imgArea = images.reduce((s, im) => s + im.w * im.h, 0);
  const pageArea = Math.max(1, width * height);
  const isScanned = charCount < 15 && imgArea / pageArea > 0.35;
  const isEmpty = charCount === 0 && images.length === 0 && parsed.lines.length === 0 && parsed.rects.length === 0;

  return {
    pageIndex,
    width,
    height,
    rotation,
    spans,
    lines: parsed.lines,
    rects: parsed.rects,
    artworkClusters: parsed.artworkClusters,
    images,
    links,
    structRoles,
    isScanned,
    isEmpty,
  };
}
