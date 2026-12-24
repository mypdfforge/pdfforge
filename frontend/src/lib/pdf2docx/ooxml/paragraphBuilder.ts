import type { ImageBlock, ParagraphBlock, TextSpan } from '../types';
import { condensationForLines, estimateWordWidthPt, normalizeWordFontName } from '../layout/fontMetrics';
import { escapeXml, normHex, ptToEmu, ptToTwips } from './xmlUtils';

export interface CompileCtx {
  numIdByRef: Map<string, number>;
  addHyperlink: (uri: string) => string;
  addImage: (data: Uint8Array, ext: 'png' | 'jpg') => { rId: string; docPrId: number };
  fontCondensation: boolean;
  mode: 'flow' | 'exact';
  /** Absolute x (page points) of the left / right edge of Word's text area (inferred margins). */
  pageLeftPt?: number;
  pageRightPt?: number;
  /** Builds a <w:sectPr> for the current page geometry (used for native multi-column sections). */
  makeSectPr?: (opts: { cols?: { num: number; gapPt: number } }) => string;
}

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function renderRunXml(
  sp: TextSpan,
  cond: { spacingTwips: number; scalePct: number },
  baseSizePt: number,
  isLink = false,
  forceMono = false
): string {
  const font = forceMono ? 'Courier New' : normalizeWordFontName(sp.fontName, sp.fontClass);
  const isScript = !!(sp.superScript || sp.subScript);
  // Word shrinks super/subscript automatically; keep the base size so the glyph is not shrunk twice.
  const sizePt = isScript ? baseSizePt : sp.fontSize || 11;
  const sz = Math.max(8, Math.round(sizePt * 2));
  const color = isLink ? '0563C1' : normHex(sp.color, '000000');
  const hasRtl = sp.isRtl || RTL_CHAR_RE.test(sp.text);

  // Child order follows CT_RPr in ECMA-376 so strict consumers never reject the file.
  const rPr: string[] = [
    `<w:rFonts w:ascii="${escapeXml(font)}" w:hAnsi="${escapeXml(font)}" w:eastAsia="${escapeXml(font)}" w:cs="${escapeXml(font)}"/>`,
    sp.bold ? '<w:b/><w:bCs/>' : '',
    sp.italic ? '<w:i/><w:iCs/>' : '',
    sp.strike ? '<w:strike/>' : '',
    `<w:color w:val="${color}"/>`,
    cond.spacingTwips < 0 ? `<w:spacing w:val="${cond.spacingTwips}"/>` : '',
    cond.scalePct < 100 ? `<w:w w:val="${cond.scalePct}"/>` : '',
    `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`,
    sp.underline || isLink ? '<w:u w:val="single"/>' : '',
    sp.superScript ? '<w:vertAlign w:val="superscript"/>' : sp.subScript ? '<w:vertAlign w:val="subscript"/>' : '',
    hasRtl ? '<w:rtl/>' : '',
  ].filter(Boolean);

  return `<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(sp.text)}</w:t></w:r>`;
}

