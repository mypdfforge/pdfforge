import assert from 'node:assert/strict'
import { buildPattern, findMatches, applyMatches, isScannedDoc, measureMatchRect, buildPdfjsLineRuns, refineMatchRectsFromPdfjs, extractUnredactedTextSpans, redactMatchesInPdf } from './findReplaceEngine.js'

// 1. buildPattern: literal, wholeWord, regex, invalid regex
{
  const { pattern, error } = buildPattern('a+b', { wholeWord: true, regex: false })
  assert.equal(error, null)
  assert.ok(pattern.test('foo a+b bar'))
  assert.equal(buildPattern('[unclosed', { regex: true }).error !== null, true)
}

// 2. findMatches & selective applyMatches + undo-friendly commit
{
  const doc = {
    pages: [{ index: 0, width: 612, height: 792 }],
    mode: 'design',
    order: ['e1', 'e2'],
    els: {
      e1: { id: 'e1', page: 0, text: 'Invoice 100 and Invoice 200', originalText: 'Invoice 100 and Invoice 200', style: { size: 12 }, origBox: { x: 50, y: 700, w: 200, h: 14 }, maxW: 200, locked: null, deleted: false },
      e2: { id: 'e2', page: 0, text: 'car cart career', originalText: 'car cart career', style: { size: 12 }, origBox: { x: 50, y: 680, w: 120, h: 14 }, maxW: 120, locked: null, deleted: false },
    },
    blocks: null,
  }

  assert.equal(isScannedDoc(doc), false)
  assert.equal(isScannedDoc({ pages: [{ index: 0 }], order: [], els: {} }), true)

  const { matches } = findMatches(doc, 'car', { wholeWord: true })
  assert.equal(matches.length, 1)
  assert.equal(matches[0].matchedText, 'car')

  const inv = findMatches(doc, 'Invoice', { caseSensitive: true }).matches
  assert.equal(inv.length, 2)

  // Replace only the second occurrence
  let current = doc
  const fakeStore = {
    commit: (_label, fn) => { current = fn(current) },
  }
  const res = applyMatches(fakeStore, [inv[1]], 'Bill', { query: 'Invoice', caseSensitive: true })
  assert.equal(res.replaced, 1)
  assert.equal(current.els.e1.text, 'Invoice 100 and Bill 200')
}

// 3. Locked element: skipped by default, covered with sampled bg when coverLocked = true
{
  const doc = {
    pages: [{ index: 0, width: 612, height: 792 }],
    mode: 'design',
    order: ['eLock'],
    els: {
      eLock: { id: 'eLock', page: 0, text: 'OCR Text', originalText: 'OCR Text', style: { size: 12 }, origBox: { x: 50, y: 700, w: 80, h: 14 }, maxW: 80, locked: 'Invisible text layer', cover: null, deleted: false },
    },
    blocks: null,
  }
  const { matches } = findMatches(doc, 'OCR', {})
  assert.equal(matches.length, 1)
  assert.equal(matches[0].locked, true)
  assert.equal(matches[0].lockReason, 'Invisible text layer')

  let current = doc
  const fakeStore = { commit: (_l, fn) => { current = fn(current) } }
  const skipped = applyMatches(fakeStore, matches, 'New', { query: 'OCR', coverLocked: false })
  assert.equal(skipped.replaced, 0)
  assert.equal(skipped.skippedLocked, 1)

  const bg = [0.92, 0.92, 0.9]
  const fg = [0.28, 0.28, 0.28]
  const covered = applyMatches(fakeStore, matches, 'New', {
    query: 'OCR',
    coverLocked: true,
    sampledColors: new Map([['el:eLock', { bg, fg }]]),
  })
  assert.equal(covered.replaced, 1)
  assert.equal(current.els.eLock.text, 'New Text')
  assert.deepEqual(current.els.eLock.cover, bg)
  assert.deepEqual(current.els.eLock.style.color, fg)

  // Predicate coverLocked skips non-coverable lock reasons
  let cur2 = doc
  const fakeStore2 = { commit: (_l, fn) => { cur2 = fn(cur2) } }
  const pred = (reason) => /invisible/i.test(reason || '')
  const rotRes = applyMatches(fakeStore2, [{ ...matches[0], lockReason: 'Rotated text' }], 'X', { query: 'OCR', coverLocked: pred })
  assert.equal(rotRes.replaced, 0)
  assert.equal(rotRes.skippedLocked, 1)
  const invRes = applyMatches(fakeStore2, matches, 'Auto', { query: 'OCR', coverLocked: pred })
  assert.equal(invRes.replaced, 1)
  assert.equal(cur2.els.eLock.text, 'Auto Text')
}

