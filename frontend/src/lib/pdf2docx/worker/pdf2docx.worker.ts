import { convertPdfToDocxCore } from '../index';

let activeAbort: AbortController | null = null;

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data || {};
  if (msg.type === 'abort') {
    activeAbort?.abort();
    return;
  }
  if (msg.type !== 'convert') return;

  activeAbort = new AbortController();
  try {
    const res = await convertPdfToDocxCore(new Uint8Array(msg.buffer), {
      ...msg.options,
      signal: activeAbort.signal,
      onProgress: (p) => self.postMessage({ type: 'progress', progress: p }),
    });
    const buf = res.docxBytes.buffer.slice(res.docxBytes.byteOffset, res.docxBytes.byteOffset + res.docxBytes.byteLength);
    (self as unknown as Worker).postMessage(
      { type: 'done', buffer: buf, stats: res.stats },
      [buf]
    );
  } catch (err: any) {
    self.postMessage({
      type: 'error',
      code: err?.code || 'INTERNAL',
      message: err?.message || String(err),
    });
  } finally {
    activeAbort = null;
  }
};
