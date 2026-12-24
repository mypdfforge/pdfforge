import type { ColumnBlock, DocBlock, VectorLine, VectorRect, WordLine } from '../types';
import { buildParagraphBlocks } from './paragraphAndListBuilder';

function horizontalCut(items: WordLine[], containers: VectorRect[]): [WordLine[], WordLine[]] | null {
  if (items.length < 2) return null;
  const s = [...items].sort((a, b) => a.y - b.y);
  const boxOf = (l: WordLine) =>
    containers.find((c) => (c.fill || c.stroke) && c.w > 80 && c.x <= l.x + 6 && c.x + c.w >= l.xEnd - 6 && c.y <= l.y + 6 && c.y + c.h >= l.y + l.h - 6);
  let maxEnd = s[0].y + s[0].h;
  let best = 0;
  let bestGap = 0;
  for (let i = 0; i < s.length - 1; i++) {
    maxEnd = Math.max(maxEnd, s[i].y + s[i].h);
    const gap = s[i + 1].y - maxEnd;
    if (gap >= 12 && gap > bestGap) {
      const b1 = boxOf(s[i]);
      const b2 = boxOf(s[i + 1]);
      if (b1 && b2 && (b1 === b2 || (Math.abs(b1.x - b2.x) <= 6 && Math.abs(b1.w - b2.w) <= 6 && gap <= 48))) {
        continue;
      }
      bestGap = gap;
      best = i + 1;
    }
  }
  return best > 0 ? [s.slice(0, best), s.slice(best)] : null;
}

function verticalGutterCut(items: WordLine[]): [WordLine[], WordLine[]] | null {
  if (items.length < 4) return null;
  const s = [...items].sort((a, b) => a.x - b.x);
  let best = 0;
  let bestGap = 0;
  for (let i = 0; i < s.length - 1; i++) {
    const lMax = Math.max(...s.slice(0, i + 1).map((l) => l.xEnd));
    const rMin = Math.min(...s.slice(i + 1).map((l) => l.x));
    const gap = rMin - lMax;
    if (gap >= 10 && gap > bestGap && i + 1 >= 2 && s.length - (i + 1) >= 2) {
      bestGap = gap;
      best = i + 1;
    }
  }
  return best > 0
    ? [s.slice(0, best).sort((a, b) => a.y - b.y), s.slice(best).sort((a, b) => a.y - b.y)]
    : null;
}

/**
 * Recursive XY-Cut solver for body lines + smart column mapping:
 * - Asymmetric or shaded columns → borderless 2-column table (resumes/sidebars)
 * - Symmetric flowing prose → native Word continuous <w:cols> section
 */
export function solveReadingOrderAndColumns(
  lines: WordLine[],
  pageWidth: number,
  bodySize: number,
  dividers: VectorLine[],
  containers: VectorRect[]
): DocBlock[] {
  if (!lines.length) return [];

  const solveBand = (band: WordLine[], depth: number): DocBlock[] => {
    if (band.length <= 1 || depth > 8) {
      return buildParagraphBlocks(band, pageWidth, bodySize, dividers, containers);
    }

    const h = horizontalCut(band, containers);
    if (h) {
      const [topBand, botBand] = h;
      const topBlocks = solveBand(topBand, depth + 1);
      const botBlocks = solveBand(botBand, depth + 1);
      const topLast = [...topBand].sort((a, b) => a.baselineY - b.baselineY).pop();
      const botFirst = [...botBand].sort((a, b) => a.baselineY - b.baselineY)[0];
      if (topLast && botFirst && botBlocks.length && botBlocks[0].type === 'paragraph' && !botBlocks[0].spaceBeforePt) {
        const gapPt = Math.max(0, Math.round((botFirst.baselineY - topLast.baselineY) - topLast.fontSize * 1.15));
        if (gapPt > 0) botBlocks[0].spaceBeforePt = Math.min(36, gapPt);
      }
      return [...topBlocks, ...botBlocks];
    }

    const v = verticalGutterCut(band);
    if (v) {
      const [col1, col2] = v;
      const x1Min = Math.min(...col1.map((l) => l.x));
      const x1Max = Math.max(...col1.map((l) => l.xEnd));
      const x2Min = Math.min(...col2.map((l) => l.x));
      const x2Max = Math.max(...col2.map((l) => l.xEnd));
      const w1 = Math.max(60, x1Max - x1Min + 12);
      const w2 = Math.max(60, x2Max - x2Min + 12);
      const yMin = Math.min(...band.map((l) => l.y));
      const yMax = Math.max(...band.map((l) => l.y + l.h));

      const findShade = (cx0: number, cx1: number) =>
        containers.find(
          (c) => c.fill && c.fill !== 'FFFFFF' && c.x <= cx0 + 8 && c.x + c.w >= cx1 - 8 && c.y <= yMin + 12 && c.y + c.h >= yMax - 12
        )?.fill ?? null;

      const s1 = findShade(x1Min, x1Max);
      const s2 = findShade(x2Min, x2Max);
      const asymmetric = Math.abs(w1 - w2) > 40 || s1 !== null || s2 !== null;

      const colBlock: ColumnBlock = {
        type: 'columns',
        x: x1Min,
        y: yMin,
        w: Math.max(1, x2Max - x1Min),
        h: Math.max(1, yMax - yMin),
        mode: asymmetric ? 'table' : 'section',
        colWidthsPt: [w1, w2],
        columns: [
          buildParagraphBlocks(col1, x1Max - x1Min + 40, bodySize, dividers, containers),
          buildParagraphBlocks(col2, x2Max - x2Min + 40, bodySize, dividers, containers),
        ],
        colShading: [s1, s2],
      };
      return [colBlock];
    }

    return buildParagraphBlocks(band, pageWidth, bodySize, dividers, containers);
  };

  return solveBand(lines, 0);
}
