import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

vi.mock("@/lib/extract-upload-text", () => ({
  extractUploadText: vi.fn(
    async () => "методы поиска похожих документов в корпусе университета ".repeat(6),
  ),
}))

import { POST as upload } from "@/app/api/upload/route"
import { prismaMock, resetPrismaMock, sampleUserRow } from "../mocks/prisma-mock"
import { sessionCookie } from "../helpers"

function uploadRequest(fields: Record<string, string>, headers: Record<string, string>) {
  const fd = new FormData()
  fd.set("title", "Лабораторная")
  fd.set("category", "lab")
  fd.set(
    "file",
    new File(["text"], "lab.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  )
  for (const [key, value] of Object.entries(fields)) fd.set(key, value)
  return new NextRequest("http://x/api/upload", { method: "POST", headers, body: fd })
}

describe("upload courseName", () => {
  beforeEach(() => {
    resetPrismaMock()
    process.env.MOODLE_API_KEY = "moodle-test-key-16"
    prismaMock.user.findUnique.mockResolvedValue(sampleUserRow)
    prismaMock.institution.findFirst.mockResolvedValue({ id: "bsuir", name: "БГУИР", isActive: true })
    prismaMock.faculty.findFirst.mockResolvedValue({ id: "fksis", name: "ФКСиС", isActive: true })
    prismaMock.documentType.count.mockResolvedValue(1)
    prismaMock.documentType.findUnique.mockResolvedValue({ id: 1, isActive: true })
    prismaMock.document.create.mockResolvedValue({ id: 10 })
    prismaMock.analysisJob.create.mockResolvedValue({ id: 3 })
    prismaMock.document.findMany.mockResolvedValue([])
    prismaMock.institution.findMany.mockResolvedValue([])
  })

  it("does not store a course name for a website upload", async () => {
    const res = await upload(
      uploadRequest({ courseName: "Сайт" }, { cookie: sessionCookie("7123456", "student") }),
    )
    expect(res.status).toBe(202)
    const created = prismaMock.document.create.mock.calls[0]?.[0] as {
      data?: { courseName?: string | null; submittedVia?: string | null }
    }
    expect(created.data?.courseName).toBeNull()
    expect(created.data?.submittedVia).toBeNull()
  })

  it("stores the course name only for an SEO upload", async () => {
    const res = await upload(
      uploadRequest(
        { courseName: "  Базы данных  ", username: "7123456", institution: "БГУИР" },
        { "x-api-key": "moodle-test-key-16" },
      ),
    )
    expect(res.status).toBe(202)
    const created = prismaMock.document.create.mock.calls[0]?.[0] as {
      data?: { courseName?: string | null; submittedVia?: string | null }
    }
    expect(created.data?.courseName).toBe("Базы данных")
    expect(created.data?.submittedVia).toBe("moodle")
  })
})
