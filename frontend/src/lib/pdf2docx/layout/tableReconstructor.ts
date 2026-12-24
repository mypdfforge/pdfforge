import type {
  CellBorder,
  TableBlock,
  TableCell,
  TableRow,
  TextSpan,
  VectorLine,
  VectorRect,
  WordLine,
} from '../types';
import { assembleWordLines, buildParagraphBlocks } from './paragraphAndListBuilder';

const SNAP = 1.8;
const EDGE = 3.0;

interface Seg {
  dir: 'h' | 'v';
  a: number;
  b: number;
  p: number;
  w: number;
  color: string;
  dashed?: boolean;
}

function mergeCollinear(segs: VectorLine[]): Seg[] {
  const raw: Seg[] = [];
  for (const s of segs) {
    if (s.isHorizontal) {
      raw.push({ dir: 'h', a: Math.min(s.x1, s.x2), b: Math.max(s.x1, s.x2), p: (s.y1 + s.y2) / 2, w: s.lineWidth, color: s.stroke || 'A6A6A6', dashed: s.dashed });
    } else if (s.isVertical) {
      raw.push({ dir: 'v', a: Math.min(s.y1, s.y2), b: Math.max(s.y1, s.y2), p: (s.x1 + s.x2) / 2, w: s.lineWidth, color: s.stroke || 'A6A6A6', dashed: s.dashed });
    }
  }
  const out: Seg[] = [];
  for (const dir of ['h', 'v'] as const) {
    const list = raw.filter((s) => s.dir === dir).sort((a, b) => a.p - b.p || a.a - b.a);
    for (const s of list) {
      const last = out[out.length - 1];
      if (last && last.dir === dir && Math.abs(last.p - s.p) <= SNAP && s.a <= last.b + SNAP) {
        last.b = Math.max(last.b, s.b);
        last.p = (last.p + s.p) / 2;
      } else {
        out.push({ ...s });
      }
    }
  }
  return out;
}

function connectedComponents(segs: Seg[]): Seg[][] {
  const parent = new Map<Seg, Seg>(segs.map((s) => [s, s]));
  const find = (s: Seg): Seg => {
    let r = s;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = s;
    while (parent.get(c) !== c) { const n = parent.get(c)!; parent.set(c, r); c = n; }
    return r;
  };
  const H = segs.filter((s) => s.dir === 'h');
  const V = segs.filter((s) => s.dir === 'v');
  for (const h of H) {
    for (const v of V) {
      if (v.p >= h.a - EDGE && v.p <= h.b + EDGE && h.p >= v.a - EDGE && h.p <= v.b + EDGE) {
        parent.set(find(h), find(v));
      }
    }
  }
  const groups = new Map<Seg, Seg[]>();
  for (const s of segs) {
    const r = find(s);
    const arr = groups.get(r) ?? [];
    arr.push(s);
    groups.set(r, arr);
  }
  return [...groups.values()].filter((g) => {
    const nh = g.filter((s) => s.dir === 'h').length;
    const nv = g.filter((s) => s.dir === 'v').length;
    return nh >= 2 && nv >= 2 && !(nh === 2 && nv === 2);
  });
}

function clusterCoords(vals: number[], tol = SNAP): number[] {
  const sorted = [...vals].sort((a, b) => a - b);
  const out: Array<{ v: number; n: number }> = [];
  for (const v of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(v - last.v) <= tol) {
      last.v = (last.v * last.n + v) / (last.n + 1);
      last.n++;
    } else {
      out.push({ v, n: 1 });
    }
  }
  return out.map((c) => c.v);
}

const findSegV = (segs: Seg[], x: number, y0: number, y1: number) =>
  segs.find((s) => s.dir === 'v' && Math.abs(s.p - x) <= EDGE && s.a <= y0 + EDGE && s.b >= y1 - EDGE);
const findSegH = (segs: Seg[], y: number, x0: number, x1: number) =>
  segs.find((s) => s.dir === 'h' && Math.abs(s.p - y) <= EDGE && s.a <= x0 + EDGE && s.b >= x1 - EDGE);

function toBorder(seg: Seg | undefined): CellBorder {
  if (!seg) return { style: 'none', sz: 0, color: 'auto' };
  return {
    style: seg.dashed ? 'dashed' : 'single',
    sz: Math.max(4, Math.min(24, Math.round(seg.w * 8))),
    color: seg.color || 'A6A6A6',
  };
}

export interface TableReconstructionResult {
  tables: TableBlock[];
  remainingSpans: TextSpan[];
}

