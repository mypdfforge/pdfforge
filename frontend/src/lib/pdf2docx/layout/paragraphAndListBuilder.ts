import type {
  DocBlock,
  ListInfo,
  ParagraphBlock,
  ParagraphBox,
  StructRole,
  TableBlock,
  TextSpan,
  VectorLine,
  VectorRect,
  WordLine,
} from '../types';
import { joinWrappedLineText } from '../extractors/pageNormalizer';
import { estimateWordWidthPt, normalizeWordFontName } from './fontMetrics';

// Removed ✓ and ✗ so table checkmarks/crosses are never stripped as bullets
const BULLET_CHARS = new Set([...'•●○◦▪■□–—·*-‣⁃➢\uF0B7\uF0A7\uF076']);
const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const MONO_FONT_RE = /courier|consolas|monaco|menlo|fira\s*code|jetbrains|dejavu\s*sans\s*mono|liberation\s*mono|\bmono\b/i;
const SYNTAX_TOKEN_RE = /(?:^|\s)(?:def|return|import|from|class|const|let|var|with|raise)\s|[{}]|=>|:=|^\s*#|\w+\s*=\s*\S/;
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
    // Visual order left->right; RTL-dominant lines are re-ordered right->left so the text stays in logical order
    // (pdf.js already hands each item in logical order - we must not reverse it a second time).
    const rtlLetters = grp.reduce((n, s) => n + (s.text.match(/[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length, 0);
    const ltrLetters = grp.reduce((n, s) => n + (s.text.match(/[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/g) || []).length, 0);
    const rtlLine = rtlLetters > 0 && rtlLetters >= ltrLetters;
    grp.sort((a, b) => (rtlLine ? (b.x + b.w) - (a.x + a.w) : a.x - b.x));
    // Dominant size = size covering the most characters (a short bold label must not outvote the prose)
    const sizeChars = new Map<number, number>();
    for (const sp of grp) sizeChars.set(sp.fontSize, (sizeChars.get(sp.fontSize) || 0) + sp.text.trim().length);
    let medSize = 11, bestN = -1;
    for (const [sz, n] of sizeChars) if (n > bestN || (n === bestN && sz > medSize)) { medSize = sz; bestN = n; }
    const baselines = grp.map((s) => s.baselineY).sort((a, b) => a - b);
    const medBase = baselines[Math.floor(baselines.length / 2)] || grp[0].baselineY;

    const spansOut: TextSpan[] = [];
    let text = '';
    for (let i = 0; i < grp.length; i++) {
      const s = { ...grp[i] };
      // Script runs: smaller glyphs shifted off the baseline. The shift threshold is relative to the font size
      // (a subscript is often shifted by < 2pt, which an absolute 2pt cut-off silently dropped).
      if (s.fontSize <= 0.78 * medSize) {
        const shift = Math.max(0.8, 0.07 * medSize);
        if (medBase - s.baselineY >= shift) s.superScript = true;
        else if (s.baselineY - medBase >= shift) s.subScript = true;
      }
      if (i > 0) {
        const prev = grp[i - 1];
        const gap = rtlLine ? prev.x - (s.x + s.w) : s.x - (prev.x + prev.w);
        const spaceW = Math.max(2.2, 0.25 * medSize);
        const prevScript = !!(spansOut[i - 1]?.superScript || spansOut[i - 1]?.subScript);
        const scriptJoin = !!(s.superScript || s.subScript || prevScript);
        // Never put a space before a combining mark (Arabic tanwin, Hindi matra, accents) or inside a base+script pair
        const startsWithMark = /^\p{M}/u.test(s.text);
        const threshold = (scriptJoin ? 0.9 : 0.18) * spaceW;
        if (!startsWithMark && gap > threshold && !/\s$/.test(text) && !/^\s/.test(s.text)) {
          text += ' ';
          s.text = ' ' + s.text;
        }
      }
      text += grp[i].text;
      spansOut.push(s);
    }

    for (let i = 1; i < spansOut.length; i++) {
      if (/^\s*\p{M}/u.test(spansOut[i].text)) spansOut[i].text = spansOut[i].text.replace(/^\s+/, '');
      else if (/\s$/.test(spansOut[i - 1].text) && /^\p{M}/u.test(spansOut[i].text)) spansOut[i - 1].text = spansOut[i - 1].text.replace(/\s+$/, '');
    }
    text = spansOut.map((s) => s.text).join('');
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
    .filter((s) => MONO_FONT_RE.test(s.fontName || '') || s.fontClass === 'mono')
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
  const kept = out.filter((s) => s.text.length > 0);
  if (kept.length) kept[0].text = kept[0].text.replace(/^\s+/, '');
  return kept.filter((s) => s.text.length > 0);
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
  // A line that (nearly) fills the text area is never centered - it is just a full-width left-aligned line
  if (line.w >= contentW * 0.9) return 'left';
  if (leftGap > 6 && rightGap > 6 && Math.abs(leftGap - rightGap) <= 14 && line.w < contentW * 0.9) {
    return 'center';
  }
  const pageRightGap = pageWidth - line.xEnd;
  if (line.x > 24 && pageRightGap > 24 && Math.abs(line.x - pageRightGap) <= 6 && line.w < pageWidth * 0.8 && line.w >= 100 && leftGap > 6) {
    return 'center';
  }
  if (rightGap <= 12 && leftGap > contentW * 0.35) return 'right';
  return 'left';
}

function shouldJoinWithoutSpace(prev: WordLine, next: WordLine, boxRight: number): boolean {
  const a = prev.text.trim();
  const b = next.text.trim();
  if (!a || !b) return false;
  // 1. prevLine must have zero internal whitespace
  if (/\s/.test(a)) return false;
  // 2. prevLine must physically hit the right container edge (proving character-level wrap)
  const avgCharW = Math.max(3, prev.w / Math.max(1, a.length));
  if (boxRight - prev.xEnd > 1.5 * avgCharW) return false;
  // 3. nextLine must continue an unbroken token
  const nextNoSpace = !/\s/.test(b);
  const firstTokLen = (b.split(/\s+/)[0] || '').length;
  const endsWithSep = /[/=&?\-_.:]$/.test(a);
  return nextNoSpace || firstTokLen >= 12 || endsWithSep;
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

  const boxRight = opts?.inTableCell ? first.x + pageWidth - 8 : pageWidth - marginRight;
  let text = first.text;
  const mergedSpans = first.spans.map((s) => ({ ...s }));
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const next = lines[i];
    if (shouldJoinWithoutSpace(prev, next, boxRight)) {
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
    else if (first.bold && first.fontSize > bodySize * 1.05 && text.length < 100 && !parseStrictListMarker(text) && !HIER_PREFIX_RE.test(text)) headingLevel = 3;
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

  const flushRight = (() => {
    if (lines.length < 3) return false;
    const body = lines.slice(0, -1);
    const ends = body.map((l) => l.xEnd);
    return Math.max(...ends) - Math.min(...ends) <= 1.5 && body.every((l) => l.w >= colW * 0.88);
  })();
  const x = Math.min(...lines.map((l) => l.x));
  const y = Math.min(...lines.map((l) => l.y));
  const xEnd = Math.max(...lines.map((l) => l.xEnd));
  const yEnd = Math.max(...lines.map((l) => l.y + l.h));

  const alignTarget: WordLine = headingLevel && lines.length > 1
    ? { ...first, x, xEnd, w: Math.max(1, xEnd - x) }
    : first;
  const align =
    opts?.isCode || list || headingLevel
      ? list ? 'left' : headingLevel ? detectAlignment(alignTarget, pageWidth, marginLeft, marginRight, opts?.inTableCell) : 'left'
      : !opts?.inTableCell && colW >= 220 && flushRight
      ? 'both'
      : detectAlignment(first, pageWidth, marginLeft, marginRight, opts?.inTableCell);

  const lineDeltas: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].baselineY - lines[i - 1].baselineY;
    if (d >= first.fontSize * 0.9 && d <= first.fontSize * 2.2) lineDeltas.push(d);
  }
  lineDeltas.sort((a, b) => a - b);
  const lineHeightPt = lineDeltas.length
    ? Math.round(lineDeltas[Math.floor(lineDeltas.length / 2)] * 10) / 10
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
    spaceAfterPt: opts?.spaceAfterPt ?? 0,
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
  const rawLeft = Math.min(...lines.map((l) => l.x));
  const rawRight = Math.max(24, pageWidth - Math.max(...lines.map((l) => l.xEnd)));
  const marginLeft = !inTableCell && pageWidth >= 400 ? Math.min(54, rawLeft) : rawLeft;
  const marginRight = !inTableCell && pageWidth >= 400 ? Math.min(54, rawRight) : rawRight;
  const medH = [...lines].map((l) => l.h || l.fontSize).sort((a, b) => a - b)[Math.floor(lines.length / 2)] || 12;

  // Propagate isCode across every line inside shaded/bordered code containers
  const lineBoxes = lines.map((l) => findEnclosingBox([l], pageWidth, containers));
  const boxCounts = new Map<VectorRect, { total: number; code: number }>();
  lines.forEach((l, idx) => {
    const b = lineBoxes[idx];
    if (!b) return;
    const c = boxCounts.get(b) || { total: 0, code: 0 };
    c.total++;
    if (isMonospaceLine(l, true)) c.code++;
    boxCounts.set(b, c);
  });
  const codeBoxes = new Set<VectorRect>();
  for (const [b, c] of boxCounts) {
    if (c.code >= 2 || (c.total > 0 && c.code / c.total >= 0.35)) codeBoxes.add(b);
  }
  const isCodeAt = (idx: number) => {
    const b = lineBoxes[idx];
    return (b ? codeBoxes.has(b) : false) || isMonospaceLine(lines[idx], !!b);
  };

  const rawGroups: Array<{ lines: WordLine[]; isCode: boolean; box: VectorRect | null }> = [];
  let curGroup: WordLine[] = [lines[0]];
  let curBox = lineBoxes[0];
  let curCode = isCodeAt(0);

  for (let i = 1; i < lines.length; i++) {
    const prev = curGroup[curGroup.length - 1];
    const next = lines[i];
    const nextBox = lineBoxes[i];
    const nextCode = isCodeAt(i);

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
      : dy >= -2 && dy <= Math.max(medH * 0.85, 11) && (prev.h + dy) <= medH * 1.65;
    const nextBreaks = BREAK_NEXT_RE.test(next.text.trim()) || HIER_PREFIX_RE.test(next.text.trim());
    const prevIsList = !!parseStrictListMarker(prev.text, Math.max(0, prev.x - boxLeft)) || HIER_PREFIX_RE.test(prev.text);
    const prevFillRatio = (prev.xEnd - boxLeft) / boxW;
    const firstWord = next.text.trim().split(/\s+/)[0] || '';
    const firstWordW = estimateWordWidthPt(firstWord, normalizeWordFontName(next.fontName), next.fontSize, next.bold);
    const cellRight = inTableCell ? boxLeft + pageWidth - 6 : boxRight;
    const cellLookaheadOk = inTableCell && (prev.xEnd + next.fontSize * 0.28 + firstWordW >= cellRight - 8 || prevFillRatio >= 0.55);
    const minFill = curBox ? 0.52 : 0.82;
    const hangingReturn = prevIsList && next.x < prev.x - 4;
    const xOk = Math.abs(prev.x - next.x) <= 24 || hangingReturn;
    // Display titles that wrap (centered / large / bold) are one heading, regardless of how full line 1 is
    const prevCx = (prev.x + prev.xEnd) / 2, nextCx = (next.x + next.xEnd) / 2;
    const bigTitle = prev.fontSize >= bodySize * 1.25 && next.fontSize >= bodySize * 1.25 && prev.bold === next.bold;
    const titleWrap = bigTitle && sameSize && sameBox && dy >= -2 && dy <= prev.fontSize * 0.6 &&
      (Math.abs(prev.x - next.x) <= 6 || Math.abs(prevCx - nextCx) <= 8) && !curCode && !nextBreaks;

    if (titleWrap || (sameBox && sameSize && leadingOk && !nextBreaks && !(prevIsList && !hangingReturn && prevFillRatio < 0.78 && next.x <= prev.x + 2) && (inTableCell ? cellLookaheadOk : prevFillRatio >= minFill || hangingReturn) && xOk)) {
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

  const codeXs = rawGroups.filter((g) => g.isCode).map((g) => g.lines[0].x);
  const codeLeftX = codeXs.length ? Math.min(...codeXs) : marginLeft;

  const paras = rawGroups.map((g, idx) => {
    const first = g.lines[0];
    const last = g.lines[g.lines.length - 1];
    const prevLast = idx > 0 ? rawGroups[idx - 1].lines[rawGroups[idx - 1].lines.length - 1] : null;
    const gap = prevLast
      ? Math.max(0, (first.baselineY - prevLast.baselineY) - prevLast.fontSize * 1.15)
      : 0;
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

  quantizeListLevels(paras.map((p) => p.para));

  // Wrap consecutive paragraphs sharing an enclosing shaded/bordered container into NATIVE Word paragraph boxes
  // (<w:pBdr> + <w:shd> + <w:ind>) - no <w:tbl>. Adjacent boxes are separated by a spacer paragraph so Word
  // does not fuse them into one box.
  const out: DocBlock[] = [];
  const lastLineBottom = (pp: ParagraphBlock) => pp.y + pp.h;
  let k = 0;
  let prevBoxBottom: number | null = null;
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
      const isCodeBox = grouped.some((p) => p.isCode);
      const boxStyle: ParagraphBox = {
        fill: box.fill || 'F4F5F7',
        stroke: box.stroke || (isCodeBox ? 'D0D4DA' : null),
        strokeSz: box.stroke ? Math.max(4, Math.round(box.lineWidth * 8)) : 4,
        leftColor: accent ? accent.fill : null,
        leftSz: accent ? Math.max(12, Math.round(accent.w * 8)) : undefined,
        x: box.x,
        w: box.w,
        padPt: 8,
      };
      // Vertical rhythm: gap above the box is OUTSIDE the border; line gaps inside it are shaded
      const prevBottomOut = k > 0 && paras[k - 1] ? lastLineBottom(paras[k - 1].para) : null;
      const gapAbove = prevBottomOut != null ? Math.max(0, box.y - prevBottomOut) : 0;
      if (prevBoxBottom != null && Math.abs(box.y - prevBoxBottom) < 60) {
        out.push({
          type: 'paragraph', x: box.x, y: prevBoxBottom, w: 1, h: Math.max(4, box.y - prevBoxBottom), lines: [], text: '', spans: [],
          alignment: 'left', fontName: 'Arial', fontSize: 1, isSpacer: true,
        } as ParagraphBlock);
        grouped[0].spaceBeforePt = 0;
      } else {
        grouped[0].spaceBeforePt = Math.min(36, Math.round(gapAbove));
      }
      grouped.forEach((gp, gi) => {
        gp.box = boxStyle;
        gp.spaceAfterPt = 0;
        gp.alignment = 'left';
        gp.indentLeftPt = undefined;
        gp.hangingPt = undefined;
        if (gi > 0) {
          const prevGp = grouped[gi - 1];
          gp.spaceBeforePt = Math.max(0, Math.min(24, Math.round(gp.y - (prevGp.y + prevGp.h))));
        }
      });
      out.push(...grouped);
      prevBoxBottom = box.y + box.h;
      // First paragraph after the box measures its gap from the box bottom, not from the last text line
      if (m < paras.length && !paras[m].box) {
        paras[m].para.spaceBeforePt = Math.max(0, Math.min(36, Math.round(paras[m].para.y - (box.y + box.h))));
      }
      k = m;
    } else {
      out.push(paras[k].para);
      prevBoxBottom = null;
      k++;
    }
  }
  return out;
}

/**
 * Map each list item's marker X position onto consecutive nesting levels (0,1,2,...) per contiguous list run.
 * Quantizing by rank (instead of dividing by a fixed step) keeps level numbers consecutive for any indent pitch.
 */
function quantizeListLevels(paras: ParagraphBlock[]): void {
  let run: ParagraphBlock[] = [];
  const flush = () => {
    if (!run.length) return;
    const xs: number[] = [];
    for (const p of run) {
      const x = p.lines[0].x;
      if (!xs.some((v) => Math.abs(v - x) <= 5)) xs.push(x);
    }
    xs.sort((a, b) => a - b);
    for (const p of run) {
      const x = p.lines[0].x;
      const idx = xs.findIndex((v) => Math.abs(v - x) <= 5);
      p.list!.level = Math.min(8, Math.max(0, idx));
    }
    run = [];
  };
  for (const p of paras) {
    if (p.list) run.push(p);
    else flush();
  }
  flush();
}
