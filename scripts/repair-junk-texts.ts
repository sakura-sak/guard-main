/**
 * Заново читает сохранённый файл, если в базе лежит текст из метаданных PDF.
 * Проценты и снимок отчёта самой работы не меняет: обновляются только текст и MinHash,
 * чтобы эта работа больше не давала ложные 100% другим.
 *
 * Запуск из guard-main: npx tsx scripts/repair-junk-texts.ts
 */
import fs from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"
import { extractUploadText } from "@/lib/extract-upload-text"
import { normalizeContentForCheck } from "@/lib/plagiarism/algorithms"
import { computeMinHashSignature } from "@/lib/local-plagiarism"

const JUNK = /Adobe|Identity|Registry|Ordering|D:\d{8,}/

async function main() {
  const rows = await prisma.document.findMany({
    where: { status: { in: ["draft", "final", "archived"] } },
    select: {
      id: true,
      filename: true,
      filePath: true,
      contentPayload: { select: { text: true } },
    },
  })
  let repaired = 0
  for (const row of rows) {
    const stored = row.contentPayload?.text || ""
    if (!JUNK.test(stored)) continue
    if (!row.filePath) {
      console.log(`skip ${row.id}: no file`)
      continue
    }
    const full = path.resolve(row.filePath)
    if (!fs.existsSync(full)) {
      console.log(`skip ${row.id}: missing ${full}`)
      continue
    }
    const bytes = fs.readFileSync(full)
    const name = row.filename || path.basename(full)
    const extracted = await extractUploadText(new File([new Uint8Array(bytes)], name))
    const text = normalizeContentForCheck(extracted)
    if (text.length < 50 || JUNK.test(text)) {
      console.log(`skip ${row.id}: extracted text is still unusable`)
      continue
    }
    const signature = computeMinHashSignature(text)
    const wordCount = text.split(/\s+/).filter(Boolean).length
    await prisma.$transaction([
      prisma.documentContent.update({ where: { documentId: row.id }, data: { text } }),
      prisma.documentSignature.update({
        where: { documentId: row.id },
        data: { minhash: signature.signature, shingleCount: signature.shingles.size },
      }),
      prisma.document.update({ where: { id: row.id }, data: { wordCount } }),
    ])
    repaired += 1
    console.log(`repaired ${row.id} ${name} chars=${text.length}`)
  }
  console.log(`done, repaired=${repaired}`)
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
