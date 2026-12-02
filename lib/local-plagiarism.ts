/**
 * Fast local MinHash plagiarism against institution corpus.
 * Used at upload time so async ML completion can still use max(local, ml).
 */

import {
  createShingles,
  MinHash,
  compareMinHashSignatures,
  findMatchingFragments,
  normalizeContentForCheck,
} from "@/lib/plagiarism/algorithms"
import { getDocumentByIdFromDb, getDocumentsForComparison, type StoredDocument } from "@/lib/local-storage"
import { prisma } from "@/lib/prisma"

const NUM_HASHES = 128
const LOCAL_SIMILARITY_THRESHOLD = 10

function roundPercent(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(Math.max(0, Math.min(100, n)) * 100) / 100
}

/**
 * MinHash всего текста завышает похожесть примерно на 23 пункта даже у оригинала:
 * наблюдаемое s ≈ база + (1 − база) × настоящая доля. Возвращаем оценку настоящей доли.
 * LOCAL_PLAGIARISM_BASE=0 отключает поправку.
 */
export function adjustLocalPlagiarismPercent(rawPercent: number): number {
  const rawBase = Number(String(process.env.LOCAL_PLAGIARISM_BASE ?? "23").replace(",", "."))
  const base = Number.isFinite(rawBase) ? Math.min(99, Math.max(0, rawBase)) : 23
  if (base <= 0) return roundPercent(rawPercent)
  const adjusted = ((rawPercent / 100 - base / 100) / (1 - base / 100)) * 100
  return roundPercent(Math.max(0, adjusted))
}

export type LocalCorpusHit = {
  id: number
  title: string
  author: string
  category: string
  similarity: number
  content: string
  uploadDate: string | null
}

/** Источник заимствования, записанный в момент проверки. Отчёт читает эти строки, а не текущую базу. */
export type LocalMatchSnapshot = {
  documentId: number
  similarity: number
  title: string
  author: string
  category: string
  uploadDate: string | null
  quote: string
  wordCount: number
  fragmentTexts: string[]
}

export async function findLocalCorpusHits(
  signature: number[],
  category: string,
  institutionId?: string | null,
  excludeUserId?: string | null,
  excludeDocumentId?: number,
): Promise<{ adjustedPercent: number; hits: LocalCorpusHit[] }> {
  if (!institutionId?.trim() || !Array.isArray(signature) || signature.length !== NUM_HASHES) {
    return { adjustedPercent: 0, hits: [] }
  }
  const pool = await getDocumentsForComparison(category, institutionId, excludeDocumentId, excludeUserId)
  const hits: LocalCorpusHit[] = []
  let best = 0
  for (const doc of pool) {
    if (!Array.isArray(doc.minhashSignature) || doc.minhashSignature.length !== NUM_HASHES) continue
    const similarity = roundPercent(compareMinHashSignatures(signature, doc.minhashSignature) * 100)
    if (similarity < LOCAL_SIMILARITY_THRESHOLD) continue
    if (similarity > best) best = similarity
    hits.push({
      id: doc.id,
      title: doc.title || "—",
      author: doc.author || "",
      category: doc.category,
      similarity,
      content: doc.content,
      uploadDate: doc.uploadDate || null,
    })
  }
  hits.sort((a, b) => b.similarity - a.similarity || a.id - b.id)
  return { adjustedPercent: adjustLocalPlagiarismPercent(best), hits: hits.slice(0, 10) }
}

export async function computeLocalPlagiarismPercent(
  normalizedContent: string,
  signature: number[],
  category: string,
  institutionId?: string | null,
  excludeUserId?: string | null,
): Promise<number> {
  const found = await findLocalCorpusHits(signature, category, institutionId, excludeUserId)
  return found.adjustedPercent
}

/** Те же строки, которые отчёт показывал бы сразу после проверки. */
export function buildLocalMatchSnapshots(
  normalizedContent: string,
  hits: LocalCorpusHit[],
): LocalMatchSnapshot[] {
  const top = hits.slice(0, 5)
  const withFragments: LocalMatchSnapshot[] = []
  for (const sim of top) {
    const matches = findMatchingFragments(normalizedContent, normalizeContentForCheck(sim.content), 8)
    const best = matches[0]
    if (!best) continue
    withFragments.push({
      documentId: sim.id,
      similarity: sim.similarity,
      title: sim.title,
      author: sim.author,
      category: sim.category,
      uploadDate: sim.uploadDate,
      quote: best.text,
      wordCount: best.wordCount,
      fragmentTexts: matches.slice(0, 3).map((m) => m.text),
    })
  }
  if (withFragments.length > 0) return withFragments
  return top.map((sim) => ({
    documentId: sim.id,
    similarity: sim.similarity,
    title: sim.title,
    author: sim.author,
    category: sim.category,
    uploadDate: sim.uploadDate,
    quote: `Структурное сходство с работой «${sim.title}» (≈${Math.round(sim.similarity)}%). Точные непрерывные фрагменты не выделены.`,
    wordCount: 0,
    fragmentTexts: [],
  }))
}

