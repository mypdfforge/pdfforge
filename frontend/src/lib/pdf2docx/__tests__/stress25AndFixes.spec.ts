import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { convertPdfToDocxCore } from '../index';
import { validateDocxArchive } from './ooxmlValidator';
import { normalizePdfText, hasCorruptedUnicode, isCorruptedText } from '../extractors/pageNormalizer';
import { estimateSkewAngleDeg } from '../layout/ocrFallback';
import { applyMlTitleHints, decodeAndNmsDetections } from '../layout/mlLayoutDetector';
import { assembleWordLines, buildParagraphBlocks, parseStrictListMarker } from '../layout/paragraphAndListBuilder';
import { reconstructTables } from '../layout/tableReconstructor';
import type { TextSpan, VectorRect } from '../types';

const span = (text: string, x: number, y: number, w = 80, fontName = 'Helvetica', fontSize = 11): TextSpan => ({
  text, x, y, w, h: fontSize, baselineY: y + fontSize * 0.85,
  fontName, fontSize, bold: false, italic: false, underline: false, strike: false, color: '000000', angle: 0,
});

describe('Fixes 1-7 surgical regression suite', () => {
  it('Fix 1: preserves decimals (412.82), legal clauses (14.1), outlines (1.2.1.a), and table checkmarks (✓)', () => {
    expect(parseStrictListMarker('412.82 ± 1.2')).toBeNull();
    expect(parseStrictListMarker('14.1 Indemnification')).toBeNull();
    expect(parseStrictListMarker('1.2.1.a Subclause')).toBeNull();
    expect(parseStrictListMarker('✓ Included')).toBeNull();
    expect(parseStrictListMarker('✗ Excluded')).toBeNull();
    expect(parseStrictListMarker('1. First item')?.seqNum).toBe(1);
  });

  it('Fix 2: rejects 7-level staircase bullet hierarchy in borderless table detector', () => {
    const spans: TextSpan[] = [0, 1, 2, 3, 4, 5, 6].flatMap((lvl) => [
      span('•', 54 + lvl * 18, 100 + lvl * 20, 8),
      span(`Level ${lvl} item text`, 68 + lvl * 18, 100 + lvl * 20, 120),
    ]);
    const { tables, remainingSpans } = reconstructTables(spans, [], [], 11);
    expect(tables).toHaveLength(0);
    expect(remainingSpans.length).toBe(spans.length);
  });

  it('Fix 3: preserves monospace code block line breaks & indentation and prevents merging [1]..[4] citations', () => {
    const codeLines = assembleWordLines([
      span('def render_doc(x):', 60, 100, 140, 'Consolas', 10),
      span('return x + 1', 84, 114, 100, 'Consolas', 10),
    ]);
    const codeBox: VectorRect = { x: 50, y: 90, w: 480, h: 50, fill: 'F4F5F7', stroke: 'D0D4DA', lineWidth: 1, alpha: 1 };
    const blocks = buildParagraphBlocks(codeLines, 595, 11, [], [codeBox]);
    // Code box -> native shaded/bordered paragraphs (NOT a <w:tbl>), one paragraph per line, indent preserved
    expect(blocks.every((b) => b.type === 'paragraph')).toBe(true);
    expect(blocks).toHaveLength(2);
    if (blocks[0].type === 'paragraph' && blocks[1].type === 'paragraph') {
      expect(blocks[0].box?.fill).toBe('F4F5F7');
      expect(blocks[0].isCode).toBe(true);
      expect(blocks[1].text.startsWith('    return')).toBe(true);
    }

    const citeLines = assembleWordLines([
      span('[1] Journal of Rasterization, 2024.', 54, 200, 440),
      span('[2] Vaswani et al., NeurIPS.', 54, 216, 440),
      span('[3] Hennessy & Patterson.', 54, 232, 440),
      span('[4] RFC 9110 HTTP Semantics.', 54, 248, 440),
    ]);
    const citeBlocks = buildParagraphBlocks(citeLines, 595, 11);
    expect(citeBlocks).toHaveLength(4);
  });

  it('Fix 4: joins wrapped long URLs and Base64 hashes without injecting a space', () => {
    const lines = assembleWordLines([
      span('https://subdomain.example.com/api/v4/tenants/018f6c43/data-pipelines/e', 54, 100, 482),
      span('xecutions/9876543210/artifacts/download', 54, 114, 240),
    ]);
    const blocks = buildParagraphBlocks(lines, 595, 11);
    expect(blocks).toHaveLength(1);
    if (blocks[0].type === 'paragraph') {
      expect(blocks[0].text).toContain('/data-pipelines/executions/');
      expect(blocks[0].text).not.toContain('e xecutions');
    }
  });

  it('Fix 5: wraps callout box with shaded fill and left accent bar into a native paragraph box (pBdr+shd, no table)', () => {
    const box: VectorRect = { x: 50, y: 100, w: 480, h: 40, fill: 'EFF6FF', stroke: null, lineWidth: 1, alpha: 1 };
    const accent: VectorRect = { x: 50, y: 100, w: 4, h: 40, fill: '3B82F6', stroke: null, lineWidth: 1, alpha: 1 };
    const lines = assembleWordLines([span('[NOTE] Standard operations monitored.', 62, 112, 300)]);
    const blocks = buildParagraphBlocks(lines, 595, 11, [], [box, accent]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('paragraph');
    if (blocks[0].type === 'paragraph') {
      expect(blocks[0].box?.fill).toBe('EFF6FF');
      expect(blocks[0].box?.leftColor).toBe('3B82F6');
    }
  });

  it('Fix 6: normalizes Arabic Presentation Forms via NFKC', () => {
    const pres = '\uFEE3\uFEAE\uFEA3\uFE92\uFE8E'; // ﻣﺮﺣﺒﺎ
    const norm = normalizePdfText(pres);
    expect(/[\uFE70-\uFEFF]/.test(norm)).toBe(false);
    expect(/[\u0600-\u06FF]/.test(norm)).toBe(true);
  });

  it('Fix 8: hierarchical outline indentation & single code box grouping', () => {
    const outLines = assembleWordLines([
      span('1.1 Subitem', 54, 100, 80),
      span('1.1.1 Deep', 54, 122, 80),
    ]);
    const outBlocks = buildParagraphBlocks(outLines, 595, 11, [], []);
    expect(outBlocks).toHaveLength(2);
    if (outBlocks[0].type === 'paragraph' && outBlocks[1].type === 'paragraph') {
      expect(outBlocks[0].indentLeftPt).toBe(36);
      expect(outBlocks[1].indentLeftPt).toBe(54);
      expect(outBlocks[1].spaceBeforePt).toBeGreaterThan(0);
    }

    const codeBox1: VectorRect = { x: 50, y: 200, w: 480, h: 35, fill: 'F1F5F9', stroke: null, lineWidth: 1, alpha: 1 };
    const codeBox2: VectorRect = { x: 50, y: 245, w: 480, h: 35, fill: 'F1F5F9', stroke: null, lineWidth: 1, alpha: 1 };
    const codeLines = assembleWordLines([
      { ...span('def foo():', 60, 210, 80), fontName: 'Courier' },
      { ...span('return 42', 72, 255, 80), fontName: 'Courier' },
    ]);
    const codeBlocks = buildParagraphBlocks(codeLines, 595, 11, [], [codeBox1, codeBox2]);
    expect(codeBlocks.filter((b) => b.type === 'paragraph' && !b.isSpacer)).toHaveLength(2);
    expect(codeBlocks.some((b) => b.type === 'table')).toBe(false);

    const narrowCellLines = assembleWordLines([
      span('Cost of Goods Sold', 10, 100, 110),
      span('(COGS) line two', 10, 114, 110),
    ]);
    const cellBlocks = buildParagraphBlocks(narrowCellLines, 130, 11, [], [], true);
    expect(cellBlocks[0].type === 'paragraph' && cellBlocks[0].alignment).toBe('left');
  });

  it('Part B: ToUnicode corruption detector, deskew estimator, and ML layout NMS/hints', () => {
    expect(isCorruptedText('\uFFFD\uFFFD\uE100abc')).toBe(true);
    expect(isCorruptedText('• Bullet text')).toBe(false);
    expect(hasCorruptedUnicode([span('\uE012\uE013\uE014', 50, 50, 40)])).toBe(true);

    // Deskew estimator returns 0 on blank/uniform image without crashing
    const blank = new Uint8ClampedArray(100 * 100 * 4).fill(255);
    expect(estimateSkewAngleDeg(blank, 100, 100)).toBe(0);

    // ML layout NMS keeps highest-scoring overlapping box and tags title spans
    const raw = new Float32Array([
      10, 10, 200, 40, 0.9, 1,
      12, 12, 198, 38, 0.7, 1,
    ]);
    const boxes = decodeAndNmsDetections(raw, [1, 2, 6], 1, 1);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].label).toBe('title');
    const roles = new Map<number, any>();
    const sp = span('Chapter 1', 20, 15, 80);
    applyMlTitleHints(boxes, [sp], roles);
    expect(sp.mcid).toBeDefined();
    expect(roles.get(sp.mcid!)).toBe('H2');
  });

  it('25-page stress PDF verification gate (test_25pages_output.pdf)', async () => {
    const pdfPath = path.resolve(process.cwd(), '../test_25pages_output.pdf');
    if (!fs.existsSync(pdfPath)) return;
    const pdfBytes = new Uint8Array(fs.readFileSync(pdfPath));
    const res = await convertPdfToDocxCore(pdfBytes);
    const v = validateDocxArchive(res.docxBytes);

    // Fix 1: scientific decimals & legal clauses preserved
    expect(v.documentXml).toContain('412.82');
    expect(v.documentXml).toContain('215.19');
    expect(v.documentXml).toContain('184.60');
    expect(v.documentXml).toContain('142.05');
    expect(v.documentXml).toContain('580.91');
    expect(v.documentXml).toContain('1.2.1.a');

    // Fix 3: citations not collapsed
    expect(v.documentXml).toContain('[1]');
    expect(v.documentXml).toContain('[4]');

    // Fix 4: URL wrapped without space
    expect(v.documentXml).toContain('executions');
    expect(v.documentXml).not.toContain('e xecutions');

    // Fix 6: Arabic normalized (no Presentation Forms-B) and RTL emitted
    expect(/[\uFE70-\uFEFF]/.test(v.documentXml)).toBe(false);
    expect(v.documentXml).toContain('<w:rtl/>');

    // Fix 7: explicit page breaks between pages
    expect(v.documentXml).toMatch(/<w:pageBreakBefore\/>|<w:br w:type="page"\/>/);

    // Text colors extracted (white on dark headers + distinct multi-colored runs in Section 09)
    expect(v.documentXml).toContain('<w:color w:val="FFFFFF"/>');
    const sec09Idx = v.documentXml.indexOf('Multi-Colored Runs');
    expect(sec09Idx).toBeGreaterThan(-1);
    const sec09Slice = v.documentXml.slice(sec09Idx, sec09Idx + 2500);
    const distinctColors = new Set([...sec09Slice.matchAll(/<w:color w:val="([0-9A-F]{6})"\/>/g)].map((m) => m[1]));
    expect(distinctColors.size).toBeGreaterThanOrEqual(4);

    // Centered Page 1 title & right-aligned TOC page cell
    expect(v.documentXml).toContain('<w:jc w:val="center"/>');
    expect(v.documentXml).toContain('<w:jc w:val="right"/>');

    // TOC has NO repeated <w:tblHeader/>
    const sec02Start = v.documentXml.indexOf('Section 02:');
    const sec03Start = v.documentXml.indexOf('Section 03:');
    expect(sec02Start).toBeGreaterThan(-1);
    expect(sec03Start).toBeGreaterThan(sec02Start);
    expect(v.documentXml.slice(sec02Start, sec03Start)).not.toContain('<w:tblHeader/>');

    // Section 13 has 0 <w:tbl> elements (native shaded/bordered paragraphs, not a table)
    const sec13Start = v.documentXml.indexOf('Section 13:');
    const sec14Start = v.documentXml.indexOf('Section 14:');
    expect(sec13Start).toBeGreaterThan(-1);
    expect(sec14Start).toBeGreaterThan(sec13Start);
    const sec13Tables = v.documentXml.slice(sec13Start, sec14Start).match(/<w:tbl>/g) || [];
    expect(sec13Tables).toHaveLength(0);

    // Section 16 has NO falsely centered wrap orphans
    const sec16Start = v.documentXml.indexOf('Section 16:');
    const sec17Start = v.documentXml.indexOf('Section 17:');
    expect(v.documentXml.slice(sec16Start, sec17Start)).not.toContain('<w:jc w:val="center"/>');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 12-bug audit regression suite (universal geometry rules - no test strings are special-cased in the engine)
// ---------------------------------------------------------------------------------------------------------------
import { normalizeWordFontName, computeFontCondensation, estimateWordWidthPt } from '../layout/fontMetrics';
import { buildStylesXml } from '../ooxml/stylesBuilder';
import { buildHeaderFooterXml } from '../ooxml/headerFooterBuilder';
import { detectHeadersAndFooters } from '../layout/headerFooterDetector';
import { renderParagraphXml } from '../ooxml/paragraphBuilder';

const PDF25 = fs.existsSync('/mnt/user-data/uploads/test_complex_25pages.pdf')
  ? '/mnt/user-data/uploads/test_complex_25pages.pdf'
  : 'C:/Users/nikhi/.gemini/antigravity/brain/40bfe69f-cdc9-46d0-96ef-3d1507417e28/.user_uploaded/media_1796916563201_34dc8069.pdf';
const REAL = fs.existsSync(PDF25);

describe('12-bug audit: unit rules', () => {
  it('fonts: generic/embedded names map to a real Word font by family class', () => {
    expect(normalizeWordFontName('CustomFont-Regular', 'sans')).toBe('Arial');
    expect(normalizeWordFontName('g_d0_f1', 'serif')).toBe('Times New Roman');
    expect(normalizeWordFontName('Whatever', 'mono')).toBe('Courier New');
    expect(normalizeWordFontName('ABCDEF+Calibri-Bold')).toBe('Calibri');
  });

  it('condensation: a line that already fits (Arial metrics) is never squeezed', () => {
    const w = estimateWordWidthPt('Standard Regular Body Font', 'Arial', 11);
    expect(computeFontCondensation('Standard Regular Body Font', 'Arial', 11, w)).toEqual({ spacingTwips: 0, scalePct: 100 });
  });

  it('3.1: subscript shifted < 2pt is tagged, and no space is injected before a script glyph', () => {
    const lines = assembleWordLines([
      span('H', 54, 100, 8),
      { ...span('2', 62, 101.6, 4, 'Helvetica', 7), baselineY: 100 + 11 * 0.85 + 1.6 },
      span('SO', 66, 100, 14),
    ]);
    expect(lines[0].text).toBe('H2SO');
    expect(lines[0].spans.some((s) => s.subScript)).toBe(true);
  });

  it('5.2: combining mark gets no space before it (Arabic tanwin)', () => {
    const lines = assembleWordLines([span('\u0645\u0631\u062D\u0628\u0627', 100, 100, 30), span('\u064B', 98, 100, 4)]);
    expect(/\s\u064B/.test(lines[0].text)).toBe(false);
  });

  it('4.1: list levels are consecutive ranks of marker X, not x/14 jumps', () => {
    const xs = [54, 74, 94, 114];
    const lines = assembleWordLines(xs.map((x, i) => span('\u2022', x, 100 + i * 20, 6)).flatMap((m, i) => [m, span('Item ' + i, xs[i] + 10, 100 + i * 20, 60)]));
    const blocks = buildParagraphBlocks(lines, 595, 11, [], []);
    const lv = blocks.map((b) => (b.type === 'paragraph' ? b.list?.level : -1));
    expect(lv).toEqual([0, 1, 2, 3]);
  });

  it('1.2: two borderless columns of flowing prose are NOT a table', () => {
    const sp: TextSpan[] = [];
    for (let r = 0; r < 4; r++) {
      sp.push(span('Paragraph text must wrap cleanly across lines', 54, 100 + r * 13, 220));
      sp.push(span('Margin bounds must be strictly respected here', 300, 100 + r * 13, 220));
    }
    expect(reconstructTables(sp, [], [], 11).tables).toHaveLength(0);
  });

  it('universal invariants: zeroed docDefaults, code-box propagation, cell lookahead, tabs header, atLeast lineRule & eastAsia', () => {
    const styles = buildStylesXml();
    expect(styles).toContain('<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>');

    const codeBox: VectorRect = { x: 50, y: 100, w: 480, h: 90, fill: 'F8FAFC', stroke: 'D0D4DA', lineWidth: 1, alpha: 1 };
    const codeLines = assembleWordLines([
      span('def fn():', 60, 110, 60),
      span('# comment line', 60, 124, 90),
      span('with ctx() as r:', 60, 138, 100),
      span('x = 1', 72, 152, 40),
    ]);
    const codeBlocks = buildParagraphBlocks(codeLines, 595, 11, [], [codeBox]);
    expect(codeBlocks).toHaveLength(4);
    expect(codeBlocks.every((b) => b.type === 'paragraph' && b.isCode)).toBe(true);

    // Narrow table cell: wrapped prose merges via first-word lookahead, short stacked lines stay separate
    const cellWrap = assembleWordLines([
      span('Memory leak detected in', 10, 100, 105),
      span('headless rendering pod', 10, 112.5, 100),
    ]);
    expect(buildParagraphBlocks(cellWrap, 120, 8.5, [], [], true)).toHaveLength(1);
    const cellStacked = assembleWordLines([
      span('Suite 400', 10, 100, 40),
      span('New York', 10, 112.5, 40),
    ]);
    expect(buildParagraphBlocks(cellStacked, 180, 10, [], [], true)).toHaveLength(2);

    // Split left/right header on same baseline -> single <w:tabs> paragraph
    const p1 = assembleWordLines([span('Left Title', 54, 24, 60), span('Page 1 of 2', 480, 24, 60)]);
    const p2 = assembleWordLines([span('Left Title', 54, 24, 60), span('Page 2 of 2', 480, 24, 60)]);
    const hf = detectHeadersAndFooters([p1, p2], [792, 792], [612, 612], true);
    const hdrXml = buildHeaderFooterXml('hdr', hf.header!, {
      numIdByRef: new Map(),
      addHyperlink: () => 'rId1',
      addImage: () => ({ rId: 'rId2', docPrId: 1 }),
      fontCondensation: true,
      mode: 'flow',
    });
    expect(hdrXml).toContain('<w:tabs><w:tab w:val="right"');
    expect(hdrXml).toContain('w:eastAsia=');

    const paraXml = renderParagraphXml(
      {
        type: 'paragraph', x: 54, y: 100, w: 400, h: 30, lines: [], text: 'Hello',
        spans: [span('Hello', 54, 100, 40)], alignment: 'left', spaceBeforePt: 10, spaceAfterPt: 0,
        lineHeightPt: 15, fontName: 'Arial', fontSize: 11,
      },
      { numIdByRef: new Map(), addHyperlink: () => 'rId1', addImage: () => ({ rId: 'rId2', docPrId: 1 }), fontCondensation: false, mode: 'flow' }
    );
    expect(paraXml).toContain('w:before="200" w:after="0" w:line="300" w:lineRule="atLeast"');

    // Centered merged table header cell is detected against true cell bounds (cx0..cx1)
    const centeredCellTbl = reconstructTables(
      [span('CENTERED HEADER', 220, 105, 160), span('Left cell', 60, 130, 60), span('99.5', 490, 130, 30)],
      [
        { x1: 50, y1: 100, x2: 550, y2: 100, isHorizontal: true, isVertical: false, stroke: '000000', lineWidth: 1 },
        { x1: 50, y1: 122, x2: 550, y2: 122, isHorizontal: true, isVertical: false, stroke: '000000', lineWidth: 1 },
        { x1: 50, y1: 145, x2: 550, y2: 145, isHorizontal: true, isVertical: false, stroke: '000000', lineWidth: 1 },
        { x1: 50, y1: 100, x2: 50, y2: 145, isHorizontal: false, isVertical: true, stroke: '000000', lineWidth: 1 },
        { x1: 300, y1: 122, x2: 300, y2: 145, isHorizontal: false, isVertical: true, stroke: '000000', lineWidth: 1 },
        { x1: 550, y1: 100, x2: 550, y2: 145, isHorizontal: false, isVertical: true, stroke: '000000', lineWidth: 1 },
      ],
      [],
      11
    ).tables[0];
    const hdrCellPara = centeredCellTbl.rows[0].cells[0].blocks[0];
    expect(hdrCellPara.type === 'paragraph' && hdrCellPara.alignment).toBe('center');

    // Unbroken-token line-join: narrow slash phrase inserts space; edge-hitting URL & Base64 omit space
    const slashCell = assembleWordLines([
      span('A/B/C', 10, 100, 50),
      span('next words', 10, 113, 55),
    ]);
    const slashOut = buildParagraphBlocks(slashCell, 82, 10, [], [], true);
    expect(slashOut[0].type === 'paragraph' && slashOut[0].text).toBe('A/B/C next words');

    const urlLines = assembleWordLines([
      span('https://example.org/api/v4/tenants/018f6c43/data-pipelines/e', 54, 100, 502),
      span('xecutions/9876543210-abcdef and more', 54, 114, 240),
    ]);
    const urlOut = buildParagraphBlocks(urlLines, 612, 10, [], []);
    expect(urlOut[0].type === 'paragraph' && urlOut[0].text).toContain('data-pipelines/executions/9876543210-abcdef');

    const b64Lines = assembleWordLines([
      span('MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3f721N9yX0vH2rS8', 54, 100, 503),
      span('8lK0jM2nB4vC6xZ8lK0jM2nB4vC6xZ', 54, 114, 220),
    ]);
    const b64Out = buildParagraphBlocks(b64Lines, 612, 10, [], []);
    expect(b64Out[0].type === 'paragraph' && b64Out[0].text).toBe(
      'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3f721N9yX0vH2rS88lK0jM2nB4vC6xZ8lK0jM2nB4vC6xZ'
    );
  });
});

describe.skipIf(!REAL)('12-bug audit: real 25-page stress PDF', () => {
  let doc = '';
  let header = '';
  let footer = '';
  it('converts', async () => {
    const res = await convertPdfToDocxCore(new Uint8Array(fs.readFileSync(PDF25)));
    const v = validateDocxArchive(res.docxBytes);
    doc = v.documentXml; header = v.headerXml || ''; footer = v.footerXml || '';
    expect(doc.length).toBeGreaterThan(1000);
  });
  it('1.1: running header/footer live in header/footer parts, centered footer has no indent, not in body', () => {
    expect(header).toContain('Confidential');
    expect(footer).toContain('Multi-Page Stress');
    expect(footer).not.toMatch(/<w:ind /);
    expect(doc).not.toContain('Confidential &amp; Automated');
  });
  it('1.3 / 2.2: code and callouts are paragraph boxes, not tables', () => {
    expect(doc).toContain('<w:pBdr>');
    for (const key of ['[NOTE]', '[CRITICAL]', 'def render_document_pipeline']) {
      const i = doc.indexOf(key);
      expect(i).toBeGreaterThan(-1);
      const para = doc.slice(doc.lastIndexOf('<w:p>', i), i);
      expect(para).toContain('<w:pBdr>');
      expect(para).toContain('<w:shd');
    }
  });
  it('2.1: merged header spans 4 columns exactly once', () => {
    expect(doc).toContain('<w:gridSpan w:val="4"/>');
    expect(doc.split('ENTERPRISE MULTI-TIER CLUSTER').length - 1).toBe(1);
  });
  it('3.1: sub/superscripts carry vertAlign, runs are not shrunk twice', () => {
    expect(doc).toContain('<w:vertAlign w:val="subscript"/>');
    expect(doc).toContain('<w:vertAlign w:val="superscript"/>');
  });
  it('3.2: wrapped display title is a single paragraph', () => {
    const plain = doc.replace(/<[^>]+>/g, '');
    expect(plain).toContain('ENTERPRISE DOCUMENT STRESS SPECIFICATION');
    expect(plain).not.toContain('STRESSSPECIFICATION');
  });
  it('4.1/4.2: bullet lists use bullet numbering only; levels are consecutive', () => {
    const levels = [...doc.slice(doc.indexOf('Global Infrastructure') - 400).matchAll(/<w:ilvl w:val="(\d)"/g)].map((m) => +m[1]).slice(0, 10);
    expect(levels).toEqual([0, 1, 2, 3, 4, 5, 6, 1, 2, 3]);
  });
  it('5.1: ✗ and ✓ are classified by stroke geometry (3 "No" cells are crosses)', () => {
    const sec = doc.slice(doc.indexOf('Section 18'), doc.indexOf('Section 19'));
    expect((sec.match(/>\u2717</g) || []).length).toBe(4);
    expect((sec.match(/>\u2713</g) || []).length).toBe(5);
  });
  it('5.2: compact [ ] / ( ) markers and underscore runs stay intact', () => {
    expect(doc).toContain('[ ] Did the PDF');
    expect(doc).toMatch(/_{20,}/);
  });
  it('6.1: RTL cells are bidi with rtl runs; no Presentation Forms; no space before tanwin', () => {
    expect(doc).toContain('<w:bidi/>');
    expect(/[\uFE70-\uFEFF]/.test(doc)).toBe(false);
    expect(/\s\u064B/.test(doc)).toBe(false);
  });
  it('page margins are inferred (0.75in), not hard-coded 0.5in', () => {
    expect(doc).toMatch(/<w:pgMar w:top="\d+" w:right="1080" w:bottom="\d+" w:left="1080"/);
  });
  it('no empty page-break paragraphs; pagination uses pageBreakBefore', () => {
    expect(doc).not.toContain('<w:r><w:br w:type="page"/></w:r>');
    expect(doc).toContain('<w:pageBreakBefore/>');
  });
  it('Section 06 outline items preserve vertical spacing across horizontalCut bands', () => {
    const s6 = doc.slice(doc.indexOf('Section 06:'), doc.indexOf('Section 07:'));
    expect(s6).toMatch(/w:before="(?:1[6-9]\d|2\d\d)"/);
  });
});