// 4. Replace shorter word then search next word: rect follows rendered layout (not stale origBox)
{
  const widths = { Q: 18, 4: 13, ' ': 6, P: 15, r: 9, o: 14, d: 14, u: 14, c: 12, t: 8, p: 14, e: 13, n: 14, S: 15, a: 13, g: 14, y: 12, D: 17, k: 13 }
  const widthFn = (txt) => [...txt].reduce((s, ch) => s + (widths[ch] ?? 10), 0)
  const doc = {
    pages: [{ index: 0, width: 612, height: 792 }],
    mode: 'design',
    flow: { enabled: true, squeeze: null },
    order: ['t1'],
    els: {
      t1: {
        id: 't1', page: 0, text: 'Q4 Product Strategy Deck', originalText: 'Q4 Product Strategy Deck',
        style: { size: 24, align: 'center', wordSpacing: 0 },
        origBox: { x: 100, y: 400, w: widthFn('Q4 Product Strategy Deck'), h: 28 },
        box: { x: 50, w: 400 }, maxW: 350, locked: null, deleted: false,
      },
    },
    blocks: null,
  }
  let current = doc
  const fakeStore = { commit: (_l, fn) => { current = fn(current) } }
  const prod = findMatches(doc, 'product', {}).matches
  applyMatches(fakeStore, prod, 'pen', { query: 'product' })
  assert.equal(current.els.t1.text, 'Q4 pen Strategy Deck')

  const layoutElement = (el, m) => {
    const lineW = m.width(el.text, el.style)
    const lx = el.box.x + (el.box.w - lineW) / 2
    return { lines: [{ text: el.text, x: lx, baseline: el.baseline ?? 405, width: lineW, tw: 0 }] }
  }
  const strat = findMatches(current, 'strategy', {}, null, {
    measurer: { width: widthFn },
    layoutElement,
    isChanged: (e) => e.text !== e.originalText,
  }).matches
  assert.equal(strat.length, 1)
  assert.equal(strat[0].layoutExact, true)
  const expectedLineX = 50 + (400 - widthFn('Q4 pen Strategy Deck')) / 2
  const expectedX = expectedLineX + widthFn('Q4 pen ')
  const expectedW = widthFn('Strategy')
  assert.equal(strat[0].rect.x, expectedX)
  assert.equal(strat[0].rect.w, expectedW)
  assert.ok(strat[0].rect.x + strat[0].rect.w < expectedLineX + widthFn('Q4 pen Strategy '))

  // measureMatchRect on wrapped lines
  const wrapped = measureMatchRect(
    [{ text: 'Q4 pen', x: 10, baseline: 100, tw: 0 }, { text: 'Strategy Deck', x: 10, baseline: 72, tw: 0 }],
    { size: 24, wordSpacing: 0 },
    'Q4 pen Strategy Deck',
    7, 15,
    widthFn
  )
  assert.equal(wrapped.x, 10)
  assert.equal(wrapped.w, widthFn('Strategy'))
}

// 5. buildPdfjsLineRuns & refineMatchRectsFromPdfjs: split items + duplicate occurrences + skips layoutExact
{
  const runs = buildPdfjsLineRuns([
    { str: 'foo', fontName: 'f1', transform: [12, 0, 0, 12, 50, 700], width: 20 },
    { str: 'bar', fontName: 'f1', transform: [12, 0, 0, 12, 75, 700], width: 20 },
    { str: 'foo', fontName: 'f1', transform: [12, 0, 0, 12, 100, 700], width: 20 },
  ])
  assert.equal(runs.length, 1)
  assert.equal(runs[0].text, 'foo bar foo')

  const fakePdf = {
    getPage: async () => ({
      getTextContent: async () => ({
        items: [
          { str: 'foo', fontName: 'f1', transform: [12, 0, 0, 12, 50, 700], width: 20 },
          { str: 'foo', fontName: 'f1', transform: [12, 0, 0, 12, 120, 700], width: 20 },
        ],
        styles: {},
      }),
    }),
  }
  const refined = await refineMatchRectsFromPdfjs(fakePdf, [
    { page: 0, targetType: 'el', targetId: 'e1', matchedText: 'foo', rect: { x: 118, y: 698, w: 18, h: 12 } },
    { page: 0, targetType: 'el', targetId: 'e2', matchedText: 'foo', layoutExact: true, rect: { x: 33, y: 600, w: 17, h: 12 } },
  ], null)
  assert.equal(refined[0].rect.x, 120)
  assert.equal(refined[1].rect.x, 33)
}