function snapshotJson(snapshot: LocalMatchSnapshot): string {
  return JSON.stringify({
    matchType: "local",
    sample: snapshot.quote,
    wordCount: snapshot.wordCount,
    title: snapshot.title,
    author: snapshot.author,
    category: snapshot.category,
    uploadDate: snapshot.uploadDate,
    fragmentTexts: snapshot.fragmentTexts.slice(0, 3),
  })
}

export async function persistLocalMatchSnapshots(
  targetDocumentId: number,
  snapshots: LocalMatchSnapshot[],
): Promise<void> {
  const sourceIds = [...new Set(snapshots.map((m) => m.documentId).filter((id) => id > 0 && id !== targetDocumentId))]
  const existing = sourceIds.length
    ? await prisma.document.findMany({ where: { id: { in: sourceIds } }, select: { id: true } })
    : []
  const allowed = new Set(existing.map((row) => row.id))
  await prisma.$transaction(async (tx) => {
    await tx.plagiarismMatch.deleteMany({ where: { targetDocumentId, algorithm: "local" } })
    const rows = snapshots.filter((m) => allowed.has(m.documentId))
    if (rows.length) {
      await tx.plagiarismMatch.createMany({
        data: rows.map((m) => ({
          sourceDocumentId: m.documentId,
          targetDocumentId,
          similarityPercent: m.similarity,
          matchedFragments: snapshotJson(m),
          algorithm: "local",
        })),
      })
    }
    await tx.document.update({
      where: { id: targetDocumentId },
      data: { localSourcesFrozen: true },
    })
  })
}

export async function loadLocalMatchSnapshots(targetDocumentId: number): Promise<LocalMatchSnapshot[]> {
  const rows = await prisma.plagiarismMatch.findMany({
    where: { targetDocumentId, algorithm: "local" },
    include: {
      sourceDocument: {
        select: {
          title: true,
          category: true,
          uploadDate: true,
          userId: true,
          user: { select: { fullName: true } },
        },
      },
    },
    orderBy: { similarityPercent: "desc" },
  })
  return rows.map((row) => {
    let meta: Record<string, unknown> = {}
    if (row.matchedFragments) {
      try {
        meta = JSON.parse(row.matchedFragments) as Record<string, unknown>
      } catch {
        meta = {}
      }
    }
    const title =
      typeof meta.title === "string" && meta.title.trim()
        ? meta.title
        : row.sourceDocument.title || "—"
    const author =
      typeof meta.author === "string"
        ? meta.author
        : row.sourceDocument.user?.fullName?.trim() || row.sourceDocument.userId || ""
    const category =
      typeof meta.category === "string" && meta.category
        ? meta.category
        : row.sourceDocument.category
    const uploadDate =
      typeof meta.uploadDate === "string"
        ? meta.uploadDate
        : row.sourceDocument.uploadDate
          ? new Date(row.sourceDocument.uploadDate).toISOString()
          : null
    const quote = typeof meta.sample === "string" ? meta.sample : ""
    const fragmentTexts = Array.isArray(meta.fragmentTexts)
      ? meta.fragmentTexts.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : []
    return {
      documentId: row.sourceDocumentId,
      similarity: roundPercent(row.similarityPercent),
      title,
      author,
      category,
      uploadDate,
      quote,
      wordCount: typeof meta.wordCount === "number" ? meta.wordCount : quote.split(/\s+/).filter(Boolean).length,
      fragmentTexts,
    }
  })
}

/**
 * Для новой работы список уже записан при загрузке.
 * Для старой работы первый просмотр отчёта записывает текущий список и больше его не меняет.
 */
export async function ensureLocalMatchSnapshots(
  documentId: number,
): Promise<{ doc: StoredDocument; snapshots: LocalMatchSnapshot[] } | null> {
  const doc = await getDocumentByIdFromDb(documentId)
  if (!doc) return null
  if (doc.localSourcesFrozen) {
    return { doc, snapshots: await loadLocalMatchSnapshots(documentId) }
  }
  const normalized = normalizeContentForCheck(doc.content)
  const found = await findLocalCorpusHits(
    doc.minhashSignature,
    doc.category,
    doc.institutionId,
    doc.userId,
    doc.id,
  )
  const snapshots = buildLocalMatchSnapshots(normalized, found.hits)
  try {
    await persistLocalMatchSnapshots(documentId, snapshots)
  } catch {
    return { doc, snapshots }
  }
  return { doc, snapshots }
}

export function computeMinHashSignature(normalizedContent: string): {
  shingles: Set<string>
  signature: number[]
} {
  const shingles = createShingles(normalizedContent, 5)
  const signature = new MinHash(NUM_HASHES).computeSignature(shingles)
  return { shingles, signature }
}
