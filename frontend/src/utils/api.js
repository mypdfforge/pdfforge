import { clientMerge, clientSplit, clientRotate, clientDeletePages, clientCompress } from './pdfClient'
import { clientPdfToImages, clientPdfToJpg } from './pdfToImageClient'

// Backend is decommissioned — all operations run 100% in-browser.
export const wakeRender = () => {}

export const mergePDFs   = (files)                => clientMerge(files)
export const splitPDF    = (file, p)              => clientSplit(file, p)
export const rotatePDF   = (file, d, p)           => clientRotate(file, d, p)
export const compressPDF = (file, onProgress, options) => clientCompress(file, onProgress, options)
export const pdfToImages = (file, onProgress)     => clientPdfToImages(file, onProgress)
export const deletePages = (file, p)              => clientDeletePages(file, p)
export const pdfToJpg    = (file, onProgress)     => clientPdfToJpg(file, onProgress)

export const downloadBlob = (data, filename, type='application/pdf') => {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data],{type}))
  const a   = document.createElement('a')
  a.href=url; a.download=filename; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
