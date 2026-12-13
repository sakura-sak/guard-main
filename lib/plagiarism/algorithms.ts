/**
 * Plagiarism Detection Algorithms
 * Implements: Shingling, MinHash, LSH, Jaccard & Cosine similarity
 * Based on: Broder (1997), Rajaraman & Ullman (2011)
 */

// Simple hash function (browser-compatible)
function simpleHash(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i)
    hash = (hash << 5) - hash + char
    hash = hash & hash // Convert to 32bit integer
  }
  return Math.abs(hash)
}

// =============================================================================
// TEXT PREPROCESSING
// =============================================================================

export function preprocessText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\sа-яё]/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
}

// \b в JS без флага u не видит кириллицу, поэтому границы слов — через \p{L}.
const WORD_BEFORE = "(?<![\\p{L}\\p{N}_])"
const WORD_AFTER = "(?![\\p{L}\\p{N}_])"

const COVER_LINE_PATTERNS = [
  /министерств[оа]\s+образования/iu,
  /республики\s+беларусь/iu,
  /учреждение\s+образования/iu,
  /белорусск(?:ий|ого)\s+государственн(?:ый|ого)\s+университет/iu,
  /информатики\s+и\s+радиоэлектроники/iu,
  new RegExp(`${WORD_BEFORE}бгуир${WORD_AFTER}`, "iu"),
  new RegExp(`${WORD_BEFORE}кафедр[аы]${WORD_AFTER}`, "iu"),
  /учебная\s+дисциплина/iu,
  /отч[её]т\s+по\s+лабораторной\s+работе/iu,
  new RegExp(`${WORD_BEFORE}лабораторная\\s+работа\\s*№?\\s*\\d*`, "iu"),
  new RegExp(`${WORD_BEFORE}выполнил(?:а|и)?${WORD_AFTER}`, "iu"),
  new RegExp(`${WORD_BEFORE}проверил(?:а)?${WORD_AFTER}`, "iu"),
  new RegExp(`${WORD_BEFORE}минск${WORD_AFTER}`, "iu"),
]

const CONTENT_START_MARKERS = [
  "введение",
  "цель работы",
  "цель лабораторной работы",
  "задание",
  "вариант",
  "ход работы",
  "ход выполнения",
  "теоретические сведения",
  "постановка задачи",
  "основная часть",
  "практическая часть",
  "реализация",
  "результаты выполнения",
  "описание алгоритма",
  "вывод",
  "заключение",
]

/** Пробел внутри строки. Перевод строки — это граница страницы PDF, через неё слова склеивать нельзя. */
const SAME_LINE_SPACE = "[^\\S\\n]"

const FIGURE_REFERENCE_PATTERNS = [
  new RegExp(
    `(^|\\s)(?:представлен[аыо]?|показан[аыо]?|приведен[аыо]?|изображен[аыо]?|отображен[аыо]?|расположен[аыо]?)${SAME_LINE_SPACE}+(?:на|в)${SAME_LINE_SPACE}+(?:рисунк[еа]|рис\\.?|таблиц[еа]|табл\\.?)${SAME_LINE_SPACE}*№?${SAME_LINE_SPACE}*\\d+(?:\\.\\d+)?`,
    "giu",
  ),
  new RegExp(
    `(^|\\s)(?:рисунок|рис\\.|таблица|табл\\.)${SAME_LINE_SPACE}*№?${SAME_LINE_SPACE}*\\d+(?:\\.\\d+)?`,
    "giu",
  ),
]

function countCoverMarkers(text: string): number {
  return COVER_LINE_PATTERNS.reduce((count, pattern) => {
    pattern.lastIndex = 0
    return count + (pattern.test(text) ? 1 : 0)
  }, 0)
}

/** Один вид пробелов для PDF и Word: без переносов строк и лишних пробелов. */
export function canonicalizeForStorage(text: string): string {
  return text
    .replace(/\u00ad/g, "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
}

function stripFigureReferences(text: string): string {
  return FIGURE_REFERENCE_PATTERNS.reduce((out, pattern) => out.replace(pattern, " "), text)
}

function hasFigureReference(text: string): boolean {
  return FIGURE_REFERENCE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0
    return pattern.test(text)
  })
}

export function isLikelyBoilerplateText(text: string): boolean {
  const normalized = preprocessText(text)
  if (!normalized) return false
  const withoutFigureRefs = preprocessText(stripFigureReferences(normalized))
  if (hasFigureReference(normalized) && (!withoutFigureRefs || withoutFigureRefs.length < 20)) return true
  const coverMarkers = countCoverMarkers(normalized)
  const hasContentMarker = CONTENT_START_MARKERS.some((marker) => normalized.includes(marker))
  return coverMarkers >= 3 && !hasContentMarker
}