// 6. extractUnredactedTextSpans & redactMatchesInPdf: redacted word gone, same-line text stays searchable
{
  const spans = extractUnredactedTextSpans(
    [{ str: 'Q4 Product Strategy Deck', fontName: 'f1', transform: [24, 0, 0, 24, 100, 300], width: 240 }],
    [{ x: 130, y: 295, w: 70, h: 24 }],
  )
  const joined = spans.map((s) => s.text).join(' ')
  assert.ok(!/Product/i.test(joined), joined)
  assert.ok(joined.includes('Q4') && joined.includes('Strategy Deck'), joined)

  // End-to-end PDF round-trip via @cantoo/pdf-lib + pdfjs-dist
  const PDFLib = await import('@cantoo/pdf-lib')
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.js')
  const TINY_JPEG = Uint8Array.from([
    0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x01,0x00,0x48,
    0x00,0x48,0x00,0x00,0xff,0xdb,0x00,0x43,0x00,0x03,0x02,0x02,0x03,0x02,0x02,0x03,
    0x03,0x03,0x03,0x04,0x03,0x03,0x04,0x05,0x08,0x05,0x05,0x04,0x04,0x05,0x0a,0x07,
    0x07,0x06,0x08,0x0c,0x0a,0x0c,0x0c,0x0b,0x0a,0x0b,0x0b,0x0d,0x0e,0x12,0x10,0x0d,
    0x0e,0x11,0x0e,0x0b,0x0b,0x10,0x16,0x10,0x11,0x13,0x14,0x15,0x15,0x15,0x0c,0x0f,
    0x17,0x18,0x16,0x14,0x18,0x12,0x14,0x15,0x14,0xff,0xc0,0x00,0x0b,0x08,0x00,0x01,
    0x00,0x01,0x01,0x01,0x11,0x00,0xff,0xc4,0x00,0x14,0x00,0x01,0x00,0x00,0x00,0x00,
    0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x09,0xff,0xc4,0x00,0x14,
    0x10,0x01,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,
    0x00,0x00,0xff,0xda,0x00,0x08,0x01,0x01,0x00,0x00,0x3f,0x00,0x72,0xff,0xd9,
  ])
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdfjs-dist/legacy/build/pdf.worker.js'
  globalThis.window = { PDFLib, pdfjsLib, requestAnimationFrame: (cb) => setTimeout(cb, 0) }
  globalThis.document = {
    createElement: () => {
      const el = { width: 0, height: 0, toBlob: (cb) => cb(new Blob([TINY_JPEG], { type: 'image/jpeg' })) }
      const base = { canvas: el, fillStyle: '#000', strokeStyle: '#000', getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), measureText: () => ({ width: 10 }), createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) }
      el.getContext = () => new Proxy(base, { get: (t, p) => (p in t ? t[p] : () => {}) })
      return el
    },
  }
  const srcDoc = await PDFLib.PDFDocument.create()
  const helv = await srcDoc.embedFont(PDFLib.StandardFonts.Helvetica)
  const pg = srcDoc.addPage([600, 400])
  pg.drawText('Q4 Product Strategy Deck', { x: 50, y: 200, size: 20, font: helv })
  const srcBytes = await srcDoc.save()
  const prodX = 50 + helv.widthOfTextAtSize('Q4 ', 20)
  const prodW = helv.widthOfTextAtSize('Product', 20)
  const { bytes: outBytes } = await redactMatchesInPdf(srcBytes, [{ page: 0, rect: { x: prodX, y: 196, w: prodW, h: 20 } }], 'black')
  const reopened = await pdfjsLib.getDocument({ data: outBytes.slice(), disableWorker: true }).promise
  const tc = await (await reopened.getPage(1)).getTextContent()
  const outText = tc.items.map((it) => it.str).join(' ')
  reopened.destroy()
  assert.ok(!/Product/i.test(outText), `expected redacted word gone, got: ${outText}`)
  assert.ok(outText.includes('Q4') && outText.includes('Strategy Deck'), `expected same-line text searchable, got: ${outText}`)
  assert.ok(!Buffer.from(outBytes).toString('latin1').includes('Product'))
}

console.log('findReplaceEngine self-check passed')
