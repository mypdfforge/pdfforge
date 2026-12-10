import { describe, it, expect } from 'vitest'
import { parseListMarker } from '../../src/utils/pdfNumbering.js'
import { extractVectorGeometry } from '../../src/utils/pdfVectorExtractor.js'
import { detectRuledTables } from '../../src/utils/pdfRuledTables.js'
import { detectTableRegions } from '../../src/utils/pdfTableDetector.js'
import { reorderLinesByColumns } from '../../src/utils/pdfXyCut.js'
import {
  extractPageLayout,
  shouldMergeLines,
  detectAdmonition,
} from '../../src/utils/pdfLayoutSegmenter.js'

describe('PDF to Word regression fixes', () => {
  it('does not strip standalone numbers like "420 ms" or "1 Footnote:" as list markers', () => {
    expect(parseListMarker('420 ms')).toBeNull()
    expect(parseListMarker('295 ms')).toBeNull()
    expect(parseListMarker('1 Footnote: Baseline reference')).toBeNull()
    expect(parseListMarker('1. Initialize benchmark runner')?.marker).toBe('1')
    expect(parseListMarker('1.2.1.a HPA metrics')?.level).toBe(3)
  })

  it('uses r.y (not r.x) for vertical hairline filled rectangles', async () => {
    const fakePage = {
      view: [0, 0, 595, 842],
      rotate: 0,
      getOperatorList: async () => ({
        fnArray: [91, 30], // constructPath, fill
        argsArray: [[[19], [200, 100, 0.8, 120]], []],
      }),
    }
    const geo = await extractVectorGeometry(fakePage)
    const vLine = geo.lines.find((l) => l.isVertical)
    expect(vLine).toBeTruthy()
    expect(vLine.y1).toBe(100)
    expect(vLine.y2).toBe(220)
  })

  it('keeps multi-table page rows unsplit during XY-cut', () => {
    const mkRow = (y, xs, texts) => ({
      y,
      x: xs[0],
      xEnd: xs[xs.length - 1] + 40,
      size: 10,
      text: texts.join(' '),
      items: xs.map((x, i) => ({ x, y, w: 40, str: texts[i], size: 10 })),
    })
    // Top 4-col table + bottom 5-col table (>8 distinct x columns total)
    const lines = [
      mkRow(700, [50, 180, 310, 440], ['Category', 'NA', 'EU', 'APAC']),
      mkRow(680, [50, 180, 310, 440], ['Cloud', '$10', '$20', '$30']),
      mkRow(660, [50, 180, 310, 440], ['Total', '$10', '$20', '$30']),
      mkRow(500, [60, 150, 240, 330, 420], ['Metric', 'Q1', 'Q2', 'Q3', 'Q4']),
      mkRow(480, [60, 150, 240, 330, 420], ['Users', '12', '15', '19', '24']),
      mkRow(460, [60, 150, 240, 330, 420], ['Latency', '420ms', '390ms', '340ms', '295ms']),
    ]
    const out = reorderLinesByColumns(lines, {
      pageWidth: 595,
      pageHeight: 842,
      makeSubLine: (p, items) => ({ ...p, items, text: items.map((i) => i.str).join(' ') }),
    })
    expect(out.length).toBe(6)
    expect(out.every((l) => l.items.length >= 4)).toBe(true)
  })

  it('does not merge bullets, list-to-link, or non-overlapping table cells', () => {
    const base = { size: 11, isBold: false }
    expect(shouldMergeLines({ ...base, x: 50, xEnd: 200, y: 500, text: '· First bullet' }, { ...base, x: 50, xEnd: 200, y: 485, text: '· Second bullet' })).toBe(false)
    expect(shouldMergeLines({ ...base, x: 50, xEnd: 200, y: 500, text: '? Goal one' }, { ...base, x: 50, xEnd: 200, y: 485, text: '? Goal two' })).toBe(false)
    expect(shouldMergeLines({ ...base, x: 70, xEnd: 250, y: 400, text: '3. Compare output fidelity' }, { ...base, x: 50, xEnd: 280, y: 385, text: 'Reference link: https://example.com' })).toBe(false)
    expect(shouldMergeLines({ ...base, x: 440, xEnd: 480, y: 600, text: 'APAC' }, { ...base, x: 50, xEnd: 150, y: 580, text: 'Cloud Platform' })).toBe(false)
  })

  it('detects KEY TAKEAWAY callout', () => {
    expect(detectAdmonition('KEY TAKEAWAY: Column detection must use XY-cut')).toMatchObject({ type: 'note' })
  })

  it('extracts AcroForm Widget values in extractPageLayout', async () => {
    const fakePage = {
      view: [0, 0, 595, 842],
      getTextContent: async () => ({ items: [{ str: 'Full Name:', transform: [1, 0, 0, 1, 50, 700], width: 55, height: 11 }] }),
      getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
      getAnnotations: async () => [
        { subtype: 'Widget', rect: [150, 695, 300, 715], fieldValue: 'Jane Doe' },
        { subtype: 'Widget', rect: [150, 645, 165, 660], checkBox: true, fieldValue: 'Yes' },
        { subtype: 'Widget', rect: [150, 615, 165, 630], checkBox: true, fieldValue: 'Off' },
      ],
    }
    const { items } = await extractPageLayout(fakePage)
    expect(items.map((i) => i.str)).toEqual(['Full Name:', 'Jane Doe', '✓'])
  })

  it('ignores 1x1 outer boxes in detectRuledTables so table columns are not swallowed', () => {
    const vector = {
      lines: [
        { x1: 50, y1: 500, x2: 500, y2: 500, isHorizontal: true },
        { x1: 50, y1: 400, x2: 500, y2: 400, isHorizontal: true },
        { x1: 50, y1: 400, x2: 50, y2: 500, isVertical: true },
        { x1: 500, y1: 400, x2: 500, y2: 500, isVertical: true },
        { x1: 200, y1: 500, x2: 201, y2: 500, isHorizontal: true }, // extra segment
      ],
      rects: [],
    }
    const lines = [{ y: 450, x: 60, xEnd: 480, text: 'Category NA EU APAC', items: [{ str: 'Category', x: 60, w: 50 }] }]
    expect(detectRuledTables(lines, vector)).toEqual([])
  })

  it('groups wrapped continuation lines into the same callout block', () => {
    const adm = { type: 'note', color: '3B82F6', bg: 'EFF6FF' }
    const lines = [
      { y: 400, x: 60, size: 10, text: 'KEY TAKEAWAY: Column detection must use', admonition: adm, items: [] },
      { y: 386, x: 60, size: 10, text: 'XY-cut or vertical gutter analysis before', admonition: null, items: [] },
      { y: 372, x: 60, size: 10, text: 'emitting paragraphs.', admonition: null, items: [] },
      { y: 320, x: 300, size: 10, text: 'Additionally, caption text...', admonition: null, items: [] },
    ]
    const blocks = detectTableRegions(lines, 595)
    expect(blocks[0].type).toBe('callout')
    expect(blocks[0].lines).toHaveLength(3)
  })
})