const TITLE_BLOCK_WINDOW = 4000

/**
 * Титул одним куском: от «Министерство образования» до «Минск» и года.
 * Если такой пары нет, начало текста не трогаем.
 */
const CONTENTS_WORD = [
  `с${SAME_LINE_SPACE}{0,2}о${SAME_LINE_SPACE}{0,2}д${SAME_LINE_SPACE}{0,2}е${SAME_LINE_SPACE}{0,2}р${SAME_LINE_SPACE}{0,2}ж${SAME_LINE_SPACE}{0,2}а${SAME_LINE_SPACE}{0,2}н${SAME_LINE_SPACE}{0,2}и${SAME_LINE_SPACE}{0,2}е`,
  `с${SAME_LINE_SPACE}{0,2}о${SAME_LINE_SPACE}{0,2}д${SAME_LINE_SPACE}{0,2}е${SAME_LINE_SPACE}{0,2}р${SAME_LINE_SPACE}{0,2}а${SAME_LINE_SPACE}{0,2}ж${SAME_LINE_SPACE}{0,2}а${SAME_LINE_SPACE}{0,2}н${SAME_LINE_SPACE}{0,2}и${SAME_LINE_SPACE}{0,2}е`,
  `о${SAME_LINE_SPACE}{0,2}г${SAME_LINE_SPACE}{0,2}л${SAME_LINE_SPACE}{0,2}а${SAME_LINE_SPACE}{0,2}в${SAME_LINE_SPACE}{0,2}л${SAME_LINE_SPACE}{0,2}е${SAME_LINE_SPACE}{0,2}н${SAME_LINE_SPACE}{0,2}и${SAME_LINE_SPACE}{0,2}е`,
].join("|")

/** Начало титула или листа задания. */
const TITLE_START_RE = /министерств[оа]\s+образования|учреждени[ея]\s+образования/iu
/** Конец титула. PDF рвёт и слово, и год пробелами: «Мин ск 202 3». */
const MINSK_YEAR_RE = /м\s*и\s*н\s*с\s*к\s*,?\s*(?:19|20)(?:\s*\d){2}(?!\d)/giu
/** Конец титула без строки «Минск 2024»: «Курсовой проект представлен на проверку … (подпись студента)». */
const STUDENT_SIGNATURE_RE = /\(\s*подпись\s+студента\s*\)/giu
/** Первый раздел самой работы. Только прописными: «Введение (с указанием цели…)» в задании не считается. */
const BODY_START_RE = /(?<![\p{L}])(?:РЕФЕРАТ|СОДЕРЖАНИЕ|ОГЛАВЛЕНИЕ|ВВЕДЕНИЕ)(?![\p{L}])/u
/** Титул вместе с листом задания на курсовой проект. */
const TITLE_PAGES_WINDOW = 15_000

/**
 * Титул (и лист задания перед ним или после него): от «Министерство образования» /
 * «Учреждение образования» до последнего «Минск 2024» или «(подпись студента)»
 * перед первым разделом работы. Если раздела нет рядом, титул ищется в первых 4000 символах.
 */
function stripTitleBlock(text: string): string {
  const start = TITLE_START_RE.exec(text)
  if (!start || start.index == null) return text
  // Титул стоит в начале работы. «Министерство образования» в середине — это не титул.
  if (start.index > Math.max(TITLE_BLOCK_WINDOW, text.length * 0.1)) return text
  const bodyStart = BODY_START_RE.exec(text.slice(start.index, start.index + TITLE_PAGES_WINDOW))
  const head = text.slice(start.index, start.index + (bodyStart ? bodyStart.index : TITLE_BLOCK_WINDOW))
  let end = -1
  for (const re of [MINSK_YEAR_RE, STUDENT_SIGNATURE_RE]) {
    for (const m of head.matchAll(re)) end = Math.max(end, (m.index ?? 0) + m[0].length)
  }
  if (end < 0) return text
  return text.slice(start.index + end)
}

function isContentsHeading(line: string): boolean {
  return new RegExp(String.raw`^\s*(?:\d{1,4}\s+)?(?:${CONTENTS_WORD})\s*$`, "iu").test(line)
}

/** Пункт оглавления: точки, «Введение6», «1.3 Обоснование ...11», «Приложение А ...44». */
function hasTrailingPageNumber(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (/(?:\.\s*){2,}\d{1,4}\s*$/u.test(trimmed) || /…+\s*\d{1,4}\s*$/u.test(trimmed)) return true
  const end = trimmed.match(/(\d{1,4})\s*$/u)
  if (!end || !isPageNumber(end[1] || "")) return false
  if (trimmed.length > 350) return false
  if (/[\p{L}][.!?]\s+\p{L}/u.test(trimmed) && !/^приложени[ея]\s/iu.test(trimmed)) return false
  const title = trimmed.replace(/(?:[^\d\s])?\s*\d{1,4}\s*$/u, "").trim()
  if (/^глава$/iu.test(title)) return false
  if (/^(?:глава\s+)?\d+(?:\.\d+)*$/iu.test(title)) return false
  return true
}

