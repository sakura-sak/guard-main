/**
 * Снимает эталон обрезки PDF до правок Word и общей нормализации.
 * Вход: сырой текст pdf.js. Эталон: stripNonContentSections (без последующей полировки).
 */
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { extractUploadText } from "../lib/extract-upload-text"
import { stripNonContentSections } from "../lib/plagiarism/algorithms"

const samplesDir = path.resolve("..", "примеры")
const outDir = path.resolve("tests", "fixtures", "pdf-golden")
mkdirSync(outDir, { recursive: true })

const pdfs = readdirSync(samplesDir).filter((name) => name.toLowerCase().endsWith(".pdf")).sort()
const index: Array<{ file: string; raw: string; golden: string; rawChars: number; goldenChars: number }> = []

for (const name of pdfs) {
  const buf = readFileSync(path.join(samplesDir, name))
  const file = new File([buf], name, { type: "application/pdf" })
  const raw = await extractUploadText(file)
  const golden = stripNonContentSections(raw)
  const id = createHash("sha1").update(name).digest("hex").slice(0, 10)
  const rawName = `${id}.raw.txt`
  const goldenName = `${id}.txt`
  writeFileSync(path.join(outDir, rawName), raw, "utf8")
  writeFileSync(path.join(outDir, goldenName), golden, "utf8")
  index.push({ file: name, raw: rawName, golden: goldenName, rawChars: raw.length, goldenChars: golden.length })
  console.log(`${name} raw=${raw.length} golden=${golden.length}`)
}

writeFileSync(path.join(outDir, "index.json"), JSON.stringify(index, null, 2), "utf8")
console.log(`saved ${index.length} fixtures`)
