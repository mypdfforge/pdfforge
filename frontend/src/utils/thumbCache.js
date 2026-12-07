/**
 * thumbCache.js — Fast progressive PDF thumbnails (no Web Worker)
 *
 * Uses pdf.js loaded via CDN. Renders pages one by one, yielding to
 * the browser between each page so the UI stays responsive.
 *
 * Pattern:
 *   - First 5 pages render immediately → spinner hides after page 1
 *   - Remaining pages render during idle time (requestIdleCallback)
 *   - IndexedDB caches results → instant on revisit
 *   - In-memory cache → instant within same session
 *
 * REQUIRES index.html <head>:
 *   <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
 *
 * SAME API — no changes needed in any page file.
 */

// ── In-memory cache ────────────────────────────────────────────────────
const memCache   = new Map()
const inProgress = new Map()
const listeners  = new Map()   // key -> Set<onPageReady> for renders still running
const doneMap    = new Map()   // key -> Promise that resolves when EVERY page of that file is rendered
const MAX_MEM_FILES = 12       // cap in-memory thumbnail sets (batch tools can hold many PDFs)

function fileKey(file) {
  return `${file.name}::${file.size}::${file.lastModified}`
}

// ── IndexedDB cache (survives page refresh) ────────────────────────────
const DB_NAME = 'pdfforge-thumbs-v2'

async function dbGet(key) {
  try {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1)
      r.onupgradeneeded = e => e.target.result.createObjectStore('thumbs')
      r.onsuccess = e => res(e.target.result)
      r.onerror   = e => rej(e.target.error)
    })
    return new Promise((res, rej) => {
      const req = db.transaction('thumbs','readonly').objectStore('thumbs').get(key)
      req.onsuccess = e => res(e.target.result ?? null)
      req.onerror   = e => rej(e.target.error)
    })
  } catch { return null }
}

async function dbSet(key, value) {
  try {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1)
      r.onupgradeneeded = e => e.target.result.createObjectStore('thumbs')
      r.onsuccess = e => res(e.target.result)
      r.onerror   = e => rej(e.target.error)
    })
    return new Promise((res, rej) => {
      const req = db.transaction('thumbs','readwrite').objectStore('thumbs').put(value, key)
      req.onsuccess = () => res()
      req.onerror   = e => rej(e.target.error)
    })
  } catch {}
}

// ── pdf.js setup ───────────────────────────────────────────────────────
function getPdfjs() {
  const lib = window.pdfjsLib
  if (!lib) throw new Error('pdf.js not loaded in index.html')
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
  }
  return lib
}

// ── Render one page to base64 PNG ──────────────────────────────────────
async function renderPage(pdfDoc, pageNum, scale = 0.3) {
  const page     = await pdfDoc.getPage(pageNum)
  const viewport = page.getViewport({ scale })
  const canvas   = document.createElement('canvas')
  canvas.width   = Math.floor(viewport.width)
  canvas.height  = Math.floor(viewport.height)
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
  const img = canvas.toDataURL('image/jpeg', scale > 0.5 ? 0.9 : 0.7)  // higher quality for full-res previews
  page.cleanup()
  return { page: pageNum, img, width: canvas.width, height: canvas.height }
}

// ── Yield to browser ───────────────────────────────────────────────────
function yieldToBrowser() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function idleYield() {
  return new Promise(resolve => {
    if ('requestIdleCallback' in window) {
      requestIdleCallback(resolve, { timeout: 1500 })
    } else {
      setTimeout(resolve, 16)
    }
  })
}

// ── Main export ────────────────────────────────────────────────────────
/**
 * Progressive thumbnails — calls onPageReady(thumb, index) as each page renders.
 * First `priority` pages render immediately. Rest render during idle time.
 *
 * @param {File}     file        - PDF File object
 * @param {Function} onPageReady - called with (thumb, index) after each page
 * @param {number}   priority    - pages to render immediately (default 5)
 */
