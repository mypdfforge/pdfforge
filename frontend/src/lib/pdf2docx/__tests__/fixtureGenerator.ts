import { PDFDocument, StandardFonts, degrees, rgb } from '@cantoo/pdf-lib';

/** Test 1: Multi-page document with repeating header/footer and Page X of Y. */
export async function makeHeaderFooterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p++) {
    const page = doc.addPage([595, 842]);
    page.drawText('Acme Quarterly Report', { x: 50, y: 805, size: 10, font });
    page.drawText(`Body paragraph on page ${p} with normal content.`, { x: 50, y: 700, size: 11, font });
    page.drawText(`Page ${p} of 3`, { x: 260, y: 35, size: 10, font });
  }
  return doc.save();
}

/** Test 2: Bordered table drawn with thin filled rectangles + merged cells + cell shading. */
export async function makeMergedFilledRectTablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Header shading + colSpan over cols 1..2
  page.drawRectangle({ x: 50, y: 700, width: 150, height: 28, color: rgb(0.12, 0.23, 0.54) });
  page.drawRectangle({ x: 200, y: 700, width: 300, height: 28, color: rgb(0.12, 0.23, 0.54) });
  page.drawText('Department', { x: 60, y: 710, size: 10, font: bold, color: rgb(1, 1, 1) });
  page.drawText('FY 2026 Revenue', { x: 290, y: 710, size: 10, font: bold, color: rgb(1, 1, 1) });

  // Body rows
  page.drawText('Cloud', { x: 60, y: 680, size: 10, font });
  page.drawText('$1,250,000', { x: 210, y: 680, size: 10, font });
  page.drawText('$840,500', { x: 360, y: 680, size: 10, font });
  page.drawText('Support', { x: 60, y: 655, size: 10, font });
  page.drawText('$320,000', { x: 210, y: 655, size: 10, font });
  page.drawText('$215,400', { x: 360, y: 655, size: 10, font });

  // Thin filled-rect borders (Chrome/Puppeteer style)
  const hYs = [728, 700, 672, 645];
  for (const y of hYs) {
    page.drawRectangle({ x: 50, y, width: 450, height: 1, color: rgb(0.6, 0.6, 0.6) });
  }
  // Vertical borders (note: x=350 starts at y=645 up to y=700 so row 0 is merged across cols 1..2!)
  page.drawRectangle({ x: 50, y: 645, width: 1, height: 83, color: rgb(0.6, 0.6, 0.6) });
  page.drawRectangle({ x: 200, y: 645, width: 1, height: 83, color: rgb(0.6, 0.6, 0.6) });
  page.drawRectangle({ x: 350, y: 645, width: 1, height: 55, color: rgb(0.6, 0.6, 0.6) });
  page.drawRectangle({ x: 500, y: 645, width: 1, height: 83, color: rgb(0.6, 0.6, 0.6) });

  return doc.save();
}

/** Test 3: Borderless whitespace-aligned financial table (including "420 ms"!). */
export async function makeBorderlessTablePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const rows = [
    ['Metric', 'Q1', 'Q2', 'Q3', 'Q4'],
    ['Active Users', '12,400', '15,800', '19,200', '24,500'],
    ['Conversion %', '3.4%', '3.9%', '4.2%', '4.8%'],
    ['Avg Latency', '420 ms', '390 ms', '340 ms', '295 ms'],
  ];
  const xs = [60, 180, 270, 360, 450];
  rows.forEach((r, ri) => {
    const y = 740 - ri * 20;
    r.forEach((cell, ci) => {
      page.drawText(cell, { x: xs[ci], y, size: 10, font: ri === 0 ? bold : font });
    });
  });
  return doc.save();
}

/** Test 4: Asymmetric 2-column resume (30% shaded sidebar + 70% main flow + bullets). */
export async function makeAsymmetricResumePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({ x: 36, y: 400, width: 155, height: 390, color: rgb(0.93, 0.95, 0.98) });
  page.drawText('SKILLS', { x: 50, y: 760, size: 12, font: bold });
  page.drawText('- TypeScript', { x: 50, y: 735, size: 10, font });
  page.drawText('- WebAssembly', { x: 50, y: 718, size: 10, font });
  page.drawText('- OOXML', { x: 50, y: 701, size: 10, font });

  page.drawText('EXPERIENCE', { x: 220, y: 760, size: 12, font: bold });
  page.drawText('Principal Engineer at PDF Caliber', { x: 220, y: 735, size: 10, font: bold });
  page.drawText('Built client-side document conversion.', { x: 220, y: 718, size: 10, font });
  page.drawText('1. Designed planar table grid solver.', { x: 220, y: 695, size: 10, font });
  page.drawText('2. Reduced WASM bundle under 4 MB.', { x: 220, y: 678, size: 10, font });

  return doc.save();
}

/** Test 5: Flowing text with bold, italic, underline, hyperlink, and condensation. */
export async function makeStyledFlowPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

  page.drawText('Styled Document Title', { x: 54, y: 770, size: 18, font: bold });
  page.drawText('Bold emphasis', { x: 54, y: 735, size: 11, font: bold });
  page.drawText('Italic citation', { x: 54, y: 715, size: 11, font: italic });
  page.drawText('Underlined phrase', { x: 54, y: 695, size: 11, font });
  page.drawLine({ start: { x: 54, y: 694 }, end: { x: 145, y: 694 }, thickness: 0.8 });
  page.drawText('https://example.com/spec', { x: 54, y: 675, size: 11, font, color: rgb(0.02, 0.39, 0.76) });
  return doc.save();
}

/** Test 6: Mixed portrait & landscape pages + rotated 90° page. */
export async function makeMixedOrientationPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const p1 = doc.addPage([595, 842]);
  p1.drawText('Portrait Page 1', { x: 54, y: 780, size: 12, font });

  const p2 = doc.addPage([842, 595]);
  p2.drawText('Landscape Page 2', { x: 54, y: 540, size: 12, font });

  const p3 = doc.addPage([595, 842]);
  p3.setRotation(degrees(90));
  p3.drawText('Rotated Page 3', { x: 100, y: 400, size: 12, font });

  return doc.save();
}

/** Test 7: Complex vector curves/chart (rasterized at 300 DPI via PDFium WASM). */
export async function makeVectorChartPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Vector Chart Above', { x: 54, y: 780, size: 14, font });
  // Draw diagonal/curved SVG path (non-axis-aligned → artwork cluster)
  page.drawSvgPath('M 100 600 C 150 500, 250 700, 350 550 L 400 620', {
    borderColor: rgb(0.1, 0.4, 0.9),
    borderWidth: 2,
  });
  return doc.save();
}

/** Test 8: XML safety torture test (control chars, & < >, fake-bold overstrike, empty page). */
export async function makeXmlTorturePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('AT&T <XML> "Safe" & \'Clean\'', { x: 54, y: 760, size: 11, font });
  // Fake-bold overstrike (offset by 0.3pt)
  p1.drawText('OverstrikeBold', { x: 54, y: 730, size: 11, font });
  p1.drawText('OverstrikeBold', { x: 54.3, y: 730.2, size: 11, font });
  // Empty page 2
  doc.addPage([595, 842]);
  return doc.save();
}
