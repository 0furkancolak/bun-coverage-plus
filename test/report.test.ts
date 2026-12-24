import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { discoverFiles } from "../src/discover"
import { escapeHtml, pageName, toHtml } from "../src/html"
import { toJson } from "../src/json"
import { parseLcov } from "../src/lcov"
import { checkThresholds, createReport, formatPct, lineRanges, toLcov } from "../src/report"
import { toToml } from "../src/run"
import { toText } from "../src/text"
import { writeReports } from "../src/write"
import { project } from "./helpers"

const record = (file: string, lines: [number, number][], found = 1, hit = 1): string =>
  `SF:${file}\nFNF:${found}\nFNH:${hit}\n${lines.map(([l, h]) => `DA:${l},${h}\n`).join("")}end_of_record\n`

describe("discoverFiles", () => {
  test("finds sources and skips what is not", async () => {
    const root = project({
      "src/a.ts": "",
      "src/my dir/b c.tsx": "",
      "src/types.d.ts": "",
      "src/types.d.mts": "",
      "src/a.test.ts": "",
      "src/a_spec.js": "",
      "src/__tests__/helper.ts": "",
      "src/readme.md": "",
      "node_modules/x/index.js": "",
      "packages/p/node_modules/x/index.js": "",
      "dist/a.js": "",
      "coverage/a.js": "",
      ".hidden/a.ts": "",
      "vite.config.ts": "",
      "lib/c.mjs": "",
    })
    expect(await discoverFiles({ root })).toEqual(["lib/c.mjs", "src/a.ts", "src/my dir/b c.tsx"])
    expect(await discoverFiles({ root, include: ["src"], exclude: [] })).toHaveLength(5)
    expect(await discoverFiles({ root, include: ["./lib/**"] })).toEqual(["lib/c.mjs"])
    expect(await discoverFiles({ root, exclude: ["src/", "**/*.test.*"] })).not.toContain(
      "src/a.ts",
    )
  })

  test("skips files that git ignores", async () => {
    const root = project({ ".gitignore": "gen/\n", "gen/a.ts": "", "b.ts": "" })
    Bun.spawnSync(["git", "init", "-q"], { cwd: root })
    expect(await discoverFiles({ root })).toEqual(["b.ts"])
    expect(await discoverFiles({ root, gitignore: false })).toEqual(["b.ts", "gen/a.ts"])
  })
})

