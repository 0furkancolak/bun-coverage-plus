/** Function totals. Bun's lcov has no function names or positions, only these two counts. */
export interface FunctionCounts {
  found: number
  hit: number
}

export interface LcovRecord {
  /** The `SF` value, exactly as written. */
  path: string
  /** Line number (1-based) to execution count. */
  lines: Map<number, number>
  functions: FunctionCounts
}

export interface ParsedLcov {
  records: LcovRecord[]
  /** Problems found while parsing. The parser never throws on malformed input. */
  warnings: string[]
}

const MAX_WARNINGS = 20

function count(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : undefined
}

/**
 * Parses lcov text. Accepts CRLF, a byte order mark, missing `end_of_record` lines and records in
 * any order. `LF`/`LH` are ignored because they follow from the `DA` lines. Branch records are
 * ignored: Bun does not write them.
 */
export function parseLcov(text: string): ParsedLcov {
  const records: LcovRecord[] = []
  const warnings: string[] = []
  let dropped = 0
  const warn = (message: string): void => {
    if (warnings.length < MAX_WARNINGS) warnings.push(message)
    else dropped++
  }

  let current: LcovRecord | undefined
  let named = new Map<string, number>()
  let found: number | undefined
  let hit: number | undefined

  const finish = (): void => {
    if (!current) return
    const f = found ?? named.size
    const h = hit ?? [...named.values()].filter((n) => n > 0).length
    current.functions = { found: f, hit: Math.min(f, h) }
    records.push(current)
    current = undefined
  }

  const rows = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)
  for (const [index, row] of rows.entries()) {
    const at = `lcov line ${index + 1}`
    const line = row.trimStart()
    if (line.trim() === "" || line.startsWith("#")) continue
    if (line.trim() === "end_of_record") {
      if (!current) warn(`${at}: end_of_record without a file`)
      finish()
      continue
    }
    const colon = line.indexOf(":")
    const key = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? "" : line.slice(colon + 1)

    if (key === "SF") {
      if (current) warn(`${at}: missing end_of_record for ${current.path}`)
      finish()
      if (value.trim() === "") {
        warn(`${at}: empty SF entry`)
        continue
      }
      current = { path: value, lines: new Map(), functions: { found: 0, hit: 0 } }
      named = new Map()
      found = undefined
      hit = undefined
      continue
    }
    if (key === "TN") continue
    if (!current) {
      warn(`${at}: ${key.slice(0, 20)} outside a file record`)
      continue
    }
    switch (key) {
      case "DA": {
        const [rawLine, rawHits] = value.split(",")
        const number = count(rawLine)
        const hits = count(rawHits)
        if (number === undefined || number < 1 || hits === undefined) {
          warn(`${at}: malformed DA entry "${value.slice(0, 40)}"`)
        } else {
          current.lines.set(number, (current.lines.get(number) ?? 0) + hits)
        }
        break
      }
      case "FNF":
      case "FNH": {
        const n = count(value)
        if (n === undefined) warn(`${at}: malformed ${key} entry`)
        else if (key === "FNF") found = n
        else hit = n
        break
      }
      case "FN": {
        const name = value.slice(value.lastIndexOf(",") + 1)
        if (!named.has(name)) named.set(name, 0)
        break
      }
      case "FNDA": {
        const comma = value.indexOf(",")
        const name = value.slice(comma + 1)
        named.set(name, (named.get(name) ?? 0) + (count(value.slice(0, comma)) ?? 0))
        break
      }
      default:
        // LF, LH, BRDA, BRF, BRH and vendor extensions.
        break
    }
  }
  if (current) warn(`lcov ended without end_of_record for ${current.path}`)
  finish()
  if (dropped > 0) warnings.push(`${dropped} more lcov problems not shown`)
  return { records, warnings }
}

/** Writes records as lcov, with the same fields and in the same order as Bun. */
export function formatLcov(records: Iterable<LcovRecord>): string {
  let out = ""
  for (const record of records) {
    const lines = [...record.lines].sort((a, b) => a[0] - b[0])
    out += `TN:\nSF:${record.path}\nFNF:${record.functions.found}\nFNH:${record.functions.hit}\n`
    for (const [line, hits] of lines) out += `DA:${line},${hits}\n`
    out += `LF:${lines.length}\nLH:${lines.filter(([, hits]) => hits > 0).length}\nend_of_record\n`
  }
  return out
}
