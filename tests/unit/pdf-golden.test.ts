import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { stripNonContentSections } from "@/lib/plagiarism/algorithms"

type GoldenEntry = { file: string; raw: string; golden: string }

const dir = path.resolve("tests", "fixtures", "pdf-golden")
const index = JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8")) as GoldenEntry[]

describe("pdf trim golden", () => {
  it("keeps the captured PDF section cut byte for byte", () => {
    expect(index.length).toBeGreaterThan(0)
    for (const entry of index) {
      const raw = readFileSync(path.join(dir, entry.raw), "utf8")
      const expected = readFileSync(path.join(dir, entry.golden), "utf8")
      const actual = stripNonContentSections(raw)
      expect(actual, entry.file).toBe(expected)
    }
  })
})
