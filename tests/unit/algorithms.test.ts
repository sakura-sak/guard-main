import { describe, expect, it } from "vitest"
import {
  MinHash,
  compareMinHashSignatures,
  createShingles,
  createWordShingles,
  findMatchingFragments,
  jaccardSimilarity,
  normalizeContentForCheck,
  preprocessText,
} from "@/lib/plagiarism/algorithms"

describe("plagiarism algorithms", () => {
  it("preprocesses text to lowercase without punctuation", () => {
    expect(preprocessText("Привет, Мир!")).toBe("привет мир")
  })

  it("drops a contents heading and keeps the document body", () => {
    const body = "Введение. Основной текст лабораторной работы про алгоритмы и структуры данных."
    const normalized = normalizeContentForCheck(`${body}\nСодержание\n`)
    expect(normalized).toContain("Основной текст")
    expect(normalized.split("\n").some((line) => /^\s*содержание\s*$/i.test(line))).toBe(false)
  })

  it("returns the original text when cleanup would leave fewer than 50 characters", () => {
    expect(normalizeContentForCheck("короткий текст")).toBe("короткий текст")
  })

  it("stores the same canonical text for a Word-like and a PDF-like extract", () => {
    const body =
      "Цель работы Изучить методы получения вероятностного описания параметра по результатам его экспериментального наблюдения и проверить гипотезу."
    const cover = [
      "Министерство образования Республики Беларусь",
      "Учреждение образования «БГУИР»",
      "Кафедра информационных технологий",
      "Выполнил студент гр. 418302 Иванов И.И.",
      "Проверил Петров П.П.",
      "Минск 2026",
    ]
    const fromDocx = [...cover, body].join("\n\n")
    const fromPdf = `${cover.join(" ")} ${body}`
    expect(normalizeContentForCheck(fromDocx)).toBe(normalizeContentForCheck(fromPdf))
    expect(normalizeContentForCheck(fromDocx)).toBe(body)
  })

  it("drops a BSUIR title page but keeps the body", () => {
    const body =
      "Цель работы Изучить методы получения вероятностного описания параметра по результатам его экспериментального наблюдения и проверить гипотезу."
    const raw = [
      "Министерство образования Республики Беларусь",
      "Учреждение образования «БГУИР»",
      "Кафедра информационных технологий",
      "Выполнили студент гр. 418302 Чугунов Т.М.",
      "Проверил Крез К.С.",
      "Минск 2026",
      body,
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Цель работы")
    expect(normalized).not.toMatch(/выполнил/i)
    expect(normalized).not.toMatch(/проверил/i)
    expect(normalized).not.toMatch(/минск/i)
  })

  it("drops table-of-contents lines including an appendix entry", () => {
    const body =
      "Цель работы Изучить методы получения вероятностного описания параметра и проверить гипотезу о законе распределения."
    const raw = [
      body,
      "Содержание",
      "Введение ........ 3",
      "Приложение А .... 25",
      "Ход работы состоит в генерации выборки и проверке гипотезы критерием Пирсона.",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Цель работы")
    expect(normalized).toContain("Ход работы")
    expect(normalized).not.toMatch(/введение\s+\.{2,}/i)
    expect(normalized).not.toMatch(/приложение а/i)
  })

  it("cuts a real appendix and keeps an excel mention", () => {
    const body = "Ход работы. ".repeat(40) + "Используя приложение Microsoft Excel, сгенерировать выборку."
    const raw = `${body}\nПриложение А\nЛистинг программы который не должен участвовать в проверке оригинальности.`
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("приложение Microsoft Excel")
    expect(normalized).not.toContain("Листинг программы")
  })

  it("keeps the coursework body when the contents misspells the heading and lists appendices", () => {
    const raw = [
      "Министерство образования Республики Беларусь",
      "Учреждение образования БГУИР",
      "Минск 2024",
      "РЕФЕРАТ",
      "Пояснительная записка 63 с., 30 рис., 4 чертежа, 10 источников, 4 приложения",
      "Цель проектирования: сокращение времени на обновление информации о ремонте цифровой техники.",
      "СОДЕРАЖАНИЕ",
      "Введение6",
      "1Анализ исходных данных на курсовое проектирование7",
      "1.3Обоснование и описание выбора языка программирования, средств разработки, используемых технологий и сторонних библиотек11",
      "Заключение42",
      "Список используемых источников43",
      "Этот абзац вставлен внутрь содержания и должен остаться в тексте проверки целиком.",
      "Приложение А (обязательное) Отчет о проверке на заимствования в системе «Антиплагиат»44",
      "Приложение Б (обязательное) Листинги программного кода45",
      "ВВЕДЕНИЕ",
      "В этом курсовом проекте будет спроектировано программное средство для сервис-центра по ремонту цифровой техники.",
      "АНАЛИЗ ИСХОДНЫХ ДАННЫХ",
      "В рамках данной курсовой работы рассматривается учет клиентов, заказов и запчастей сервис-центра.",
      "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ",
      "[1] METANIT.COM Введение в Java FX https://metanit.com/java/javafx/1.1.php.",
      "ПРИЛОЖЕНИЕ А",
      "(обязательное)",
      "public class Main extends Application { private Connection connection; }",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("РЕФЕРАТ")
    expect(normalized).toContain("Цель проектирования")
    expect(normalized).toContain("Этот абзац вставлен")
    expect(normalized).toContain("В этом курсовом проекте")
    expect(normalized).toContain("учет клиентов")
    expect(normalized).not.toContain("METANIT")
    expect(normalized).not.toMatch(/содеражание/i)
    expect(normalized).not.toMatch(/введение6/i)
    expect(normalized).not.toMatch(/антиплагиат»44/i)
    expect(normalized).not.toContain("class Main")
  })

  it("keeps prose about the application and cuts only a real appendix heading", () => {
    const raw = [
      "Готовность приложения к эксплуатации подтверждена испытаниями и покрытием тестов.",
      "Стабильность работы приложения в условиях реальной нагрузки сохраняется до сдачи.",
      "Заключение. Цели курсового проекта достигнуты, система готова к внедрению в магазине.",
      "ПРИЛОЖЕНИЕ А",
      "(обязательное)",
      "Текст программы public class SupplyController { return ResponseEntity.ok(dto); }",
      "ПРИЛОЖЕНИЕ Б",
      "CREATE TABLE brands( id BIGSERIAL PRIMARY KEY );",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("приложения к эксплуатации")
    expect(normalized).toContain("приложения в условиях")
    expect(normalized).toContain("Цели курсового проекта")
    expect(normalized).not.toContain("SupplyController")
    expect(normalized).not.toContain("CREATE TABLE")
  })

  it("cuts every appendix from the first heading, including later listings and a page number", () => {
    const body = "В курсовом проекте описаны поставки, роли пользователей и структура таблиц базы."
    const raw = [
      body,
      "ПРИЛОЖЕНИЕ А (обязательное) Отчет о проверке на заимствования в системе «Антиплагиат» Рисунок А.1 – Результаты проверки на оригинальность",
      "84 ПРИЛОЖЕНИЕ Б (обязательное) Листинг кода алгоритмов @RestController @RequestMapping(\"/supplies\") public class SupplyController { private final SupplyService supplyService; }",
      "90 ПРИЛОЖЕНИЕ В ( обязательно е ) Листинг скрипта генерации базы данных CREATE TABLE brands( id BIGSERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL UNIQUE);",
      "92 ПРИЛОЖЕНИЕ Г ( обязательное ) Ведомость документов курсового проекта",
    ].join(" ")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("структура таблиц базы")
    expect(normalized).not.toMatch(/приложение/i)
    expect(normalized).not.toContain("SupplyController")
    expect(normalized).not.toContain("CREATE TABLE")
    expect(normalized).not.toContain("Ведомость документов")
  })

  it("skips appendix entries of a flat one-line PDF contents page and section headings like ПРИЛОЖЕНИЯ 1.1", () => {
    const toc =
      "СОДЕРЖАНИЕ Введение ................................ 6 1 Анализ области применения ................ 8 " +
      "Список использованных источников ................................ .   78  Приложение   А   (обязательное)   " +
      "Отчет о проверке на заимствования в системе «Антиплагиат»   ................................ ......   80  " +
      "Приложение   Б   (обязательное)   Листинг кода алгоритмов   ................................ ............   81  " +
      "Ведомость курсового проекта ………………………………………………….97"
    const raw = [
      toc,
      "",
      "6  ВВЕДЕНИЕ  Сегмент рынка вторичной недвижимости представляет собой перспективное направление.",
      "",
      "8  1   АНАЛИЗ   ОБЛАСТИ ПРИМЕНЕНИЯ ПРОГРАММНОГО  ПРИЛОЖЕНИЯ  1.1.   Описание   предметной области  Программное средство для автоматизации продажи.",
      "",
      "37  3   РАЗРБОТКА ПРОГРАММНОГО ПРИЛОЖЕНИЯ  3.1   Проектирование   интерфейса пользователя веб-сайта.",
      "",
      "80  ПРИЛОЖЕНИЕ А  (обязательное)  Отчет о проверке   на заимствования в системе «Антиплагиат»  Рисунок А.1   –   Проверка на заимствования в системе «Антиплагиат»",
      "",
      "81  ПРИЛОЖЕНИЕ Б  (обязательное)  Листинг кода  public String admin(@RequestParam(name=\"title\") String title) {}",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Сегмент рынка вторичной недвижимости")
    expect(normalized).toContain("Описание предметной области")
    expect(normalized).toContain("Проектирование")
    expect(normalized).not.toContain("public String admin")
    expect(normalized).not.toContain("Рисунок А.1")
  })

  it("removes a title page that ends with a student signature or a split «Мин ск 2023»", () => {
    const signed = [
      "Министерство образования Республики Беларусь",
      "Учреждение образования «Белорусский государственный университет информатики и радиоэлектроники»",
      "ПОЯСНИТЕЛЬНАЯ ЗАПИСКА к курсовому проекту на тему «База данных для доставки еды»",
      "Курсовой проект представлен на проверку 04.06.2024",
      "(подпись студента)",
      "РЕФЕРАТ",
      "Цель проектирования: разработка веб-приложения для заказа еды и управления заказами.",
    ].join("\n")
    expect(normalizeContentForCheck(signed)).not.toMatch(/министерство|пояснительная записка/i)
    expect(normalizeContentForCheck(signed)).toContain("Цель проектирования")
    const pdf =
      "Министерство образования Республики Беларусь Учреждение образования «БГУИР» Кафедра ПИКС " +
      "ПОЯСНИТЕЛЬНАЯ ЗАПИСКА к курсовой работе Выполнил студент группы 013832 Мин ск 2023\n\n" +
      "1 РЕФЕРАТ Веб-сервис для учета финансовой деятельности физического лица на Django."
    expect(normalizeContentForCheck(pdf)).not.toMatch(/министерство|выполнил/i)
    expect(normalizeContentForCheck(pdf)).toContain("Веб-сервис для учета")
  })

  it("removes the whole flat PDF contents even after an entry the parser does not understand", () => {
    const raw =
      "Реферат описывает систему инвентаризации оборудования предприятия.\n\n" +
      "3 СОДЕРЖАНИЕ Введение ................................ 4 1 Анализ предметной области ........ 5 " +
      "2.2 Анализ требований к программному средству. Специфика функциональных требований ................ 14 " +
      "2.3 Постановка задачи на разработку программного средства .................. 28 " +
      "3 Проектирование и разработка программного средства ................ 30 Заключение ................ 67\n\n" +
      "4 ВВЕДЕНИЕ Целью данного курсового проекта является разработка системы инвентаризации."
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Целью данного курсового проекта")
    expect(normalized).not.toContain("Постановка задачи на разработку")
    expect(normalized).not.toMatch(/\.{4,}/)
  })

  it("cuts an early appendix with a long listing when it follows the bibliography", () => {
    const body = "Глава описывает автомат по продаже билетов, его меню, проверки ввода и работу с файлами. ".repeat(40)
    const raw = [
      body,
      "ЗАКЛЮЧЕНИЕ",
      "Программа автоматизирует работу администратора.",
      "СПИСОК ИСПОЛЬЗУЕМЫХ ИСТОЧНИКОВ",
      "1. Навроцкий, А. А. Основы алгоритмизации / А. А. Навроцкий. - Минск: БГУИР, 2014. - 160 с.",
      "2. Документация по Visual Studio [Электронный ресурс]. - Режим доступа: https://docs.microsoft.com.",
      "ПРИЛОЖЕНИЕ А",
      "(обязательное)",
      "#include <iostream> int main() { std::cout << ticket.price; return 0; } ".repeat(150),
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Программа автоматизирует работу администратора")
    expect(normalized).not.toContain("#include")
    expect(normalized).not.toContain("Навроцкий")
  })

  it("keeps a long work when a shuffled contents block mixes references with an appendix line at the start", () => {
    const body = "Менеджер авторизован в системе и имеет права для удаления объектов недвижимости из каталога. ".repeat(300)
    const raw = [
      "Оценивать сотрудников [Электронный ресурс]. – Режим доступа: https://example.by/a. – Дата доступа: 01.03.2023.",
      "Пошаговая инструкция [Электронный ресурс]. – Режим доступа: https://example.by/b. – Дата доступа: 22.02.2023.",
      "ПРИЛОЖЕНИЕ А (обязательное) о Отчет проверке",
      body,
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized.length).toBeGreaterThan(body.length * 0.9)
  })

  it("removes the bibliography but keeps [1]-style citations in the text", () => {
    const raw = [
      "СОДЕРЖАНИЕ",
      "Введение ....................... 3",
      "Список использованных источников ....................... 25",
      "",
      "ВВЕДЕНИЕ",
      "Архитектура описана в работе [1], а методы тестирования приведены в списке литературы в конце записки.",
      "ЗАКЛЮЧЕНИЕ",
      "В ходе работы создано программное средство для учёта заказов [2].",
      "",
      "25",
      "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ",
      "[1] Фаулер, М. Архитектура корпоративных программных приложений / М. Фаулер. – М. : Вильямс, 2006. – 544 с.",
      "[2] Spring Boot [Электронный ресурс]. – Режим доступа : https://spring.io. – Дата доступа : 01.03.2023.",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("описана в работе [1]")
    expect(normalized).toContain("приведены в списке литературы")
    expect(normalized).toContain("учёта заказов [2]")
    expect(normalized).not.toContain("Фаулер")
    expect(normalized).not.toContain("spring.io")
    expect(normalized).not.toMatch(/СПИСОК ИСПОЛЬЗОВАННЫХ/)
  })

  it("removes the bibliography of a flat PDF page and keeps text without one", () => {
    const pdf =
      "Заключение. Программное средство внедрено в работу отдела продаж и сокращает время обработки заявок.\n\n" +
      "78  СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ  [1] Иванов, И. И. Базы данных / И. И. Иванов. – Минск : БГУИР, 2020. – 120 с."
    expect(normalizeContentForCheck(pdf)).toContain("сокращает время обработки заявок")
    expect(normalizeContentForCheck(pdf)).not.toContain("Иванов")
    const plain =
      "Литература по теме обширна, но в работе использованы только собственные измерения 2023 года и выводы автора."
    expect(normalizeContentForCheck(plain)).toBe(plain)
  })

  it("does not drop a long work because of an appendix heading inserted near its start", () => {
    const para = "Глава описывает архитектуру программного средства, модули, данные и порядок их взаимодействия. "
    const raw = [
      para.repeat(20),
      "ПРИЛОЖЕНИЕ А",
      "(обязательное)",
      para.repeat(200) + "Заключение подводит итоги работы.",
      "ПРИЛОЖЕНИЕ Б",
      "public class Listing {}",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Заключение подводит итоги работы")
    expect(normalized).not.toContain("public class Listing")
  })

  it("keeps the chapter after a caption word приложения when the next page starts with its number", () => {
    const raw = [
      "Диаграмма системного контекста является отправной точкой для документирования программной системы.",
      "Контекстный уровень представления программного приложения",
      "",
      "63 На контейнерном уровне помимо пользователей представлены база данных PostgreSQL и контейнер программного приложения Антиплагиат.",
      "Затем можно увеличить масштаб и детализировать компоненты архитектуры.",
      "ПРИЛОЖЕНИЕ А",
      'import fs from "fs"',
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("На контейнерном уровне")
    expect(normalized).toContain("программного приложения Антиплагиат")
    expect(normalized).toContain("детализировать компоненты")
    expect(normalized).not.toContain("import fs")
  })

  it("does not cut the work when lowercase приложения is followed by a number on the same line", () => {
    const raw =
      "В пояснительной записке описана архитектура программного средства и его основные контейнеры. " +
      "Дальше идёт описание программного приложения 2 и контейнер веб-сайта остаётся в проверке до заключения."
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("контейнер веб-сайта остаётся")
  })

  it("does not treat the next page number as part of a figure reference", () => {
    const raw =
      "Результат эксперимента показан на рисунке\n\n3 Основные показатели эксперимента остаются в тексте проверки целиком."
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("3 Основные показатели")
  })

  it("cuts an appendix heading even when it is in the first half", () => {
    const head = "Ход работы. Краткое описание алгоритма и полученных результатов эксперимента."
    const raw = `${head}\nПриложение А\nЛистинг который не должен остаться в проверке оригинальности текста.`
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Ход работы")
    expect(normalized).not.toContain("Листинг который")
  })

  it("drops a long dotted contents line and glued page numbers, but keeps chapters before the conclusion", () => {
    const dots = ".".repeat(80)
    const raw = [
      "Министерство образования Республики Беларусь",
      "Учреждение образования БГУИР",
      "Минск, 2026",
      "Содержание",
      `Вывод ${dots} 19`,
      "Введение3",
      "Вывод20",
      "Глава 1. Постановка задачи и описание исходных данных для расчёта.",
      "Глава 2. Проектирование модулей и сравнение полученных результатов.",
      "Вывод. Оба предыдущих раздела остаются в тексте проверки.",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Глава 1")
    expect(normalized).toContain("Глава 2")
    expect(normalized).toContain("Оба предыдущих раздела")
    expect(normalized).not.toMatch(/вывод\s+\.{2,}/i)
    expect(normalized).not.toMatch(/введение3/i)
    expect(normalized).not.toMatch(/вывод20/i)
    expect(normalized).not.toMatch(/минск/i)
  })

  it("drops a pdf title with a split year and a contents line with spaced dot leaders", () => {
    const leader = `${".".repeat(24)} ${".".repeat(24)} ${".".repeat(16)}`
    const raw = [
      "Министерство образования Республики Беларусь Учреждение образования БЕЛОРУССКИЙ ГОСУДАРСТВЕННЫЙ УНИВЕРСИТЕТ ИНФОРМАТИКИ И РАДИОЭЛЕКТРОНИКИ Факультет компьютерного проектирования Кафедра проектирования информационно - компьютерных систем ОТЧЕТ по лабораторной работ е на тему: РАЗРАБОТКА МОДЕЛИ ПРОЕКТА. КАЛЕНДАРНОЕ ПЛАНИРОВАНИЕ РАБОТ Выполнил Баразнов Д. Д . (подпись студента ) гр. 314301 Проверил Левченя Ж.Б. (подпись преподавателя ) Минск, 202 6",
      `СОДЕРЖАНИЕ 1 С оздание нового плана проекта ${leader} 3 2 Н астройка нерабочих дней ${leader} 4 В ыводы ${leader} 16`,
      "Создание календарного графика описано в первом разделе и включает длительность задач.",
    ].join("\n\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("календарного графика")
    expect(normalized).not.toMatch(/министерство образования/i)
    expect(normalized).not.toMatch(/подпись студента/i)
    expect(normalized).not.toMatch(/содержание/i)
    expect(normalized).not.toMatch(/с оздание нового плана/i)
    expect(normalized).not.toMatch(/в ыводы/i)
  })

  it("drops a contents heading with spaces inside the word and numbered subsections", () => {
    const leader = `${".".repeat(20)} ${".".repeat(20)} ${".".repeat(12)}`
    const raw = `2 СОДЕРЖА Н ИЕ 1 П ланирование управления стоимостью ${leader} 3 1.1 План управления стоимостью StudyFlow ${leader} 3 6.4 Основные и прогнозные показатели EVM ${leader} 11 З аключение ${leader} 19 Заключение. В работе рассчитаны ROI и NPV для проекта и сделан вывод о целесообразности затрат.`
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("ROI и NPV")
    expect(normalized).toContain("Заключение")
    expect(normalized).not.toMatch(/содержа\s*н\s*ие/i)
    expect(normalized).not.toMatch(/studyflow/i)
    expect(normalized).not.toMatch(/з аключение/i)
  })

  it("drops a flat contents block with glued page numbers", () => {
    const body = "Введение. Дальше идёт основной текст лабораторной работы про структуры данных."
    const raw = `Содержание Введение3 Ход работы ${".".repeat(60)} 12 ${body}`
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("основной текст")
    expect(normalized).toContain("Введение. Дальше")
    expect(normalized).not.toMatch(/введение3/i)
    expect(normalized).not.toMatch(/ход работы\s+\.{2,}/i)
    expect(normalized).not.toMatch(/содержание/i)
  })

  it("does not cut the beginning when the title template is absent", () => {
    const raw = [
      "Кафедра информационных технологий",
      "Минск",
      "Глава 1. Постановка задачи без полного титульного шаблона министерства.",
      "Реализация алгоритма остаётся в главе, даже если дальше идёт вывод.",
      "Вывод. Начало работы не отбрасывается, потому что титул не найден.",
    ].join("\n")
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Кафедра")
    expect(normalized).toContain("Глава 1")
    expect(normalized).toContain("Реализация алгоритма")
    expect(normalized).toContain("Вывод")
  })

  it("drops figure and table captions", () => {
    const raw =
      "Ход работы описывает алгоритм, результат показан на рисунке 1 и сведён в таблица 2 этого отчёта."
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Ход работы описывает алгоритм")
    expect(normalized).not.toMatch(/рисунке\s*1/i)
    expect(normalized).not.toMatch(/таблицу\s*2/i)
  })

  it("builds overlapping character shingles", () => {
    const shingles = createShingles("абвгде", 3)
    expect(shingles.has("абв")).toBe(true)
    expect(shingles.has("бвг")).toBe(true)
    expect(shingles.size).toBe(4)
  })

  it("returns the whole string when it is shorter than k", () => {
    expect([...createShingles("ab", 5)]).toEqual(["ab"])
  })

  it("builds word shingles of length 3", () => {
    const set = createWordShingles("один два три четыре", 3)
    expect(set.has("один два три")).toBe(true)
    expect(set.has("два три четыре")).toBe(true)
  })

  it("gives identical MinHash signatures for the same text", () => {
    const text = "проверка лабораторной работы на заимствования внутри вуза"
    const hasher = new MinHash(32)
    const a = hasher.computeSignature(createShingles(text, 5))
    const b = hasher.computeSignature(createShingles(text, 5))
    expect(compareMinHashSignatures(a, b)).toBe(1)
  })

  it("gives lower similarity for unrelated texts", () => {
    const hasher = new MinHash(64)
    const a = hasher.computeSignature(createShingles("алгоритмы сортировки массива пузырьком", 5))
    const b = hasher.computeSignature(createShingles("рецепт борща со сметаной и чесноком", 5))
    expect(compareMinHashSignatures(a, b)).toBeLessThan(0.5)
  })

  it("throws when signature lengths differ", () => {
    expect(() => compareMinHashSignatures([1, 2], [1])).toThrow(/same length/)
  })

  it("computes Jaccard of two shingle sets", () => {
    expect(jaccardSimilarity(new Set(["a", "b"]), new Set(["b", "c"]))).toBeCloseTo(1 / 3)
    expect(jaccardSimilarity(new Set(), new Set(["a"]))).toBe(0)
  })

  it("joins a pdf hyphen fragment and a word split by a line break", () => {
    const raw = "Заголовок\nАльтернат\nива описана в таблице.\n4\nХарактеристик\nа сценария остаётся в тексте проверки целиком."
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("Альтернатива")
    expect(normalized).toContain("Характеристика")
  })

  it("joins a wrapped hyphen and drops a page number for both formats", () => {
    const raw = `5 Метод рас- пространения сигнала остаётся в главе и описывает эксперимент полностью на длинной строке страницы. ${"данные ".repeat(12)}`
    const normalized = normalizeContentForCheck(raw)
    expect(normalized).toContain("распространения")
    expect(normalized.startsWith("5")).toBe(false)
    const scientific = "Подход научно- и экспериментальный описан в этой главе достаточно подробно для проверки текста."
    expect(normalizeContentForCheck(scientific)).toContain("научно- и")
  })

  it("ignores digit runs and short function-word phrases", () => {
    const digits = "1 0 0 0 0 1 0 0 0 0"
    const phrase = "при наличии и при отсутствии в данном случае"
    expect(findMatchingFragments(`${digits} дальше`, `${digits} конец`, 5)).toEqual([])
    expect(findMatchingFragments(phrase, `${phrase} конец`, 5)).toEqual([])
  })

  it("finds a shared fragment of at least five words", () => {
    const a = "в данной работе рассмотрены методы поиска похожих документов в корпусе вуза"
    const b = "автор пишет что методы поиска похожих документов в корпусе вуза дают результат"
    const matches = findMatchingFragments(a, b, 5)
    expect(matches.length).toBeGreaterThan(0)
    expect(matches[0].wordCount).toBeGreaterThanOrEqual(5)
  })
})
