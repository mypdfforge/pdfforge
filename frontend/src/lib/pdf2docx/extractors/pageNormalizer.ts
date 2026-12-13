import type { Rect, TextSpan } from '../types';

const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'ft',
  '\uFB06': 'st',
};

/** Normalize ligatures, Arabic Presentation Forms (NFKC), and strip invalid XML 1.0 control chars. */
export function normalizePdfText(str: string): string {
  const normalized = /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(str)
    ? str.replace(/[\uFB50-\uFDFF\uFE70-\uFEFF]+/g, (m) => m.normalize('NFKC'))
    : str;
  return normalized
    .replace(/[\uFB00-\uFB06]/g, (ch) => LIGATURES[ch] ?? ch)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/g, '')
    // Some producers emit a stray space between a base letter and its combining mark (Arabic tanwin, accents)
    .replace(/(\p{L})[ \u00A0]+(?=\p{M})/gu, '$1');
}

/** Map a bottom-up CropBox-relative point to top-left origin PDF points, applying rotation. */
export function toTopLeftPoint(
  x: number,
  y: number,
  cropBox: [number, number, number, number],
  rotation: number
): { x: number; y: number } {
  const [vx0, vy0, vx1, vy1] = cropBox;
  const cw = vx1 - vx0;
  const ch = vy1 - vy0;
  const lx = x - vx0;
  const ly = y - vy0;
  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 90) return { x: ly, y: lx };
  if (rot === 180) return { x: cw - lx, y: ly };
  if (rot === 270) return { x: ch - ly, y: cw - lx };
  return { x: lx, y: ch - ly };
}

/** Map an axis-aligned bottom-up PDF box into top-left origin points. */
export function toTopLeftRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cropBox: [number, number, number, number],
  rotation: number
): Rect {
  const p1 = toTopLeftPoint(x0, y0, cropBox, rotation);
  const p2 = toTopLeftPoint(x1, y1, cropBox, rotation);
  const minX = Math.min(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  return {
    x: minX,
    y: minY,
    w: Math.max(0, Math.max(p1.x, p2.x) - minX),
    h: Math.max(0, Math.max(p1.y, p2.y) - minY),
  };
}

/** Cull invisible/clipped spans and collapse fake-bold overstrikes (dx <= 0.6pt, dy <= 0.6pt). */
export function normalizeSpans(
  raw: TextSpan[],
  pageW: number,
  pageH: number,
  keepInvisibleOcr = false
): TextSpan[] {
  const visible = raw.filter((s) => {
    if (!s.text || !s.text.trim()) return false;
    if (s.fontSize <= 0.5) return false;
    if (s.alpha !== undefined && s.alpha <= 0.01) return false;
    if (s.renderMode === 3 && !keepInvisibleOcr) return false;
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    if (cx < -2 || cx > pageW + 2 || cy < -2 || cy > pageH + 2) return false;
    return true;
  });

  if (visible.length <= 1) return visible;

  const sorted = [...visible].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: TextSpan[] = [];
  for (const s of sorted) {
    const dup = out.find(
      (prev) =>
        prev.text === s.text &&
        Math.abs(prev.x - s.x) <= 0.6 &&
        Math.abs(prev.y - s.y) <= 0.6 &&
        Math.abs(prev.fontSize - s.fontSize) <= 0.5
    );
    if (dup) {
      dup.bold = true;
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

/** De-hyphenate wrapped line endings while preserving real compound hyphens. */
export function joinWrappedLineText(prevText: string, nextText: string): string {
  const a = prevText.replace(/\u00AD+$/, '');
  const b = nextText.replace(/^\s+/, '');
  if (!a) return b;
  if (!b) return a;
  if (/\u00AD$/.test(prevText)) return a + b;
  // Preserve real compound words (e.g., "client-side"), only join broken lowercase splits if soft-hyphenated or mid-word
  if (/[a-z]-$/.test(a) && /^[a-z]/.test(b) && a.length > 2 && !/(?:well|self|client|server|real|multi|sub|non|anti|cross|end|two|one|high|low)-$/i.test(a)) {
    return a.slice(0, -1) + b;
  }
  if (/\s$/.test(a)) return a + b;
  return `${a} ${b}`;
}

const KNOWN_SYMBOL_PUA = new Set(['\uF0B7', '\uF0A7', '\uF076']);

/** Detect broken ToUnicode / garbled font spans (replacement chars or unknown PUA glyphs). */
export function isCorruptedText(text: string): boolean {
  if (!text) return false;
  let bad = 0;
  let total = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    total++;
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '\uFFFD' || (cp >= 0xe000 && cp <= 0xf8ff && !KNOWN_SYMBOL_PUA.has(ch))) {
      bad++;
    }
  }
  return total > 0 && bad / total >= 0.25;
}

export function hasCorruptedUnicode(spans: TextSpan[]): boolean {
  return spans.some((s) => isCorruptedText(s.text));
}
