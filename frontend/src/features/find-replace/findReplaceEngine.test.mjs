import assert from 'node:assert/strict'
import { buildPattern, findMatches, applyMatches, isScannedDoc } from './findReplaceEngine.js'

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
}

console.log('findReplaceEngine self-check passed')
