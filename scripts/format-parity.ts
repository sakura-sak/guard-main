/**
 * Сравнивает одну и ту же работу в DOCX и PDF после normalizeContentForCheck.
 * Из guard-main: npx tsx scripts/format-parity.ts
 * Пары ищутся в ../примеры по одинаковому имени файла без расширения.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { extractUploadText } from "../lib/extract-upload-text"
import { createShingles, jaccardSimilarity, normalizeContentForCheck } from "../lib/plagiarism/algorithms"

const dir = path.resolve("..", "примеры")

function stem(name: string): string {
  return name.replace(/\.(pdf|docx)$/i, "").replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase()
}

async function textOf(name: string): Promise<string> {
  const bytes = readFileSync(path.join(dir, name))
  const extracted = await extractUploadText(new File([new Uint8Array(bytes)], name))
  return normalizeContentForCheck(extracted)
}

async function main() {
  const names = readdirSync(dir)
  const groups = new Map<string, { pdf?: string; docx?: string }>()
  for (const name of names) {
    const key = stem(name)
    const slot = groups.get(key) ?? {}
    if (name.toLowerCase().endsWith(".pdf")) slot.pdf = name
    if (name.toLowerCase().endsWith(".docx")) slot.docx = name
    groups.set(key, slot)
  }
  let pairs = 0
  for (const [key, group] of groups) {
    if (!group.pdf || !group.docx) continue
    pairs += 1
    const pdf = await textOf(group.pdf)
    const docx = await textOf(group.docx)
    const similarity = jaccardSimilarity(createShingles(pdf, 5), createShingles(docx, 5))
    console.log(`${key}: similarity=${similarity.toFixed(3)} pdf=${pdf.length} docx=${docx.length}`)
    if (similarity < 0.97) {
      console.log(`  pdf head: ${pdf.slice(0, 180)}`)
      console.log(`  docx head: ${docx.slice(0, 180)}`)
    }
  }
  if (!pairs) console.log("Пар DOCX/PDF с одним именем не найдено.")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
