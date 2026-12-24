import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync } from "node:fs"
import path from "node:path"
import { cli, project } from "./helpers"

const FILES = {
  "src/a.ts": "export function a(x: number) {\n  return x + 1\n}\n",
  "src/never.ts": "export function never() {\n  return 1\n}\n",
  "a.test.ts": `import { expect, test } from "bun:test"
import { a } from "./src/a"
test("adds", () => { expect(a(1)).toBe(2) })
test("fails", () => { expect(a(1)).toBe(process.env.WANT_FAIL ? 3 : 2) })
`,
}
const FAILING = {
  ...FILES,
  "b.test.ts": `import { test } from "bun:test"\ntest("b", () => { throw 1 })`,
}

describe("run", () => {
  test("runs the tests and writes the reports", async () => {
    const root = project(FILES)
    const { code, stdout, stderr } = await cli(root, "--reporter", "text,html,lcov,json")
    expect(stderr).toContain("2 pass")
    expect(stdout).toContain("Lines      50.00% (2/4)")
    expect(stdout).toContain("Bun alone  100.00% of lines")
    expect(code).toBe(0)
    expect(readdirSync(path.join(root, "coverage")).sort()).toEqual([
      "coverage-summary.json",
      "html",
      "lcov.info",
    ])
  })

  test("passes arguments through", async () => {
    const { code, stderr } = await cli(
      project(FAILING),
      "--title",
      "test",
      "test",
      "-t",
      "adds",
      "a.test.ts",
    )
    expect(stderr).toContain("1 pass")
    expect(code).toBe(0)
  })

  test("returns the exit code of failing tests, before thresholds, and still reports", async () => {
    const root = project(FAILING)
    const { code, stdout } = await cli(root, "--lines", "100")
    expect(code).toBe(1)
    expect(stdout).toContain("Lines      50.00%")
    expect(existsSync(path.join(root, "coverage/lcov.info"))).toBe(true)
  })

  test("reports a run that wrote no coverage", async () => {
    const root = project({ "b.test.ts": FAILING["b.test.ts"] })
    const { code, stdout, stderr } = await cli(root, "test", "--bail")
    expect(code).toBe(1)
    expect(stderr).toContain("nothing to report")
    expect(stdout).not.toContain("Lines")
  })

  test("works around bunfig settings that hide the lcov", async () => {
    const root = project({
      ...FILES,
      "setup.ts": `console.log("preloaded")`,
      "gen/x.ts": "x()",
      "bunfig.toml": `[test]
coverage = false
coverageReporter = ["text"]
coverageDir = "elsewhere"
coveragePathIgnorePatterns = ["gen/**", "setup.ts"]
preload = ["./setup.ts"]
`,
    })
    const { code, stdout, stderr } = await cli(root)
    expect(stdout + stderr).toContain("preloaded")
    expect(stdout).toContain("Lines      50.00% (2/4)")
    expect(code).toBe(0)
    expect(existsSync(path.join(root, "elsewhere"))).toBe(false)
  })

  test("counts everything as uncovered when tests load no source", async () => {
    const root = project({
      "a.ts": "a()",
      "a.test.ts": `import {test} from "bun:test";test("",()=>{})`,
    })
    const { code, stdout } = await cli(root, "--lines", "1")
    expect(stdout).toContain("Lines      0.00% (0/1)")
    expect(code).toBe(1)
  })
})

describe("report", () => {
  const LCOV = "TN:\r\nSF:src\\a.ts\r\nFNF:1\r\nFNH:1\r\nDA:1,1\r\nDA:2,1\r\nend_of_record\r\n"

  test("reads an lcov file with CRLF and Windows paths", async () => {
    const root = project({ ...FILES, "in put.info": LCOV })
    const { code, stdout, stderr } = await cli(root, "report", "in put.info", "--out-dir", "out")
    expect(stderr).toBe("")
    expect(stdout).toContain("Lines      50.00% (2/4)")
    expect(code).toBe(0)
    expect(existsSync(path.join(root, "out/html/index.html"))).toBe(true)
  })

  test("fails below a threshold", async () => {
    const root = project({ ...FILES, "l.info": LCOV })
    const low = await cli(root, "report", "l.info", "--lines", "51", "--reporter", "text")
    expect(low.stderr).toContain("total: lines 50.00% is below 51%")
    expect(low.code).toBe(1)
    const high = await cli(root, "report", "l.info", "--lines=51", "--no-all", "--reporter=text")
    expect(high.code).toBe(0)
    expect(existsSync(path.join(root, "coverage"))).toBe(false)
  })
})

test.each([
  [["--nope"], "nope"],
  [["-t", "adds"], "after the word"],
  [["report"], "needs the path"],
  [["report", "missing.info"], "cannot read missing.info"],
  [["report", "."], "cannot read ."],
  [["src/a.test.ts"], "after the word"],
  [["--lines", "101"], "from 0 to 100"],
  [["--lines", "abc"], "from 0 to 100"],
  [["--per-file"], "needs --lines"],
  [["--reporter", "xml"], 'unknown reporter "xml"'],
  [["test", "--watch"], "--watch cannot be passed"],
  [["test", "--coverage-dir=x"], "cannot be passed"],
])("%p is a usage error", async (args, message) => {
  const { code, stderr } = await cli(project({}), ...args)
  expect(stderr).toContain(message)
  expect(code).toBe(2)
})

test("help and version", async () => {
  const help = await cli(project({}), "--help")
  expect(help.stdout).toContain("Usage:")
  expect(help.code).toBe(0)
  expect((await cli(project({}), "-v")).stdout).toMatch(/^\d+\.\d+\.\d+\n$/)
})