/** Reconstruct both bordered (planar graph) and borderless (whitespace projection) tables. */
export function reconstructTables(
  spans: TextSpan[],
  rulingLines: VectorLine[],
  containers: VectorRect[],
  bodySize: number
): TableReconstructionResult {
  const tables: TableBlock[] = [];
  const usedSpans = new Set<TextSpan>();
  const usedKeys = new Set<string>();
  const spanKey = (sp: TextSpan) => `${sp.x.toFixed(2)}|${sp.y.toFixed(2)}|${sp.text.trim()}`;
  const markUsed = (sp: TextSpan) => { usedSpans.add(sp); usedKeys.add(spanKey(sp)); };

  // 1. Bordered / Grid tables
  const segs = mergeCollinear(rulingLines);
  for (const grp of connectedComponents(segs)) {
    const X = clusterCoords(grp.filter((s) => s.dir === 'v').map((s) => s.p));
    const Y = clusterCoords(grp.filter((s) => s.dir === 'h').map((s) => s.p)); // top-down
    const nC = X.length - 1;
    const nR = Y.length - 1;
    if (nC < 1 || nR < 1 || (nC === 1 && nR === 1)) continue;

    const gridSpans: TextSpan[] = [];
    const xMin = X[0] - 2, xMax = X[nC] + 2, yMin = Y[0] - 2, yMax = Y[nR] + 2;
    for (const sp of spans) {
      const cx = sp.x + sp.w / 2, cy = sp.y + sp.h / 2;
      if (cx >= xMin && cx <= xMax && cy >= yMin && cy <= yMax) {
        gridSpans.push(sp);
      }
    }
    if (!gridSpans.length) continue;

    const occ = new Map<string, { span: number }>();
    const rows: TableRow[] = [];
    for (let r = 0; r < nR; r++) {
      const yTop = Y[r], yBot = Y[r + 1];
      const cells: TableCell[] = [];
      let c = 0;
      while (c < nC) {
        const o = occ.get(`${r}:${c}`);
        if (o) {
          cells.push({ blocks: [], text: '', columnSpan: o.span, vMerge: 'continue' });
          c += o.span;
          continue;
        }
        let c2 = c + 1;
        while (c2 < nC && !findSegV(grp, X[c2], yTop, yBot)) c2++;
        let r2 = r + 1;
        while (r2 < nR && !findSegH(grp, Y[r2], X[c], X[c2])) r2++;
        const span = c2 - c;
        if (r2 - r > 1) {
          for (let rr = r + 1; rr < r2; rr++) {
            for (let cc = c; cc < c2; cc++) occ.set(`${rr}:${cc}`, { span });
          }
        }

        const cx0 = X[c], cx1 = X[c2], cy0 = yTop, cy1 = Y[r2];
        const cellSpans = gridSpans.filter((sp) => {
          const sx = sp.x + sp.w / 2, sy = sp.y + sp.h / 2;
          return sx >= cx0 - 2 && sx <= cx1 + 2 && sy >= cy0 - 2 && sy <= cy1 + 2;
        });
        cellSpans.forEach((sp) => usedSpans.add(sp));

        const cellLines = assembleWordLines(cellSpans);
        const cellBlocks = buildParagraphBlocks(cellLines, cx1 - cx0, bodySize, [], [], true);
        const cellMid = (cx0 + cx1) / 2;
        for (const cb of cellBlocks) {
          if (cb.type !== 'paragraph') continue;
          const cbEnd = cb.x + cb.w;
          if (cb.x - cx0 > 12 && cx1 - cbEnd > 12 && Math.abs((cb.x + cbEnd) / 2 - cellMid) <= 10) {
            cb.alignment = 'center';
          } else if (cx1 - cbEnd <= 14 && cb.x - cx0 > 14) {
            cb.alignment = 'right';
          }
        }
        const fillRect = containers.find(
          (rc) =>
            rc.fill &&
            rc.fill !== 'FFFFFF' &&
            rc.x <= cx0 + 4 &&
            rc.x + rc.w >= cx1 - 4 &&
            rc.y <= cy0 + 4 &&
            rc.y + rc.h >= cy1 - 4
        );

        cells.push({
          blocks: cellBlocks,
          text: cellLines.map((l) => l.text).join(' ').trim(),
          columnSpan: span,
          vMerge: r2 - r > 1 ? 'restart' : undefined,
          fill: fillRect?.fill ?? null,
          vAlign: 'center',
          borders: {
            top: toBorder(findSegH(grp, cy0, cx0, cx1)),
            bottom: toBorder(findSegH(grp, cy1, cx0, cx1)),
            left: toBorder(findSegV(grp, cx0, cy0, cy1)),
            right: toBorder(findSegV(grp, cx1, cy0, cy1)),
          },
          paddingPt: { top: 2, bottom: 2, left: 4, right: 4 },
        });
        c = c2;
      }
      rows.push({ cells, heightPt: Math.max(12, yBot - yTop), isHeader: false });
    }

    if (rows.length >= 2) {
      const r0HasFill = rows[0].cells.some((c) => c.fill && c.fill !== 'FFFFFF');
      const r1HasFill = rows[1].cells.some((c) => c.fill && c.fill !== 'FFFFFF');
      const r0Bold = rows[0].cells.every((c) => c.blocks.every((b) => b.type === 'paragraph' && b.spans.every((s) => s.bold)));
      const r1Bold = rows[1].cells.every((c) => c.blocks.every((b) => b.type === 'paragraph' && b.spans.every((s) => s.bold)));
      if ((r0HasFill && !r1HasFill) || (r0Bold && !r1Bold)) {
        rows[0].isHeader = true;
      }
    }

    const colWidthsPt = Array.from({ length: nC }, (_, i) => {
      const rawW = Math.max(18, X[i + 1] - X[i]);
      const longestWord = Math.max(
        0,
        ...rows.flatMap((r) => {
          const cell = r.cells[i];
          if (!cell || (cell.columnSpan || 1) > 1) return [0];
          const maxLen = Math.max(0, ...cell.text.split(/\s+/).map((w) => w.length));
          return [maxLen * (bodySize * 0.56) + 10];
        })
      );
      return Math.max(rawW, longestWord);
    });
    const rawTotal = colWidthsPt.reduce((a, b) => a + b, 0);
    const maxTableW = Math.max(200, X[nC] - X[0] <= 523 ? 523 : X[nC] - X[0]);
    if (rawTotal > maxTableW) {
      const k = maxTableW / rawTotal;
      for (let i = 0; i < colWidthsPt.length; i++) colWidthsPt[i] = Math.max(18, colWidthsPt[i] * k);
    }

    tables.push({
      type: 'table',
      x: X[0],
      y: Y[0],
      w: Math.max(1, X[nC] - X[0]),
      h: Math.max(1, Y[nR] - Y[0]),
      colWidthsPt,
      rows,
      borderless: false,
    });
  }

  // 2. Borderless / Whitespace tables on remaining spans (exclude shaded callouts/code boxes & monospace runs)
  const leftOver = spans.filter((sp) => {
    if (usedSpans.has(sp)) return false;
    if (/courier|consolas|monaco|menlo|fira\s*code|jetbrains|mono/i.test(sp.fontName || '')) return false;
    const cx = sp.x + sp.w / 2;
    const cy = sp.y + sp.h / 2;
    const inShadedBox = containers.some(
      (c) => c.fill && c.fill !== 'FFFFFF' && c.w > 80 && cx >= c.x - 2 && cx <= c.x + c.w + 2 && cy >= c.y - 2 && cy <= c.y + c.h + 2
    );
    return !inShadedBox;
  });
  const wsLines = assembleWordLines(leftOver);
  const splitRowSegments = (l: WordLine) => {
    const segsRow: Array<{ x0: number; x1: number; spans: TextSpan[]; text: string }> = [];
    const sorted = [...l.spans].sort((a, b) => a.x - b.x);
    for (const sp of sorted) {
      const last = segsRow[segsRow.length - 1];
      if (last && sp.x - last.x1 < 10) {
        last.spans.push(sp);
        last.x1 = Math.max(last.x1, sp.x + sp.w);
        last.text += sp.text;
      } else {
        segsRow.push({ x0: sp.x, x1: sp.x + sp.w, spans: [sp], text: sp.text.trim() });
      }
    }
    return segsRow;
  };

  let i = 0;
  while (i < wsLines.length) {
    const seg0 = splitRowSegments(wsLines[i]);
    if (seg0.length < 2) { i++; continue; }

    let j = i + 1;
    const bandRows: Array<{ line: WordLine; segs: ReturnType<typeof splitRowSegments> }> = [{ line: wsLines[i], segs: seg0 }];
    while (j < wsLines.length) {
      const dy = wsLines[j].y - (wsLines[j - 1].y + wsLines[j - 1].h);
      const segJ = splitRowSegments(wsLines[j]);
      if (dy > 24 || segJ.length < 2) break;
      bandRows.push({ line: wsLines[j], segs: segJ });
      j++;
    }

    if (bandRows.length >= 3) {
      const BULLET_ROW_RE = /^\s*(?:[•●○◦▪■□–—·*\-‣⁃➢]|\d+[.)])\s+/;
      const STANDALONE_BULLET_RE = /^[•●○◦▪■□–—·*\-‣⁃➢]$/;
      const bulletRows = bandRows.filter((r) => BULLET_ROW_RE.test(r.line.text)).length;
      const dataRows = bandRows.filter((r) => r.segs.filter((s) => !STANDALONE_BULLET_RE.test(s.text.trim())).length >= 2).length;
      // Reject bullet/nested outlines and sparse 1-data-column staircase bands
      if (bulletRows / bandRows.length >= 0.4 || dataRows / bandRows.length < 0.7) {
        i++;
        continue;
      }

      // Reject side-by-side flowing prose (editorial columns): long wrapped segments on a uniform line pitch.
      // Real tables have short cells and/or irregular row gaps. Columns are emitted as native <w:cols> instead.
      const segLens = bandRows.flatMap((r) => r.segs.map((sg) => sg.text.length)).sort((a, b) => a - b);
      const medSegLen = segLens[Math.floor(segLens.length / 2)] || 0;
      const pitches = bandRows.slice(1).map((r, ix) => r.line.baselineY - bandRows[ix].line.baselineY);
      const meanPitch = pitches.reduce((a, b) => a + b, 0) / Math.max(1, pitches.length);
      const pitchSpread = pitches.length ? Math.max(...pitches) - Math.min(...pitches) : 0;
      const proseWords = bandRows.every((r) => r.segs.every((sg) => /\s/.test(sg.text.trim())));
      if (bandRows.length >= 3 && medSegLen >= 30 && proseWords && pitchSpread <= Math.max(1.2, meanPitch * 0.1)) {
        i++;
        continue;
      }

      const colXs = clusterCoords(bandRows.flatMap((r) => r.segs.map((s) => s.x0)), 14);
      if (colXs.length >= 2 && colXs.length <= 10) {
        const nC = colXs.length;
        const dataColsPerRow: number[][] = [];
        const rows: TableRow[] = bandRows.map((br, rIdx) => {
          const cells: TableCell[] = Array.from({ length: nC }, () => ({
            blocks: [],
            text: '',
            columnSpan: 1,
            paddingPt: { top: 2, bottom: 2, left: 4, right: 4 },
          }));
          const rowCols: number[] = [];
          for (const sg of br.segs) {
            let bestC = 0, bestD = Infinity;
            for (let c = 0; c < nC; c++) {
              const d = Math.abs(colXs[c] - sg.x0);
              if (d < bestD) { bestD = d; bestC = c; }
            }
            if (!STANDALONE_BULLET_RE.test(sg.text.trim())) rowCols.push(bestC);
            const cLines = assembleWordLines(sg.spans);
            cells[bestC].blocks.push(...buildParagraphBlocks(cLines, 120, bodySize, [], [], true));
            cells[bestC].text = (cells[bestC].text + ' ' + sg.text).trim();
          }
          dataColsPerRow.push(rowCols);
          return { cells, isHeader: rIdx === 0 };
        });

        // Staircase / diagonal rejection: every row has <= 1 data col and shifts right
        const isStaircase =
          dataColsPerRow.every((cs) => cs.length <= 1) &&
          new Set(dataColsPerRow.flat()).size >= 3;
        if (isStaircase) {
          i++;
          continue;
        }
        bandRows.forEach((br) => br.segs.forEach((sg) => sg.spans.forEach((sp) => markUsed(sp))));

        const x0 = Math.min(...bandRows.map((r) => r.line.x));
        const x1 = Math.max(...bandRows.map((r) => r.line.xEnd));
        const y0 = bandRows[0].line.y;
        const y1 = bandRows[bandRows.length - 1].line.y + bandRows[bandRows.length - 1].line.h;
        const colWidthsPt = colXs.map((cx, idx) => {
          const spanW = (idx + 1 < nC ? colXs[idx + 1] : x1) - cx;
          const maxCellW = Math.max(
            0,
            ...rows.map((r) => (r.cells[idx]?.text.length || 0) * (bodySize * 0.58) + 16)
          );
          return Math.max(48, spanW, maxCellW);
        });
        const wsTotal = colWidthsPt.reduce((a, b) => a + b, 0);
        if (wsTotal > 523) {
          const k = 523 / wsTotal;
          for (let ci = 0; ci < colWidthsPt.length; ci++) colWidthsPt[ci] = Math.max(24, colWidthsPt[ci] * k);
        }

        tables.push({
          type: 'table',
          x: x0,
          y: y0,
          w: Math.max(1, x1 - x0),
          h: Math.max(1, y1 - y0),
          colWidthsPt,
          rows,
          borderless: true,
        });
        i = j;
        continue;
      }
    }
    i++;
  }

  return {
    tables,
    remainingSpans: spans.filter((sp) => !usedSpans.has(sp) && !usedKeys.has(spanKey(sp))),
  };
}
