const FONT_MAP: Record<string, string> = {
  helvetica: 'Arial',
  'helvetica-bold': 'Arial',
  'helvetica-oblique': 'Arial',
  'helvetica-boldoblique': 'Arial',
  nimbussanl: 'Arial',
  arial: 'Arial',
  arialmt: 'Arial',
  liberationsans: 'Arial',
  liberationserif: 'Times New Roman',
  liberationmono: 'Courier New',
  timesnewromanpsmt: 'Times New Roman',
  timesnewromanps: 'Times New Roman',
  couriernewpsmt: 'Courier New',
  times: 'Times New Roman',
  'times-roman': 'Times New Roman',
  'times-bold': 'Times New Roman',
  'times-italic': 'Times New Roman',
  'times-bolditalic': 'Times New Roman',
  nimbusrom: 'Times New Roman',
  timesnewroman: 'Times New Roman',
  courier: 'Courier New',
  'courier-bold': 'Courier New',
  'courier-oblique': 'Courier New',
  couriernew: 'Courier New',
  calibri: 'Calibri',
  carlito: 'Calibri',
  cambria: 'Cambria',
  caladea: 'Cambria',
  georgia: 'Georgia',
  consolas: 'Consolas',
  segoeui: 'Segoe UI',
};

// Average glyph width in 1/1000 em for standard Word fonts
const AVG_EM_WIDTH: Record<string, number> = {
  Arial: 520,
  Calibri: 490,
  'Times New Roman': 470,
  Georgia: 515,
  'Courier New': 600,
  Consolas: 550,
  'Segoe UI': 500,
};

// Real Helvetica/Arial advance widths (1/1000 em, AFM) for ASCII 0x20..0x7E - Arial is metric-compatible.
const HELV_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

const NARROW_CHARS = new Set([...'iljtfrI1.,:;!\'"|()[] ']);
const WIDE_CHARS = new Set([...'mwMWGOQD@%&#']);

const SAFE_WORD_FONTS = new Set([
  'Arial', 'Calibri', 'Times New Roman', 'Cambria', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS',
  'Courier New', 'Consolas', 'Segoe UI', 'Garamond', 'Palatino Linotype', 'Book Antiqua', 'Century Gothic',
  'Lucida Console', 'Candara', 'Corbel', 'Constantia', 'Calibri Light', 'Arial Narrow', 'Symbol',
]);
const CLASS_FALLBACK: Record<'sans' | 'serif' | 'mono', string> = { sans: 'Arial', serif: 'Times New Roman', mono: 'Courier New' };

export type FontClass = 'sans' | 'serif' | 'mono';

/**
 * Map a PDF font name to a font that actually exists in Word. Generic or embedded-only names
 * (e.g. "CustomFont", "g_d0_f1", "Inter") fall back to the family class reported by the font descriptor
 * instead of being written verbatim (Word would substitute them unpredictably).
 */
export function normalizeWordFontName(pdfFont: string, fontClass?: FontClass): string {
  const clean = (pdfFont || '').replace(/^[A-Z0-9]{6}\+/, '').trim();
  const key = clean.toLowerCase().replace(/[\s_]+/g, '');
  const fromClass = () => CLASS_FALLBACK[fontClass ?? 'sans'];
  if (fontClass === 'mono') return /courier|consolas/i.test(clean) ? (FONT_MAP[key] || FONT_MAP[key.replace(/[-,].*$/, '')] || 'Courier New') : 'Courier New';
  if (FONT_MAP[key]) return FONT_MAP[key];
  const base = key.replace(/[-,](bold|italic|oblique|regular|medium|light|semibold|bolditalic|boldoblique|black|heavy|roman|book|normal).*$/i, '');
  if (FONT_MAP[base]) return FONT_MAP[base];
  const family = clean.split(/[-,]/)[0].replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  if (SAFE_WORD_FONTS.has(family)) return family;
  if (/mono|courier|consolas|typewriter/i.test(clean)) return 'Courier New';
  if (/times|serif(?!.*sans)|garamond|georgia|minion|palatino|cambria|roman/i.test(clean) && !/sans/i.test(clean)) return 'Times New Roman';
  return fromClass();
}

function glyphUnits(ch: string, bold: boolean, avg: number): number {
  const c = ch.codePointAt(0)!;
  if (c >= 0x20 && c <= 0x7e) return (bold ? HELV_BOLD : HELV_REG)[c - 0x20];
  if (c === 0xa0) return 278;
  if (c >= 0x2e80) return 1000; // CJK full-width
  if (c >= 0x300 && c <= 0x36f) return 0; // combining marks
  return avg;
}

/** Estimated advance width of `text` in Word using Arial-compatible metrics (exact for Arial/Helvetica). */
export function estimateWordWidthPt(text: string, fontName: string, fontSizePt: number, bold = false): number {
  const avg = AVG_EM_WIDTH[fontName] ?? 510;
  let units = 0;
  if (fontName === 'Arial') {
    for (const ch of text) units += glyphUnits(ch, bold, 556);
  } else {
    for (const ch of text) {
      if (NARROW_CHARS.has(ch)) units += avg * 0.62;
      else if (WIDE_CHARS.has(ch)) units += avg * 1.38;
      else units += avg;
    }
    if (bold) units *= 1.04;
  }
  return (units / 1000) * fontSizePt;
}

export interface CondensationStyle {
  spacingTwips: number; // [-8..0]
  scalePct: number;     // [94..100]
}

/**
 * Compute micro-condensation (<w:spacing>/<w:w>) so Word's wrap matches the PDF.
 * Callers must pass ONE source line at a time (text + the width that line occupies in the PDF).
 */
export function computeFontCondensation(
  text: string,
  fontName: string,
  fontSizePt: number,
  pdfLineWidthPt: number,
  bold = false
): CondensationStyle {
  if (!text || pdfLineWidthPt <= 0 || fontSizePt <= 0) return { spacingTwips: 0, scalePct: 100 };
  if (/[\u0590-\u08FF\u0900-\u0DFF\u2E80-\uFFFF]/.test(text)) return { spacingTwips: 0, scalePct: 100 };
  const est = estimateWordWidthPt(text.trim(), fontName, fontSizePt, bold);
  if (est <= pdfLineWidthPt * 1.02) return { spacingTwips: 0, scalePct: 100 };

  const excessPt = est - pdfLineWidthPt;
  const charCount = Math.max(1, text.trim().length - 1);
  const perCharTwips = Math.round((-excessPt * 20) / charCount);
  const spacingTwips = Math.max(-8, Math.min(0, perCharTwips));

  const after = est + (spacingTwips * charCount) / 20;
  let scalePct = 100;
  if (after - pdfLineWidthPt > 0.5) {
    scalePct = Math.max(94, Math.min(100, Math.floor((pdfLineWidthPt / after) * 100)));
  }
  return { spacingTwips, scalePct };
}

/** Condensation for a multi-line paragraph = the requirement of its widest-overflowing source line. */
export function condensationForLines(
  lines: Array<{ text: string; w: number; fontSize: number; bold: boolean }>,
  wordFont: string
): CondensationStyle {
  let best: CondensationStyle = { spacingTwips: 0, scalePct: 100 };
  const need: CondensationStyle[] = [];
  for (const l of lines) need.push(computeFontCondensation(l.text, wordFont, l.fontSize, l.w, l.bold));
  // Median requirement: one odd line must not squeeze the whole paragraph
  const sorted = need.sort((a, b) => a.spacingTwips - b.spacingTwips || a.scalePct - b.scalePct);
  if (sorted.length) best = sorted[Math.floor((sorted.length - 1) * 0.5)];
  return best;
}
