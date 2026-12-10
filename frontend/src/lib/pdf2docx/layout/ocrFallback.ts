import type { TextSpan } from '../types';
import { renderPdfRegion } from '../extractors/pdfiumRasterizer';

/**
 * Lazy-loaded OCR fallback using our own ONNX/PaddleOCR WASM engine (paddleOcr.js),
 * triggered exclusively when a scanned/image-only page is detected.
 */
export async function runScannedPageOcr(
  pdfBytes: Uint8Array,
  pageIndex: number,
  pageWidthPt: number,
  pageHeightPt: number,
  dpi = 300,
  password = ''
): Promise<TextSpan[]> {
  const { getPaddleOCREngine, ocrRawLines } = await import('../../../utils/paddleOcr.js');
  const rendered = await renderPdfRegion(pdfBytes, pageIndex, null, dpi, password);
  const engine = await getPaddleOCREngine(undefined, 'default');

  const imageData =
    typeof ImageData !== 'undefined'
      ? new ImageData(new Uint8ClampedArray(rendered.rgba), rendered.pxW, rendered.pxH)
      : { data: new Uint8ClampedArray(rendered.rgba), width: rendered.pxW, height: rendered.pxH };

  const rawLines = await ocrRawLines(engine, imageData, { pack: 'default' });
  const scaleX = pageWidthPt / Math.max(1, rendered.pxW);
  const scaleY = pageHeightPt / Math.max(1, rendered.pxH);

  const spans: TextSpan[] = [];
  for (const ln of rawLines || []) {
    const conf = typeof ln.confidence === 'number' ? ln.confidence : 1;
    if (conf < 0.4 || !ln.text?.trim()) continue;
    const b = ln.bbox || ln.box || {};
    const x0 = (b.x0 ?? b.x ?? 0) * scaleX;
    const y0 = (b.y0 ?? b.y ?? 0) * scaleY;
    const x1 = (b.x1 ?? ((b.x ?? 0) + (b.w ?? 0))) * scaleX;
    const y1 = (b.y1 ?? ((b.y ?? 0) + (b.h ?? 0))) * scaleY;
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