describe("createReport", () => {
  test("adds files no test loaded, but not files with only types", async () => {
    const root = project({
      "a.ts": "export const a = 1\n",
      "never.ts": "export function f() {\n  return 1\n}\n",
      "types.ts": "export type T = 1\n",
      "bad.ts": "const = 1",
    })
    const report = await createReport({ lcov: record("a.ts", [[1, 1]]), root })
    expect(report.files.map((f) => [f.path, f.loaded])).toEqual([
      ["a.ts", true],
      ["never.ts", false],
    ])
    expect(report.total.lines).toMatchObject({ covered: 1, total: 3 })
    expect(report.total.functions).toEqual({ covered: 1, total: 2, pct: 50 })
    expect(report.bun).toMatchObject({ files: 1, lines: { pct: 100 } })
    expect(report.typeOnly).toEqual(["types.ts"])
    expect([...report.failures.keys()]).toEqual(["bad.ts"])
    expect(report.warnings.join()).toContain("bad.ts")

    const merged = parseLcov(toLcov(report))
    expect(merged.warnings).toEqual([])
    expect(merged.records.map((r) => r.path)).toEqual(["a.ts", "never.ts"])
  })

  test("reports an empty lcov", async () => {
    const empty = await createReport({ lcov: "", root: project({}) })
    expect(empty.total.lines).toEqual({ total: 0, covered: 0, pct: 100 })
    expect(toText(empty)).toContain("Lines      100.00% (0/0)")
    expect(toHtml(empty).size).toBe(1)
    expect(toLcov(empty)).toBe("")
  })

  test("applies hints to loaded and never loaded files", async () => {
    const body = "/* v8 ignore next */\nexport function f() {\n  return 1\n}\nexport const a = 1\n"
    const root = project({
      "a.ts": body,
      "b.ts": body,
      "c.ts": `// istanbul ignore file\n${body}`,
      "d.ts": `// istanbul ignore file\n${body}`,
    })
    const lines: [number, number][] = [
      [2, 0],
      [3, 0],
      [5, 1],
    ]
    const lcov = record("a.ts", lines, 1, 0) + record("c.ts", lines, 1, 0)
    const report = await createReport({ lcov, root })
    expect(report.files.map((f) => [f.path, [...f.lines], f.ignoredLines])).toEqual([
      ["a.ts", [[5, 1]], [2, 3]],
      ["b.ts", [[5, 0]], [2, 3]],
    ])
    // Bun's counts cannot be corrected. Counts of files this tool analysed can.
    expect(report.files.map((f) => f.functions.found)).toEqual([1, 0])
    expect(report.ignoredFiles.sort()).toEqual(["c.ts", "d.ts"])

    const raw = await createReport({ lcov, root, ignoreHints: false })
    expect(raw.files).toHaveLength(4)
    expect(raw.total.lines.total).toBe(12)
  })

  test("merges several lcov files", async () => {
    const lcov = [
      record(
        "a.ts",
        [
          [1, 1],
          [2, 0],
        ],
        3,
        1,
      ),
      record(
        "./a.ts",
        [
          [2, 2],
          [3, 0],
        ],
        3,
        2,
      ),
    ]
    const report = await createReport({ lcov, root: project({ "a.ts": "\n\n\n" }), all: false })
    expect(report.files).toHaveLength(1)
    expect([...(report.files[0]?.lines ?? [])]).toEqual([
      [1, 1],
      [2, 2],
      [3, 0],
    ])
    expect(report.files[0]?.functions).toEqual({ found: 3, hit: 2 })
  })

  test("include and exclude apply to loaded files too", async () => {
    const root = project({ "src/a.ts": "a()", "src/b.ts": "b()", "c.ts": "c()" })
    const lcov = record("src/a.ts", [[1, 1]]) + record("c.ts", [[1, 1]])
    const report = await createReport({ lcov, root, include: ["src"], exclude: ["src/b.ts"] })
    expect(report.files.map((f) => f.path)).toEqual(["src/a.ts"])
  })

  test("never shows source from outside the root", async () => {
    const outside = project({ "secret.ts": "TOP SECRET" })
    const root = project({})
    const name = `../${path.basename(outside)}/secret.ts`
    const report = await createReport({ lcov: record(name, [[1, 1]]), root })
    expect(report.files[0]?.path).toBe(name)
    expect(report.files[0]?.source).toBeUndefined()
    expect(report.warnings.join()).toContain("no source available")
    expect([...toHtml(report).values()].join()).not.toContain("TOP SECRET")
  })

  test("warns about a stale lcov", async () => {
    const root = project({ "a.ts": "a()\n" })
    const report = await createReport({ lcov: record("a.ts", [[99, 1]]), root })
    expect(report.warnings.join()).toContain("stale")
  })
})

