/**
 * Переносит уже проверенные работы в новую коллекцию Qdrant.
 * Отчёты не пересчитывает. После обрыва продолжает с последнего id.
 *
 * Из guard-main:
 *   npx tsx scripts/reindex-qdrant.ts
 * Адрес сервиса берётся из ANALYSIS_SERVICE_URL.
 */
import fs from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"

const cursorFile = path.resolve("data", "reindex-qdrant.cursor")
const base = (process.env.ANALYSIS_SERVICE_URL || "http://127.0.0.1:8765").replace(/\/$/, "")
const apiKey = process.env.ANALYSIS_SERVICE_API_KEY || process.env.ANALYSIS_API_KEY || ""

function readCursor(): number {
  if (!fs.existsSync(cursorFile)) return 0
  const value = Number(fs.readFileSync(cursorFile, "utf8").trim())
  return Number.isFinite(value) ? value : 0
}

async function indexOne(row: {
  id: number
  title: string
  filename: string | null
  category: string
  institutionId: string | null
  userId: string | null
  contentPayload: { text: string } | null
}): Promise<void> {
  const content = row.contentPayload?.text || ""
  if (content.length < 50) return
  const response = await fetch(`${base}/v1/index`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(apiKey ? { "x-api-key": apiKey } : {}),
    },
    body: JSON.stringify({
      content,
      filename: row.filename || `${row.title}.txt`,
      document_id: row.id,
      university_id: row.institutionId || "bsuir",
      category: row.category,
      user_id: row.userId,
    }),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`document ${row.id}: HTTP ${response.status} ${text.slice(0, 300)}`)
  }
}

async function main() {
  let afterId = readCursor()
  console.log(`reindex from id > ${afterId} via ${base}`)
  for (;;) {
    const rows = await prisma.document.findMany({
      where: { id: { gt: afterId }, status: { in: ["draft", "final"] } },
      orderBy: { id: "asc" },
      take: 20,
      select: {
        id: true,
        title: true,
        filename: true,
        category: true,
        institutionId: true,
        userId: true,
        contentPayload: { select: { text: true } },
      },
    })
    if (!rows.length) break
    for (const row of rows) {
      await indexOne(row)
      afterId = row.id
      fs.mkdirSync(path.dirname(cursorFile), { recursive: true })
      fs.writeFileSync(cursorFile, String(afterId), "utf8")
      console.log(`indexed ${row.id}`)
    }
  }
  console.log("reindex complete")
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
