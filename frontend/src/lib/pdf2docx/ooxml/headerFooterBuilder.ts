import type { HeaderFooterItem } from '../types';
import { renderBlockXml } from './tableBuilder';
import type { CompileCtx } from './paragraphBuilder';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function injectPageFields(xml: string): string {
  // Replace "Page X of Y" or standalone page digits with native Word PAGE/NUMPAGES fields
  return xml.replace(
    /(<w:t[^>]*>)([^<]*?\b[Pp]age\s+)(\d+)(\s+of\s+)(\d+)([^<]*)(<\/w:t>)/g,
    '$1$2$7</w:r><w:fldSimple w:instr=" PAGE "/><w:r><w:t xml:space="preserve">$4</w:t></w:r><w:fldSimple w:instr=" NUMPAGES "/><w:r><w:t xml:space="preserve">$6$7'
  );
}

export function buildHeaderFooterXml(
  kind: 'hdr' | 'ftr',
  item: HeaderFooterItem,
  ctx: CompileCtx
): string {
  let body = item.blocks.map((b) => renderBlockXml(b, ctx)).join('');
  if (item.hasPageNumber) body = injectPageFields(body);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:${kind} ${NS}>${body}</w:${kind}>`;
}
