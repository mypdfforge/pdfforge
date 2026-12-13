import type { CellBorder, ColumnBlock, DocBlock, TableBlock } from '../types';
import { normHex, ptToTwips } from './xmlUtils';
import { renderImageParagraphXml, renderParagraphXml, type CompileCtx } from './paragraphBuilder';

function isDarkHex(hex: string | null | undefined): boolean {
  if (!hex || hex.length !== 6) return false;
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.38;
}

function borderXml(tag: string, b?: CellBorder): string {
  if (!b || b.style === 'none') return `<w:${tag} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`;
  return `<w:${tag} w:val="${b.style}" w:sz="${Math.max(4, b.sz)}" w:space="0" w:color="${normHex(b.color, 'A6A6A6')}"/>`;
}

export function renderBlockXml(b: DocBlock, ctx: CompileCtx, maxW = 480, gapAfterPt = 4): string {
  if (b.type === 'paragraph') return renderParagraphXml(b, ctx);
  if (b.type === 'image') return renderImageParagraphXml(b, ctx, maxW);
  if (b.type === 'table') return renderTableXml(b, ctx, gapAfterPt);
  if (b.type === 'columns') return b.mode === 'section' && ctx.makeSectPr ? renderColumnsSectionXml(b, ctx) : renderColumnsXml(b, ctx);
  return '';
}

/** Native Word continuous multi-column section (symmetric flowing prose). */
export function renderColumnsSectionXml(colBlock: ColumnBlock, ctx: CompileCtx): string {
  const [c1, c2] = [colBlock.columns[0] || [], colBlock.columns[1] || []];
  const gapPt = Math.max(12, Math.min(48, colBlock.colWidthsPt.length > 1 ? 18 : 18));
  const body1 = c1.map((cb) => renderBlockXml(cb, ctx, 240)).join('');
  const body2 = c2.map((cb) => renderBlockXml(cb, ctx, 240)).join('');
  const columnBreak = '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:br w:type="column"/></w:r></w:p>';
  // Section A (everything before) closes with a 1-column sectPr; the 2-column section closes with its own sectPr.
  const closeBefore = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${ctx.makeSectPr!({})}</w:pPr></w:p>`;
  const closeCols = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${ctx.makeSectPr!({ cols: { num: 2, gapPt } })}</w:pPr></w:p>`;
  return `${closeBefore}${body1}${columnBreak}${body2}${closeCols}`;
}

export function renderTableXml(tbl: TableBlock, ctx: CompileCtx, gapAfterPt = 4): string {
  const colTw = tbl.colWidthsPt.map((w) => ptToTwips(w, 240));
  const totalTw = colTw.reduce((a, b) => a + b, 0);
  const gridCols = colTw.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const tblBorders = tbl.borderless
    ? `<w:tblBorders>${(['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const).map((t) => `<w:${t} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders>`
    : '';

  const isDense = tbl.rows.length >= 10;
  const rowsXml = tbl.rows
    .map((row) => {
      const trPr: string[] = ['<w:cantSplit/>'];
      if (row.isHeader) trPr.push('<w:tblHeader/>');
      if (row.heightPt) {
        const hPt = isDense ? Math.max(12, row.heightPt * 0.9) : row.heightPt;
        trPr.push(`<w:trHeight w:val="${ptToTwips(hPt, 160)}" w:hRule="atLeast"/>`);
      }

      let colIdx = 0;
      const cellsXml = row.cells
        .map((cell) => {
          const span = Math.max(1, cell.columnSpan || 1);
          const cw = colTw.slice(colIdx, colIdx + span).reduce((a, b) => a + b, 0) || 240;
          colIdx += span;

          const tcPr: string[] = [`<w:tcW w:w="${cw}" w:type="dxa"/>`];
          if (span > 1) tcPr.push(`<w:gridSpan w:val="${span}"/>`);
          if (cell.vMerge === 'restart') tcPr.push('<w:vMerge w:val="restart"/>');
          else if (cell.vMerge === 'continue') tcPr.push('<w:vMerge/>');

          if (cell.borders) {
            tcPr.push(
              `<w:tcBorders>${borderXml('top', cell.borders.top)}${borderXml('left', cell.borders.left)}${borderXml('bottom', cell.borders.bottom)}${borderXml('right', cell.borders.right)}</w:tcBorders>`
            );
          }
          if (cell.fill) {
            tcPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normHex(cell.fill, 'FFFFFF')}"/>`);
          }
          const pad = isDense ? { top: 1, bottom: 1, left: 4, right: 4 } : (cell.paddingPt ?? { top: 3, bottom: 3, left: 5, right: 5 });
          tcPr.push(
            `<w:tcMar><w:top w:w="${ptToTwips(pad.top)}" w:type="dxa"/><w:bottom w:w="${ptToTwips(pad.bottom)}" w:type="dxa"/><w:left w:w="${ptToTwips(pad.left)}" w:type="dxa"/><w:right w:w="${ptToTwips(pad.right)}" w:type="dxa"/></w:tcMar>`
          );
          if (cell.vAlign) tcPr.push(`<w:vAlign w:val="${cell.vAlign}"/>`);

          if (cell.fill && isDarkHex(normHex(cell.fill, 'FFFFFF'))) {
            for (const cb of cell.blocks) {
              if (cb.type === 'paragraph') {
                for (const sp of cb.spans) {
                  if (!sp.color || normHex(sp.color) === '000000') sp.color = 'FFFFFF';
                }
              }
            }
          }
          const content = cell.blocks.length
            ? cell.blocks.map((cb) => renderBlockXml(cb, ctx, Math.max(60, cw / 20 - 8))).join('')
            : '<w:p/>';
          return `<w:tc><w:tcPr>${tcPr.join('')}</w:tcPr>${content}</w:tc>`;
        })
        .join('');

      return `<w:tr><w:trPr>${trPr.join('')}</w:trPr>${cellsXml}</w:tr>`;
    })
    .join('');

  const indTw = ctx.pageLeftPt != null ? Math.max(0, ptToTwips(tbl.x - ctx.pageLeftPt, 1)) : 0;
  const tblInd = indTw > 20 ? `<w:tblInd w:w="${indTw}" w:type="dxa"/>` : '';
  // Spacer reproduces the PDF gap below the table (a paragraph is required after a table anyway) without a 15pt blank line.
  const gapTw = Math.max(20, Math.min(720, ptToTwips(gapAfterPt)));
  return `<w:tbl><w:tblPr><w:tblW w:w="${totalTw}" w:type="dxa"/>${tblInd}${tblBorders}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${gapTw}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
}

export function renderColumnsXml(colBlock: ColumnBlock, ctx: CompileCtx): string {
  const colTw = colBlock.colWidthsPt.map((w) => ptToTwips(w, 600));
  const totalTw = colTw.reduce((a, b) => a + b, 0);
  const gridCols = colTw.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const cellsXml = colBlock.columns
    .map((blocks, idx) => {
      const cw = colTw[idx] || 600;
      const shade = colBlock.colShading?.[idx];
      const shdXml = shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${normHex(shade, 'FFFFFF')}"/>` : '';
      const content = blocks.length ? blocks.map((cb) => renderBlockXml(cb, ctx, cw / 20 - 12)).join('') : '<w:p/>';
      return `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/>${shdXml}<w:tcMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:left w:w="40" w:type="dxa"/><w:right w:w="40" w:type="dxa"/></w:tcMar></w:tcPr>${content}</w:tc>`;
    })
    .join('');

  return `<w:tbl><w:tblPr><w:tblW w:w="${totalTw}" w:type="dxa"/><w:tblBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>${cellsXml}</w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="60" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>`;
}
