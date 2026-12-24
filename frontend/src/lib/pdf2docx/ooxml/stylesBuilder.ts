import type { AnalyzedPage, DocBlock } from '../types';
import { escapeXml } from './xmlUtils';

export function buildStylesXml(): string {
  const headings = [
    { id: 'Heading1', name: 'heading 1', sz: 36, before: 200, after: 100 },
    { id: 'Heading2', name: 'heading 2', sz: 28, before: 160, after: 80 },
    { id: 'Heading3', name: 'heading 3', sz: 24, before: 120, after: 60 },
    { id: 'Heading4', name: 'heading 4', sz: 22, before: 100, after: 40 },
  ]
    .map(
      (h) => `  <w:style w:type="paragraph" w:styleId="${h.id}">
    <w:name w:val="${h.name}"/>
    <w:basedOn w:val="Normal"/>
    <w:next w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="${h.before}" w:after="${h.after}"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="${h.sz}"/><w:szCs w:val="${h.sz}"/></w:rPr>
  </w:style>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="character" w:styleId="Hyperlink">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
${headings}
</w:styles>`;
}

export interface NumberingRegistry {
  numIdByRef: Map<string, number>;
  xml: string;
}

function collectListRefs(blocks: DocBlock[], out: Map<string, 'bullet' | 'number'>) {
  for (const b of blocks) {
    if (b.type === 'paragraph' && b.list) {
      out.set(b.list.reference, b.list.kind);
    } else if (b.type === 'table') {
      for (const r of b.rows) for (const c of r.cells) collectListRefs(c.blocks, out);
    } else if (b.type === 'columns') {
      for (const col of b.columns) collectListRefs(col, out);
    }
  }
}

export function buildNumberingXml(pages: AnalyzedPage[]): NumberingRegistry {
  const refs = new Map<string, 'bullet' | 'number'>();
  for (const p of pages) collectListRefs(p.blocks, refs);

  const numIdByRef = new Map<string, number>();
  const abstracts: string[] = [];
  const nums: string[] = [];
  let idx = 1;

  for (const [ref, kind] of refs) {
    const absId = idx;
    const numId = idx;
    numIdByRef.set(ref, numId);

    const levels = Array.from({ length: 9 }, (_, lvl) => {
      const left = (lvl + 1) * 360;
      const fmt = kind === 'bullet' ? 'bullet' : 'decimal';
      const lvlText = kind === 'bullet' ? ['•', '◦', '▪'][lvl % 3] : `%${lvl + 1}.`;
      return `      <w:lvl w:ilvl="${lvl}">
        <w:start w:val="1"/>
        <w:numFmt w:val="${fmt}"/>
        <w:lvlText w:val="${escapeXml(lvlText)}"/>
        <w:lvlJc w:val="left"/>
        <w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr>
      </w:lvl>`;
    }).join('\n');

    abstracts.push(`  <w:abstractNum w:abstractNumId="${absId}">\n${levels}\n  </w:abstractNum>`);
    nums.push(`  <w:num w:numId="${numId}"><w:abstractNumId w:val="${absId}"/></w:num>`);
    idx++;
  }

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${abstracts.join('\n')}
${nums.join('\n')}
</w:numbering>`;

  return { numIdByRef, xml };
}