function isContentsEntry(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return true
  return hasTrailingPageNumber(trimmed)
}

/**
 * Заголовок приложения: «Приложение А», «ПРИЛОЖЕНИЕ 1», «Приложение № 2».
 * Пункт оглавления и «приложение Microsoft Excel» сюда не входят.
 */
/** Буква приложения только прописная: «А», «Б». Строчные «к», «в», «с» — это текст работы. */
function isAppendixMarker(marker: string): boolean {
  if (/^\d{1,3}$/u.test(marker)) return true
  return /^\p{L}$/u.test(marker) && marker === marker.toUpperCase()
}

/** «Приложение» и «ПРИЛОЖЕНИЕ» — заголовок. Строчное «приложения» в предложении — нет. */
function isAppendixHeadingWord(word: string): boolean {
  const first = word[0] ?? ""
  return first !== first.toLowerCase() && first === first.toUpperCase()
}

const APPENDIX_HEADING_RE = new RegExp(
  `(приложени[ея])${SAME_LINE_SPACE}+(?:№${SAME_LINE_SPACE}*)?([\\p{L}](?![\\p{L}])|\\d{1,3}(?!\\d))`,
  "giu",
)

function isAppendixTocLine(line: string): boolean {
  const trimmed = line.trim()
  if (!hasTrailingPageNumber(trimmed)) return false
  const match = new RegExp(`^(приложени[ея])${SAME_LINE_SPACE}+`, "iu").exec(trimmed)
  return match != null && isAppendixHeadingWord(match[1] || "")
}

function isAppendixHeading(line: string): boolean {
  const trimmed = line.trim()
  if (hasTrailingPageNumber(trimmed)) return false
  const match = new RegExp(
    `^(?:\\d{1,4}${SAME_LINE_SPACE}+)?(приложени[ея])${SAME_LINE_SPACE}+(?:№${SAME_LINE_SPACE}*)?([\\p{L}](?![\\p{L}])|\\d{1,3}(?!\\d))`,
    "iu",
  ).exec(trimmed)
  return match != null && isAppendixHeadingWord(match[1] || "") && isAppendixMarker(match[2] || "")
}

const LONG_WORK_CHARS = 20_000
/** Доля текста перед списком источников, без которой приложение после него не считается концом работы. */
const MIN_BODY_SHARE_BEFORE_BIBLIOGRAPHY = 0.15

/**
 * В длинной работе приложения не занимают больше 60 % текста. «ПРИЛОЖЕНИЕ А»
 * в начале — вставка или обрывок, а не повод снять с проверки всю работу.
 */
function isTooEarlyForAppendix(text: string, index: number): boolean {
  return text.length > LONG_WORK_CHARS && index < text.length * 0.4 && !followsBibliography(text, index)
}

/** Описание источника: «– Режим доступа», «2017. – 169 с.». */
const REFERENCE_ENTRY_RE = /режим\s+доступа|(?<!\d)(?:19|20)\d{2}\.?\s*[–—-]\s*\d{1,4}\s*с\./giu
/** Разделы основной части. В настоящих приложениях их нет. */
const BODY_HEADING_RE = /(?<![\p{L}])(?:ВВЕДЕНИЕ|ЗАКЛЮЧЕНИЕ|СПИСОК\s+ИСПОЛЬЗ(?:ОВАНН|УЕМ)ЫХ\s+ИСТОЧНИКОВ)(?![\p{L}])/u

/**
 * Приложение с большим листингом может начинаться раньше 40 % текста.
 * Это настоящее приложение, если прямо перед ним идёт список источников,
 * а после него нет разделов основной части.
 */
function followsBibliography(text: string, index: number): boolean {
  // Перед настоящим списком источников идёт основная часть. Если её нет,
  // это обрывок оглавления или списка в начале файла, а не конец работы.
  if (index < text.length * MIN_BODY_SHARE_BEFORE_BIBLIOGRAPHY) return false
  const before = text.slice(Math.max(0, index - 2500), index)
  if ((before.match(REFERENCE_ENTRY_RE)?.length ?? 0) < 2) return false
  return !BODY_HEADING_RE.test(text.slice(index))
}

