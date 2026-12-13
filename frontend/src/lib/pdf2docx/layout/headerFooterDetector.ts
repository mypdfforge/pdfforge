import type { HeaderFooterItem, TextSpan, WordLine } from '../types';
import { paragraphFromLines } from './paragraphAndListBuilder';

export interface HeaderFooterResult {
  header: HeaderFooterItem | null;
  footer: HeaderFooterItem | null;
  bodyLinesPerPage: WordLine[][];
}

const PAGE_NUM_RE = /\bpage\s+\d+(?:\s+of\s+\d+)?\b|^\d+$/i;

function furnKey(band: 'header' | 'footer', l: WordLine): string {
  const norm = l.text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\d+/g, '#');
  return `${band}|${Math.round(l.x / 8)}|${Math.round(l.y / 8)}|${norm}`;
}

/** Filter out diagonal watermarks (25°–75°). */
export function filterWatermarks(spans: TextSpan[]): TextSpan[] {
  return spans.filter((s) => !(Math.abs(s.angle) >= 25 && Math.abs(s.angle) <= 75));
}

/** Detect recurring header/footer lines across >= 2 pages and promote them to native Word headers/footers. */
export function detectHeadersAndFooters(
  pagesLines: WordLine[][],
  pageHeights: number[],
  pageWidths: number[],
  enabled = true
): HeaderFooterResult {
  const n = pagesLines.length;
  if (!enabled || n < 2) {
    return { header: null, footer: null, bodyLinesPerPage: pagesLines };
  }

  const need = Math.max(2, Math.ceil(n * 0.6));
  const counts = new Map<string, { band: 'header' | 'footer'; count: number; sample: WordLine }>();

  for (let p = 0; p < n; p++) {
    const h = pageHeights[p] || 842;
    const seen = new Set<string>();
    for (const l of pagesLines[p]) {
      const band = l.y <= h * 0.12 ? 'header' : l.y + l.h >= h * 0.88 ? 'footer' : null;
      if (!band) continue;
      const k = furnKey(band, l);
      l.band = band;
      l.furnKey = k;
      if (seen.has(k)) continue;
      seen.add(k);
      const prev = counts.get(k);
      if (prev) prev.count++;
      else counts.set(k, { band, count: 1, sample: l });
    }
  }

  const promoted = new Set<string>();
  const headerSamples: WordLine[] = [];
  const footerSamples: WordLine[] = [];
  for (const [k, v] of counts) {
    if (v.count >= need) {
      promoted.add(k);
      if (v.band === 'header') headerSamples.push(v.sample);
      else footerSamples.push(v.sample);
    }
  }

  const bodyLinesPerPage = pagesLines.map((ls) =>
    ls.filter((l) => !(l.furnKey && promoted.has(l.furnKey)))
  );

  const mkItem = (samples: WordLine[]): HeaderFooterItem | null => {
    if (!samples.length) return null;
    samples.sort((a, b) => a.y - b.y || a.x - b.x);
    const pw = pageWidths[0] || 595;
    const hasPageNumber = samples.some((s) => PAGE_NUM_RE.test(s.text.trim()));
    const blocks = samples.map((s) => {
      const p = paragraphFromLines([s], pw, 11, { marginLeft: 36, marginRight: 36 });
      const cx = (s.x + s.xEnd) / 2;
      const rightGap = pw - s.xEnd;
      if (Math.abs(cx - pw / 2) <= 8 && s.x > 24) p.alignment = 'center';
      else if (s.x > pw * 0.35 && rightGap <= 80) p.alignment = 'right';
      else p.alignment = 'left';
      // Alignment axis must be the text area, not an indented one
      if (p.alignment !== 'left') { p.indentLeftPt = undefined; p.hangingPt = undefined; }
      p.spaceAfterPt = 0;
      p.pdfLineWidthPt = s.w;
      return p;
    });
    return { blocks, hasPageNumber };
  };

  return {
    header: mkItem(headerSamples),
    footer: mkItem(footerSamples),
    bodyLinesPerPage,
  };
}
