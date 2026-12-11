import type {
  DocBlock,
  ListInfo,
  ParagraphBlock,
  StructRole,
  TableBlock,
  TextSpan,
  VectorLine,
  VectorRect,
  WordLine,
} from '../types';
import { joinWrappedLineText } from '../extractors/pageNormalizer';

// Removed ✓ and ✗ so table checkmarks/crosses are never stripped as bullets
const BULLET_CHARS = new Set([...'•●○◦▪■□–—·*-‣⁃➢\uF0B7\uF0A7\uF076']);
const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const MONO_FONT_RE = /courier|consolas|monaco|menlo|fira\s*code|jetbrains|dejavu\s*sans\s*mono|liberation\s*mono|\bmono\b/i;
const SYNTAX_TOKEN_RE = /(?:^|\s)(?:def|return|import|from|class|const|let|var)\s|[{}]|=>|:=/;
const HIER_PREFIX_RE = /^(\d+(?:\.\d+)+(?:\.[a-zA-Z])?|\d+\.\d+)[.)]?\s+/;
const BREAK_NEXT_RE = /^(?:\[\d+\]|Q\d+:|A:|\[[ xX]?\]|\([ xX]?\)|[•●○◦▪■□–—·*‣⁃➢]|\d+(?:\.\d+)*[.)]\s+|[A-Z][a-zA-Z\s]{1,24}:\s)/;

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

function isMonospaceLine(line: WordLine, inShadedBox = false): boolean {
  if (!line.spans.length) return false;
  const monoChars = line.spans
    .filter((s) => MONO_FONT_RE.test(s.fontName || ''))
    .reduce((acc, s) => acc + s.text.length, 0);
  const totalChars = Math.max(1, line.spans.reduce((acc, s) => acc + s.text.length, 0));
  if (monoChars / totalChars >= 0.6) return true;
  if (inShadedBox && SYNTAX_TOKEN_RE.test(line.text)) return true;
  return false;
}

export function parseStrictListMarker(
  text: string,
  indentPt = 0
): { kind: 'bullet' | 'number'; marker: string; seqNum?: number; level: number } | null {
  const t = text.replace(/^[\s\u00A0]+/, '');
  const level = Math.min(8, Math.max(0, Math.round(indentPt / 14)));
  if (t && BULLET_CHARS.has(t[0]) && /^\s/.test(t.slice(1, 2))) {
    return { kind: 'bullet', marker: t[0], level };
  }
  // Never strip decimals (412.82) or hierarchical IDs (14.1, 1.2.1.a); only single integer + '.' or ')'
  const num = t.match(/^(\d+)([.)])\s+/);
  if (num) {
    return { kind: 'number', marker: num[1], seqNum: parseInt(num[1], 10), level };
  }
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

function detectAlignment(
  line: WordLine,
  pageWidth: number,
  marginLeft: number,
  marginRight: number,
  inTableCell = false
): 'left' | 'center' | 'right' | 'both' {
  const contentW = Math.max(100, pageWidth - marginLeft - marginRight);
  const leftGap = line.x - marginLeft;
  const rightGap = (pageWidth - marginRight) - line.xEnd;
  if (inTableCell) {
    if (leftGap > 18 && rightGap > 18 && Math.abs(leftGap - rightGap) <= 8 && line.w < contentW * 0.85) {
      return 'center';
    }
    return 'left';
  }
  if (leftGap > 6 && rightGap > 6 && Math.abs(leftGap - rightGap) <= 14 && line.w < contentW * 0.96) {
    return 'center';
  }
  const pageRightGap = pageWidth - line.xEnd;
  if (line.x > 24 && pageRightGap > 24 && Math.abs(line.x - pageRightGap) <= 10 && line.w < pageWidth * 0.85 && line.w >= 100) {
    return 'center';
  }
  if (rightGap <= 12 && leftGap > contentW * 0.35) return 'right';
  return 'left';
}