function stripContentsAndAppendix(text: string): string {
  const lines = text.split(/\r?\n/)
  const result: string[] = []
  let inContents = false
  let inAppendix = false
  let offset = 0

  for (const line of lines) {
    const lineStart = offset
    offset += line.length + 1
    if (inAppendix) continue

    if (!inContents && isAppendixTocLine(line)) continue

    if (!inContents && isAppendixHeading(line) && !isTooEarlyForAppendix(text, lineStart)) {
      inAppendix = true
      continue
    }

    if (isContentsHeading(line)) {
      inContents = true
      continue
    }

    if (inContents) {
      if (isContentsEntry(line)) continue
      inContents = false
    }

    result.push(line)
  }

  return result.join("\n")
}

/** Содержание одной полосой: «СОДЕРЖА Н ИЕ», группы точек и «Введение3». */
function stripFlatContentsBlock(text: string): string {
  const headingRe = new RegExp(String.raw`(^|[^\p{L}\p{N}])(?:${CONTENTS_WORD})(?![\p{L}])`, "giu")
  let result = ""
  let cursor = 0
  for (const match of text.matchAll(headingRe)) {
    if (match.index == null) continue
    const prefixLen = match[1]?.length ?? 0
    const wordAt = match.index + prefixLen
    if (wordAt < cursor) continue
    const headingEnd = match.index + match[0].length
    const parsed = consumeFlatContentsEntries(text, headingEnd)
    // Разбор пунктов останавливается на первом непонятом пункте («…требований. ……… 26»).
    // Дальше оглавление идёт цепочкой отточий с номерами страниц — снимаем её целиком.
    const end = extendTocChain(text, parsed ?? headingEnd)
    if (end === headingEnd) continue
    result += text.slice(cursor, expandHeadingCut(text, wordAt))
    cursor = end
  }
  result += text.slice(cursor)
  return result
}

/** Наибольшее расстояние между пунктами оглавления: длинное название пункта. */
const TOC_ENTRY_GAP = 350

/** Конец цепочки «название ...... 12 название ...... 15»: пункты идут не дальше TOC_ENTRY_GAP друг от друга. */
function extendTocChain(text: string, from: number): number {
  const re = new RegExp(TOC_LEADER_NEAR_RE.source, "gu")
  let pos = from
  for (;;) {
    re.lastIndex = pos
    const m = re.exec(text)
    if (!m || m.index - pos > TOC_ENTRY_GAP) return pos
    pos = m.index + m[0].length
  }
}

/**
 * Остаток оглавления без заголовка: заголовок «Содержание» уже снят построчно,
 * а пункты стоят одной строкой. Три и больше пункта с отточиями подряд в начале работы.
 */
function stripTocRuns(text: string): string {
  const re = new RegExp(TOC_LEADER_NEAR_RE.source, "gu")
  const limit = text.length > LONG_WORK_CHARS ? text.length * 0.35 : text.length
  let result = ""
  let cursor = 0
  for (let m = re.exec(text); m && m.index < limit; m = re.exec(text)) {
    const firstEnd = m.index + m[0].length
    const end = extendTocChain(text, firstEnd)
    re.lastIndex = Math.max(end, firstEnd)
    let entries = 1
    for (const _ of text.slice(firstEnd, end).matchAll(new RegExp(TOC_LEADER_NEAR_RE.source, "gu"))) entries++
    if (entries < 3) continue
    // Начало первого пункта: начало строки, но не дальше одного названия пункта.
    let from = Math.max(cursor, text.lastIndexOf("\n", m.index) + 1, m.index - TOC_ENTRY_GAP)
    while (from < m.index && !/\s/u.test(text[from - 1] ?? " ")) from++
    result += text.slice(cursor, from)
    cursor = end
  }
  return result + text.slice(cursor)
}

function expandHeadingCut(text: string, wordAt: number): number {
  let i = wordAt
  while (i > 0 && new RegExp(SAME_LINE_SPACE, "u").test(text[i - 1])) i--
  let j = i
  while (j > 0 && /\d/u.test(text[j - 1])) j--
  if (j < i && i - j <= 4 && (j === 0 || new RegExp(SAME_LINE_SPACE, "u").test(text[j - 1]))) return j
  return wordAt
}

function consumeFlatContentsEntries(text: string, from: number): number | null {
  let i = from
  let found = false
  while (i < text.length) {
    let j = i
    while (j < text.length && /\s/u.test(text[j])) j++
    if (j >= text.length) break
    const next = matchOneFlatEntry(text, j)
    if (next == null) break
    i = next
    found = true
  }
  return found ? i : null
}

function isPageNumber(value: string): boolean {
  return /^\d{1,4}$/u.test(value) && !/^(?:19|20)\d{2}$/u.test(value)
}

