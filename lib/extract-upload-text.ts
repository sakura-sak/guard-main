/**
 * Текст загруженного файла тем же способом, что и на сайте: pdf.js и mammoth.
 * И сайт, и плагин СЭО после этого проверяют один и тот же разбор файла.
 */

import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import mammoth from "mammoth"
import { joinPdfTextItems, type PdfTextItem } from "@/lib/pdf-text-items"

const require = createRequire(process.cwd() + "/package.json")

type PdfjsModule = {
  getDocument: (src: { data: Uint8Array }) => { promise: Promise<{
    numPages: number
    getPage: (n: number) => Promise<{
      getViewport: (params: { scale: number }) => { height: number }
      getTextContent: () => Promise<{ items: PdfTextItem[] }>
    }>
  }> }
  GlobalWorkerOptions: { workerSrc: string }
}

let pdfjs: PdfjsModule | null = null

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjs) {
    const loaded = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as PdfjsModule
    const workerPath = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")
    loaded.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href
    pdfjs = loaded
  }
  return pdfjs
}

async function parsePdf(data: ArrayBuffer): Promise<string> {
  const lib = await loadPdfjs()
  const pdf = await lib.getDocument({ data: new Uint8Array(data) }).promise
  const parts: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const content = await page.getTextContent()
    const viewport = page.getViewport({ scale: 1 })
    const height = viewport.height
    const items = content.items.filter((item) => {
      const str = (item.str ?? "").trim()
      if (!/^\d{1,3}$/.test(str) || !item.transform) return true
      const y = item.transform[5]
      return y > height * 0.08 && y < height * 0.92
    })
    parts.push(joinPdfTextItems(items))
  }
  return parts.join("\n\n")
}

async function parseDocx(data: ArrayBuffer): Promise<string> {
  // Серверный mammoth читает buffer. arrayBuffer есть только в браузерной сборке.
  const result = await mammoth.extractRawText({ buffer: Buffer.from(data) })
  return result.value
}

/** Тот же вид пробелов, что в parseFile на сайте. */
function tidy(text: string): string {
  return text.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
}

export async function extractUploadText(file: File): Promise<string> {
  const extension = file.name.split(".").pop()?.toLowerCase()
  const data = await file.arrayBuffer()
  if (extension === "pdf") return tidy(await parsePdf(data))
  if (extension === "docx" || extension === "doc") return tidy(await parseDocx(data))
  throw new Error(`Unsupported file type: ${extension}`)
}