function shouldJoinWithoutSpace(prevText: string, nextText: string, prevFillRatio: number): boolean {
  if (prevFillRatio < 0.92) return false;
  const a = prevText.trimEnd();
  const b = nextText.trimStart();
  if (!a || !b || /^[A-Z][a-z]+\s/.test(b)) return false;
  const tail = a.slice(-18);
  const noSpaceInTail = !/\s/.test(tail);
  const looksUrlOrHash = /:\/\/|\/api\/|[A-Za-z0-9+/=_-]{20,}/.test(a);
  return noSpaceInTail && (looksUrlOrHash || /[a-zA-Z0-9/_=-]$/.test(a));
}

export function paragraphFromLines(
  lines: WordLine[],
  pageWidth: number,
  bodySize: number,
  opts?: {
    marginLeft?: number;
    marginRight?: number;
    spaceBeforePt?: number;
    spaceAfterPt?: number;
    bottomBorder?: { color: string; sz: number } | null;
    inTableCell?: boolean;
    listRef?: string | null;
    isCode?: boolean;
    codeLeftX?: number;
  }
): ParagraphBlock {
  const first = lines[0];
  const marginLeft = opts?.marginLeft ?? 54;
  const marginRight = opts?.marginRight ?? 54;
  const colW = Math.max(80, pageWidth - marginLeft - marginRight);

  let text = first.text;
  const mergedSpans = first.spans.map((s) => ({ ...s }));
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const next = lines[i];
    const fillRatio = prev.w / colW;
    if (shouldJoinWithoutSpace(text, next.text, fillRatio)) {
      text = text.trimEnd() + next.text.trimStart();
      const nextSpans = next.spans.map((s) => ({ ...s, text: s.text.replace(/^\s+/, '') }));
      mergedSpans.push(...nextSpans);
    } else {
      const joined = joinWrappedLineText(text, next.text);
      const addedSpace = joined.length > text.length + next.text.length ? ' ' : '';
      text = joined;
      const nextSpans = next.spans.map((s) => ({ ...s }));
      if (addedSpace && nextSpans.length && !/^\s/.test(nextSpans[0].text)) {
        nextSpans[0].text = ' ' + nextSpans[0].text;
      }
      mergedSpans.push(...nextSpans);
    }
  }

  let headingLevel: 1 | 2 | 3 | 4 | undefined;
  if (!opts?.isCode && !opts?.inTableCell) {
    if (first.role === 'H1') headingLevel = 1;
    else if (first.role === 'H2') headingLevel = 2;
    else if (first.role === 'H3') headingLevel = 3;
    else if (first.role === 'H4') headingLevel = 4;
    else if (first.fontSize >= bodySize * 1.55) headingLevel = 1;
    else if (first.fontSize >= bodySize * 1.25) headingLevel = 2;
    else if (first.bold && first.fontSize > bodySize * 1.05 && text.length < 100) headingLevel = 3;
  }

  let list: ListInfo | null = null;
  let finalSpans = mergedSpans;
  let indentLeftPt = 0;
  let hangingPt = 0;

  if (opts?.isCode) {
    const monoCharW = Math.max(4, first.fontSize * 0.6);
    const spaces = Math.max(0, Math.round((first.x - (opts.codeLeftX ?? first.x)) / monoCharW));
    if (spaces > 0 && finalSpans.length) {
      finalSpans[0] = { ...finalSpans[0], text: ' '.repeat(spaces) + finalSpans[0].text };
      text = ' '.repeat(spaces) + text;
    }
  } else if (!headingLevel) {
    const indentPt = Math.max(0, first.x - marginLeft);
    const markerInfo = parseStrictListMarker(text, indentPt);
    const allowStrip =
      markerInfo &&
      (!opts?.inTableCell || lines.length >= 2) &&
      (markerInfo.kind === 'bullet' || !!opts?.listRef);

    if (allowStrip && markerInfo) {
      list = {
        kind: markerInfo.kind,
        level: markerInfo.level,
        marker: markerInfo.marker,
        reference: markerInfo.kind === 'bullet' ? 'pdf2docx-bullet' : opts!.listRef!,
      };
      finalSpans = stripMarkerFromSpans(mergedSpans, markerInfo.marker);
    } else if (HIER_PREFIX_RE.test(text) || (markerInfo?.kind === 'number' && !opts?.listRef)) {
      // Preserve literal outline / legal clause numbers (1.1, 14.1, 1.2.1.a) with hanging indent
      const hierMatch = text.match(HIER_PREFIX_RE);
      const hierDepth =
        hierMatch && indentPt < 4
          ? Math.max(0, hierMatch[1].replace(/\.$/, '').split('.').length - 1)
          : 0;
      indentLeftPt = Math.min(240, Math.round(indentPt) + hierDepth * 18 + 18);
      hangingPt = 18;
    } else if (indentPt >= 10 && !opts?.inTableCell) {
      indentLeftPt = Math.min(240, Math.round(indentPt));
    }
  }

  const align =
    opts?.isCode
      ? 'left'
      : !opts?.inTableCell && colW >= 220 && lines.length >= 2 && lines.slice(0, -1).every((l) => l.w >= colW * 0.88)
      ? 'both'
      : detectAlignment(first, pageWidth, marginLeft, marginRight, opts?.inTableCell);

  const x = Math.min(...lines.map((l) => l.x));
  const y = Math.min(...lines.map((l) => l.y));
  const xEnd = Math.max(...lines.map((l) => l.xEnd));
  const yEnd = Math.max(...lines.map((l) => l.y + l.h));
  const lineDeltas: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].baselineY - lines[i - 1].baselineY;
    if (d >= first.fontSize * 0.9 && d <= first.fontSize * 2.2) lineDeltas.push(d);
  }
  const lineHeightPt = lineDeltas.length
    ? Math.round((lineDeltas.reduce((a, b) => a + b, 0) / lineDeltas.length) * 10) / 10
    : undefined;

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
    spaceAfterPt: opts?.spaceAfterPt ?? (opts?.isCode ? 1 : headingLevel ? 6 : 4),
    lineHeightPt,
    bottomBorder: opts?.bottomBorder ?? null,
    list,
    indentLeftPt: indentLeftPt || undefined,
    hangingPt: hangingPt || undefined,
    isCode: opts?.isCode,
    pdfLineWidthPt: opts?.isCode ? undefined : first.w,
    fontName: first.fontName,
    fontSize: first.fontSize,
    isRtl: first.isRtl || RTL_RE.test(text),
  };
}