function readDotLeader(text: string, from: number): { end: number; dots: number } | null {
  let p = from
  let dots = 0
  while (p < text.length) {
    const ch = text[p]
    if (ch === "." || ch === "…") {
      dots++
      p++
      continue
    }
    if (dots > 0 && new RegExp(SAME_LINE_SPACE, "u").test(ch)) {
      let q = p
      while (q < text.length && new RegExp(SAME_LINE_SPACE, "u").test(text[q])) q++
      if (q < text.length && (text[q] === "." || text[q] === "…")) {
        p = q
        continue
      }
    }
    break
  }
  if (dots < 2) return null
  return { end: p, dots }
}

function matchOneFlatEntry(text: string, start: number): number | null {
  if (start >= text.length || !/[\p{L}\p{N}]/u.test(text[start])) return null
  const windowEnd = Math.min(text.length, start + 900)
  let leaderEnd: number | null = null
  for (let k = start + 1; k < windowEnd; k++) {
    const ch = text[k]
    if (ch !== "." && ch !== "…") continue
    const leader = readDotLeader(text, k)
    if (!leader) continue
    let r = leader.end
    while (r < text.length && new RegExp(SAME_LINE_SPACE, "u").test(text[r])) r++
    const page = /^(\d{1,4})(?![\p{L}\p{N}])/u.exec(text.slice(r))
    if (!page || !isPageNumber(page[1])) continue
    const title = text.slice(start, k)
    if (title.length > 300 || /[\p{L}][.!?]\s/u.test(title)) break
    leaderEnd = r + page[1].length
    break
  }

  const slice = text.slice(start, start + 80)
  const glued = /^[\p{L}]{2,}\d{1,4}(?![\p{L}\p{N}])/u.exec(slice)
  const gluedEnd = glued && isPageNumber(glued[0].match(/\d{1,4}$/u)?.[0] || "") ? start + glued[0].length : null
  const spaced = /^[\p{L}\d][^\n]{0,70}?\s(\d{1,4})(?![\p{L}\p{N}])/u.exec(slice)
  let spacedEnd: number | null = null
  if (spaced && isPageNumber(spaced[1]) && !/[\p{L}][.!?…]\s/u.test(spaced[0]) && !/(?:\.\s*){4,}/u.test(spaced[0])) {
    const title = spaced[0].replace(/\s\d{1,4}$/u, "").trim()
    if (!/^глава$/iu.test(title) && !/^(?:глава\s+)?\d+(?:\.\d+)*$/iu.test(title)) {
      spacedEnd = start + spaced[0].length
    }
  }
  const shortEnd = gluedEnd ?? spacedEnd
  if (shortEnd != null && (leaderEnd == null || shortEnd < leaderEnd)) return shortEnd
  return leaderEnd
}

/** Отточие и номер страницы: «....... 80», «. . . . 12», «………97». */
const TOC_LEADER_NEAR_RE = /(?:\.[^\S\n]*){4,}\d{1,4}(?!\d)|…{2,}[^\S\n]*\.?[^\S\n]*\d{1,4}(?!\d)/u

function countTocLeaders(text: string): number {
  return text.match(new RegExp(TOC_LEADER_NEAR_RE.source, "gu"))?.length ?? 0
}

/**
 * Первое настоящее приложение и всё после него: несколько приложений, листинги и код.
 * Номер страницы перед заголовком («151 ПРИЛОЖЕНИЕ Б») тоже относится к приложению,
 * но только на той же строке. «приложения» в конце страницы и номер 63 на следующей — это не заголовок.
 * Пункт оглавления «Приложение А .... 25» и «приложение Microsoft Excel» не подходят.
 */
function stripInlineAppendix(text: string): string {
  APPENDIX_HEADING_RE.lastIndex = 0
  for (const match of text.matchAll(APPENDIX_HEADING_RE)) {
    if (match.index == null || !isAppendixHeadingWord(match[1] || "") || !isAppendixMarker(match[2] || "")) continue
    const prev = match.index > 0 ? text[match.index - 1] : ""
    if (prev && /[\p{L}\p{N}_]/u.test(prev)) continue
    const after = text.slice(match.index + match[0].length)
    if (/^[^\S\n]*[\.…]{2,}/u.test(after)) continue
    // «ПРИЛОЖЕНИЯ 1.1 Описание…» — номер раздела после слова, а не приложение.
    if (/^\d/u.test(match[2] || "") && /^\.\d/u.test(after)) continue
    // Пункт оглавления, когда PDF дал всю страницу одной строкой:
    // «Приложение А (обязательное) Отчет о проверке ....... 80».
    if (TOC_LEADER_NEAR_RE.test(after.slice(0, 250).split("\n", 1)[0] || "")) continue
    if (isTooEarlyForAppendix(text, match.index)) continue
    // Внутри оглавления: рядом несколько отточий с номерами страниц.
    if (countTocLeaders(text.slice(Math.max(0, match.index - 800), match.index + 800)) >= 2) continue
    const lineEnd = text.indexOf("\n", match.index)
    const line = text.slice(match.index, lineEnd === -1 ? text.length : lineEnd)
    if (hasTrailingPageNumber(line)) continue
    return text.slice(0, pageNumberBefore(text, match.index)).trim()
  }
  return text
}