export async function getThumbnailsProgressive(file, onPageReady, priority = 5) {
  const key = fileKey(file)

  // 1. In-memory hit — instant
  if (memCache.has(key)) {
    memCache.get(key).forEach((t, i) => { if (t?.img) onPageReady(t, i) })
    listeners.get(key)?.add(onPageReady)   // render still running: also get the pages that land later
    return memCache.get(key)
  }

  // 2. IndexedDB hit — fast, no re-render
  const cached = await dbGet(key)
  if (cached?.length > 0) {
    memCache.set(key, cached)
    cached.forEach((t, i) => { if (t?.img) onPageReady(t, i) })
    return cached
  }

  // 3. Render fresh
  const pdfjs       = getPdfjs()
  const arrayBuffer = await file.arrayBuffer()
  const pdfDoc      = await pdfjs.getDocument({
    data:             arrayBuffer,
    disableAutoFetch: false,
    disableStream:    false,
    isEvalSupported:  false,
  }).promise

  const total  = pdfDoc.numPages
  const thumbs = new Array(total).fill(null)
  // evict the oldest finished file(s) so 10+ PDFs don't pile up thumbnails forever
  while (memCache.size >= MAX_MEM_FILES) {
    const oldest = memCache.keys().next().value
    if (doneMap.has(oldest)) break            // still rendering: keep it
    memCache.delete(oldest)
  }
  memCache.set(key, thumbs)
  const subs = new Set([onPageReady])
  listeners.set(key, subs)
  let finish
  doneMap.set(key, new Promise(r => { finish = r }))
  const finishAll = () => { listeners.delete(key); doneMap.delete(key); finish() }
  const emit = (t, i) => subs.forEach(cb => cb(t, i))
  try {

  // Render priority pages immediately (page 1 first — UI unblocks fast)
  const priorityCount = Math.min(priority, total)
  for (let i = 1; i <= priorityCount; i++) {
    const thumb  = await renderPage(pdfDoc, i, 0.3)
    thumbs[i-1]  = thumb
    emit(thumb, i - 1)
    await yieldToBrowser()   // let browser paint between pages
  }

  // Idle-load remaining pages without blocking UI
  if (priorityCount < total) {
    ;(async () => {
      for (let i = priorityCount + 1; i <= total; i++) {
        await idleYield()
        const thumb = await renderPage(pdfDoc, i, 0.3)
        thumbs[i-1] = thumb
        emit(thumb, i - 1)
      }
      await pdfDoc.destroy()
      await dbSet(key, thumbs)   // save to IndexedDB when all done
    })().catch(console.error).finally(finishAll)
  } else {
    await pdfDoc.destroy()
    await dbSet(key, thumbs)
    finishAll()
  }
  } catch (e) {                 // never leave a "pending forever" promise behind: batch queue would hang
    memCache.delete(key); finishAll()
    throw e
  }

  return thumbs
}

/** Resolves when every page of `file` has a thumbnail (or at once if cached / not rendering). Used to queue files one by one. */
export const thumbsDone = (file) => doneMap.get(fileKey(file)) || Promise.resolve()

/**
 * Standard getThumbnails — backwards compatible.
 */
export async function getThumbnails(file, _axios, _endpoint) {
  const key = fileKey(file)
  if (memCache.has(key)) return memCache.get(key)
  if (inProgress.has(key)) return inProgress.get(key)

  const promise = new Promise(resolve => {
    getThumbnailsProgressive(file, () => {}, 5)
      .then(() => resolve(memCache.get(key)))
  })
  inProgress.set(key, promise)
  promise.then(() => inProgress.delete(key))
  return promise
}

/**
 * Full-res render of a single page (for preview/editing), cached in memory.
 */
const hiResCache = new Map()
const MAX_HIRES_PAGES = 24

export async function getFullResPage(file, pageNum, scale = 1.5) {
  const key = `${fileKey(file)}::${pageNum}::${scale}`
  if (hiResCache.has(key)) return hiResCache.get(key)
  const pdfjs       = getPdfjs()
  const arrayBuffer = await file.arrayBuffer()
  const pdfDoc      = await pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise
  const thumb       = await renderPage(pdfDoc, pageNum, scale)
  await pdfDoc.destroy()
  if (hiResCache.size >= MAX_HIRES_PAGES) hiResCache.delete(hiResCache.keys().next().value)
  hiResCache.set(key, thumb)
  return thumb
}

export function isCached(file)    { return memCache.has(fileKey(file)) }
export function clearThumbCache() { memCache.clear(); hiResCache.clear() }
export function evictFromCache(f) {
  const k = fileKey(f)
  memCache.delete(k)
  for (const hk of hiResCache.keys()) { if (hk.startsWith(k + '::')) hiResCache.delete(hk) }
}  // running render just finishes into a detached array