/** Assign sequential list references ONLY to runs of >= 2 sequential 1, 2, 3... paragraphs at same indent. */
function assignSequentialNumberedLists(groups: WordLine[][], marginLeft: number): Array<string | null> {
  const refs: Array<string | null> = new Array(groups.length).fill(null);
  let seqId = 0;
  let i = 0;
  while (i < groups.length) {
    const m0 = parseStrictListMarker(groups[i][0].text, Math.max(0, groups[i][0].x - marginLeft));
    if (m0?.kind === 'number' && m0.seqNum === 1) {
      const baseX = groups[i][0].x;
      const runIndices = [i];
      let expected = 2;
      let j = i + 1;
      while (j < groups.length) {
        const mj = parseStrictListMarker(groups[j][0].text, Math.max(0, groups[j][0].x - marginLeft));
        if (mj?.kind === 'number' && mj.seqNum === expected && Math.abs(groups[j][0].x - baseX) <= 10) {
          runIndices.push(j);
          expected++;
          j++;
        } else {
          break;
        }
      }
      if (runIndices.length >= 2) {
        seqId++;
        const ref = `pdf2docx-num-${seqId}`;
        for (const idx of runIndices) refs[idx] = ref;
        i = j;
        continue;
      }
    }
    i++;
  }
  return refs;
}

