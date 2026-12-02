import { Prisma } from "@prisma/client"
import { allocatePercents } from "@/lib/allocate-percents"
import { type StoredDocument } from "@/lib/local-storage"
import { normalizeContentForCheck } from "@/lib/plagiarism/algorithms"
import { ensureLocalMatchSnapshots } from "@/lib/local-plagiarism"
import { loadMlBorrowMatches, MATCH_TYPE_LABELS, type MlMatchFragment } from "@/lib/ml-matches-storage"
import { prisma } from "@/lib/prisma"
import { locateHighlightSpans, type HighlightSpan } from "@/lib/report-highlight"

function roundPercent(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(Math.max(0, Math.min(100, n)) * 100) / 100
}

export type BorrowMatchRow = {
  sourceTitle: string
  sourceId: number
  sourceAuthor: string
  similarity: number
  quote: string
  wordCount: number
  type: "borrow"
  matchType: "exact" | "paraphrase" | "semantic" | "local"
  matchTypeLabel: string
  category?: string
  fragments: MlMatchFragment[]
  sourceDate?: string | null
}

export type DocumentMatchesPayload = {
  similarDocuments: Array<{
    id: number
    title: string
    author: string
    userId: string | null
    similarity: number
    category: string
  }>
  borrowMatches: BorrowMatchRow[]
  fragments: Array<{
    text: string
    sourceTitle: string
    sourceId: number
    similarity: number
    type: "borrow" | "ai"
    matchType?: BorrowMatchRow["matchType"]
  }>
  aiMatches: Array<{
    text: string
    sourceTitle: string
    sourceId: number
    similarity: number
    confidence: string
    quote: string
    type: "ai"
  }>
  aiPercent: number | null
  lexicalNaturalness: number | null
  localPlagiarismPercent: number
  mlPlagiarismPercent: number
  plagiarismPercent: number
  originalityPercent: number
  byType: { exact: number; paraphrase: number; semantic: number; local: number }
  highlight: { text: string; spans: HighlightSpan[] }
}

function emptyByType(): DocumentMatchesPayload["byType"] {
  return { exact: 0, paraphrase: 0, semantic: 0, local: 0 }
}

function isStoredMatchesPayload(value: unknown): value is DocumentMatchesPayload {
  if (!value || typeof value !== "object") return false
  const row = value as Partial<DocumentMatchesPayload>
  return Array.isArray(row.borrowMatches) && typeof row.originalityPercent === "number"
}

/** Пишет снимок отчёта. Повторный вызов после завершения проверки заменяет черновой снимок. */
export async function freezeReportSnapshot(documentId: number): Promise<DocumentMatchesPayload | null> {
  const data = await computeDocumentMatchesData(documentId)
  if (!data) return null
  await prisma.document.update({
    where: { id: documentId },
    data: { reportSnapshot: data as unknown as Prisma.InputJsonValue },
  })
  return data
}

/** Shared matches computation for /matches and printable report API. */
export async function getDocumentMatchesData(documentId: number): Promise<DocumentMatchesPayload | null> {
  const stored = await prisma.document.findUnique({
    where: { id: documentId },
    select: { reportSnapshot: true, analysisCompletedAt: true },
  })
  if (!stored) return null
  if (isStoredMatchesPayload(stored.reportSnapshot)) return stored.reportSnapshot

  const data = await computeDocumentMatchesData(documentId)
  if (!data) return null
  if (stored.analysisCompletedAt) {
    await prisma.document
      .update({
        where: { id: documentId },
        data: { reportSnapshot: data as unknown as Prisma.InputJsonValue },
      })
      .catch(() => undefined)
  }
  return data
}

