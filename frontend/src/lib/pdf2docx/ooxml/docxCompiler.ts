import { strToU8, zipSync } from 'fflate';
import type { AnalyzedPage, DocBlock, HeaderFooterItem } from '../types';
import { buildNumberingXml, buildStylesXml } from './stylesBuilder';
import { renderBlockXml } from './tableBuilder';
import { buildHeaderFooterXml } from './headerFooterBuilder';
import type { CompileCtx } from './paragraphBuilder';
import { escapeXml, ptToTwips } from './xmlUtils';

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

interface PageMargins { topPt: number; bottomPt: number; leftPt: number; rightPt: number; headerPt: number; footerPt: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Infer Word page margins from the document-wide bounds of body content (never a hard-coded constant). */
function inferMargins(
  pages: AnalyzedPage[],
  header?: HeaderFooterItem | null,
  footer?: HeaderFooterItem | null
): PageMargins {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const pw = pages[0]?.width ?? 612;
  const ph = pages[0]?.height ?? 792;
  const visit = (b: DocBlock) => {
    if (b.type === 'image' && b.w > pw * 0.95) return; // full-bleed art must not zero the margins
    minX = Math.min(minX, b.x);
    maxX = Math.max(maxX, b.x + b.w);
    minY = Math.min(minY, b.y);
    maxY = Math.max(maxY, b.y + b.h);
  };
  for (const pg of pages) for (const b of pg.blocks) visit(b);
  if (!isFinite(minX)) { minX = 54; maxX = pw - 54; minY = 54; maxY = ph - 54; }
  const leftPt = clamp(Math.floor(minX), 18, Math.max(18, pw * 0.3));
  const rightPt = clamp(Math.floor(pw - maxX), 18, Math.max(18, pw * 0.3));
  // Header/footer sit inside the top/bottom margin: header distance comes from where the running header really is.
  const hY = header?.blocks[0] ? (header.blocks[0] as any).y : null;
  const fB = footer?.blocks.length ? Math.max(...footer.blocks.map((b) => (b as any).y + (b as any).h)) : null;
  const headerPt = clamp(hY != null ? Math.floor(hY) : 21.6, 10, 72);
  const footerPt = clamp(fB != null ? Math.floor(ph - fB) : 21.6, 10, 72);
  const topPt = clamp(Math.floor(minY), 28, Math.max(28, ph * 0.25));
  const bottomPt = clamp(Math.floor(ph - maxY), 28, Math.max(28, ph * 0.25));
  return { topPt, bottomPt, leftPt, rightPt, headerPt, footerPt };
}

function sectPrXml(
  wPt: number,
  hPt: number,
  hdrRid: string | null,
  ftrRid: string | null,
  m: PageMargins,
  opts: { continuous?: boolean; cols?: { num: number; gapPt: number } } = {}
): string {
  const landscape = wPt > hPt;
  const wTw = ptToTwips(wPt, 1440);
  const hTw = ptToTwips(hPt, 1440);
  const orient = landscape ? ' w:orient="landscape"' : '';
  const hdr = hdrRid ? `<w:headerReference w:type="default" r:id="${hdrRid}"/>` : '';
  const ftr = ftrRid ? `<w:footerReference w:type="default" r:id="${ftrRid}"/>` : '';
  const type = opts.continuous ? '<w:type w:val="continuous"/>' : '';
  const cols = opts.cols ? `<w:cols w:num="${opts.cols.num}" w:space="${ptToTwips(opts.cols.gapPt)}"/>` : '';
  // CT_SectPr order: headerReference, footerReference, type, pgSz, pgMar, cols
  return `<w:sectPr>${hdr}${ftr}${type}<w:pgSz w:w="${wTw}" w:h="${hTw}"${orient}/><w:pgMar w:top="${ptToTwips(m.topPt)}" w:right="${ptToTwips(m.rightPt)}" w:bottom="${ptToTwips(m.bottomPt)}" w:left="${ptToTwips(m.leftPt)}" w:header="${ptToTwips(m.headerPt)}" w:footer="${ptToTwips(m.footerPt)}" w:gutter="0"/>${cols}</w:sectPr>`;
}

export function compileDocx(
  pages: AnalyzedPage[],
  opts: {
    mode: 'flow' | 'exact';
    fontCondensation: boolean;
    header?: HeaderFooterItem | null;
    footer?: HeaderFooterItem | null;
  }
): Uint8Array {
  const activePages = pages.length
    ? pages
    : [{ pageIndex: 0, width: 595.28, height: 841.89, blocks: [] }];

  const numbering = buildNumberingXml(activePages);
  const rels: Array<{ id: string; type: string; target: string; external?: boolean }> = [
    { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
    { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', target: 'settings.xml' },
  ];
  let nextRid = 4;
  let nextDocPr = 1;
  const mediaFiles: Record<string, Uint8Array> = {};
  const usedExts = new Set<string>();

  const margins = inferMargins(activePages, opts.header, opts.footer);
  let hdrRid: string | null = null;
  let ftrRid: string | null = null;
  // After a native column section the next closing sectPr must start 'continuous' (no page break)
  let curPage = activePages[0];
  let pendingContinuous = false;

  const ctx: CompileCtx = {
    pageLeftPt: margins.leftPt,
    pageRightPt: activePages[0].width - margins.rightPt,
    makeSectPr: (o) => {
      const xml = sectPrXml(curPage.width, curPage.height, hdrRid, ftrRid, margins, {
        continuous: o.cols ? true : pendingContinuous,
        cols: o.cols,
      });
      pendingContinuous = !!o.cols;
      return xml;
    },
    numIdByRef: numbering.numIdByRef,
    fontCondensation: opts.fontCondensation,
    mode: opts.mode,
    addHyperlink: (uri: string) => {
      const id = `rId${nextRid++}`;
      rels.push({
        id,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
        target: uri,
        external: true,
      });
      return id;
    },
    addImage: (data: Uint8Array, ext: 'png' | 'jpg') => {
      const id = `rId${nextRid++}`;
      const docPrId = nextDocPr++;
      const name = `media/image${docPrId}.${ext}`;
      mediaFiles[`word/${name}`] = data;
      usedExts.add(ext);
      rels.push({
        id,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        target: name,
      });
      return { rId: id, docPrId };
    },
  };

  const extraFiles: Record<string, Uint8Array> = {};

  if (opts.header) {
    hdrRid = `rId${nextRid++}`;
    rels.push({
      id: hdrRid,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
      target: 'header1.xml',
    });
    extraFiles['word/header1.xml'] = strToU8(buildHeaderFooterXml('hdr', opts.header, ctx));
  }
  if (opts.footer) {
    ftrRid = `rId${nextRid++}`;
    rels.push({
      id: ftrRid,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
      target: 'footer1.xml',
    });
    extraFiles['word/footer1.xml'] = strToU8(buildHeaderFooterXml('ftr', opts.footer, ctx));
  }

  const bodyParts: string[] = [];
  for (let i = 0; i < activePages.length; i++) {
    const pg = activePages[i];
    curPage = pg;
    ctx.pageRightPt = pg.width - margins.rightPt;
    const maxW = Math.max(144, pg.width - margins.leftPt - margins.rightPt);
    let content = '';
    if (!pg.blocks.length) {
      content = '<w:p/>';
    } else {
      pg.blocks.forEach((b, bi) => {
        const next = pg.blocks[bi + 1];
        const gapAfter = next ? Math.max(0, next.y - (b.y + b.h)) : 0;
        if (bi === 0 && i > 0) {
          // Page start: attach the break to the first paragraph (no empty "break paragraph" that can spill a page)
          if (b.type === 'paragraph') {
            content += renderBlockXml({ ...b, pageBreakBefore: true }, ctx, maxW, gapAfter);
            return;
          }
          content += renderBlockXml({ type: 'paragraph', x: b.x, y: b.y, w: 1, h: 1, lines: [], text: '', spans: [], alignment: 'left', fontName: 'Arial', fontSize: 1, isSpacer: true, pageBreakBefore: true }, ctx, maxW);
        }
        content += renderBlockXml(b, ctx, maxW, gapAfter);
      });
    }
    bodyParts.push(content);

    if (i < activePages.length - 1) {
      const next = activePages[i + 1];
      const sizeChanged =
        Math.abs(pg.width - next.width) > 2 || Math.abs(pg.height - next.height) > 2;
      if (sizeChanged) {
        const cont = pendingContinuous;
        pendingContinuous = false;
        bodyParts.push(`<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${sectPrXml(pg.width, pg.height, hdrRid, ftrRid, margins, { continuous: cont })}</w:pPr></w:p>`);
      }
    }
  }

  const last = activePages[activePages.length - 1];
  bodyParts.push(sectPrXml(last.width, last.height, hdrRid, ftrRid, margins, { continuous: pendingContinuous }));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W_NS}><w:body>${bodyParts.join('')}</w:body></w:document>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels
  .map(
    (r) =>
      `  <Relationship Id="${r.id}" Type="${r.type}" Target="${escapeXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`
  )
  .join('\n')}
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const settingsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>
</w:settings>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${usedExts.has('png') ? '<Default Extension="png" ContentType="image/png"/>' : ''}
  ${usedExts.has('jpg') ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : ''}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  ${hdrRid ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}
  ${ftrRid ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}
</Types>`;

  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypesXml),
      '_rels/.rels': strToU8(rootRelsXml),
      'word/document.xml': strToU8(documentXml),
      'word/_rels/document.xml.rels': strToU8(relsXml),
      'word/styles.xml': strToU8(buildStylesXml()),
      'word/numbering.xml': strToU8(numbering.xml),
      'word/settings.xml': strToU8(settingsXml),
      ...extraFiles,
      ...mediaFiles,
    },
    { level: 6 }
  );
}
