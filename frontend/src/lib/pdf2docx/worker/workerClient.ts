import type { ConversionResult, PdfToDocxOptions } from '../types';

export function convertInWorker(
  pdfBytes: Uint8Array | ArrayBuffer,
  options: PdfToDocxOptions = {}
): Promise<ConversionResult> {
  const { signal, onProgress, ...serializableOpts } = options;
  const raw = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const transferBuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pdf2docx.worker.ts', import.meta.url), { type: 'module' });
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      try { worker.terminate(); } catch { /* ignore */ }
    };
    const onAbort = () => {
      try { worker.postMessage({ type: 'abort' }); } catch { /* ignore */ }
      cleanup();
      const e = new Error('Conversion cancelled');
      (e as any).code = 'ABORTED';
      reject(e);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (ev: MessageEvent) => {
      const d = ev.data || {};
      if (d.type === 'progress') {
        onProgress?.(d.progress);
      } else if (d.type === 'done') {
        cleanup();
        resolve({ docxBytes: new Uint8Array(d.buffer), stats: d.stats });
      } else if (d.type === 'error') {
        cleanup();
        const e = new Error(d.message || 'Conversion failed');
        (e as any).code = d.code || 'INTERNAL';
        reject(e);
      }
    };
    worker.onerror = (ev) => {
      cleanup();
      reject(new Error(ev.message || 'Worker crashed'));
    };

    worker.postMessage({ type: 'convert', buffer: transferBuf, options: serializableOpts }, [transferBuf]);
  });
}
