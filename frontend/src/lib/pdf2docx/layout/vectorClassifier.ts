import type { PageIR, Rect, VectorCluster, VectorLine, VectorRect } from '../types';

export interface ClassifiedVectors {
  rulingLines: VectorLine[];
  containers: VectorRect[];
  dividers: VectorLine[];
  artworkBoxes: VectorCluster[];
}

function overlaps(a: Rect, b: Rect, pad = 2): boolean {
  return (
    a.x - pad <= b.x + b.w &&
    a.x + a.w + pad >= b.x &&
    a.y - pad <= b.y + b.h &&
    a.y + a.h + pad >= b.y
  );
}

/**
 * Classify extracted vector geometry into:
 * 1. Ruling lines & thin-rectangle borders (w <= 3.5pt or h <= 3.5pt)
 * 2. Shaded containers (cell fills, sidebars, callouts)
 * 3. Decorative horizontal dividers
 * 4. Non-table complex vector artwork clusters (for 300 DPI PDFium rasterization)
 */
export function classifyVectors(page: PageIR): ClassifiedVectors {
  const rulingLines: VectorLine[] = [];
  const containers: VectorRect[] = [];

  for (const l of page.lines) {
    if (l.isHorizontal || l.isVertical) rulingLines.push(l);
  }

  for (const r of page.rects) {
    // Chrome/Word/Puppeteer draw table borders as thin filled rectangles
    if (Math.min(r.w, r.h) <= 3.5 && Math.max(r.w, r.h) >= 4) {
      const horiz = r.w >= r.h;
      rulingLines.push({
        x1: r.x,
        y1: horiz ? r.y + r.h / 2 : r.y,
        x2: horiz ? r.x + r.w : r.x + r.w / 2,
        y2: horiz ? r.y + r.h / 2 : r.y + r.h,
        isHorizontal: horiz,
        isVertical: !horiz,
        stroke: r.stroke || r.fill || '000000',
        lineWidth: Math.min(r.w, r.h),
      });
      continue;
    }

    if (r.stroke && r.w > 3.5 && r.h > 3.5) {
      // Stroked rect contributes 4 ruling edges
      rulingLines.push(
        { x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y, isHorizontal: true, isVertical: false, stroke: r.stroke, lineWidth: r.lineWidth },
        { x1: r.x, y1: r.y + r.h, x2: r.x + r.w, y2: r.y + r.h, isHorizontal: true, isVertical: false, stroke: r.stroke, lineWidth: r.lineWidth },
        { x1: r.x, y1: r.y, x2: r.x, y2: r.y + r.h, isHorizontal: false, isVertical: true, stroke: r.stroke, lineWidth: r.lineWidth },
        { x1: r.x + r.w, y1: r.y, x2: r.x + r.w, y2: r.y + r.h, isHorizontal: false, isVertical: true, stroke: r.stroke, lineWidth: r.lineWidth }
      );
    }

    if (((r.w > 12 && r.h > 8) || (r.w >= 2 && r.w <= 8 && r.h >= 18 && r.fill)) && (r.fill || r.stroke)) {
      containers.push(r);
    }
  }

  // Isolated full-width horizontal rules between paragraphs → dividers
  const dividers: VectorLine[] = [];
  const tableLines: VectorLine[] = [];
  for (const l of rulingLines) {
    const len = l.isHorizontal ? l.x2 - l.x1 : l.y2 - l.y1;
    const hasPerp = rulingLines.some(
      (o) =>
        o !== l &&
        o.isHorizontal !== l.isHorizontal &&
        l.x1 - 3 <= o.x2 &&
        l.x2 + 3 >= o.x1 &&
        l.y1 - 3 <= o.y2 &&
        l.y2 + 3 >= o.y1
    );
    if (l.isHorizontal && !hasPerp && len >= page.width * 0.45) {
      dividers.push(l);
    } else {
      tableLines.push(l);
    }
  }

  // Artwork clusters: keep clusters that don't overlap editable body text spans
  const artworkBoxes = page.artworkClusters.filter((box) => {
    if (box.w < 12 || box.h < 12) return false;
    const textInside = page.spans.filter((sp) => overlaps(box, sp, 0));
    return textInside.length <= 2; // charts/diagrams may have tiny axis labels, not full paragraphs
  });

  return { rulingLines: tableLines, containers, dividers, artworkBoxes };
}
