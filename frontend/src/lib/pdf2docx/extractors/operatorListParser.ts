import type { Rect, VectorCluster, VectorLine, VectorRect } from '../types';
import { toTopLeftPoint, toTopLeftRect } from './pageNormalizer';

export interface ImagePlacement {
  id: string | null;
  inlineData?: { width: number; height: number; data: Uint8ClampedArray; kind?: number };
  box: Rect;
  isMask: boolean;
}

export interface TextColorSample {
  x: number;
  y: number;
  color: string;
  text?: string;
}

export interface SmallVectorGlyph {
  x: number;
  y: number;
  w: number;
  h: number;
  char: '✓' | '✗';
  color: string;
}

export interface OperatorParseResult {
  lines: VectorLine[];
  rects: VectorRect[];
  artworkClusters: VectorCluster[];
  imagePlacements: ImagePlacement[];
  textColors: TextColorSample[];
  smallGlyphs: SmallVectorGlyph[];
}

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];

const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const apply = (m: Mat, x: number, y: number) => ({
  x: m[0] * x + m[2] * y + m[4],
  y: m[1] * x + m[3] * y + m[5],
});

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

function toHex(r: number, g: number, b: number): string {
  const scale = Math.max(r, g, b) <= 1 ? 255 : 1;
  const h = (v: number) => clamp255(v * scale).toString(16).padStart(2, '0');
  return `${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function parseColorArgs(a: unknown[]): string | null {
  if (!a || !a.length) return null;
  if (typeof a[0] === 'string' && /^#[0-9a-f]{6}$/i.test(a[0])) {
    return a[0].slice(1).toUpperCase();
  }
  if (a.length >= 3 && typeof a[0] === 'number') {
    return toHex(a[0], a[1] as number, a[2] as number);
  }
  return null;
}

const cmykHex = (c: number, m: number, y: number, k: number) =>
  toHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));

const DEFAULT_OPS: Record<string, number> = {
  save: 10,
  restore: 11,
  transform: 12,
  setDash: 17,
  setLineWidth: 18,
  fill: 30,
  eoFill: 31,
  stroke: 32,
  fillStroke: 33,
  closeStroke: 34,
  closeFillStroke: 35,
  eoFillStroke: 36,
  closeEOFillStroke: 37,
  setFillGray: 42,
  setStrokeGray: 43,
  setFillRGBColor: 44,
  setStrokeRGBColor: 45,
  setFillCMYKColor: 46,
  setStrokeCMYKColor: 47,
  setGState: 51,
  beginText: 31,
  endText: 32,
  moveText: 38,
  setLeadingMoveText: 39,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
  showSpacedText: 45,
  nextLineShowText: 46,
  nextLineSetSpacingShowText: 47,
  paintImageMaskXObject: 83,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintFormXObjectBegin: 88,
  paintFormXObjectEnd: 89,
  constructPath: 91,
};

/** Parse PDF.js operator list into normalized top-left vector lines, rects, artwork clusters, and image boxes. */
export function parseOperatorList(
  opList: { fnArray: number[]; argsArray: unknown[][] },
  cropBox: [number, number, number, number],
  rotation: number,
  opsMap: Record<string, number> = DEFAULT_OPS
): OperatorParseResult {
  const OPS = { ...DEFAULT_OPS, ...opsMap };
  const lines: VectorLine[] = [];
  const rects: VectorRect[] = [];
  const rawArt: VectorCluster[] = [];
  const imagePlacements: ImagePlacement[] = [];
  const textColors: TextColorSample[] = [];
  const smallGlyphs: SmallVectorGlyph[] = [];

  let ctm: Mat = [...IDENT];
  let textMat: Mat = [...IDENT];
  const stack: Array<{ ctm: Mat; fill: string | null; stroke: string | null; lw: number; alpha: number; dashed: boolean }> = [];
  let fill: string | null = '000000';
  let stroke: string | null = '000000';
  let lineWidth = 1;
  let alpha = 1;
  let dashed = false;

  let pathRects: Rect[] = [];
  let pathLines: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  let pathCurves: Rect[] = [];
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };

  const pt = (x: number, y: number) => {
    const p = apply(ctm, x, y);
    return toTopLeftPoint(p.x, p.y, cropBox, rotation);
  };

  const emitRect = (rx: number, ry: number, rw: number, rh: number, doFill: boolean, doStroke: boolean) => {
    const a = apply(ctm, rx, ry);
    const b = apply(ctm, rx + rw, ry + rh);
    const box = toTopLeftRect(a.x, a.y, b.x, b.y, cropBox, rotation);
    if (box.w < 0.2 || box.h < 0.2) return;
    rects.push({
      ...box,
      fill: doFill ? fill : null,
      stroke: doStroke ? stroke : null,
      lineWidth,
      alpha,
    });
  };

  const emitLine = (x0: number, y0: number, x1: number, y1: number) => {
    const a = pt(x0, y0);
    const b = pt(x1, y1);
    const isH = Math.abs(a.y - b.y) <= 0.75;
    const isV = Math.abs(a.x - b.x) <= 0.75;
    if (!isH && !isV) {
      const minX = Math.min(a.x, b.x);
      const minY = Math.min(a.y, b.y);
      rawArt.push({ x: minX, y: minY, w: Math.max(1, Math.abs(b.x - a.x)), h: Math.max(1, Math.abs(b.y - a.y)), hasCurves: false });
      return;
    }
    lines.push({
      x1: Math.min(a.x, b.x),
      y1: Math.min(a.y, b.y),
      x2: Math.max(a.x, b.x),
      y2: Math.max(a.y, b.y),
      isHorizontal: isH,
      isVertical: isV,
      stroke,
      lineWidth,
      dashed,
    });
  };

  const paintPath = (doFill: boolean, doStroke: boolean) => {
    for (const r of pathRects) emitRect(r.x, r.y, r.w, r.h, doFill, doStroke);

    // Closed 4-line axis-aligned rectangle
    if (pathLines.length === 4 && pathCurves.length === 0) {
      const xs = pathLines.flatMap((l) => [l.x0, l.x1]);
      const ys = pathLines.flatMap((l) => [l.y0, l.y1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const onEdge = pathLines.every(
        (l) =>
          (Math.abs(l.y0 - l.y1) < 0.75 && (Math.abs(l.y0 - minY) < 0.75 || Math.abs(l.y0 - maxY) < 0.75)) ||
          (Math.abs(l.x0 - l.x1) < 0.75 && (Math.abs(l.x0 - minX) < 0.75 || Math.abs(l.x0 - maxX) < 0.75))
      );
      if (onEdge && maxX - minX >= 0.2 && maxY - minY >= 0.2) {
        emitRect(minX, minY, maxX - minX, maxY - minY, doFill, doStroke);
        pathRects = []; pathLines = []; pathCurves = [];
        return;
      }
    }

    if (doStroke) {
      if (pathLines.length === 2 && pathCurves.length === 0) {
        const pts = pathLines.flatMap((l) => [pt(l.x0, l.y0), pt(l.x1, l.y1)]);
        const minX = Math.min(...pts.map((p) => p.x)), maxX = Math.max(...pts.map((p) => p.x));
        const minY = Math.min(...pts.map((p) => p.y)), maxY = Math.max(...pts.map((p) => p.y));
        const bw = maxX - minX, bh = maxY - minY;
        if (bw >= 4 && bw <= 15 && bh >= 4 && bh <= 15) {
          const q = pts;
          const near = (u: { x: number; y: number }, v: { x: number; y: number }) => Math.hypot(u.x - v.x, u.y - v.y) <= 0.9;
          const segA = [q[0], q[1]], segB = [q[2], q[3]];
          const diag = (sg: typeof segA) => Math.abs(sg[1].x - sg[0].x) > 0.8 && Math.abs(sg[1].y - sg[0].y) > 0.8;
          if (diag(segA) && diag(segB)) {
            const col = stroke || '000000';
            // Orient both strokes left->right
            const L = (sg: typeof segA) => (sg[0].x <= sg[1].x ? sg : [sg[1], sg[0]]);
            const A = L(segA), B = L(segB);
            const connected = near(segA[1], segB[0]) || near(segA[0], segB[0]) || near(segA[1], segB[1]) || near(segA[0], segB[1]);
            let char: '\u2713' | '\u2717' | null = null;
            if (connected) {
              // Check mark: short arm down-right, long arm up-right; vertex is the lowest point (largest y, top-left origin)
              const [first, second] = A[0].x <= B[0].x ? [A, B] : [B, A];
              const vertex = first[1];
              const lowest = Math.max(first[0].y, first[1].y, second[0].y, second[1].y);
              const lenF = Math.hypot(first[1].x - first[0].x, first[1].y - first[0].y);
              const lenS = Math.hypot(second[1].x - second[0].x, second[1].y - second[0].y);
              if (first[1].y >= first[0].y && second[1].y <= second[0].y && Math.abs(vertex.y - lowest) <= 0.9 && lenS > lenF * 1.15) char = '\u2713';
            } else {
              // Cross: the two strokes intersect and have opposite slopes
              const slope = (sg: typeof segA) => (sg[1].y - sg[0].y) / (sg[1].x - sg[0].x);
              const ccw = (a1: any, b1: any, c1: any) => (c1.y - a1.y) * (b1.x - a1.x) > (b1.y - a1.y) * (c1.x - a1.x);
              const cross = ccw(A[0], B[0], B[1]) !== ccw(A[1], B[0], B[1]) && ccw(A[0], A[1], B[0]) !== ccw(A[0], A[1], B[1]);
              if (cross && slope(A) * slope(B) < 0) char = '\u2717';
            }
            if (char) smallGlyphs.push({ x: minX, y: minY, w: bw, h: bh, char, color: col });
          }
        }
      }
      for (const l of pathLines) emitLine(l.x0, l.y0, l.x1, l.y1);
    }
    for (const c of pathCurves) {
      const a = apply(ctm, c.x, c.y);
      const b = apply(ctm, c.x + c.w, c.y + c.h);
      const box = toTopLeftRect(a.x, a.y, b.x, b.y, cropBox, rotation);
      if (box.w >= 1 || box.h >= 1) rawArt.push({ ...box, hasCurves: true });
    }
    pathRects = []; pathLines = []; pathCurves = [];
  };

  const fnArr = opList.fnArray || [];
  const argsArr = opList.argsArray || [];
  for (let i = 0; i < fnArr.length; i++) {
    const fn = fnArr[i];
    const a = argsArr[i] || [];
    if (fn === OPS.save) {
      stack.push({ ctm: [...ctm], fill, stroke, lw: lineWidth, alpha, dashed });
    } else if (fn === OPS.restore) {
      const s = stack.pop();
      if (s) { ctm = s.ctm; fill = s.fill; stroke = s.stroke; lineWidth = s.lw; alpha = s.alpha; dashed = s.dashed; }
    } else if (fn === OPS.transform) {
      ctm = mul(ctm, a as Mat);
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm: [...ctm], fill, stroke, lw: lineWidth, alpha, dashed });
      if (Array.isArray(a[0])) ctm = mul(ctm, a[0] as Mat);
    } else if (fn === OPS.paintFormXObjectEnd) {
      const s = stack.pop();
      if (s) { ctm = s.ctm; fill = s.fill; stroke = s.stroke; lineWidth = s.lw; alpha = s.alpha; dashed = s.dashed; }
    } else if (fn === OPS.setLineWidth) {
      lineWidth = Math.max(0.1, Number(a[0]) || 1);
    } else if (fn === OPS.setDash) {
      dashed = Array.isArray(a[0]) && a[0].length > 0;
    } else if (fn === OPS.setFillRGBColor) {
      fill = parseColorArgs(a) ?? fill;
    } else if (fn === OPS.setStrokeRGBColor) {
      stroke = parseColorArgs(a) ?? stroke;
    } else if (fn === OPS.setFillGray) {
      const g = Number(a[0]) || 0;
      fill = toHex(g, g, g);
    } else if (fn === OPS.setStrokeGray) {
      const g = Number(a[0]) || 0;
      stroke = toHex(g, g, g);
    } else if (fn === OPS.setFillCMYKColor) {
      fill = cmykHex(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
    } else if (fn === OPS.setStrokeCMYKColor) {
      stroke = cmykHex(Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]));
    } else if (fn === OPS.setGState) {
      const pairs = Array.isArray(a[0]) ? a[0] : Object.entries((a[0] as Record<string, unknown>) || {});
      for (const [k, v] of pairs) {
        if (k === 'ca') alpha = Number(v);
        else if (k === 'LW') lineWidth = Number(v);
      }
    } else if (fn === OPS.beginText) {
      textMat = [...IDENT];
    } else if (fn === OPS.setTextMatrix && a.length >= 6) {
      textMat = [Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3]), Number(a[4]), Number(a[5])];
    } else if ((fn === OPS.moveText || fn === OPS.setLeadingMoveText) && a.length >= 2) {
      textMat = mul(textMat, [1, 0, 0, 1, Number(a[0]) || 0, Number(a[1]) || 0]);
    } else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
      const m = mul(ctm, textMat);
      const p = toTopLeftPoint(m[4], m[5], cropBox, rotation);
      const runText = Array.isArray(a[0])
        ? a[0]
            .map((g: unknown) =>
              g && typeof g === 'object' && 'unicode' in g ? String((g as { unicode?: string }).unicode || '') : ''
            )
            .join('')
        : '';
      textColors.push({ x: p.x, y: p.y, color: fill || '000000', text: runText });
    } else if (fn === OPS.constructPath) {
      pathRects = []; pathLines = []; pathCurves = [];
      const ops = (a[0] as number[]) || [];
      const co = (a[1] as number[]) || [];
      let k = 0;
      for (const op of ops) {
        if (op === 19) {
          const x = co[k++], y = co[k++], w = co[k++], h = co[k++];
          pathRects.push({ x, y, w, h });
          cur = { x, y }; start = { ...cur };
        } else if (op === 13) {
          cur = { x: co[k++], y: co[k++] }; start = { ...cur };
        } else if (op === 14) {
          const nx = co[k++], ny = co[k++];
          pathLines.push({ x0: cur.x, y0: cur.y, x1: nx, y1: ny });
          cur = { x: nx, y: ny };
        } else if (op === 18) {
          pathLines.push({ x0: cur.x, y0: cur.y, x1: start.x, y1: start.y });
          cur = { ...start };
        } else if (op === 15) {
          const x1 = co[k++], y1 = co[k++], x2 = co[k++], y2 = co[k++], x3 = co[k++], y3 = co[k++];
          const minX = Math.min(cur.x, x1, x2, x3), maxX = Math.max(cur.x, x1, x2, x3);
          const minY = Math.min(cur.y, y1, y2, y3), maxY = Math.max(cur.y, y1, y2, y3);
          pathCurves.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
          cur = { x: x3, y: y3 };
        } else if (op === 16 || op === 17) {
          const x1 = co[k++], y1 = co[k++], x2 = co[k++], y2 = co[k++];
          const minX = Math.min(cur.x, x1, x2), maxX = Math.max(cur.x, x1, x2);
          const minY = Math.min(cur.y, y1, y2), maxY = Math.max(cur.y, y1, y2);
          pathCurves.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
          cur = { x: x2, y: y2 };
        }
      }
    } else if (fn === OPS.stroke || fn === OPS.closeStroke) {
      paintPath(false, true);
    } else if (fn === OPS.fill || fn === OPS.eoFill) {
      paintPath(true, false);
    } else if (fn === OPS.fillStroke || fn === OPS.closeFillStroke || fn === OPS.eoFillStroke || fn === OPS.closeEOFillStroke) {
      paintPath(true, true);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintImageMaskXObject || fn === OPS.paintInlineImageXObject) {
      const corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 0, 1), apply(ctm, 1, 1)];
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      const box = toTopLeftRect(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), cropBox, rotation);
      if (box.w >= 12 && box.h >= 12) {
        if (fn === OPS.paintInlineImageXObject) {
          const imgObj = a[0] as { width: number; height: number; data: Uint8ClampedArray; kind?: number } | undefined;
          imagePlacements.push({ id: null, inlineData: imgObj, box, isMask: false });
        } else {
          imagePlacements.push({ id: typeof a[0] === 'string' ? a[0] : null, box, isMask: fn === OPS.paintImageMaskXObject });
        }
      }
    }
  }

  return { lines, rects, artworkClusters: clusterArtwork(rawArt, 4), imagePlacements, textColors, smallGlyphs };
}

/** Merge nearby vector artwork boxes within `pad` points. */
export function clusterArtwork(boxes: VectorCluster[], pad = 4): VectorCluster[] {
  const out = boxes.map((b) => ({ ...b }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i], b = out[j];
        if (
          a.x - pad <= b.x + b.w &&
          a.x + a.w + pad >= b.x &&
          a.y - pad <= b.y + b.h &&
          a.y + a.h + pad >= b.y
        ) {
          const nx = Math.min(a.x, b.x);
          const ny = Math.min(a.y, b.y);
          const nx1 = Math.max(a.x + a.w, b.x + b.w);
          const ny1 = Math.max(a.y + a.h, b.y + b.h);
          out[i] = { x: nx, y: ny, w: nx1 - nx, h: ny1 - ny, hasCurves: a.hasCurves || b.hasCurves };
          out.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return out;
}