function pageNumberBefore(text: string, index: number): number {
  const sameLineSpace = new RegExp(SAME_LINE_SPACE, "u")
  let i = index
  while (i > 0 && sameLineSpace.test(text[i - 1])) i--
  let j = i
  while (j > 0 && /\d/u.test(text[j - 1])) j--
  const digits = text.slice(j, i)
  if (j < i && digits.length <= 4 && isPageNumber(digits) && (j === 0 || sameLineSpace.test(text[j - 1]))) return j
  return index
}

/**
 * Заголовок списка источников: «СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ», «Список использованной
 * литературы», «Список литературы», «Библиографический список», «ЛИТЕРАТУРА».
 * Слова могут быть разорваны переводом строки, PDF иногда так делает.
 */
const BIBLIOGRAPHY_HEADING_RE =
  /(?<![\p{L}\p{N}])(список\s+(?:использ(?:ованн?|уем)(?:ых|ой)\s+)?(?:источников|литературы)|библиографический\s+список|литература)(?![\p{L}])/giu

/** После заголовка идёт описание источника: год, «Режим доступа», URL, «С. 15». */
const BIBLIOGRAPHY_ENTRY_RE =
  /(?<!\d)(?:19|20)\d{2}(?!\d)|режим\s+доступа|(?<![\p{L}])url(?![\p{L}])|https?:\/\/|www\.|(?<![\p{L}])с\.\s*\d/iu

function isUpperCaseWord(word: string): boolean {
  return word === word.toUpperCase() && word !== word.toLowerCase()
}

/** Перед заголовком на той же строке ничего нет, кроме номера страницы. */
function startsLine(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1
  return /^[^\S\n]*(?:\d{1,4}[^\S\n]+)?$/u.test(text.slice(lineStart, index))
}

/**
 * Список использованных источников и всё после него до конца текста.
 * Приложения к этому моменту уже срезаны, поэтому список стоит в конце работы.
 * Ссылки в тексте вида [1] не трогаются.
 * Пропускаются: пункт оглавления («Список использованных источников ..... 78»),
 * упоминание в предложении («приведены в списке литературы», строчными посреди строки),
 * заголовок в первой половине длинной работы и заголовок, после которого нет описаний источников.
 */
export function stripBibliography(text: string): string {
  let cutAt = -1
  for (const match of text.matchAll(BIBLIOGRAPHY_HEADING_RE)) {
    if (match.index == null) continue
    const heading = match[1] || ""
    const upper = isUpperCaseWord(heading)
    const atLineStart = startsLine(text, match.index)
    const capitalized = heading[0] !== heading[0]?.toLowerCase()
    // «ЛИТЕРАТУРА» одним словом — только прописными и в начале строки.
    if (/^литература$/iu.test(heading) ? !(upper && atLineStart) : !(upper || (capitalized && atLineStart))) continue
    if (text.length > LONG_WORK_CHARS && match.index < text.length * 0.5) continue
    const after = text.slice(match.index + match[0].length)
    const restOfLine = after.split("\n", 1)[0] || ""
    if (TOC_LEADER_NEAR_RE.test(restOfLine.slice(0, 250))) continue
    if (/^[^\S\n]*[\.…]{2,}/u.test(after) || /^[^\S\n]*\d{1,4}[^\S\n]*$/u.test(restOfLine)) continue
    if (countTocLeaders(text.slice(Math.max(0, match.index - 800), match.index + 800)) >= 2) continue
    // Пустой заголовок в конце черновика («процентовки») тоже убираем.
    if (!BIBLIOGRAPHY_ENTRY_RE.test(after.slice(0, 600)) && after.trim().length > 0) continue
    cutAt = match.index
  }
  if (cutAt < 0) return text
  return text.slice(0, pageNumberBefore(text, cutAt)).trim()
}

/**
 * Удаление служебных частей перед проверкой: титул, содержание, приложения,
 * список использованных источников, подписи рисунков и таблиц.
 * Главы, введение, ход работы, вывод и заключение остаются. Ссылки вида [1] остаются.
 */
function cutSections(rawText: string): string | null {
  const withoutTitle = stripTitleBlock(rawText)
  const withoutSections = stripBibliography(
    stripInlineAppendix(stripTocRuns(stripFlatContentsBlock(stripContentsAndAppendix(withoutTitle)))),
  )
  const joined = stripFigureReferences(withoutSections).trim()
  if (joined.length < 50) return null
  return joined
}

