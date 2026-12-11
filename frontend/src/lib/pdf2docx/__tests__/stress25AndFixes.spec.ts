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
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('table');
    if (blocks[0].type === 'table') {
      const cellParas = blocks[0].rows[0].cells[0].blocks;
      expect(cellParas).toHaveLength(2);
      if (cellParas[1].type === 'paragraph') {
        expect(cellParas[1].text.startsWith('    return')).toBe(true);
      }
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
      span('https://subdomain.example.com/api/v4/tenants/018f6c43/data-pipelines/e', 54, 100, 460),
      span('xecutions/9876543210/artifacts/download', 54, 114, 240),
    ]);
    const blocks = buildParagraphBlocks(lines, 595, 11);
    expect(blocks).toHaveLength(1);
    if (blocks[0].type === 'paragraph') {
      expect(blocks[0].text).toContain('/data-pipelines/executions/');
      expect(blocks[0].text).not.toContain('e xecutions');
    }
  });

  it('Fix 5: wraps callout box with shaded fill and left accent bar into a 1x1 TableBlock', () => {
    const box: VectorRect = { x: 50, y: 100, w: 480, h: 40, fill: 'EFF6FF', stroke: null, lineWidth: 1, alpha: 1 };
    const accent: VectorRect = { x: 50, y: 100, w: 4, h: 40, fill: '3B82F6', stroke: null, lineWidth: 1, alpha: 1 };
    const lines = assembleWordLines([span('[NOTE] Standard operations monitored.', 62, 112, 300)]);
    const blocks = buildParagraphBlocks(lines, 595, 11, [], [box, accent]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('table');
    if (blocks[0].type === 'table') {
      expect(blocks[0].rows[0].cells[0].fill).toBe('EFF6FF');
      expect(blocks[0].rows[0].cells[0].borders?.left?.color).toBe('3B82F6');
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
    expect(codeBlocks).toHaveLength(1);
    expect(codeBlocks[0].type).toBe('table');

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
    expect(v.documentXml).toContain('<w:br w:type="page"/>');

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

    // Section 13 has exactly 1 code-box <w:tbl>
    const sec13Start = v.documentXml.indexOf('Section 13:');
    const sec14Start = v.documentXml.indexOf('Section 14:');
    expect(sec13Start).toBeGreaterThan(-1);
    expect(sec14Start).toBeGreaterThan(sec13Start);
    const sec13Tables = v.documentXml.slice(sec13Start, sec14Start).match(/<w:tbl>/g) || [];
    expect(sec13Tables).toHaveLength(1);

    // Section 16 has NO falsely centered wrap orphans
    const sec16Start = v.documentXml.indexOf('Section 16:');
    const sec17Start = v.documentXml.indexOf('Section 17:');
    expect(v.documentXml.slice(sec16Start, sec17Start)).not.toContain('<w:jc w:val="center"/>');
  });
});
