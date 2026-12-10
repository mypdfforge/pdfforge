import { zlibSync } from 'fflate';
import type { WrappedPdfiumModule } from '@embedpdf/pdfium';
import type { Rect } from '../types';

let pdfiumPromise: Promise<WrappedPdfiumModule> | null = null;

/** Initialize @embedpdf/pdfium once per worker/runtime (browser WASM URL or Node wasmBinary). */
export async function getPdfium(): Promise<WrappedPdfiumModule> {
  if (pdfiumPromise) return pdfiumPromise;
  pdfiumPromise = (async () => {
    const { init } = await import('@embedpdf/pdfium');
    let mod: WrappedPdfiumModule;
    if (typeof process !== 'undefined' && process.versions?.node) {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const wasmPath = path.resolve(process.cwd(), 'node_modules/@embedpdf/pdfium/dist/pdfium.wasm');
      const wasmBinary = fs.readFileSync(wasmPath);
      mod = await init({ wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength) });
    } else {
      const wasmUrl = (await import('@embedpdf/pdfium/pdfium.wasm?url')).default;
      mod = await init({ locateFile: () => wasmUrl });
    }
    mod.PDFiumExt_Init();
    return mod;
  })();
  return pdfiumPromise;
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Encode tightly packed RGBA bytes into a valid PNG Uint8Array using fflate. */
export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0; // filter type 0
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlibSync(raw, { level: 6 });

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idat);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) { out.set(part, off); off += part.length; }
  return out;
}

export interface RenderedBitmap {
  png: Uint8Array;
  rgba: Uint8Array;
  pxW: number;
  pxH: number;
}

/**
 * Render a PDF page (or cropped top-left point region) at `dpi` via PDFium WASM.
 * Frees all PDFium pages/documents/bitmaps before returning.
 */
export async function renderPdfRegion(
  pdfBytes: Uint8Array,
  pageIndex: number,
  regionPt?: Rect | null,
  dpi = 300,
  password = ''
): Promise<RenderedBitmap> {
  const m = await getPdfium();
  const dataPtr = m.pdfium.wasmExports.malloc(pdfBytes.byteLength);
  let doc = 0;
  let page = 0;
  let bitmap = 0;
  try {
    m.pdfium.HEAPU8.set(pdfBytes, dataPtr);
    doc = m.FPDF_LoadMemDocument(dataPtr, pdfBytes.byteLength, password);
    if (!doc) throw new Error(`PDFium failed to load document (err=${m.FPDF_GetLastError()})`);
    page = m.FPDF_LoadPage(doc, pageIndex);
    if (!page) throw new Error(`PDFium failed to load page ${pageIndex}`);

    const pageW = m.FPDF_GetPageWidthF(page);
    const pageH = m.FPDF_GetPageHeightF(page);
    const scale = dpi / 72;
    const fullW = Math.max(1, Math.round(pageW * scale));
    const fullH = Math.max(1, Math.round(pageH * scale));

    const rx = regionPt ? Math.max(0, Math.floor(regionPt.x * scale)) : 0;
    const ry = regionPt ? Math.max(0, Math.floor(regionPt.y * scale)) : 0;
    const rw = regionPt ? Math.max(1, Math.min(fullW - rx, Math.ceil(regionPt.w * scale))) : fullW;
    const rh = regionPt ? Math.max(1, Math.min(fullH - ry, Math.ceil(regionPt.h * scale))) : fullH;

    // Cap extreme dimensions to keep memory safe
    const cap = Math.min(1, 3600 / Math.max(rw, rh));
    const outW = Math.max(1, Math.round(rw * cap));
    const outH = Math.max(1, Math.round(rh * cap));

    bitmap = m.FPDFBitmap_Create(outW, outH, 1);
    if (!bitmap) throw new Error('PDFium failed to allocate bitmap');
    m.FPDFBitmap_FillRect(bitmap, 0, 0, outW, outH, 0xffffffff);
    m.FPDF_RenderPageBitmap(
      bitmap,
      page,
      Math.round(-rx * cap),
      Math.round(-ry * cap),
      Math.round(fullW * cap),
      Math.round(fullH * cap),
      0,
      0x10 // FPDF_ANNOT
    );

    const bufPtr = m.FPDFBitmap_GetBuffer(bitmap);
    const stride = m.FPDFBitmap_GetStride(bitmap);
    const heap = m.pdfium.HEAPU8;
    const rgba = new Uint8Array(outW * outH * 4);
    for (let y = 0; y < outH; y++) {
      const srcRow = bufPtr + y * stride;
      const dstRow = y * outW * 4;
      for (let x = 0; x < outW; x++) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        // PDFium BGRA → RGBA
        rgba[di] = heap[si + 2];
        rgba[di + 1] = heap[si + 1];
        rgba[di + 2] = heap[si];
        rgba[di + 3] = heap[si + 3];
      }
    }
    return { png: encodeRgbaToPng(rgba, outW, outH), rgba, pxW: outW, pxH: outH };
  } finally {
    if (bitmap) m.FPDFBitmap_Destroy(bitmap);
    if (page) m.FPDF_ClosePage(page);
    if (doc) m.FPDF_CloseDocument(doc);
    m.pdfium.wasmExports.free(dataPtr);
  }
}
