import { describe, expect, test } from "bun:test"
import { symlinkSync } from "node:fs"
import path from "node:path"
import { isOutside, normalizeSourcePath, resolveInside } from "../src/paths"
import { project } from "./helpers"

describe("normalizeSourcePath", () => {
  test.each([
    ["src/a.ts", "/repo", "src/a.ts"],
    ["./src//b/../a.ts", "/repo", "src/a.ts"],
    ["/repo/src/a b.ts", "/repo", "src/a b.ts"],
    ["file:///repo/src/a.ts", "/repo", "src/a.ts"],
    ["../other/a.ts", "/repo", "../other/a.ts"],
    ["/etc/passwd", "/repo", "../etc/passwd"],
    ["src\\lib\\a.ts", "/repo", "src/lib/a.ts"],
    ["C:\\repo\\src\\a.ts", "C:\\repo", "src/a.ts"],
    ["c:\\Repo\\src\\a.ts", "C:\\repo\\", "src/a.ts"],
    ["C:\\repo\\..\\secret.ts", "C:\\repo", "C:/secret.ts"],
    ["D:\\other\\a.ts", "C:\\repo", "D:/other/a.ts"],
    // A backslash can be part of a name, except on Windows.
    [
      "src/odd\\name.ts",
      "/repo",
      process.platform === "win32" ? "src/odd/name.ts" : "src/odd\\name.ts",
    ],
  ])("%s in %s", (input, root, expected) => {
    expect(normalizeSourcePath(input, root)).toBe(expected)
  })
})

test("isOutside", () => {
  expect(["../a", "..", "/a", "C:/a", ""].every(isOutside)).toBe(true)
  expect(["a", "..a/b", "a/b"].some(isOutside)).toBe(false)
})

describe("resolveInside", () => {
  test("refuses traversal and symlinks that leave the root", () => {
    const outside = project({ "secret.ts": "secret" })
    const root = project({ "a.ts": "" })
    symlinkSync(path.join(outside, "secret.ts"), path.join(root, "link.ts"))
    symlinkSync(path.join(root, "a.ts"), path.join(root, "fine.ts"))
    expect(resolveInside("a.ts", root)).toBe(path.join(root, "a.ts"))
    expect(resolveInside("fine.ts", root)).toBe(path.join(root, "a.ts"))
    expect(resolveInside("link.ts", root)).toBeUndefined()
    expect(resolveInside(`../${path.basename(outside)}/secret.ts`, root)).toBeUndefined()
    expect(resolveInside("missing.ts", root)).toBeUndefined()
    expect(resolveInside("a.ts\0", root)).toBeUndefined()
  })
})
