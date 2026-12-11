import type {
  AnalyzedPage,
  ConversionProgress,
  ConversionResult,
  DocBlock,
  ImageBlock,
  PageIR,
  PdfToDocxOptions,
  WordLine,
} from './types';
import { extractPageIR } from './extractors/pdfjsExtractor';
import { hasCorruptedUnicode, isCorruptedText } from './extractors/pageNormalizer';
import { renderPdfRegion } from './extractors/pdfiumRasterizer';
import { classifyVectors } from './layout/vectorClassifier';
import { detectHeadersAndFooters, filterWatermarks } from './layout/headerFooterDetector';
import { assembleWordLines, computeBodyFontSize } from './layout/paragraphAndListBuilder';
import { reconstructTables } from './layout/tableReconstructor';
import { solveReadingOrderAndColumns } from './layout/columnAndReadingOrder';
import { applyMlTitleHints, detectPageLayoutMl } from './layout/mlLayoutDetector';
import { runScannedPageOcr } from './layout/ocrFallback';
import { compileDocx } from './ooxml/docxCompiler';

export type { PdfToDocxOptions, ConversionProgress, ConversionResult };

async function loadPdfjsLib() {
  const mod: any = await import('pdfjs-dist/legacy/build/pdf.js');
  const lib: any = mod?.getDocument ? mod : (mod?.default ?? mod);
  if (typeof globalThis !== 'undefined' && !(globalThis as any).pdfjsWorker?.WorkerMessageHandler) {
    try { await import('pdfjs-dist/legacy/build/pdf.worker.js'); } catch { /* node/main-thread */ }
  }
  if (lib.GlobalWorkerOptions) lib.GlobalWorkerOptions.workerSrc = '';
  return lib;
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    const err = new Error('Conversion cancelled');
    (err as any).code = 'ABORTED';
    throw err;
  }
}

/**
 * Core 10-stage PDF → DOCX pipeline (runs inside Web Worker or directly in Node/Vitest).
 */
