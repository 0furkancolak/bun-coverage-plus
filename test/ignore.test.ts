import { describe, expect, test } from "bun:test"
import path from "node:path"
import { analyzeFiles } from "../src/analyze"
import { findIgnored, type IgnoreResult, loaderFor } from "../src/ignore"
import { project } from "./helpers"

/** Runs the hints of a source and returns the executable lines they exclude. */
async function ignored(source: string, name = "a.ts"): Promise<IgnoreResult & { hit: number[] }> {
  const dir = project({ [name]: source })
  const file = path.join(dir, name)
  const { analyses } = await analyzeFiles([file])
  const analysis = analyses.get(file)
  const result = findIgnored(source, loaderFor(name), analysis)
  return { ...result, hit: (analysis?.lines ?? []).filter((line) => result.lines.has(line)) }
}

describe("next", () => {
  test.each(["v8", "istanbul"])("%s covers the whole statement", async (tool) => {
    const { hit } = await ignored(`declare const a: any
/* ${tool} ignore next */
if (a) {
  console.log(1)
} else {
  console.log(2)
}
console.log(3)
`)
    expect(hit).toEqual([3, 4, 5, 6])
  })

  test("covers functions, methods, exports and try statements", async () => {
    const { hit } = await ignored(`/* istanbul ignore next: not testable */
export async function a() {
  return 1
}
// v8 ignore next -- @preserve
export const b = () => {
  return 2
}
class K {
  one() {
    return 1
  }
  /* istanbul ignore next */
  private two(): number {
    return 2
  }
  three() {
    return 3
  }
}
/* istanbul ignore next */
try {
  a()
} catch {
  b()
} finally {
  new K()
}
a()
`)
    expect(hit).toEqual([2, 3, 6, 7, 14, 15, 22, 23, 24, 25, 26, 27])
  })

  test("covers one property or argument", async () => {
    const { hit } = await ignored(`export const o = {
  a: 1,
  /* v8 ignore next */
  b: () => {
    return 2
  },
  c: 3,
}
console.log(
  1,
  /* v8 ignore next */
  (() => {
    return 2
  })(),
  3,
)
`)
    expect(hit).toEqual([4, 5, 12, 13])
  })

  test("keeps a line that also holds other code", async () => {
    const { hit } = await ignored(`declare const a: any, b: any
a() || /* istanbul ignore next */ b(() => {
  return 1
})
`)
    expect(hit).toEqual([3, 4])
  })

  test("falls back to one line when a type follows", async () => {
    const { hit } = await ignored(`/* v8 ignore next */
interface A {
  x: 1
}
export function f() {
  return 1
}
`)
    expect(hit).toEqual([])
  })

  test("c8 and node cover one line", async () => {
    const { hit } = await ignored(`declare const a: any
/* c8 ignore next */
if (a) {
  a()
}
a(1) /* c8 ignore next */
a(2)
/* node:coverage ignore next */
a(3)
a(4)
`)
    expect(hit).toEqual([3, 6, 9])
  })

  test("next N covers N lines for every tool", async () => {
    for (const tool of ["v8", "c8", "istanbul", "node:coverage"]) {
      const { lines } = await ignored(`/* ${tool} ignore next 2 */\nfoo()\nfoo()\nfoo()\n`)
      expect([...lines]).toEqual([2, 3])
    }
    expect([...(await ignored("/* c8 ignore next 9999999999 */\nfoo()")).lines]).toEqual([2])
  })
})

describe("start, stop and file", () => {
  test("covers the range", async () => {
    const { hit, warnings } = await ignored(`a()
/* v8 ignore start */
a()
a()
/* v8 ignore stop */
a()
/* node:coverage disable */
a()
/* node:coverage enable */
a()
`)
    expect(hit).toEqual([3, 4, 8])
    expect(warnings).toEqual([])
  })

  test("an open start runs to the end, with a warning", async () => {
    const { hit, warnings } = await ignored("a()\n/* c8 ignore start */\na()\na()\n")
    expect(hit).toEqual([3, 4])
    expect(warnings).toEqual(['line 2: "ignore start" is never stopped'])
  })

  test("a lone stop is reported", async () => {
    expect((await ignored("/* c8 ignore stop */ a()")).warnings).toHaveLength(1)
  })

  test("file", async () => {
    expect((await ignored("/* istanbul ignore file */\na()")).file).toBe(true)
    expect((await ignored("a()\n/* v8 ignore file */")).file).toBe(true)
  })
})

describe("only real comments count", () => {
  test.each([
    ["a string", `const s = "/* v8 ignore file */"`],
    ["a line comment in a string", `const s = 'x // v8 ignore file'`],
    ["a template", "const s = `\n/* v8 ignore file */\n`"],
    ["a regular expression", "const s = /[/* v8 ignore file */]/"],
    ["a type", `type T = "/* v8 ignore file */"\nfoo()`],
    ["another comment", "/* // v8 ignore file */ foo()"],
    ["a URL-like prefix", `const s = "https://v8 ignore file"`],
    ["prose", "// see how v8 ignore file works\nfoo()"],
    ["a longer word", "// v8 ignore files\nfoo()"],
  ])("not %s", async (_, source) => {
    const result = await ignored(source)
    expect(result.file).toBe(false)
    expect(result.warnings).toEqual([])
  })

  test("JSX text is text, a JSX expression holds a comment", async () => {
    const jsx = (inner: string) => `const React: any = 0\nexport const a = <a>${inner}</a>\n`
    expect((await ignored(jsx("/* v8 ignore file */"), "a.tsx")).file).toBe(false)
    expect((await ignored(jsx("{/* v8 ignore file */}"), "a.tsx")).file).toBe(true)
  })

  test("a comment inside a template expression counts", async () => {
    expect((await ignored("const s = `${/* v8 ignore file */ 1}`")).file).toBe(true)
  })

  test("CRLF files work", async () => {
    const { hit } = await ignored("a()\r\n// v8 ignore next\r\na(\r\n  1,\r\n)\r\na()\r\n")
    expect(hit).toEqual([3, 4, 5])
  })
})

test("unsupported and unusable hints are reported", async () => {
  expect((await ignored("/* istanbul ignore else */\nif (a) b()")).warnings).toEqual([
    'line 1: "istanbul ignore else" is not supported',
  ])
  expect((await ignored("/* v8 ignore next */\nconst = 1")).warnings).toEqual([
    "ignore hints not applied: Bun cannot parse the file",
  ])
})
