import { allocatePercents } from "@/lib/allocate-percents"
import { getDocumentByIdFromDb, getDocumentsForComparison, type StoredDocument } from "@/lib/local-storage"
import {
  compareMinHashSignatures,
  findMatchingFragments,
  normalizeContentForCheck,
} from "@/lib/plagiarism/algorithms"
import { loadMlBorrowMatches, MATCH_TYPE_LABELS, type MlMatchFragment } from "@/lib/ml-matches-storage"
import { locateHighlightSpans, type HighlightSpan } from "@/lib/report-highlight"

const NUM_HASHES = 128
const LOCAL_SIMILARITY_THRESHOLD = 10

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

/** Shared matches computation for /matches and printable report API. */
export async function getDocumentMatchesData(documentId: number): Promise<DocumentMatchesPayload | null> {
  const doc = await getDocumentByIdFromDb(documentId)
  if (!doc) return null

  const hasValidSignature = Array.isArray(doc.minhashSignature) && doc.minhashSignature.length === NUM_HASHES
  const pool = hasValidSignature
    ? await getDocumentsForComparison(doc.category, doc.institutionId, documentId, doc.userId)
    : []
  const normalizedDocContent = normalizeContentForCheck(doc.content)
  const similarDocs = pool
    .filter((other) => Array.isArray(other.minhashSignature) && other.minhashSignature.length === NUM_HASHES)
    .map((other) => ({
      id: other.id,
      title: other.title,
      author: other.author ?? "",
      userId: other.userId ?? null,
      similarity: roundPercent(compareMinHashSignatures(doc.minhashSignature, other.minhashSignature) * 100),
      category: other.category,
      content: other.content,
    }))
    .filter((other) => other.similarity >= LOCAL_SIMILARITY_THRESHOLD)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 10)

  const localBorrowMatches: BorrowMatchRow[] = []
  const fragments: DocumentMatchesPayload["fragments"] = []
  for (const sim of similarDocs.slice(0, 5)) {
    const matches = findMatchingFragments(normalizedDocContent, normalizeContentForCheck(sim.content), 5)
    const best = matches[0]
    if (!best) continue
    localBorrowMatches.push({
      sourceTitle: sim.title,
      sourceId: sim.id,
      sourceAuthor: sim.author ?? "",
      similarity: sim.similarity,
      quote: best.text,
      wordCount: best.wordCount,
      type: "borrow",
      matchType: "local",
      matchTypeLabel: MATCH_TYPE_LABELS.local,
      category: sim.category,
      fragments: [],
    })
    for (const m of matches.slice(0, 3)) {
      fragments.push({
        text: m.text,
        sourceTitle: sim.title,
        sourceId: sim.id,
        similarity: sim.similarity,
        type: "borrow",
        matchType: "local",
      })
    }
  }

  if (localBorrowMatches.length === 0 && similarDocs.length > 0) {
    for (const sim of similarDocs.slice(0, 5)) {
      localBorrowMatches.push({
        sourceTitle: sim.title,
        sourceId: sim.id,
        sourceAuthor: sim.author ?? "",
        similarity: sim.similarity,
        quote: `Структурное сходство с работой «${sim.title}» (≈${Math.round(sim.similarity)}%). Точные непрерывные фрагменты не выделены.`,
        wordCount: 0,
        type: "borrow",
        matchType: "local",
        matchTypeLabel: MATCH_TYPE_LABELS.local,
        category: sim.category,
        fragments: [],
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

  let borrowMatches = [...bySource.values()].sort((a, b) => b.similarity - a.similarity)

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
      .sort((a, b) => b.similarity - a.similarity)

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
      .sort((a, b) => b.similarity - a.similarity),
    borrowMatches,
    fragments,
    aiMatches,
    aiPercent,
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
