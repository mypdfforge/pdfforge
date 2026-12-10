const FONT_MAP: Record<string, string> = {
  helvetica: 'Arial',
  'helvetica-bold': 'Arial',
  'helvetica-oblique': 'Arial',
  'helvetica-boldoblique': 'Arial',
  nimbussanl: 'Arial',
  arial: 'Arial',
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

const NARROW_CHARS = new Set([...'iljtfrI1.,:;!\'"|()[] ']);
const WIDE_CHARS = new Set([...'mwMWGOQD@%&#']);

export function normalizeWordFontName(pdfFont: string): string {
  const clean = pdfFont.replace(/^[A-Z0-9]{6}\+/, '').trim();
  const key = clean.toLowerCase().replace(/[\s_]+/g, '');
  if (FONT_MAP[key]) return FONT_MAP[key];
  const base = key.replace(/[-,](bold|italic|oblique|regular|medium|light|semibold).*$/i, '');
  if (FONT_MAP[base]) return FONT_MAP[base];
  return clean.split(/[-,]/)[0] || 'Arial';
}

export function estimateWordWidthPt(text: string, fontName: string, fontSizePt: number, bold = false): number {
  const avg = AVG_EM_WIDTH[fontName] ?? 510;
  let units = 0;
  for (const ch of text) {
    if (NARROW_CHARS.has(ch)) units += avg * 0.62;
    else if (WIDE_CHARS.has(ch)) units += avg * 1.38;
    else units += avg;
  }
  const boldFactor = bold ? 1.04 : 1.0;
  return (units / 1000) * fontSizePt * boldFactor;
}

export interface CondensationStyle {
  spacingTwips: number; // [-12..0]
  scalePct: number;     // [92..100]
}

/** Compute micro-condensation (<w:spacing> and <w:w>) so Word line wraps match the PDF. */
export function computeFontCondensation(
  text: string,
  fontName: string,
  fontSizePt: number,
  pdfLineWidthPt: number,
  bold = false
): CondensationStyle {
  if (!text || pdfLineWidthPt <= 0 || fontSizePt <= 0) return { spacingTwips: 0, scalePct: 100 };
  const est = estimateWordWidthPt(text, fontName, fontSizePt, bold);
  if (est <= pdfLineWidthPt * 1.015) return { spacingTwips: 0, scalePct: 100 };

  const excessPt = est - pdfLineWidthPt;
  const charCount = Math.max(1, text.length - 1);
  const perCharTwips = Math.round((-excessPt * 20) / charCount);
  const spacingTwips = Math.max(-12, Math.min(0, perCharTwips));

  const remainingPt = est + (spacingTwips * charCount) / 20 - pdfLineWidthPt;
  let scalePct = 100;
  if (remainingPt > 0.5) {
    scalePct = Math.max(92, Math.min(100, Math.floor((pdfLineWidthPt / (est + (spacingTwips * charCount) / 20)) * 100)));
  }
  return { spacingTwips, scalePct };
}