export function stripNonContentSections(rawText: string): string {
  return canonicalizeForStorage(cutSections(rawText) ?? rawText)
}

/**
 * Общая правка PDF и Word уже после обрезки разделов.
 * Перенос «рас- пространения» склеивается. «научно- и» не склеивается.
 * Номер страницы в начале страницы PDF убирается. Обрезка разделов от этого не меняется.
 */
const WRAP_STOP_WORDS = new Set(
  "а и о у в к с я но по на не от до за из об со ко во ну да же ли бы то для при что как так его все уже или под над без про чем это эта эти тот год лет она они оно мы вы ты два три раз час дня".split(" "),
)

/** «Характеристик\\nа» и «Альтернат\\nива» — слово разорвано переносом строки PDF. «и далее» не склеивается. */
function glueWrappedFragments(text: string): string {
  return text.replace(/(\p{L}{4,})[ \t]*\n[ \t]*(\p{L}{1,3})(?=$|[\s\p{P}])/gu, (all, prev: string, next: string) => {
    if (!/^\p{Ll}+$/u.test(next)) return all
    const low = next.toLowerCase()
    const endingA = low === "а" && prev.length >= 8 && next.length === 1
    if (WRAP_STOP_WORDS.has(low) && !endingA) return all
    return prev + next
  })
}

export function polishLayout(text: string): string {
  return glueWrappedFragments(text)
    .replace(/(?<=\p{L})-\s+(?=\p{Ll}{3,})/gu, "")
    // Подпись рисунка, у которой номер перенесён на следующую строку.
    .replace(
      /(^|\s)(?:представлен[аыо]?|показан[аыо]?|приведен[аыо]?|изображен[аыо]?|отображен[аыо]?|расположен[аыо]?)(?:[^\S\n]+|\n)(?:на|в)[^\S\n]+(?:рисунк[еа]|рис\.?|таблиц[еа]|табл\.?)[^\S\n]*№?[^\S\n]*\d+(?:\.\d+)?\.?/giu,
      "$1",
    )
    // Номер страницы стоит в начале длинной строки PDF. Короткий заголовок «3 Основные» не трогаем.
    .replace(/(^|\n)(?:[ \t]*\d{1,3}(?=[ \t]))+(?=[^\n]{80})/gu, "$1")
}

/**
 * Нормализация текста для проверки на плагиат.
 * PDF и Word после этой функции должны давать один и тот же канонический текст.
 */
export function normalizeContentForCheck(text: string): string {
  const cut = cutSections(text)
  return canonicalizeForStorage(polishLayout(cut ?? text))
}

// =============================================================================
// SHINGLING
// =============================================================================

export function createShingles(text: string, k = 5): Set<string> {
  const processed = preprocessText(text)

  if (processed.length < k) {
    return new Set([processed])
  }

  const shingles = new Set<string>()
  for (let i = 0; i <= processed.length - k; i++) {
    shingles.add(processed.slice(i, i + k))
  }

  return shingles
}

export function createWordShingles(text: string, k = 3): Set<string> {
  const processed = preprocessText(text)
  const words = processed.split(" ").filter((w) => w.length > 0)

  if (words.length < k) {
    return new Set([words.join(" ")])
  }

  const shingles = new Set<string>()
  for (let i = 0; i <= words.length - k; i++) {
    shingles.add(words.slice(i, i + k).join(" "))
  }

  return shingles
}

// =============================================================================
// MINHASH
// =============================================================================

export class MinHash {
  private numHashes: number
  private hashParams: Array<{ a: number; b: number }>
  private maxHash: number = 2 ** 31 - 1
  private prime = 2147483647

  constructor(numHashes = 128, seed = 42) {
    this.numHashes = numHashes
    this.hashParams = []

    // Deterministic random based on seed
    let state = seed
    const random = () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      return state / 0x7fffffff
    }

    for (let i = 0; i < numHashes; i++) {
      this.hashParams.push({
        a: Math.floor(random() * this.maxHash) + 1,
        b: Math.floor(random() * this.maxHash),
      })
    }
  }

  private hashShingle(shingle: string): number {
    return simpleHash(shingle)
  }

  computeSignature(shingles: Set<string>): number[] {
    if (shingles.size === 0) {
      return new Array(this.numHashes).fill(this.maxHash)
    }

    const signature = new Array(this.numHashes).fill(this.maxHash)

    for (const shingle of shingles) {
      const shingleHash = this.hashShingle(shingle)

      for (let i = 0; i < this.numHashes; i++) {
        const { a, b } = this.hashParams[i]
        const hashValue = Math.abs((a * shingleHash + b) % this.prime)
        signature[i] = Math.min(signature[i], hashValue)
      }
    }

    return signature
  }

  estimateSimilarity(sig1: number[], sig2: number[]): number {
    if (sig1.length !== sig2.length) {
      throw new Error("Signatures must have same length")
    }

    let matches = 0
    for (let i = 0; i < sig1.length; i++) {
      if (sig1[i] === sig2[i]) matches++
    }

    return matches / sig1.length
  }
}

