import { test } from 'vitest'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { runSimpleBatch } from '../batchClient.js'

const mkFile = (name, text = name) => new File([text], name, { type: 'application/pdf' })

test('runSimpleBatch: empty throws', async () => {
  await assert.rejects(() => runSimpleBatch([], async () => {}, 'out'), /No files/)
})

test('runSimpleBatch: single file calls fn directly and skips zip', async () => {
  const f = mkFile('one.pdf', 'abc')
  const seen = []
  const res = await runSimpleBatch([f], async (file, onP) => {
    seen.push(file.name)
    onP?.({ done: 1, total: 1 })
    return { data: new Blob(['done'], { type: 'application/pdf' }) }
  }, 'compressed')
  assert.deepEqual(seen, ['one.pdf'])
  assert.equal(res.errors.length, 0)
  assert.equal(await res.data.text(), 'done')
})

test('runSimpleBatch: multi file zips sequentially, dedupes names, keeps successes on partial failure', async () => {
  const files = [mkFile('doc.pdf', '1'), mkFile('bad.pdf', 'x'), mkFile('doc.pdf', '2')]
  const order = []
  const res = await runSimpleBatch(files, async (file) => {
    order.push(file.name)
    if (file.name === 'bad.pdf') throw new Error('Wrong password.')
    return { data: new Blob([await file.text()], { type: 'application/pdf' }) }
  }, 'unlocked')
  assert.deepEqual(order, ['doc.pdf', 'bad.pdf', 'doc.pdf'])
  assert.equal(res.errors.length, 1)
  assert.match(res.errors[0], /bad\.pdf: Wrong password\./)
  const zip = await JSZip.loadAsync(await res.data.arrayBuffer())
  const names = Object.keys(zip.files).sort()
  assert.deepEqual(names, ['doc_unlocked (2).pdf', 'doc_unlocked.pdf'])
  assert.equal(await zip.file('doc_unlocked.pdf').async('text'), '1')
  assert.equal(await zip.file('doc_unlocked (2).pdf').async('text'), '2')
})

test('runSimpleBatch: throws if all files fail', async () => {
  await assert.rejects(
    () => runSimpleBatch([mkFile('a.pdf'), mkFile('b.pdf')], async () => { throw new Error('boom') }, 'repaired'),
    /All 2 files failed/,
  )
})

test('runSimpleBatch: shouldCancel stops before next file and passes index', async () => {
  let cancel = false
  const seen = []
  await assert.rejects(
    () => runSimpleBatch(
      [mkFile('a.pdf'), mkFile('b.pdf'), mkFile('c.pdf')],
      async (file, _onP, idx) => {
        seen.push(`${idx}:${file.name}`)
        if (idx === 0) cancel = true
        return { data: new Blob(['ok'], { type: 'application/pdf' }) }
      },
      'redacted',
      null,
      { shouldCancel: () => cancel },
    ),
    /cancelled/,
  )
  assert.deepEqual(seen, ['0:a.pdf'])
})
