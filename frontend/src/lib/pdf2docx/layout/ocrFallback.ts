import type { Rect, TextSpan } from '../types';
import { renderPdfRegion } from '../extractors/pdfiumRasterizer';

/** Lightweight projection-profile deskew (±8°, 1° step) for tilted scanned pages. */
export function estimateSkewAngleDeg(rgba: Uint8ClampedArray, w: number, h: number): number {
  if (w < 64 || h < 64) return 0;
  const step = Math.max(1, Math.floor(Math.max(w, h) / 220));
  const sw = Math.floor(w / step);
  const sh = Math.floor(h / step);
  const dark = new Uint8Array(sw * sh);
  let darkCount = 0;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = ((y * step) * w + (x * step)) * 4;
      const lum = (rgba[idx] * 3 + rgba[idx + 1] * 6 + rgba[idx + 2]) / 10;
      if (lum < 170) { dark[y * sw + x] = 1; darkCount++; }
    }
  }
  if (darkCount < 10) return 0;

  let bestDeg = 0;
  let bestScore = 0;
  const cx = sw / 2;
  const cy = sh / 2;
  for (let deg = -8; deg <= 8; deg += 1) {
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const proj = new Int32Array(sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (!dark[y * sw + x]) continue;
        const ry = Math.round(-(x - cx) * sin + (y - cy) * cos + cy);
        if (ry >= 0 && ry < sh) proj[ry]++;
      }
    }
    let score = 0;
    for (let r = 0; r < sh; r++) score += proj[r] * proj[r];
    if (score > bestScore) {
      bestScore = score;
      bestDeg = deg;
    }
  }
  return Math.abs(bestDeg) >= 1.5 ? bestDeg : 0;
}

function rotateRgba(rgba: Uint8ClampedArray, w: number, h: number, deg: number): Uint8ClampedArray {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = w / 2;
  const cy = h / 2;
  const out = new Uint8ClampedArray(rgba.length);
  out.fill(255);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.round((x - cx) * cos + (y - cy) * sin + cx);
      const sy = Math.round(-(x - cx) * sin + (y - cy) * cos + cy);
      if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
        const si = (sy * w + sx) * 4;
        const di = (y * w + x) * 4;
        out[di] = rgba[si];
        out[di + 1] = rgba[si + 1];
        out[di + 2] = rgba[si + 2];
        out[di + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * Lazy-loaded OCR fallback using our own ONNX/PaddleOCR WASM engine (paddleOcr.js),
 * triggered on scanned pages or corrupted ToUnicode regions.
 */
export async function runScannedPageOcr(
  pdfBytes: Uint8Array,
  pageIndex: number,
  pageWidthPt: number,
  pageHeightPt: number,
  dpi = 300,
  password = '',
  cropRect: Rect | null = null
): Promise<TextSpan[]> {
  const { getPaddleOCREngine, ocrRawLines } = await import('../../../utils/paddleOcr.js');
  const rendered = await renderPdfRegion(pdfBytes, pageIndex, cropRect, dpi, password);
  const engine = await getPaddleOCREngine(undefined, 'default');

  const skewDeg = cropRect ? 0 : estimateSkewAngleDeg(rendered.rgba, rendered.pxW, rendered.pxH);
  const buf = skewDeg !== 0 ? rotateRgba(rendered.rgba, rendered.pxW, rendered.pxH, -skewDeg) : new Uint8ClampedArray(rendered.rgba);
  const imageData =
    typeof ImageData !== 'undefined'
      ? new ImageData(buf, rendered.pxW, rendered.pxH)
      : { data: buf, width: rendered.pxW, height: rendered.pxH };

  const rawLines = await ocrRawLines(engine, imageData, { pack: 'default' });
  const targetW = cropRect ? cropRect.w : pageWidthPt;
  const targetH = cropRect ? cropRect.h : pageHeightPt;
  const offX = cropRect ? cropRect.x : 0;
  const offY = cropRect ? cropRect.y : 0;
  const scaleX = targetW / Math.max(1, rendered.pxW);
  const scaleY = targetH / Math.max(1, rendered.pxH);

  const spans: TextSpan[] = [];
  for (const ln of rawLines || []) {
    const conf = typeof ln.confidence === 'number' ? ln.confidence : 1;
    if (conf < 0.4 || !ln.text?.trim()) continue;
    const b = ln.bbox || ln.box || {};
    const x0 = offX + (b.x0 ?? b.x ?? 0) * scaleX;
    const y0 = offY + (b.y0 ?? b.y ?? 0) * scaleY;
    const x1 = offX + (b.x1 ?? ((b.x ?? 0) + (b.w ?? 0))) * scaleX;
    const y1 = offY + (b.y1 ?? ((b.y ?? 0) + (b.h ?? 0))) * scaleY;
    const h = Math.max(6, y1 - y0);
    spans.push({
      text: String(ln.text).trim(),
      x: x0,
      y: y0,
      w: Math.max(1, x1 - x0),
      h,
      baselineY: y0 + h * 0.85,
      fontName: 'Arial',
      fontSize: Math.round(Math.min(36, Math.max(7, h * 0.85)) * 10) / 10,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      color: '000000',
      angle: 0,
    });
  }
  return spans;
}