// Function to compare MinHash signatures
export function compareMinHashSignatures(sig1: number[], sig2: number[]): number {
  if (sig1.length !== sig2.length) {
    throw new Error("Signatures must have same length")
  }

  let matches = 0
  for (let i = 0; i < sig1.length; i++) {
    if (sig1[i] === sig2[i]) matches++
  }

  return matches / sig1.length
}

// =============================================================================
// LSH (Locality-Sensitive Hashing)
// =============================================================================

export class LSH {
  private numBands: number
  private rowsPerBand: number

  constructor(numBands = 16, rowsPerBand = 8) {
    this.numBands = numBands
    this.rowsPerBand = rowsPerBand
  }

  private hashBand(band: number[]): string {
    return band.join(",")
  }

  getBuckets(signature: number[]): Array<{ bandId: number; hash: string }> {
    const buckets: Array<{ bandId: number; hash: string }> = []

    for (let bandId = 0; bandId < this.numBands; bandId++) {
      const start = bandId * this.rowsPerBand
      const end = start + this.rowsPerBand
      const band = signature.slice(start, end)

      buckets.push({
        bandId,
        hash: this.hashBand(band),
      })
    }

    return buckets
  }
}

// =============================================================================
// SIMILARITY METRICS
// =============================================================================

export function jaccardSimilarity(set1: Set<string>, set2: Set<string>): number {
  if (set1.size === 0 || set2.size === 0) return 0

  let intersection = 0
  for (const item of set1) {
    if (set2.has(item)) intersection++
  }

  const union = set1.size + set2.size - intersection
  return union > 0 ? intersection / union : 0
}

export function cosineSimilarity(set1: Set<string>, set2: Set<string>): number {
  if (set1.size === 0 || set2.size === 0) return 0

  let intersection = 0
  for (const item of set1) {
    if (set2.has(item)) intersection++
  }

  return intersection / (Math.sqrt(set1.size) * Math.sqrt(set2.size))
}

// =============================================================================
// FRAGMENT MATCHING
// =============================================================================

export interface MatchingFragment {
  text: string
  positionDoc1: number
  positionDoc2: number
  wordCount: number
}

const WEAK_FRAGMENT_WORDS = new Set(
  "и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему когда даже ну ли если уже или ни быть был до вас вам ведь там потом себя может они тут где есть надо для мы тебя их чем была сам без чего раз тоже себе под будет тогда кто этот того потому этого какой ним здесь этом один мой тем чтобы нее были куда всех при об хотя тот через эти нас про всего них эту это той им более также наличии отсутствии".split(
    " ",
  ),
)

/** Цифры и одни служебные слова не считаются заимствованным фрагментом. */
function isWeakFragment(text: string): boolean {
  const words = text.split(" ").filter(Boolean)
  if (words.length === 0 || words.every((word) => /^\d+$/.test(word))) return true
  const content = words.filter((word) => word.length >= 4 && !/^\d+$/.test(word) && !WEAK_FRAGMENT_WORDS.has(word))
  return content.length < 3
}

export function findMatchingFragments(text1: string, text2: string, minWords = 5): MatchingFragment[] {
  const words1 = preprocessText(text1)
    .split(" ")
    .filter((w) => w.length > 0)
  const words2 = preprocessText(text2)
    .split(" ")
    .filter((w) => w.length > 0)
  const text2Str = words2.join(" ")

  const matches: MatchingFragment[] = []
  const usedPositions = new Set<number>()

  for (let i = 0; i <= words1.length - minWords; i++) {
    if (usedPositions.has(i)) continue

    let matchEnd = i + minWords

    while (matchEnd <= words1.length) {
      const fragment = words1.slice(i, matchEnd).join(" ")
      if (text2Str.includes(fragment)) {
        matchEnd++
      } else {
        break
      }
    }
    matchEnd--

    if (matchEnd > i + minWords - 1) {
      const matchedText = words1.slice(i, matchEnd).join(" ")
      if (isLikelyBoilerplateText(matchedText) || isWeakFragment(matchedText)) {
        continue
      }
      const posInText2 = text2Str.indexOf(matchedText)

      matches.push({
        text: matchedText,
        positionDoc1: i,
        positionDoc2: posInText2,
        wordCount: matchEnd - i,
      })

      for (let j = i; j < matchEnd; j++) {
        usedPositions.add(j)
      }
    }
  }

  return matches.sort((a, b) => b.wordCount - a.wordCount)
}
