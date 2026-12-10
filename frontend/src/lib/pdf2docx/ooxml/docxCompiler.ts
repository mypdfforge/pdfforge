import { strToU8, zipSync } from 'fflate';
import type { AnalyzedPage, HeaderFooterItem } from '../types';
import { buildNumberingXml, buildStylesXml } from './stylesBuilder';
import { renderBlockXml } from './tableBuilder';
import { buildHeaderFooterXml } from './headerFooterBuilder';
import type { CompileCtx } from './paragraphBuilder';
import { escapeXml, ptToTwips } from './xmlUtils';

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

function sectPrXml(
  wPt: number,
  hPt: number,
  hdrRid: string | null,
  ftrRid: string | null
): string {
  const landscape = wPt > hPt;
  const wTw = ptToTwips(wPt, 1440);
  const hTw = ptToTwips(hPt, 1440);
  const orient = landscape ? ' w:orient="landscape"' : '';
  const hdr = hdrRid ? `<w:headerReference w:type="default" r:id="${hdrRid}"/>` : '';
  const ftr = ftrRid ? `<w:footerReference w:type="default" r:id="${ftrRid}"/>` : '';
  return `<w:sectPr>${hdr}${ftr}<w:pgSz w:w="${wTw}" w:h="${hTw}"${orient}/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="432" w:footer="432" w:gutter="0"/></w:sectPr>`;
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

  const ctx: CompileCtx = {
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

  let hdrRid: string | null = null;
  let ftrRid: string | null = null;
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
    const maxW = Math.max(144, pg.width - 72);
    const content = pg.blocks.length
      ? pg.blocks.map((b) => renderBlockXml(b, ctx, maxW)).join('')
      : '<w:p/>';
    bodyParts.push(content);

    if (i < activePages.length - 1) {
      const next = activePages[i + 1];
      const sizeChanged =
        Math.abs(pg.width - next.width) > 2 || Math.abs(pg.height - next.height) > 2;
      if (sizeChanged) {
        bodyParts.push(`<w:p><w:pPr>${sectPrXml(pg.width, pg.height, hdrRid, ftrRid)}</w:pPr></w:p>`);
      } else {
        bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      }
    }
  }

  const last = activePages[activePages.length - 1];
  bodyParts.push(sectPrXml(last.width, last.height, hdrRid, ftrRid));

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
