import { describe, expect, test } from "bun:test"
import { formatLcov, parseLcov } from "../src/lcov"

const BUN = `TN:
SF:src/a.ts
FNF:2
FNH:1
DA:1,3
DA:2,0
LF:2
LH:1
end_of_record
`

describe("parseLcov", () => {
  test("reads what Bun writes and writes it back unchanged", () => {
    const { records, warnings } = parseLcov(BUN)
    expect(warnings).toEqual([])
    expect(records).toHaveLength(1)
    expect(records[0]?.functions).toEqual({ found: 2, hit: 1 })
    expect(formatLcov(records)).toBe(BUN)
  })

  test("accepts CRLF and a byte order mark", () => {
    const { records, warnings } = parseLcov(`\uFEFF${BUN.replaceAll("\n", "\r\n")}`)
    expect(warnings).toEqual([])
    expect(formatLcov(records)).toBe(BUN)
  })

  test("accepts empty input", () => {
    expect(parseLcov("")).toEqual({ records: [], warnings: [] })
    expect(parseLcov("\n\r\n  \n")).toEqual({ records: [], warnings: [] })
    expect(formatLcov([])).toBe("")
  })

  test("keeps spaces, commas and colons in paths", () => {
    const path = "src/my dir/a, b:c.ts"
    expect(parseLcov(BUN.replace("src/a.ts", path)).records[0]?.path).toBe(path)
  })

  test("recovers from a missing end_of_record", () => {
    const { records, warnings } = parseLcov("SF:a.ts\nDA:1,1\nSF:b.ts\nDA:2,0\n")
    expect(records.map((r) => [r.path, [...r.lines]])).toEqual([
      ["a.ts", [[1, 1]]],
      ["b.ts", [[2, 0]]],
    ])
    expect(warnings).toHaveLength(2)
  })

  test("skips malformed entries with a warning", () => {
    const { records, warnings } = parseLcov(
      "DA:1,1\nSF:a.ts\nDA:x,1\nDA:0,1\nDA:3\nDA:4,\nDA:5,-1\nDA:6,2,checksum\nFNF:?\nend_of_record\nend_of_record\n",
    )
    expect([...(records[0]?.lines ?? [])]).toEqual([
      [5, 0],
      [6, 2],
    ])
    expect(warnings).toHaveLength(7)
  })

  test("limits the number of warnings", () => {
    const { warnings } = parseLcov(`SF:a\n${"DA:bad\n".repeat(1000)}end_of_record`)
    expect(warnings).toHaveLength(21)
    expect(warnings.at(-1)).toContain("980 more")
  })

  test("counts functions from FN and FNDA when another tool wrote the file", () => {
    const { records } = parseLcov(
      "SF:a.ts\nFN:1,one\nFN:5,8,two\nFNDA:4,one\nFNDA:0,two\nBRDA:1,0,0,1\nend_of_record\n",
    )
    expect(records[0]?.functions).toEqual({ found: 2, hit: 1 })
  })

  test("never reports more functions hit than found", () => {
    const { records } = parseLcov("SF:a.ts\nFNF:1\nFNH:9\nend_of_record\n")
    expect(records[0]?.functions).toEqual({ found: 1, hit: 1 })
  })
})
