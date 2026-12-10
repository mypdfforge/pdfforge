import type {
  ListInfo,
  ParagraphBlock,
  StructRole,
  TextSpan,
  VectorLine,
  VectorRect,
  WordLine,
} from '../types';
import { joinWrappedLineText } from '../extractors/pageNormalizer';

const BULLET_CHARS = new Set([...'•●○◦▪■□–—·*-‣⁃✓➢\uF0B7\uF0A7\uF076']);
const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Assemble raw spans into top-down WordLines with accurate space insertion & super/subscript tagging. */
export function assembleWordLines(spans: TextSpan[], structRoles?: Map<number, StructRole>): WordLine[] {
  if (!spans.length) return [];
  const sorted = [...spans].sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);

  const groups: TextSpan[][] = [];
  for (const sp of sorted) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup) {
      const ref = lastGroup[0];
      const tol = Math.max(2.5, 0.35 * Math.max(ref.fontSize, sp.fontSize));
      if (Math.abs(sp.baselineY - ref.baselineY) <= tol) {
        lastGroup.push(sp);
        continue;
      }
    }
    groups.push([sp]);
  }

  return groups.map((grp) => {
    grp.sort((a, b) => a.x - b.x);
    const sizes = grp.map((s) => s.fontSize).sort((a, b) => a - b);
    const medSize = sizes[Math.floor(sizes.length / 2)] || 11;
    const baselines = grp.map((s) => s.baselineY).sort((a, b) => a - b);
    const medBase = baselines[Math.floor(baselines.length / 2)] || grp[0].baselineY;

    const spansOut: TextSpan[] = [];
    let text = '';
    for (let i = 0; i < grp.length; i++) {
      const s = { ...grp[i] };
      if (s.fontSize <= 0.78 * medSize) {
        if (medBase - s.baselineY >= 2) s.superScript = true;
        else if (s.baselineY - medBase >= 2) s.subScript = true;
      }
      if (i > 0) {
        const prev = grp[i - 1];
        const gap = s.x - (prev.x + prev.w);
        const spaceW = Math.max(2.2, 0.25 * medSize);
        if (gap > 0.18 * spaceW && !/\s$/.test(text) && !/^\s/.test(s.text)) {
          text += ' ';
          s.text = ' ' + s.text;
        }
      }
      text += grp[i].text;
      spansOut.push(s);
    }

    const x = Math.min(...spansOut.map((s) => s.x));
    const xEnd = Math.max(...spansOut.map((s) => s.x + s.w));
    const y = Math.min(...spansOut.map((s) => s.y));
    const yEnd = Math.max(...spansOut.map((s) => s.y + s.h));
    const firstRole = spansOut.find((s) => s.mcid != null && structRoles?.has(s.mcid!));
    const role = firstRole ? structRoles!.get(firstRole.mcid!) ?? null : null;

    return {
      x,
      y,
      xEnd,
      w: Math.max(1, xEnd - x),
      h: Math.max(1, yEnd - y),
      baselineY: medBase,
      fontSize: medSize,
      fontName: grp[0].fontName,
      bold: spansOut.every((s) => s.bold),
      italic: spansOut.every((s) => s.italic),
      text: text.trim(),
      spans: spansOut,
      isRtl: RTL_RE.test(text),
      role,
    };
  });
}

export function parseStrictListMarker(
  text: string,
  indentPt = 0
): { kind: 'bullet' | 'number'; marker: string; level: number } | null {
  const t = text.replace(/^[\s\u00A0]+/, '');
  const level = Math.min(8, Math.max(0, Math.round(indentPt / 18)));
  if (t && BULLET_CHARS.has(t[0]) && /^\s/.test(t.slice(1, 2))) {
    return { kind: 'bullet', marker: t[0], level };
  }
  // Require '.' or ')' after single integer so "420 ms" is never treated as a list
  const num = t.match(/^(?:(\d+(?:\.\d+)+(?:\.[a-zA-Z])?)[.)]?|(\d+)[.)])\s+/);
  if (num) {
    const marker = num[1] || num[2];
    const parts = marker.split('.');
    return { kind: 'number', marker, level: Math.min(8, parts.length - 1) };
  }
  const alpha = t.match(/^\(?([a-zA-Z])[.)]\s+/);
  if (alpha) return { kind: 'number', marker: alpha[1], level };
  return null;
}