describe("html", () => {
  test("escapes source, paths and titles", async () => {
    const source = `export const a = "</td><script>alert('1')</script>&amp;"\r\n`
    // Windows does not allow quotes and angle brackets in file names.
    const file = process.platform === "win32" ? "a&'.ts" : `a"><img src=x onerror=alert(1)>'.ts`
    const root = project({ [file]: source })
    const report = await createReport({ lcov: record(file, [[1, 1]]), root })
    const pages = [...toHtml(report, { title: "<b>T</b>" }).values()]
    expect(pages).toHaveLength(2)
    for (const html of pages) {
      expect(html).not.toContain("<img")
      expect(html).not.toContain("<b>T")
      expect(html).not.toContain("alert('1')")
    }
    expect(pages[1]).toContain("&lt;script&gt;alert(&#39;1&#39;)&lt;/script&gt;&amp;amp;")
    expect(escapeHtml("a\x1b[31m\tb")).toBe("a\uFFFD[31m\tb")
  })

  test("page names are safe, stable and unique", () => {
    const names = [
      "../../etc/passwd",
      "a/b.ts",
      "a_b.ts",
      "a b.ts",
      "..",
      "C:/x.ts",
      "é.ts",
      "x".repeat(400),
    ]
    const pages = names.map(pageName)
    expect(new Set(pages).size).toBe(names.length)
    for (const page of pages) {
      expect(page).toMatch(/^[A-Za-z0-9_-]?[A-Za-z0-9._-]*$/)
      expect(page.length).toBeLessThan(110)
      expect(path.basename(page)).toBe(page)
    }
    expect(pageName("a/b.ts")).toBe(pageName("a/b.ts"))
  })

  test("loads nothing from the network", async () => {
    const root = project({ "a.ts": "a()" })
    for (const html of toHtml(await createReport({ lcov: "", root })).values()) {
      expect(html).not.toMatch(/(?:src|href)=["'](?:https?:)?\/\//)
      expect(html).toContain("default-src 'none'")
    }
  })
})

test("writeReports stays in its directory and removes only its own old pages", async () => {
  const root = project({ "a.ts": "a()\n", "package.json": `{"name":"@x/y"}` })
  const out = path.join(root, "out dir")
  mkdirSync(path.join(out, "html/files"), { recursive: true })
  writeFileSync(path.join(out, "html/files", pageName("gone.ts")), "")
  writeFileSync(path.join(out, "html/files/mine.html"), "")
  const lcov = record("a.ts", [[1, 1]]) + record("../../../../escape.ts", [[1, 1]])
  const report = await createReport({ lcov, root })
  await writeReports(report, out, ["text", "html", "lcov", "json"])
  expect(readdirSync(out).sort()).toEqual(["coverage-summary.json", "html", "lcov.info"])
  expect(readdirSync(path.join(out, "html/files")).sort()).toEqual(
    [pageName("a.ts"), pageName(report.files[0]?.path ?? ""), "mine.html"].sort(),
  )
  expect(await Bun.file(path.join(out, "html/index.html")).text()).toContain("@x/y coverage")
  expect(existsSync(path.join(root, "a.ts"))).toBe(true)
})

test("json", async () => {
  const root = project({ "a.ts": "a()\n", "b.ts": "b()\n" })
  const report = await createReport({ lcov: record("a.ts", [[1, 1]]), root })
  expect(JSON.parse(toJson(report))).toEqual({
    total: {
      lines: { total: 2, covered: 1, pct: 50 },
      functions: { total: 1, covered: 1, pct: 100 },
    },
    bun: {
      files: 1,
      lines: { total: 1, covered: 1, pct: 100 },
      functions: { total: 1, covered: 1, pct: 100 },
    },
    files: {
      "a.ts": {
        loaded: true,
        lines: { total: 1, covered: 1, pct: 100 },
        functions: { total: 1, covered: 1, pct: 100 },
        ignoredLines: [],
      },
      "b.ts": {
        loaded: false,
        lines: { total: 1, covered: 0, pct: 0 },
        functions: { total: 0, covered: 0, pct: 100 },
        ignoredLines: [],
      },
    },
    typeOnly: [],
    ignoredFiles: [],
    failures: {},
  })
})

test("text", async () => {
  const root = project({ "never.ts": "a()\n" })
  const lcov =
    record("full.ts", [[1, 1]]) +
    record("part.ts", [
      [1, 1],
      [2, 0],
      [3, 0],
      [4, 1],
      [6, 0],
    ]) +
    record("odd\x1b[2J.ts", [[1, 0]])
  const report = await createReport({ lcov, root })
  const text = toText(report)
  expect(text).toMatch(/part\.ts +\| +100\.00 \| +40\.00 \| 2-3,6\n/)
  expect(text).toMatch(/never\.ts .*never loaded/)
  expect(text).not.toContain(" full.ts")
  expect(text).toContain("1 file with full coverage not listed")
  expect(text).not.toContain("\x1b")
  expect(toText(report, { showFull: true })).toContain(" full.ts")
  expect(toText(report, { color: true })).toContain("\x1b[31m")
})

test("thresholds and rounding", async () => {
  const lcov =
    record(
      "a.ts",
      [
        [1, 1],
        [2, 0],
      ],
      2,
      1,
    ) +
    record(
      "b.ts",
      [
        [1, 1],
        [2, 1],
      ],
      2,
      2,
    )
  const report = await createReport({ lcov, root: project({}) })
  expect(checkThresholds(report, {})).toEqual([])
  expect(checkThresholds(report, { lines: 75, functions: 75 })).toEqual([])
  expect(checkThresholds(report, { lines: 76 })).toEqual(["total: lines 75.00% is below 76%"])
  expect(checkThresholds(report, { lines: 60, perFile: true })).toEqual([
    "a.ts: lines 50.00% is below 60%",
  ])
  expect(formatPct((99_999 / 100_000) * 100)).toBe("99.99")
  expect(formatPct(100)).toBe("100.00")
})

test("lineRanges stops at covered lines only", () => {
  const lines = new Map([
    [1, 0],
    [3, 0],
    [4, 1],
    [9, 0],
  ])
  expect(
    lineRanges({
      path: "",
      loaded: true,
      lines,
      functions: { found: 0, hit: 0 },
      ignoredLines: [],
    }),
  ).toEqual([
    [1, 3],
    [9, 9],
  ])
})

test("toToml writes what Bun reads", () => {
  const config = {
    "odd key": 'a "b" \\ \n é',
    test: { preload: ["./a.ts"], coverageThreshold: { lines: 0.5 } },
    install: { exact: true, scopes: { "@x": { url: "$URL" } } },
  }
  expect(Bun.TOML.parse(toToml(config))).toEqual(config)
})