export async function convertPdfToDocxCore(
  pdfBytes: Uint8Array | ArrayBuffer,
  options: PdfToDocxOptions = {}
): Promise<ConversionResult> {
  const t0 = Date.now();
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const {
    mode = 'flow',
    enableOcr = true,
    vectorDpi = 300,
    detectHeadersFooters = true,
    fontCondensation = true,
    useMlLayout = false,
    mlLayoutModelUrl,
    pageRange,
    password = '',
    signal,
    onProgress,
  } = options;

  const emit = (stage: ConversionProgress['stage'], currentPage: number, totalPages: number, percent: number, message: string) => {
    onProgress?.({ stage, currentPage, totalPages, percent: Math.round(percent), message });
  };

  checkAborted(signal);
  emit('loading', 0, 0, 2, 'Loading PDF document…');

  const pdfjs = await loadPdfjsLib();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    password: password || undefined,
    isEvalSupported: false,
    verbosity: 0,
  });
  const pdf = await task.promise;

  let tablesDetected = 0;
  let imagesExtracted = 0;
  let vectorRegionsRasterized = 0;
  let ocrPagesProcessed = 0;

  try {
    const total = pdf.numPages;
    const startPage = Math.max(1, pageRange?.start ?? 1);
    const endPage = Math.min(total, pageRange?.end ?? total);
    const count = Math.max(0, endPage - startPage + 1);

    const irs: PageIR[] = [];
    for (let p = startPage; p <= endPage; p++) {
      checkAborted(signal);
      emit('extracting', p - startPage + 1, count, 5 + 45 * ((p - startPage) / Math.max(1, count)), `Extracting page ${p} of ${total}…`);
      const page = await pdf.getPage(p);
      try {
        const ir = await extractPageIR(page, p - 1, pdfjs.OPS);
        if (ir.isScanned && enableOcr) {
          emit('ocr', p - startPage + 1, count, 5 + 45 * ((p - startPage) / Math.max(1, count)), `Running OCR on page ${p}…`);
          try {
            const ocrSpans = await runScannedPageOcr(bytes, p - 1, ir.width, ir.height, vectorDpi, password);
            if (ocrSpans.length) {
              ir.spans = ocrSpans;
              ir.images = []; // replaced by editable OCR text
              ocrPagesProcessed++;
            }
          } catch { /* fallback to raster image below */ }
          if (ir.spans.length === 0 && ir.images.length === 0) {
            try {
              const rendered = await renderPdfRegion(bytes, p - 1, null, 200, password);
              ir.images.push({ x: 0, y: 0, w: ir.width, h: ir.height, data: rendered.png, ext: 'png', pxW: rendered.pxW, pxH: rendered.pxH });
            } catch { /* ignore */ }
          }
        } else if (!ir.isScanned && enableOcr && hasCorruptedUnicode(ir.spans)) {
          // Hybrid ToUnicode fallback: replace only garbled/PUA spans via OCR crop
          try {
            const bad = ir.spans.filter((s) => isCorruptedText(s.text));
            const clean = ir.spans.filter((s) => !isCorruptedText(s.text));
            const minX = Math.max(0, Math.min(...bad.map((s) => s.x)) - 4);
            const minY = Math.max(0, Math.min(...bad.map((s) => s.y)) - 4);
            const maxX = Math.min(ir.width, Math.max(...bad.map((s) => s.x + s.w)) + 4);
            const maxY = Math.min(ir.height, Math.max(...bad.map((s) => s.y + s.h)) + 4);
            const ocrSpans = await runScannedPageOcr(bytes, p - 1, ir.width, ir.height, vectorDpi, password, {
              x: minX,
              y: minY,
              w: Math.max(12, maxX - minX),
              h: Math.max(12, maxY - minY),
            });
            if (ocrSpans.length) {
              ir.spans = [...clean, ...ocrSpans];
              ocrPagesProcessed++;
            }
          } catch { /* keep vector spans */ }
        }
        if ((useMlLayout || ir.isScanned) && mlLayoutModelUrl) {
          const mlBoxes = await detectPageLayoutMl(bytes, p - 1, ir.width, ir.height, mlLayoutModelUrl, password);
          applyMlTitleHints(mlBoxes, ir.spans, ir.structRoles);
        }
        irs.push(ir);
      } finally {
        try { page.cleanup(); } catch { /* ignore */ }
      }
    }

    checkAborted(signal);
    emit('analyzing', count, count, 55, 'Analyzing layout, tables, and reading order…');

    const pageLinesAll: WordLine[][] = [];
    const pageVectors = irs.map((ir) => classifyVectors(ir));
    const pageTables: Array<{ tables: ReturnType<typeof reconstructTables>['tables']; remainingLines: WordLine[] }> = [];

    // First pass: estimate body size across non-table spans
    const rawLinesPerPage = irs.map((ir) => assembleWordLines(filterWatermarks(ir.spans), ir.structRoles));
    const bodySize = computeBodyFontSize(rawLinesPerPage);

    for (let i = 0; i < irs.length; i++) {
      const ir = irs[i];
      const vec = pageVectors[i];
      const cleanSpans = filterWatermarks(ir.spans);
      const { tables, remainingSpans } = reconstructTables(cleanSpans, vec.rulingLines, vec.containers, bodySize);
      tablesDetected += tables.length;
      const lines = assembleWordLines(remainingSpans, ir.structRoles);
      pageLinesAll.push(lines);
      pageTables.push({ tables, remainingLines: lines });
    }

    const hf = detectHeadersAndFooters(
      pageLinesAll,
      irs.map((ir) => ir.height),
      irs.map((ir) => ir.width),
      detectHeadersFooters
    );

    const analyzedPages: AnalyzedPage[] = [];
    for (let i = 0; i < irs.length; i++) {
      checkAborted(signal);
      const ir = irs[i];
      const vec = pageVectors[i];
      const bodyLines = hf.bodyLinesPerPage[i];
      const flowBlocks = solveReadingOrderAndColumns(bodyLines, ir.width, bodySize, vec.dividers, vec.containers);

      const imageBlocks: ImageBlock[] = ir.images.map((im) => {
        imagesExtracted++;
        return { type: 'image', x: im.x, y: im.y, w: im.w, h: im.h, data: im.data, ext: im.ext, alignment: 'center' };
      });

      // Rasterize complex non-table vector artwork clusters at 300 DPI via PDFium WASM
      for (const art of vec.artworkBoxes.slice(0, 8)) {
        try {
          const rendered = await renderPdfRegion(bytes, ir.pageIndex, art, vectorDpi, password);
          vectorRegionsRasterized++;
          imageBlocks.push({
            type: 'image',
            x: art.x,
            y: art.y,
            w: art.w,
            h: art.h,
            data: rendered.png,
            ext: 'png',
            alignment: 'center',
          });
        } catch { /* optional vector snapshot */ }
      }

      const allBlocks: DocBlock[] = [...pageTables[i].tables, ...flowBlocks, ...imageBlocks].sort(
        (a, b) => a.y - b.y || a.x - b.x
      );

      analyzedPages.push({
        pageIndex: ir.pageIndex,
        width: ir.width,
        height: ir.height,
        blocks: allBlocks,
      });
    }

    checkAborted(signal);
    emit('compiling', count, count, 88, 'Compiling OOXML .docx archive…');

    const docxBytes = compileDocx(analyzedPages, {
      mode,
      fontCondensation,
      header: hf.header,
      footer: hf.footer,
    });

    emit('done', count, count, 100, 'Done');
    return {
      docxBytes,
      stats: {
        pageCount: irs.length,
        tablesDetected,
        imagesExtracted,
        vectorRegionsRasterized,
        ocrPagesProcessed,
        durationMs: Date.now() - t0,
      },
    };
  } finally {
    try { await task.destroy(); } catch { /* ignore */ }
  }
}

/** Public API: uses dedicated Web Worker in browser when available, else runs directly. */
export async function convertPdfToDocx(
  pdfBytes: Uint8Array | ArrayBuffer,
  options: PdfToDocxOptions = {}
): Promise<ConversionResult> {
  if (typeof Worker !== 'undefined') {
    try {
      const { convertInWorker } = await import('./worker/workerClient');
      return await convertInWorker(pdfBytes, options);
    } catch (err: any) {
      if (err?.code === 'ABORTED' || options.signal?.aborted) throw err;
      // Fallback to in-thread execution if Worker init fails (e.g. CSP/mocked env)
    }
  }
  return convertPdfToDocxCore(pdfBytes, options);
}
