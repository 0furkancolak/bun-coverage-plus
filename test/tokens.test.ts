import { describe, expect, test } from "bun:test"
import { tokenize } from "../src/tokens"

const texts = (code: string): string[] => tokenize(code).map((token) => token.text)
const braces = (code: string): (string | undefined)[] =>
  tokenize(code)
    .filter((token) => token.text === "{")
    .map((token) => token.kind)

describe("tokenize", () => {
  test("tells regular expressions from division", () => {
    expect(texts("a / b / c")).toEqual(["a", "/", "b", "/", "c"])
    expect(texts("x = /[/{]\\/ => /g")).toEqual(["x", "=", "/[/{]\\/ => /g"])
    expect(texts("if (a) /{/.test(b)")).toContain("/{/")
    expect(texts("(a) / 2 / 1")).not.toContain("/ 2 /")
    expect(texts("return /=>/")).toContain("/=>/")
  })

  test("skips strings and comments, and looks into templates", () => {
    expect(texts('"{\\"=>" + \'}\' // {\n/* => */')).toEqual(['"{\\"=>"', "+", "'}'"])
    expect(texts("`a{${b(`}${c}`)}=>`")).toEqual([
      "`a{",
      "${",
      "b",
      "(",
      "`}",
      "${",
      "c",
      "}",
      "`",
      ")",
      "}",
      "=>`",
    ])
  })

  test("classifies braces", () => {
    expect(braces("if (a) {} else {}")).toEqual(["block", "block"])
    expect(braces("function f() { return {}; }")).toEqual(["function", "object"])
    expect(braces("x = () => {}")).toEqual(["function"])
    expect(braces("class A extends b({}) { m() {} static {} }")).toEqual([
      "object",
      "class",
      "function",
      "block",
    ])
    expect(braces("x = { class: {}, catch(e) {} }")).toEqual(["object", "object", "function"])
    expect(braces("try {} catch (e) {} finally {}")).toEqual(["block", "block", "block"])
    expect(braces("switch (a) {\n  case b: {\n}\n}")).toEqual(["block", "block"])
    expect(braces("{\n}\n{\n}")).toEqual(["block", "block"])
  })

  test("survives unbalanced and truncated input", () => {
    for (const code of ["}", "(((", "`a${", "'x", "/*", "/", "\\", "`"]) {
      expect(() => tokenize(code)).not.toThrow()
    }
  })
})
