/** Кусок текста PDF вместе с положением на странице. */
export type PdfTextItem = {
  str?: string
  transform?: number[]
  width?: number
  height?: number
  hasEOL?: boolean
}

function fontSize(item: PdfTextItem): number {
  const transform = item.transform
  if (!transform) return item.height || 10
  const size = Math.hypot(transform[2] || 0, transform[3] || 0)
  return size > 0.5 ? size : item.height || 10
}

/**
 * Склеивает куски страницы PDF без лишнего пробела между соседними глифами.
 * Пробел ставится только там, где между кусками есть зазор шире узкого пробела.
 * Куски без координат по-прежнему разделяются пробелом.
 */
export function joinPdfTextItems(items: PdfTextItem[]): string {
  let out = ""
  let prev: PdfTextItem | null = null
  for (const item of items) {
    const str = item.str ?? ""
    if (prev?.hasEOL) out += "\n"
    if (!str) {
      prev = item
      continue
    }
    const positioned = Boolean(prev?.transform && item.transform && typeof prev.width === "number")
    if (/^\s+$/.test(str) && positioned && (item.width ?? 0) / fontSize(item) < 0.12) {
      prev = item
      continue
    }
    if (prev && !prev.hasEOL) {
      if (!positioned) {
        if (out && !/\s$/.test(out) && !/^\s/.test(str)) out += " "
      } else {
        const size = fontSize(item)
        const gap = item.transform![4] - (prev.transform![4] + (prev.width ?? 0))
        const yGap = prev.transform![5] - item.transform![5]
        const prevSpace = /\s$/.test(prev.str ?? "")
        const nextSpace = /^\s/.test(str)
        if (yGap > size * 0.8) out += "\n"
        else if (!prevSpace && !nextSpace && gap > size * 0.2) out += " "
      }
    }
    out += str
    prev = item
  }
  return out
}
