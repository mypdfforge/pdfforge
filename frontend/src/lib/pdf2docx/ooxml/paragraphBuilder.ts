import type { ImageBlock, ParagraphBlock, TextSpan } from '../types';
import { computeFontCondensation, normalizeWordFontName } from '../layout/fontMetrics';
import { escapeXml, normHex, ptToEmu, ptToTwips } from './xmlUtils';

export interface CompileCtx {
  numIdByRef: Map<string, number>;
  addHyperlink: (uri: string) => string;
  addImage: (data: Uint8Array, ext: 'png' | 'jpg') => { rId: string; docPrId: number };
  fontCondensation: boolean;
  mode: 'flow' | 'exact';
}

function renderRunXml(
  sp: TextSpan,
  cond: { spacingTwips: number; scalePct: number },
  isLink = false
): string {
  const font = normalizeWordFontName(sp.fontName);
  const sz = Math.max(8, Math.round((sp.fontSize || 11) * 2));
  const color = isLink ? '0563C1' : normHex(sp.color, '000000');

  const hasRtl = sp.isRtl || /[\u0590-\u05FF\u0600-\u06FF]/.test(sp.text);
  const rPr: string[] = [
    `<w:rFonts w:ascii="${escapeXml(font)}" w:hAnsi="${escapeXml(font)}" w:cs="${escapeXml(font)}"/>`,
    sp.bold ? '<w:b/>' : '',
    sp.italic ? '<w:i/>' : '',
    sp.underline || isLink ? '<w:u w:val="single"/>' : '',
    sp.strike ? '<w:strike/>' : '',
    sp.superScript ? '<w:vertAlign w:val="superscript"/>' : '',
    sp.subScript ? '<w:vertAlign w:val="subscript"/>' : '',
    hasRtl ? '<w:rtl/>' : '',
    `<w:color w:val="${color}"/>`,
    `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`,
    cond.spacingTwips < 0 ? `<w:spacing w:val="${cond.spacingTwips}"/>` : '',
    cond.scalePct < 100 ? `<w:w w:val="${cond.scalePct}"/>` : '',
  ].filter(Boolean);

  return `<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(sp.text)}</w:t></w:r>`;
}

export function renderParagraphXml(p: ParagraphBlock, ctx: CompileCtx): string {
  const pPr: string[] = [];
  if (p.headingLevel) pPr.push(`<w:pStyle w:val="Heading${p.headingLevel}"/>`);

  if (p.list) {
    const numId = ctx.numIdByRef.get(p.list.reference);
    if (numId) {
      pPr.push(`<w:numPr><w:ilvl w:val="${p.list.level}"/><w:numId w:val="${numId}"/></w:numPr>`);
    }
  }

  if (p.border || p.bottomBorder) {
    const b = p.border;
    const bot = p.bottomBorder;
    pPr.push(
      `<w:pBdr>${
        b ? `<w:top w:val="single" w:sz="${b.sz}" w:space="4" w:color="${normHex(b.color)}"/><w:left w:val="single" w:sz="${b.sz}" w:space="4" w:color="${normHex(b.color)}"/><w:right w:val="single" w:sz="${b.sz}" w:space="4" w:color="${normHex(b.color)}"/>` : ''
      }${
        bot
          ? `<w:bottom w:val="single" w:sz="${bot.sz}" w:space="4" w:color="${normHex(bot.color)}"/>`
          : b
          ? `<w:bottom w:val="single" w:sz="${b.sz}" w:space="4" w:color="${normHex(b.color)}"/>`
          : ''
      }</w:pBdr>`
    );
  }

  if (p.shading) {
    pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normHex(p.shading, 'FFFFFF')}"/>`);
  }

  const before = ptToTwips(p.spaceBeforePt ?? 0);
  const after = ptToTwips(p.spaceAfterPt ?? 4);
  const lineMult =
    p.lineHeightPt && p.fontSize > 0
      ? Math.min(480, Math.max(240, Math.round((p.lineHeightPt / p.fontSize) * 240)))
      : 264;
  pPr.push(`<w:spacing w:before="${before}" w:after="${after}" w:line="${lineMult}" w:lineRule="auto"/>`);

  const pRtl = p.isRtl || /[\u0590-\u05FF\u0600-\u06FF]/.test(p.text);
  if (pRtl) pPr.push('<w:bidi/>');
  if (!p.list && (p.indentLeftPt || p.hangingPt)) {
    const leftTw = ptToTwips(p.indentLeftPt ?? 0);
    const hangTw = ptToTwips(p.hangingPt ?? 0);
    pPr.push(`<w:ind w:left="${leftTw}"${hangTw > 0 ? ` w:hanging="${hangTw}"` : ''}/>`);
  }
  if (p.alignment && p.alignment !== 'left') {
    pPr.push(`<w:jc w:val="${p.alignment}"/>`);
  }

  if (ctx.mode === 'exact') {
    pPr.push(
      `<w:framePr w:w="${ptToTwips(p.w, 20)}" w:h="${ptToTwips(p.h, 20)}" w:hAnchor="page" w:vAnchor="page" w:x="${ptToTwips(p.x)}" w:y="${ptToTwips(p.y)}" w:wrap="none"/>`
    );
  }

  const cond =
    ctx.fontCondensation && p.pdfLineWidthPt
      ? computeFontCondensation(p.text, normalizeWordFontName(p.fontName), p.fontSize, p.pdfLineWidthPt)
      : { spacingTwips: 0, scalePct: 100 };

  const runs: string[] = [];
  for (const sp of p.spans) {
    if (!sp.text) continue;
    if (sp.linkUri) {
      const rId = ctx.addHyperlink(sp.linkUri);
      runs.push(`<w:hyperlink r:id="${rId}">${renderRunXml(sp, cond, true)}</w:hyperlink>`);
    } else {
      runs.push(renderRunXml(sp, cond, false));
    }
  }

  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${runs.join('')}</w:p>`;
}

export function renderImageParagraphXml(img: ImageBlock, ctx: CompileCtx, maxW = 480): string {
  const { rId, docPrId } = ctx.addImage(img.data, img.ext);
  const scale = img.w > maxW ? maxW / img.w : 1;
  const cx = ptToEmu(img.w * scale);
  const cy = ptToEmu(img.h * scale);

  const blipFill = `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`;
  const spPr = `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`;
  const graphic = `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="Image ${docPrId}"/><pic:cNvPicPr/></pic:nvPicPr>${blipFill}${spPr}</pic:pic></a:graphicData></a:graphic>`;

  const inner =
    ctx.mode === 'exact'
      ? `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251658240" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${ptToEmu(img.x, 0)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${ptToEmu(img.y, 0)}</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:wrapNone/><wp:docPr id="${docPrId}" name="Picture ${docPrId}"/>${graphic}</wp:anchor>`
      : `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPrId}" name="Picture ${docPrId}"/>${graphic}</wp:inline>`;

  return `<w:p><w:pPr><w:jc w:val="${img.alignment || 'center'}"/></w:pPr><w:r><w:drawing>${inner}</w:drawing></w:r></w:p>`;
}