function stripMarkerFromSpans(spans: TextSpan[], marker: string): TextSpan[] {
  const out = spans.map((s) => ({ ...s }));
  const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*\\(?${esc}[.)]?\\s*`);
  for (const s of out) {
    if (!s.text.trim()) continue;
    if (re.test(s.text)) { s.text = s.text.replace(re, ''); break; }
    break;
  }
  return out.filter((s) => s.text.length > 0);
}

export function computeBodyFontSize(pagesLines: WordLine[][]): number {
  const hist = new Map<number, number>();
  for (const ls of pagesLines) {
    for (const l of ls) {
      const sz = Math.round(l.fontSize * 2) / 2;
      hist.set(sz, (hist.get(sz) || 0) + l.text.length);
    }
  }
  let best = 11, bestCount = -1;
  for (const [sz, c] of hist) {
    if (c > bestCount) { best = sz; bestCount = c; }
  }
  return best;
}

function detectAlignment(line: WordLine, pageWidth: number, marginLeft: number, marginRight: number): 'left' | 'center' | 'right' | 'both' {
  const contentW = Math.max(100, pageWidth - marginLeft - marginRight);
  const leftGap = line.x - marginLeft;
  const rightGap = (pageWidth - marginRight) - line.xEnd;
  if (leftGap > 18 && rightGap > 18 && Math.abs(leftGap - rightGap) <= 14 && line.w < contentW * 0.85) {
    return 'center';
  }
  if (rightGap <= 12 && leftGap > contentW * 0.35) return 'right';
  return 'left';
}

export function paragraphFromLines(
  lines: WordLine[],
  pageWidth: number,
  bodySize: number,
  opts?: {
    marginLeft?: number;
    marginRight?: number;
    spaceBeforePt?: number;
    bottomBorder?: { color: string; sz: number } | null;
    container?: VectorRect | null;
    listIndex?: { counter: number };
  }
): ParagraphBlock {
  const first = lines[0];
  const last = lines[lines.length - 1];
  const marginLeft = opts?.marginLeft ?? 54;
  const marginRight = opts?.marginRight ?? 54;
  const colW = Math.max(100, pageWidth - marginLeft - marginRight);

  let text = first.text;
  const mergedSpans = first.spans.map((s) => ({ ...s }));
  for (let i = 1; i < lines.length; i++) {
    const joined = joinWrappedLineText(text, lines[i].text);
    const addedSpace = joined.length > text.length + lines[i].text.length ? ' ' : '';
    text = joined;
    const nextSpans = lines[i].spans.map((s) => ({ ...s }));
    if (addedSpace && nextSpans.length && !/^\s/.test(nextSpans[0].text)) {
      nextSpans[0].text = ' ' + nextSpans[0].text;
    }
    mergedSpans.push(...nextSpans);
  }

  // Heading detection (Tagged role or font scale)
  let headingLevel: 1 | 2 | 3 | 4 | undefined;
  if (first.role === 'H1') headingLevel = 1;
  else if (first.role === 'H2') headingLevel = 2;
  else if (first.role === 'H3') headingLevel = 3;
  else if (first.role === 'H4') headingLevel = 4;
  else if (first.fontSize >= bodySize * 1.55) headingLevel = 1;
  else if (first.fontSize >= bodySize * 1.25) headingLevel = 2;
  else if (first.bold && first.fontSize > bodySize * 1.05 && text.length < 100) headingLevel = 3;

  // Native list detection
  let list: ListInfo | null = null;
  let finalSpans = mergedSpans;
  const markerInfo = parseStrictListMarker(text, Math.max(0, first.x - marginLeft));
  if (markerInfo && !headingLevel) {
    let idx = opts?.listIndex?.counter || 1;
    if (opts?.listIndex) {
      if (markerInfo.kind === 'number') {
        if (idx === 0 || markerInfo.marker === '1') idx = ++opts.listIndex.counter;
      }
    }
    list = {
      kind: markerInfo.kind,
      level: markerInfo.level,
      marker: markerInfo.marker,
      reference: markerInfo.kind === 'bullet' ? 'pdf2docx-bullet' : `pdf2docx-num-${idx}`,
    };
    finalSpans = stripMarkerFromSpans(mergedSpans, markerInfo.marker);
  } else if (opts?.listIndex) {
    // Break numbered run when a non-list paragraph appears
    opts.listIndex.counter = Math.max(1, opts.listIndex.counter);
  }

  const align =
    lines.length >= 2 && lines.slice(0, -1).every((l) => l.w >= colW * 0.85)
      ? 'both'
      : detectAlignment(first, pageWidth, marginLeft, marginRight);

  const x = Math.min(...lines.map((l) => l.x));
  const y = Math.min(...lines.map((l) => l.y));
  const xEnd = Math.max(...lines.map((l) => l.xEnd));
  const yEnd = Math.max(...lines.map((l) => l.y + l.h));

  return {
    type: 'paragraph',
    x,
    y,
    w: Math.max(1, xEnd - x),
    h: Math.max(1, yEnd - y),
    lines,
    text,
    spans: finalSpans,
    headingLevel,
    alignment: align,
    spaceBeforePt: opts?.spaceBeforePt ?? 0,
    spaceAfterPt: headingLevel ? 6 : 4,
    bottomBorder: opts?.bottomBorder ?? null,
    shading: opts?.container?.fill ?? null,
    border: opts?.container?.stroke ? { color: opts.container.stroke, sz: Math.max(4, Math.round(opts.container.lineWidth * 8)) } : null,
    list,
    pdfLineWidthPt: first.w,
    fontName: first.fontName,
    fontSize: first.fontSize,
    isRtl: first.isRtl,
  };
}

/** Merge consecutive WordLines into flowing ParagraphBlocks. */
export function buildParagraphBlocks(
  lines: WordLine[],
  pageWidth: number,
  bodySize: number,
  dividers: VectorLine[] = [],
  containers: VectorRect[] = []
): ParagraphBlock[] {
  if (!lines.length) return [];
  const marginLeft = Math.min(...lines.map((l) => l.x));
  const marginRight = Math.max(24, pageWidth - Math.max(...lines.map((l) => l.xEnd)));
  const colW = Math.max(100, pageWidth - marginLeft - marginRight);
  const listCounter = { counter: 0 };

  const blocks: ParagraphBlock[] = [];
  let curGroup: WordLine[] = [lines[0]];

  const flush = (group: WordLine[], prevEndY: number | null) => {
    const first = group[0];
    const last = group[group.length - 1];
    const gap = prevEndY != null ? Math.max(0, first.y - prevEndY) : 0;
    const div = dividers.find(
      (d) => d.y1 >= last.y + last.h - 2 && d.y1 <= last.y + last.h + 12
    );
    const box = containers.find(
      (c) =>
        !(c.w > pageWidth * 0.85 && c.h > 300) &&
        c.x <= first.x + 6 &&
        c.x + c.w >= Math.max(...group.map((l) => l.xEnd)) - 6 &&
        c.y <= first.y + 6 &&
        c.y + c.h >= last.y + last.h - 6
    );
    blocks.push(
      paragraphFromLines(group, pageWidth, bodySize, {
        marginLeft,
        marginRight,
        spaceBeforePt: gap > 6 ? Math.min(36, Math.round(gap - 2)) : 0,
        bottomBorder: div ? { color: div.stroke || 'A6A6A6', sz: Math.max(4, Math.round(div.lineWidth * 8)) } : null,
        container: box ?? null,
        listIndex: listCounter,
      })
    );
  };

  let prevEndY: number | null = null;
  for (let i = 1; i < lines.length; i++) {
    const prev = curGroup[curGroup.length - 1];
    const next = lines[i];
    const dy = next.y - (prev.y + prev.h);
    const sameSize = Math.abs(prev.fontSize - next.fontSize) <= 1.2;
    const leadingOk = dy >= -2 && dy <= Math.max(prev.fontSize * 0.8, 10);
    const nextIsList = !!parseStrictListMarker(next.text, Math.max(0, next.x - marginLeft));
    const prevIsList = !!parseStrictListMarker(prev.text, Math.max(0, prev.x - marginLeft));
    const prevFillsCol = prev.w >= colW * 0.72 || curGroup.length > 1;
    const xOk = Math.abs(prev.x - next.x) <= 24;

    if (sameSize && leadingOk && !nextIsList && !(prevIsList && next.x <= prev.x + 2) && prevFillsCol && xOk) {
      curGroup.push(next);
    } else {
      flush(curGroup, prevEndY);
      prevEndY = prev.y + prev.h;
      curGroup = [next];
    }
  }
  flush(curGroup, prevEndY);
  return blocks;
}
