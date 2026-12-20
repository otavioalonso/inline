import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const assets = `${import.meta.env.BASE_URL}pdfjs/`;

export type PdfSource = { url: string } | { data: Uint8Array };

export function openPdf(source: PdfSource): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({
    ...source,
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  }).promise;
}

export function arxivPdfUrl(id: string) {
  return `${import.meta.env.BASE_URL}api/arxiv/${id}.pdf`;
}

export { pdfjs };