async function computeDocumentMatchesData(documentId: number): Promise<DocumentMatchesPayload | null> {
  const ensured = await ensureLocalMatchSnapshots(documentId)
  if (!ensured) return null
  const { doc, snapshots } = ensured
  const normalizedDocContent = normalizeContentForCheck(doc.content)
  const similarDocs = snapshots.map((sim) => ({
    id: sim.documentId,
    title: sim.title,
    author: sim.author,
    userId: null as string | null,
    similarity: sim.similarity,
    category: sim.category,
    content: "",
  }))

  const localBorrowMatches: BorrowMatchRow[] = []
  const fragments: DocumentMatchesPayload["fragments"] = []
  for (const sim of snapshots) {
    localBorrowMatches.push({
      sourceTitle: sim.title,
      sourceId: sim.documentId,
      sourceAuthor: sim.author,
      similarity: sim.similarity,
      quote: sim.quote,
      wordCount: sim.wordCount,
      type: "borrow",
      matchType: "local",
      matchTypeLabel: MATCH_TYPE_LABELS.local,
      category: sim.category,
      fragments: [],
      sourceDate: sim.uploadDate,
    })
    for (const text of sim.fragmentTexts) {
      fragments.push({
        text,
        sourceTitle: sim.title,
        sourceId: sim.documentId,
        similarity: sim.similarity,
        type: "borrow",
        matchType: "local",
      })
    }
  }

  const mlBorrowMatches = await loadMlBorrowMatches(documentId)
  const bySource = new Map<number, BorrowMatchRow>()

  for (const m of localBorrowMatches) {
    bySource.set(m.sourceId, m)
  }
  for (const m of mlBorrowMatches) {
    const row: BorrowMatchRow = {
      sourceTitle: m.sourceTitle,
      sourceId: m.sourceId,
      sourceAuthor: m.sourceAuthor,
      similarity: m.similarity,
      quote: m.quote,
      wordCount: m.wordCount,
      type: "borrow",
      matchType: m.matchType,
      matchTypeLabel: MATCH_TYPE_LABELS[m.matchType] || m.matchType,
      category: m.category,
      fragments: m.fragments || [],
      sourceDate: m.sourceDate ?? null,
    }
    const prev = bySource.get(m.sourceId)
    if (!prev || row.similarity >= prev.similarity) {
      bySource.set(m.sourceId, {
        ...row,
        // Prefer ML quote when present; keep local quote if ML sample empty.
        quote: row.quote?.trim() ? row.quote : prev?.quote || row.quote,
        wordCount: row.wordCount || prev?.wordCount || 0,
        similarity: Math.max(row.similarity, prev?.similarity ?? 0),
        fragments: row.fragments.length ? row.fragments : prev?.fragments || [],
      })
    } else if (prev) {
      // Keep higher local similarity but attach cascade type from ML.
      bySource.set(m.sourceId, {
        ...prev,
        matchType: m.matchType,
        matchTypeLabel: MATCH_TYPE_LABELS[m.matchType] || m.matchType,
        fragments: prev.fragments.length ? prev.fragments : m.fragments || [],
        sourceDate: prev.sourceDate || m.sourceDate || null,
      })
    }
    if (m.quote?.trim()) {
      fragments.push({
        text: m.quote,
        sourceTitle: m.sourceTitle,
        sourceId: m.sourceId,
        similarity: m.similarity,
        type: "borrow",
        matchType: m.matchType,
      })
    }
  }

  let borrowMatches = [...bySource.values()].sort(
    (a, b) => b.similarity - a.similarity || a.sourceId - b.sourceId,
  )

  // Ensure similarDocuments includes ML sources for category labels in UI/report.
  const similarById = new Map(similarDocs.map((s) => [s.id, s]))
  for (const m of borrowMatches) {
    if (!similarById.has(m.sourceId)) {
      similarById.set(m.sourceId, {
        id: m.sourceId,
        title: m.sourceTitle,
        author: m.sourceAuthor,
        userId: null,
        similarity: m.similarity,
        category: m.category || "",
        content: "",
      })
    }
  }

  const localPlagiarismPercent = roundPercent(
    typeof doc.localPlagiarismPercent === "number"
      ? doc.localPlagiarismPercent
      : similarDocs[0]?.similarity ?? 0,
  )
  const mlPlagiarismPercent = roundPercent(doc.plagiarismPercentMl ?? 0)
  const plagiarismPercent = Math.max(localPlagiarismPercent, mlPlagiarismPercent)

  // Replace pairwise similarity with contribution shares that sum to plagiarismPercent.
  // A 0% share is not a found borrowing: at 100% originality the list must stay empty.
  if (borrowMatches.length > 0) {
    const allocatedIds = borrowMatches.map((m) => m.sourceId)
    const shares = allocatePercents(
      borrowMatches.map((m) => m.similarity),
      plagiarismPercent,
      1,
    )
    borrowMatches = borrowMatches
      .map((m, i) => ({ ...m, similarity: shares[i] ?? 0 }))
      .filter((m) => m.similarity >= 0.5)
      .sort((a, b) => b.similarity - a.similarity || a.sourceId - b.sourceId)

    const shareById = new Map(borrowMatches.map((m) => [m.sourceId, m.similarity]))
    for (const id of allocatedIds) {
      const share = shareById.get(id)
      if (share == null) {
        similarById.delete(id)
        continue
      }
      const sim = similarById.get(id)
      if (sim) similarById.set(id, { ...sim, similarity: share })
    }
    for (let i = fragments.length - 1; i >= 0; i--) {
      const frag = fragments[i]
      if (frag.type !== "borrow") continue
      const share = shareById.get(frag.sourceId)
      if (share == null) fragments.splice(i, 1)
      else frag.similarity = share
    }
  }

  const byType = emptyByType()
  for (const m of borrowMatches) {
    byType[m.matchType] = (byType[m.matchType] || 0) + 1
  }

  const aiPercent = typeof doc.aiPercentMl === "number" ? doc.aiPercentMl : null
  const aiMatches: DocumentMatchesPayload["aiMatches"] = []
  if (aiPercent != null && aiPercent > 0 && doc.content.length > 200) {
    const chunk = doc.content.slice(0, 500)
    const aiRow = {
      text: chunk,
      sourceTitle: "AI-детектор",
      sourceId: 0,
      similarity: aiPercent,
      confidence: aiPercent >= 50 ? "высокая" : aiPercent >= 20 ? "средняя" : "низкая",
      quote: chunk,
      type: "ai" as const,
    }
    aiMatches.push(aiRow)
    fragments.push({
      text: chunk,
      sourceTitle: aiRow.sourceTitle,
      sourceId: aiRow.sourceId,
      similarity: aiPercent,
      type: "ai",
    })
  }

  const highlightQueries = borrowMatches.flatMap((match) => {
    const fromMl = (match.fragments || [])
      .filter((fragment) => fragment.queryText.trim().length >= 12)
      .map((fragment) => ({
        queryText: fragment.queryText,
        sourceId: match.sourceId,
        matchType: fragment.matchType,
      }))
    if (fromMl.length) return fromMl
    if (match.quote.trim().length >= 12 && match.wordCount > 0) {
      return [{ queryText: match.quote, sourceId: match.sourceId, matchType: match.matchType }]
    }
    return []
  })

  return {
    similarDocuments: [...similarById.values()]
      .map(({ content: _c, ...sim }) => sim)
      .sort((a, b) => b.similarity - a.similarity || a.id - b.id),
    borrowMatches,
    fragments,
    aiMatches,
    aiPercent,
    lexicalNaturalness: typeof doc.lexicalNaturalness === "number" ? doc.lexicalNaturalness : null,
    localPlagiarismPercent,
    mlPlagiarismPercent,
    plagiarismPercent,
    originalityPercent: doc.originalityPercent ?? roundPercent(100 - plagiarismPercent),
    byType,
    highlight: {
      text: normalizedDocContent,
      spans: locateHighlightSpans(normalizedDocContent, highlightQueries),
    },
  }
}

export function resolveDocumentInstitution(doc: StoredDocument): string {
  return doc.institution?.trim() || "БГУИР"
}
