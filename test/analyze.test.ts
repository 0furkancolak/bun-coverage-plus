import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { analyzeFiles, type SourceAnalysis } from "../src/analyze"
import { parseLcov } from "../src/lcov"
import { project } from "./helpers"

async function analyze(source: string, name = "a.ts"): Promise<SourceAnalysis> {
  const dir = project({ [name]: source })
  const file = path.join(dir, name)
  const { analyses, failures } = await analyzeFiles([file])
  expect([...failures]).toEqual([])
  return analyses.get(file) as SourceAnalysis
}

/** A bit of everything whose braces and types are easy to get wrong. */
const KITCHEN_SINK = `import { type Stats, statSync } from "node:fs"

/** Docs. */
export interface Shape {
  size: number
}

export enum Color {
  Red,
  Blue,
}

const config = {
  a: 1,

  // comment
  list: [
    1,
    2,
  ],
  nested: {
    b: 2
  }
}

export class Box<T> {
  private items: T[] = []
  declare extra: string

  constructor(
    public name: string,
    readonly size = 3,
  ) {
    this.items.length = 0
  }

  get first(): T | undefined {
    return this.items[0]
  }

  async *each(): AsyncGenerator<T> {
    for (const item of this.items) {
      yield item
    }
  }

  static {
    config.a
  }

  static {}

  empty(
    a: number,
  ) {}
}

function unused(stats: Stats) {
  const text = \`
    \${stats.size}
    => {
  \`
  return text
}

export const pick = (
  a = 1,
): number => {
  if (a > 1) {
    return a / 2
  } else if (a < 0) {
    throw new Error("negative")
  }
  if (a)
  {
    a++
  }
  else
  {
    a--
  }
  do
  {
    a++
  }
  while (a < 0)
  switch (a) {
    case 1: {
      return 1
    }
    default:
      return /[{/]=>/.test("x") ? 1 : 0
  }
}

export default async function run() {
  try {
    await Promise.resolve()
    if (process.env.NODE_ENV === "production") {
      console.log("never in tests")
    }
  } catch (error) {
    unused(statSync("."))
  } finally {
    ;[1].map((n) => {
      return {
        n,
      }
    })
  }
}
`

describe("analyzeFiles", () => {
  test("finds the same lines as Bun", async () => {
    const dir = project({
      "sink.ts": KITCHEN_SINK,
      "view.tsx": `export const View = (props: { name: string }) => (
  <section title="{">
    // not a comment
    {props.name && (
      <b>
        {props.name}
      </b>
    )}
  </section>
)
export function Other() {
  return <></>
}
`,
      "jsx-runtime.ts": "",
      "tsconfig.json": `{"compilerOptions":{"jsx":"react","jsxFactory":"h","jsxFragmentFactory":"F"}}`,
      "all.test.ts": `import { test } from "bun:test"
import run, { Box, pick } from "./sink"
import { View, Other } from "./view"
test("x", async () => {
  globalThis.h = () => 1
  globalThis.F = 1
  await run()
  const box = new Box("a")
  box.first
  for await (const _ of box.each()) {}
  pick(1)
  View({ name: "a" })
  Other()
})
`,
    })
    const child = Bun.spawn(
      [process.execPath, "test", "--coverage", "--coverage-reporter=lcov", "--coverage-dir=out"],
      { cwd: dir, stdout: "ignore", stderr: "pipe" },
    )
    expect(await child.exited, await child.stderr.text()).toBe(0)
    const { records } = parseLcov(await Bun.file(path.join(dir, "out/lcov.info")).text())
    expect(records.map((r) => r.path).sort()).toEqual(["sink.ts", "view.tsx"])

    const { analyses } = await analyzeFiles(records.map((r) => path.join(dir, r.path)))
    for (const record of records) {
      const analysis = analyses.get(path.join(dir, record.path))
      expect(analysis?.lines).toEqual([...record.lines.keys()].sort((a, b) => a - b))
    }
    // Every function of this file ran, so Bun knows all of them.
    const view = records.find((r) => r.path === "view.tsx")
    expect(analyses.get(path.join(dir, "view.tsx"))?.functions).toHaveLength(
      view?.functions.found ?? -1,
    )
  })

  test("finds nothing in a file with only types", async () => {
    const result = await analyze(
      `import type { A } from "./b"\nexport interface B extends A { x: 1 }\nexport type C = B\ndeclare const d: C\n`,
    )
    expect(result.lines).toEqual([])
    expect(result.functions).toEqual([])
  })

  test("counts nested functions, methods and accessors", async () => {
    const result = await analyze(`export function a() {
  return () => function () {}
}
export class K {
  constructor() {}
  get x() { return 1 }
  static m() {}
  field = () => 1
}
export const o = { m() {}, p: x => x }
`)
    expect(result.functions).toEqual([1, 2, 2, 5, 6, 7, 8, 10, 10])
  })

  test("does not run files or macros", async () => {
    const dir = project({
      "macro.ts": `import { writeFileSync } from "node:fs"
export function boom() { writeFileSync(import.meta.dir + "/ran", ""); return 1 }`,
      "user.ts": `import { boom } from "./macro" with { type: "macro" }
export const value = boom()
import { writeFileSync } from "node:fs"
writeFileSync(import.meta.dir + "/ran", "")
`,
    })
    const file = path.join(dir, "user.ts")
    const { analyses, failures } = await analyzeFiles([file])
    expect([...failures]).toEqual([])
    expect(analyses.get(file)?.lines).toEqual([1, 2, 3, 4])
    expect(existsSync(path.join(dir, "ran"))).toBe(false)
  })

  test("isolates files that do not parse, and handles names that clash or have spaces", async () => {
    const names = ["a.ts", "a.js", "a.tsx", "my dir/[id] (1).ts", "bad.ts", "b.mts", "-dash.ts"]
    const dir = project(
      Object.fromEntries(
        names.map((n) => [n, n === "bad.ts" ? "const = 1" : "export const a = 1"]),
      ),
    )
    const files = names.map((name) => path.join(dir, name))
    const { analyses, failures } = await analyzeFiles(files)
    expect([...failures.keys()]).toEqual([path.join(dir, "bad.ts")])
    expect(failures.get(path.join(dir, "bad.ts"))).toStartWith("Expected identifier")
    expect([...analyses.keys()].sort()).toEqual(
      files.filter((file) => !file.endsWith("bad.ts")).sort(),
    )
    for (const analysis of analyses.values()) expect(analysis.lines).toEqual([1])
  })

  test("handles no files at all", async () => {
    expect((await analyzeFiles([])).analyses.size).toBe(0)
  })
})