export function renderParagraphXml(p: ParagraphBlock, ctx: CompileCtx): string {
  if (p.isSpacer) {
    const tw = Math.max(20, ptToTwips(p.h || p.spaceBeforePt || 4));
    return `<w:p><w:pPr>${p.pageBreakBefore ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="0" w:after="0" w:line="${tw}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
  }

  const pRtl = p.isRtl || RTL_CHAR_RE.test(p.text);
  const pPr: string[] = [];
  if (p.headingLevel) pPr.push(`<w:pStyle w:val="Heading${p.headingLevel}"/>`);
  if (p.pageBreakBefore) pPr.push('<w:pageBreakBefore/>');

  if (ctx.mode === 'exact') {
    pPr.push(
      `<w:framePr w:w="${ptToTwips(p.w, 20)}" w:h="${ptToTwips(p.h, 20)}" w:hAnchor="page" w:vAnchor="page" w:x="${ptToTwips(p.x)}" w:y="${ptToTwips(p.y)}" w:wrap="none"/>`
    );
  }

  if (p.list) {
    const numId = ctx.numIdByRef.get(p.list.reference);
    if (numId) pPr.push(`<w:numPr><w:ilvl w:val="${Math.min(8, Math.max(0, p.list.level))}"/><w:numId w:val="${numId}"/></w:numPr>`);
  }

  let boxLeftTw = 0;
  let boxRightTw = 0;
  if (p.box) {
    const bx = p.box;
    const pad = Math.min(31, Math.max(2, Math.round(bx.padPt)));
    const edge = bx.stroke ? normHex(bx.stroke, 'A6A6A6') : normHex(bx.fill || 'FFFFFF', 'FFFFFF');
    const edgeSz = bx.stroke ? Math.max(4, bx.strokeSz) : 4;
    const side = (tag: string, color: string, sz: number, space: number) =>
      `<w:${tag} w:val="single" w:sz="${sz}" w:space="${space}" w:color="${color}"/>`;
    const left = bx.leftColor ? side('left', normHex(bx.leftColor, '3B82F6'), Math.max(12, bx.leftSz || 18), pad) : side('left', edge, edgeSz, pad);
    pPr.push(`<w:pBdr>${side('top', edge, edgeSz, Math.min(31, pad))}${left}${side('bottom', edge, edgeSz, Math.min(31, pad))}${side('right', edge, edgeSz, pad)}</w:pBdr>`);
    if (bx.fill) pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normHex(bx.fill, 'FFFFFF')}"/>`);
    const L = ctx.pageLeftPt ?? 0;
    const R = ctx.pageRightPt ?? L + 504;
    boxLeftTw = Math.max(0, ptToTwips(bx.x - L + pad + 1));
    boxRightTw = Math.max(0, ptToTwips(R - (bx.x + bx.w) + pad + 1));
  } else {
    if (p.border) {
      const b = p.border;
      const c = normHex(b.color);
      pPr.push(
        `<w:pBdr><w:top w:val="single" w:sz="${b.sz}" w:space="4" w:color="${c}"/><w:left w:val="single" w:sz="${b.sz}" w:space="4" w:color="${c}"/><w:bottom w:val="single" w:sz="${(p.bottomBorder || b).sz}" w:space="4" w:color="${normHex((p.bottomBorder || b).color)}"/><w:right w:val="single" w:sz="${b.sz}" w:space="4" w:color="${c}"/></w:pBdr>`
      );
    } else if (p.bottomBorder) {
      pPr.push(`<w:pBdr><w:bottom w:val="single" w:sz="${p.bottomBorder.sz}" w:space="4" w:color="${normHex(p.bottomBorder.color)}"/></w:pBdr>`);
    }
    if (p.shading) pPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normHex(p.shading, 'FFFFFF')}"/>`);
  }

  if (pRtl) pPr.push('<w:bidi/>');

  const before = ptToTwips(p.spaceBeforePt ?? 0);
  const after = ptToTwips(p.spaceAfterPt ?? 0);
  if (p.lineHeightPt && p.fontSize > 0) {
    const floorTw = ptToTwips(p.fontSize * 1.05, 220);
    const lineTw = Math.min(ptToTwips(p.fontSize * 2.2, 600), Math.max(floorTw, ptToTwips(p.lineHeightPt, floorTw)));
    pPr.push(`<w:spacing w:before="${before}" w:after="${after}" w:line="${lineTw}" w:lineRule="atLeast"/>`);
  } else {
    pPr.push(`<w:spacing w:before="${before}" w:after="${after}" w:line="264" w:lineRule="auto"/>`);
  }
  if (p.tabStops?.length) {
    const tabs = p.tabStops.map((t) => `<w:tab w:val="${t.val}" w:pos="${ptToTwips(t.posPt)}"/>`).join('');
    pPr.push(`<w:tabs>${tabs}</w:tabs>`);
  }

  // Indentation: never indent centered / right aligned text (the indent would shift the alignment axis)
  const alignedAway = p.alignment === 'center' || p.alignment === 'right';
  if (p.box) {
    pPr.push(`<w:ind w:left="${boxLeftTw}" w:right="${boxRightTw}"/>`);
  } else if (!p.list && !alignedAway && (p.indentLeftPt || p.hangingPt)) {
    const leftTw = ptToTwips(p.indentLeftPt ?? 0);
    const hangTw = ptToTwips(p.hangingPt ?? 0);
    pPr.push(`<w:ind w:left="${leftTw}"${hangTw > 0 ? ` w:hanging="${hangTw}"` : ''}/>`);
  }

  // p.alignment is VISUAL. In a bidi paragraph Word's left/right are mirrored, so mirror them back.
  let jc: string | null = p.alignment && p.alignment !== 'left' ? p.alignment : null;
  if (pRtl) {
    if (p.alignment === 'left') jc = 'right';
    else if (p.alignment === 'right') jc = null;
  }
  if (jc) pPr.push(`<w:jc w:val="${jc}"/>`);

  // Font condensation: per SOURCE LINE (never the whole wrapped paragraph against one line's width)
  const wordFont = normalizeWordFontName(p.fontName, p.spans[0]?.fontClass);
  let cond = { spacingTwips: 0, scalePct: 100 };
  let codeFont = false;
  if (p.isCode) {
    codeFont = true;
    const inner = p.box ? Math.max(40, p.box.w - 2 * p.box.padPt - 2) : 0;
    if (inner > 0) {
      let worst = 100;
      for (const l of p.lines) {
        const est = estimateWordWidthPt(l.text, 'Courier New', l.fontSize || p.fontSize, false) * 1.0;
        const lead = l.text.length - l.text.trimStart().length;
        const need = est + lead * 0.6 * (l.fontSize || p.fontSize);
        if (need > inner) worst = Math.min(worst, Math.floor((inner / need) * 100));
      }
      if (worst < 100) cond = { spacingTwips: 0, scalePct: Math.max(75, worst) };
    }
  } else if (ctx.fontCondensation && p.lines.length) {
    cond = condensationForLines(
      p.lines.map((l) => ({ text: l.text, w: l.w, fontSize: l.fontSize, bold: l.bold })),
      wordFont
    );
  }

  const runs: string[] = [];
  for (const sp of p.spans) {
    if (!sp.text) continue;
    if (sp.linkUri) {
      const rId = ctx.addHyperlink(sp.linkUri);
      runs.push(`<w:hyperlink r:id="${rId}">${renderRunXml(sp, cond, p.fontSize, true, codeFont)}</w:hyperlink>`);
    } else {
      runs.push(renderRunXml(sp, cond, p.fontSize, false, codeFont));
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
