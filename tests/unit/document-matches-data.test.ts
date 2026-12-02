import { beforeEach, describe, expect, it } from "vitest"
import { getDocumentMatchesData, resolveDocumentInstitution } from "@/lib/document-matches-data"
import { prismaMock, resetPrismaMock, sampleDocumentRow } from "../mocks/prisma-mock"

const longText = "методы поиска похожих документов в корпусе университета ".repeat(8)

function docRow(overrides: Record<string, unknown> = {}) {
  return {
    ...sampleDocumentRow,
    status: "final",
    expiresAt: new Date("2027-12-01"),
    contentPayload: { text: longText },
    signaturePayload: { minhash: Array.from({ length: 128 }, (_, i) => i), shingleCount: 80 },
    ...overrides,
  }
}

describe("document-matches-data", () => {
  beforeEach(() => {
    resetPrismaMock()
    prismaMock.document.findUnique.mockResolvedValue(docRow())
    prismaMock.document.findMany.mockResolvedValue([
      docRow({
        id: 77,
        title: "Чужая работа",
        userId: "other",
        user: { fullName: "Петров", institution: { name: "БГУИР" }, faculty: { name: "ФКСиС" } },
      }),
    ])
    prismaMock.plagiarismMatch.findMany.mockResolvedValue([
      {
        sourceDocumentId: 77,
        similarityPercent: 22,
        sourceDocument: {
          title: "Чужая работа",
          category: "lab",
          user: { fullName: "Петров" },
          userId: "other",
        },
        matchedFragments: JSON.stringify({ matchType: "paraphrase", sample: "методы поиска похожих документов" }),
      },
    ])
  })

  it("does not list borrowings when originality is 100", async () => {
    prismaMock.document.findUnique.mockResolvedValue(
      docRow({
        originalityPercent: 100,
        plagiarismPercentMl: 0,
        localPlagiarismPercent: 0,
        aiPercentMl: 0,
        signaturePayload: { minhash: Array.from({ length: 128 }, () => 1), shingleCount: 10 },
      }),
    )
    prismaMock.document.findMany.mockResolvedValue([])
    const data = await getDocumentMatchesData(42)
    expect(data).not.toBeNull()
    expect(data!.originalityPercent).toBe(100)
    expect(data!.plagiarismPercent).toBe(0)
    expect(data!.borrowMatches).toEqual([])
  })

  it("returns the saved report snapshot and ignores later works", async () => {
    const snapshot = {
      similarDocuments: [],
      borrowMatches: [
        {
          sourceTitle: "Исходная работа",
          sourceId: 3,
          sourceAuthor: "Первый автор",
          similarity: 40,
          quote: "фрагмент исходной работы для отчёта",
          wordCount: 5,
          type: "borrow" as const,
          matchType: "local" as const,
          matchTypeLabel: "Локальное",
          fragments: [],
        },
      ],
      fragments: [],
      aiMatches: [],
      aiPercent: 0,
      lexicalNaturalness: null,
      localPlagiarismPercent: 40,
      mlPlagiarismPercent: 0,
      plagiarismPercent: 40,
      originalityPercent: 60,
      byType: { exact: 0, paraphrase: 0, semantic: 0, local: 1 },
      highlight: { text: "текст", spans: [] },
    }
    prismaMock.document.findUnique.mockResolvedValue(
      docRow({
        reportSnapshot: snapshot,
        analysisCompletedAt: new Date("2026-01-01T10:20:00.000Z"),
      }),
    )
    prismaMock.document.findMany.mockResolvedValue([
      docRow({ id: 100, title: "Работа загруженная позже", userId: "later" }),
    ])
    prismaMock.plagiarismMatch.findMany.mockResolvedValue([])

    const data = await getDocumentMatchesData(42)
    expect(data?.borrowMatches.map((m) => m.sourceId)).toEqual([3])
    expect(data?.originalityPercent).toBe(60)
    expect(prismaMock.document.findMany).not.toHaveBeenCalled()
    expect(prismaMock.plagiarismMatch.findMany).not.toHaveBeenCalled()
  })

  it("returns null when document is missing", async () => {
    prismaMock.document.findUnique.mockResolvedValueOnce(null)
    expect(await getDocumentMatchesData(1)).toBeNull()
  })

  it("keeps the sources saved at check time and ignores works added later", async () => {
    prismaMock.document.findUnique.mockResolvedValue(docRow({ localSourcesFrozen: true }))
    prismaMock.document.findMany.mockResolvedValue([
      docRow({
        id: 99,
        title: "Работа, загруженная позже",
        userId: "later",
      }),
    ])
    prismaMock.plagiarismMatch.findMany.mockImplementation(async (args: { where?: { algorithm?: string } }) => {
      if (args?.where?.algorithm === "local") {
        return [
          {
            sourceDocumentId: 77,
            similarityPercent: 55,
            matchedFragments: JSON.stringify({
              matchType: "local",
              sample: "методы поиска похожих документов",
              wordCount: 4,
              title: "Зафиксированная работа",
              author: "Петров",
              category: "lab",
              fragmentTexts: ["методы поиска похожих документов"],
            }),
            sourceDocument: {
              title: "Переименовали потом",
              category: "coursework",
              uploadDate: new Date("2026-01-01T00:00:00.000Z"),
              userId: "other",
              user: { fullName: "Другой автор" },
            },
          },
        ]
      }
      return []
    })

    const data = await getDocumentMatchesData(42)
    expect(data).not.toBeNull()
    expect(data!.borrowMatches.map((m) => m.sourceTitle)).toEqual(["Зафиксированная работа"])
    expect(data!.borrowMatches[0]?.sourceAuthor).toBe("Петров")
    expect(prismaMock.document.findMany).not.toHaveBeenCalled()
  })

  it("merges local and ML matches and adds AI fragment", async () => {
    const data = await getDocumentMatchesData(42)
    expect(data).not.toBeNull()
    expect(data!.plagiarismPercent).toBeGreaterThan(0)
    expect(data!.borrowMatches.length).toBeGreaterThan(0)
    expect(data!.aiMatches.length).toBeGreaterThan(0)
    expect(data!.byType.paraphrase + data!.byType.local + data!.byType.exact).toBeGreaterThan(0)
    expect(resolveDocumentInstitution({ institution: "  " } as never)).toBe("БГУИР")
    expect(resolveDocumentInstitution({ institution: "БГУ" } as never)).toBe("БГУ")
  })
})
