import { describe, it, expect } from 'vitest';
import { convertPdfToDocxCore } from '../index';
import { validateDocxArchive } from './ooxmlValidator';
import {
  makeAsymmetricResumePdf,
  makeBorderlessTablePdf,
  makeHeaderFooterPdf,
  makeMergedFilledRectTablePdf,
  makeMixedOrientationPdf,
  makeStyledFlowPdf,
  makeVectorChartPdf,
  makeXmlTorturePdf,
} from './fixtureGenerator';

describe('pdf2docx dual-engine (PDF.js + PDFium WASM + fflate OOXML)', () => {
  it('Test 1: multi-page repeating header/footer with native PAGE/NUMPAGES fields', async () => {
    const pdf = await makeHeaderFooterPdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(v.headerXml).toContain('Acme Quarterly Report');
    expect(v.footerXml).toContain('w:instr=" PAGE "');
    expect(v.footerXml).toContain('w:instr=" NUMPAGES "');
    expect(v.documentXml).not.toContain('Acme Quarterly Report');
  });

  it('Test 2: thin-filled-rect bordered table with gridSpan and cell shading', async () => {
    const pdf = await makeMergedFilledRectTablePdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(res.stats.tablesDetected).toBeGreaterThanOrEqual(1);
    expect(v.documentXml).toContain('<w:tbl>');
    expect(v.documentXml).toContain('<w:gridSpan w:val="2"/>');
    expect(v.documentXml).toContain('<w:shd');
    expect(v.documentXml).toContain('$1,250,000');
  });

  it('Test 3: borderless whitespace-aligned financial table preserves "420 ms"', async () => {
    const pdf = await makeBorderlessTablePdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(res.stats.tablesDetected).toBe(1);
    expect(v.documentXml).toContain('<w:tbl>');
    expect(v.documentXml).toContain('420 ms');
    expect(v.documentXml).toContain('295 ms');
  });

  it('Test 4: asymmetric 2-column resume with shaded sidebar and native lists', async () => {
    const pdf = await makeAsymmetricResumePdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(v.documentXml).toContain('SKILLS');
    expect(v.documentXml).toContain('EXPERIENCE');
    expect(v.documentXml).toContain('<w:numPr>');
    expect(v.numberingXml).toContain('<w:numFmt w:val="bullet"/>');
    expect(v.numberingXml).toContain('<w:numFmt w:val="decimal"/>');
  });

  it('Test 5: flowing styled text with bold, italic, underline, and headings', async () => {
    const pdf = await makeStyledFlowPdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(v.documentXml).toContain('<w:b/>');
    expect(v.documentXml).toContain('<w:i/>');
    expect(v.documentXml).toContain('<w:u w:val="single"/>');
    expect(v.documentXml).toContain('Heading1');
  });

  it('Test 6: mixed portrait, landscape, and 90-degree rotated pages', async () => {
    const pdf = await makeMixedOrientationPdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(res.stats.pageCount).toBe(3);
    expect(v.documentXml).toContain('w:orient="landscape"');
    expect(v.documentXml).toContain('Portrait Page 1');
    expect(v.documentXml).toContain('Landscape Page 2');
    expect(v.documentXml).toContain('Rotated Page 3');
  });

  it('Test 7: vector chart curves rasterized at 300 DPI via PDFium WASM', async () => {
    const pdf = await makeVectorChartPdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(res.stats.vectorRegionsRasterized).toBeGreaterThanOrEqual(1);
    expect(v.mediaKeys.some((k) => k.endsWith('.png'))).toBe(true);
    expect(v.documentXml).toContain('<w:drawing>');
  });

  it('Test 8: XML safety (& < > quotes), fake-bold overstrike deduplication, and empty page', async () => {
    const pdf = await makeXmlTorturePdf();
    const res = await convertPdfToDocxCore(pdf);
    const v = validateDocxArchive(res.docxBytes);
    expect(v.documentXml).toContain('AT&amp;T &lt;XML&gt; &quot;Safe&quot; &amp; &apos;Clean&apos;');
    const occurrences = v.documentXml.match(/OverstrikeBold/g)?.length ?? 0;
    expect(occurrences).toBe(1);
    expect(v.documentXml).toContain('<w:b/>');
  });
});
