import type { Rect, StructRole, TextSpan } from '../types';
import { renderPdfRegion } from '../extractors/pdfiumRasterizer';

export type MlLayoutLabel = 'title' | 'text' | 'table' | 'figure' | 'caption' | 'header' | 'footer';

export interface MlLayoutBox extends Rect {
  label: MlLayoutLabel;
  score: number;
}

const DEFAULT_LABELS: MlLayoutLabel[] = ['text', 'title', 'table', 'figure', 'caption', 'header', 'footer'];
const sessionCache = new Map<string, Promise<unknown>>();

async function loadModelBytes(url: string): Promise<ArrayBuffer> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open('pdf2docx-ml-v1');
      const hit = await cache.match(url);
      if (hit) return await hit.arrayBuffer();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`ML model HTTP ${res.status}`);
      await cache.put(url, res.clone());
      return await res.arrayBuffer();
    } catch { /* fall back to direct fetch */ }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ML model HTTP ${res.status}`);
  return await res.arrayBuffer();
}

async function getSession(modelUrl: string): Promise<{ run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>; inputNames: string[]; ort: any }> {
  const ortMod = (globalThis as any).ort;
  if (!ortMod) throw new Error('onnxruntime-web (globalThis.ort) is not loaded');
  if (!sessionCache.has(modelUrl)) {
    sessionCache.set(
      modelUrl,
      loadModelBytes(modelUrl).then((buf) =>
        ortMod.InferenceSession.create(new Uint8Array(buf), {
          executionProviders: ['webgpu', 'wasm'],
        })
      )
    );
  }
  const sess = (await sessionCache.get(modelUrl)) as {
    run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>;
    inputNames: string[];
  };
  return { ...sess, ort: ortMod };
}

function iou(a: Rect, b: Rect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  return inter / Math.max(1e-6, a.w * a.h + b.w * b.h - inter);
}

/** Non-maximum suppression for raw YOLO/DocLayout predictions `[x1, y1, x2, y2, score, classId]`. */
export function decodeAndNmsDetections(
  raw: Float32Array,
  dims: number[],
  scaleX: number,
  scaleY: number,
  scoreThresh = 0.35,
  iouThresh = 0.45
): MlLayoutBox[] {
  const rows = dims.length === 3 ? dims[1] : dims[0] || 0;
  const cols = dims.length === 3 ? dims[2] : dims[1] || 6;
  if (rows <= 0 || cols < 6) return [];

  const cands: MlLayoutBox[] = [];
  for (let i = 0; i < rows; i++) {
    const off = i * cols;
    const x1 = raw[off] * scaleX;
    const y1 = raw[off + 1] * scaleY;
    const x2 = raw[off + 2] * scaleX;
    const y2 = raw[off + 3] * scaleY;
    const score = raw[off + 4];
    const cls = Math.round(raw[off + 5]);
    if (score < scoreThresh || x2 <= x1 || y2 <= y1) continue;
    cands.push({
      x: Math.max(0, x1),
      y: Math.max(0, y1),
      w: x2 - x1,
      h: y2 - y1,
      score,
      label: DEFAULT_LABELS[cls] ?? 'text',
    });
  }

  cands.sort((a, b) => b.score - a.score);
  const kept: MlLayoutBox[] = [];
  for (const c of cands) {
    if (!kept.some((k) => iou(k, c) >= iouThresh)) kept.push(c);
  }
  return kept;
}

/**
 * Lazy-loaded ONNX layout detector (PP-DocLayout / DocLayout-YOLO INT8 via onnxruntime-web).
 * Returns [] gracefully when no modelUrl is provided or runtime/fetch fails.
 */
export async function detectPageLayoutMl(
  pdfBytes: Uint8Array,
  pageIndex: number,
  pageWidthPt: number,
  pageHeightPt: number,
  modelUrl?: string,
  password = ''
): Promise<MlLayoutBox[]> {
  if (!modelUrl) return [];
  try {
    const size = 640;
    const rendered = await renderPdfRegion(pdfBytes, pageIndex, null, 144, password);
    const { run, inputNames, ort } = await getSession(modelUrl);

    const nchw = new Float32Array(3 * size * size);
    const plane = size * size;
    const sx = rendered.pxW / size;
    const sy = rendered.pxH / size;
    for (let y = 0; y < size; y++) {
      const srcY = Math.min(rendered.pxH - 1, Math.floor(y * sy));
      for (let x = 0; x < size; x++) {
        const srcX = Math.min(rendered.pxW - 1, Math.floor(x * sx));
        const si = (srcY * rendered.pxW + srcX) * 4;
        const di = y * size + x;
        nchw[di] = rendered.rgba[si] / 255;
        nchw[plane + di] = rendered.rgba[si + 1] / 255;
        nchw[plane * 2 + di] = rendered.rgba[si + 2] / 255;
      }
    }

    const inputName = inputNames[0] || 'images';
    const outputs = await run({ [inputName]: new ort.Tensor('float32', nchw, [1, 3, size, size]) });
    const firstOut = Object.values(outputs)[0];
    if (!firstOut?.data) return [];
    return decodeAndNmsDetections(firstOut.data, firstOut.dims, pageWidthPt / size, pageHeightPt / size);
  } catch {
    return [];
  }
}

/** Tag untagged spans falling inside ML-detected title boxes as H2 roles. */
export function applyMlTitleHints(
  boxes: MlLayoutBox[],
  spans: TextSpan[],
  structRoles: Map<number, StructRole>
): void {
  const titles = boxes.filter((b) => b.label === 'title');
  if (!titles.length) return;
  let synthId = -1000;
  for (const sp of spans) {
    if (sp.mcid != null && structRoles.has(sp.mcid)) continue;
    const cx = sp.x + sp.w / 2;
    const cy = sp.y + sp.h / 2;
    if (titles.some((t) => cx >= t.x && cx <= t.x + t.w && cy >= t.y && cy <= t.y + t.h)) {
      const id = synthId--;
      sp.mcid = id;
      structRoles.set(id, sp.fontSize >= 18 ? 'H1' : 'H2');
    }
  }
}