function findEnclosingBox(
  lines: WordLine[],
  pageWidth: number,
  containers: VectorRect[]
): VectorRect | null {
  if (!lines.length || !containers.length) return null;
  const minX = Math.min(...lines.map((l) => l.x));
  const maxX = Math.max(...lines.map((l) => l.xEnd));
  const minY = Math.min(...lines.map((l) => l.y));
  const maxY = Math.max(...lines.map((l) => l.y + l.h));
  let best: VectorRect | null = null;
  for (const c of containers) {
    if (c.w > pageWidth * 0.85 && c.h > 300) continue; // ignore full-slide backgrounds
    if (c.x <= minX + 6 && c.x + c.w >= maxX - 6 && c.y <= minY + 6 && c.y + c.h >= maxY - 6) {
      if (!best || c.w * c.h < best.w * best.h) best = c;
    }
  }
  return best;
}

/** Merge consecutive WordLines into ParagraphBlocks and 1x1 TableBlock callout/code containers. */
export function buildParagraphBlocks(
  lines: WordLine[],
  pageWidth: number,
  bodySize: number,
  dividers: VectorLine[] = [],
  containers: VectorRect[] = [],
  inTableCell = false
): DocBlock[] {
  if (!lines.length) return [];
  const marginLeft = Math.min(...lines.map((l) => l.x));
  const marginRight = Math.max(24, pageWidth - Math.max(...lines.map((l) => l.xEnd)));
  const medH = [...lines].map((l) => l.h || l.fontSize).sort((a, b) => a - b)[Math.floor(lines.length / 2)] || 12;

  const rawGroups: Array<{ lines: WordLine[]; isCode: boolean; box: VectorRect | null }> = [];
  let curGroup: WordLine[] = [lines[0]];
  let curBox = findEnclosingBox([lines[0]], pageWidth, containers);
  let curCode = isMonospaceLine(lines[0], !!curBox);

  for (let i = 1; i < lines.length; i++) {
    const prev = curGroup[curGroup.length - 1];
    const next = lines[i];
    const nextBox = findEnclosingBox([next], pageWidth, containers);
    const nextCode = isMonospaceLine(next, !!nextBox);

    if (curCode || nextCode) {
      // NEVER merge code lines
      rawGroups.push({ lines: curGroup, isCode: curCode, box: curBox });
      curGroup = [next];
      curBox = nextBox;
      curCode = nextCode;
      continue;
    }

    const boxLeft = curBox ? curBox.x + 6 : marginLeft;
    const boxRight = curBox ? curBox.x + curBox.w - 6 : pageWidth - marginRight;
    const boxW = Math.max(80, boxRight - boxLeft);

    const dy = next.y - (prev.y + prev.h);
    const sameSize = Math.abs(prev.fontSize - next.fontSize) <= 1.2;
    const sameBox = curBox === nextBox;
    const leadingOk = curBox
      ? dy >= -2 && dy <= Math.max(medH * 1.1, 14)
      : dy >= -2 && dy <= Math.max(medH * 0.75, 10) && (prev.h + dy) <= medH * 1.45;
    const nextBreaks = BREAK_NEXT_RE.test(next.text.trim()) || HIER_PREFIX_RE.test(next.text.trim());
    const prevIsList = !!parseStrictListMarker(prev.text, Math.max(0, prev.x - boxLeft)) || HIER_PREFIX_RE.test(prev.text);
    const prevFillRatio = (prev.xEnd - boxLeft) / boxW;
    const minFill = curBox ? 0.52 : 0.82;
    const hangingReturn = prevIsList && next.x < prev.x - 4;
    const xOk = Math.abs(prev.x - next.x) <= 24 || hangingReturn;

    if (sameBox && sameSize && leadingOk && !nextBreaks && !(prevIsList && !hangingReturn && prevFillRatio < 0.78 && next.x <= prev.x + 2) && (prevFillRatio >= minFill || hangingReturn) && xOk) {
      curGroup.push(next);
    } else {
      rawGroups.push({ lines: curGroup, isCode: false, box: curBox });
      curGroup = [next];
      curBox = nextBox;
      curCode = false;
    }
  }
  rawGroups.push({ lines: curGroup, isCode: curCode, box: curBox });

  const listRefs = inTableCell
    ? new Array<string | null>(rawGroups.length).fill(null)
    : assignSequentialNumberedLists(rawGroups.map((g) => g.lines), marginLeft);

  const codeLeftX = Math.min(...rawGroups.filter((g) => g.isCode).map((g) => g.lines[0].x), marginLeft);

  const paras = rawGroups.map((g, idx) => {
    const first = g.lines[0];
    const last = g.lines[g.lines.length - 1];
    const prevLast = idx > 0 ? rawGroups[idx - 1].lines[rawGroups[idx - 1].lines.length - 1] : null;
    const gap = prevLast ? Math.max(0, first.y - (prevLast.y + prevLast.h)) : 0;
    const div = dividers.find((d) => d.y1 >= last.y + last.h - 2 && d.y1 <= last.y + last.h + 12);
    const effLeft = g.box ? g.box.x + 6 : marginLeft;
    const effRight = g.box ? 6 : marginRight;

    return {
      para: paragraphFromLines(g.lines, g.box ? g.box.x + g.box.w : pageWidth, bodySize, {
        marginLeft: effLeft,
        marginRight: effRight,
        spaceBeforePt: gap > 1 ? Math.min(36, Math.round(gap)) : 0,
        spaceAfterPt: 0,
        bottomBorder: div ? { color: div.stroke || 'A6A6A6', sz: Math.max(4, Math.round(div.lineWidth * 8)) } : null,
        inTableCell,
        listRef: listRefs[idx],
        isCode: g.isCode,
        codeLeftX,
      }),
      box: g.box,
    };
  });

  if (inTableCell) return paras.map((p) => p.para);

  // Wrap consecutive paragraphs sharing an enclosing shaded/accented container into a 1x1 TableBlock
  const out: DocBlock[] = [];
  let k = 0;
  while (k < paras.length) {
    const { box } = paras[k];
    if (box && (box.fill || box.stroke)) {
      const grouped: ParagraphBlock[] = [paras[k].para];
      let lastBox = box;
      let m = k + 1;
      while (
        m < paras.length &&
        (paras[m].box === lastBox ||
          (paras[k].para.isCode &&
            ((paras[m].para.isCode && paras[m].para.y >= lastBox.y - 2 && paras[m].para.y + paras[m].para.h <= lastBox.y + lastBox.h + 2) ||
              (paras[m].box &&
                Math.abs(paras[m].box!.x - lastBox.x) <= 6 &&
                Math.abs(paras[m].box!.w - lastBox.w) <= 6 &&
                paras[m].box!.y - (lastBox.y + lastBox.h) <= 48))))
      ) {
        if (paras[m].box) lastBox = paras[m].box!;
        grouped.push(paras[m].para);
        m++;
      }
      const accent = containers.find(
        (c) => c !== box && c.w >= 2 && c.w <= 8 && c.fill && Math.abs(c.x - box.x) <= 6 && c.y >= box.y - 4
      );
      const leftColor = accent?.fill || box.stroke || (grouped.some((p) => p.isCode) ? 'D0D4DA' : '3B82F6');
      const leftSz = accent ? Math.max(12, Math.round(accent.w * 8)) : box.stroke ? Math.max(6, Math.round(box.lineWidth * 8)) : 18;
      const thinEdge = box.stroke ? { style: 'single' as const, sz: 4, color: box.stroke } : { style: 'none' as const, sz: 0, color: 'auto' };

      const tbl: TableBlock = {
        type: 'table',
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        colWidthsPt: [Math.max(100, box.w)],
        rows: [
          {
            cells: [
              {
                blocks: grouped,
                text: grouped.map((p) => p.text).join('\n'),
                columnSpan: 1,
                fill: box.fill || 'F4F5F7',
                vAlign: 'top',
                borders: {
                  top: thinEdge,
                  bottom: thinEdge,
                  right: thinEdge,
                  left: { style: 'single', sz: leftSz, color: leftColor },
                },
                paddingPt: { top: 6, bottom: 6, left: 10, right: 10 },
              },
            ],
          },
        ],
      };
      out.push(tbl);
      k = m;
    } else {
      out.push(paras[k].para);
      k++;
    }
  }
  return out;
}
