import { beforeEach, describe, expect, it } from "vitest"
import { findLocalCorpusHits } from "@/lib/local-plagiarism"
import { prismaMock, resetPrismaMock, sampleDocumentRow } from "../mocks/prisma-mock"

describe("earliest source on a tie", () => {
  beforeEach(() => {
    resetPrismaMock()
  })

  it("keeps the first upload when ten copies have the same similarity", async () => {
    const signature = Array.from({ length: 128 }, (_, i) => i + 1)
    const copies = Array.from({ length: 10 }, (_, index) => {
      const id = 10 - index
      return {
        ...sampleDocumentRow,
        id,
        title: `Копия ${id}`,
        status: "final",
        userId: `user-${id}`,
        institutionId: "bsuir",
        category: "lab",
        expiresAt: new Date("2027-12-01"),
        signaturePayload: { minhash: signature, shingleCount: 80 },
        contentPayload: { text: "общий текст лабораторной работы про поиск заимствований в корпусе" },
        user: { fullName: `Автор ${id}`, institution: { name: "БГУИР" }, faculty: { name: "ФКСиС" } },
      }
    })
    prismaMock.document.findMany.mockResolvedValue(copies)

    const found = await findLocalCorpusHits(signature, "lab", "bsuir", "current-user")
    expect(found.hits).toHaveLength(10)
    expect(found.hits[0]?.id).toBe(1)
    expect(found.hits.map((hit) => hit.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})
