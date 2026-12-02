/**
 * Список похожих работ для PDF: тот же снимок, что и в экранном отчёте.
 */

import { ensureLocalMatchSnapshots } from "@/lib/local-plagiarism"
import type { SimilarDocumentForReport } from "@/lib/pdf-report"

export async function getSimilarDocumentsForReport(
  documentId: number,
  topK = 10,
): Promise<SimilarDocumentForReport[]> {
  const ensured = await ensureLocalMatchSnapshots(documentId)
  if (!ensured) return []
  return ensured.snapshots.slice(0, topK).map((sim) => ({
    id: sim.documentId,
    title: sim.title,
    author: sim.author,
    userId: null,
    similarity: sim.similarity,
    category: sim.category,
  }))
}
