import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { decodeMappings, type Segment } from "./sourcemap"
import { type Token, tokenize } from "./tokens"

/** What the source map of Bun's own transpiler says about a source file. */
export interface SourceAnalysis {
  /** Executable lines, 1-based and sorted. Empty for a file that only has types. */
  lines: number[]
  /** The source line each function starts on, sorted. */
  functions: number[]
  /**
   * The executable lines of the syntax node that starts at the first code at or after a position,
   * leaving out a first or last line that also holds other code.
   */
  nodeAt(
    line: number,
    column: number,
  ): { line: number; column: number; lines: number[] } | undefined
}

export interface AnalyzeResult {
  analyses: Map<string, SourceAnalysis>
  /** Files Bun could not transpile, with the first error. */
  failures: Map<string, string>
}

const UNREPORTED: ReadonlySet<string> = new Set(["block", "function", "class"])
const BATCH = 150
const CONCURRENCY = 2
const MACRO_IMPORT = /\b(?:with|assert)\s*\{\s*type\s*:\s*(["'])macro\1\s*,?\s*\}/g

/** Blanks out macro import attributes, keeping every position in the file. */
export function withoutMacros(source: string): string {
  return source.replace(MACRO_IMPORT, (match) => match.replace(/[^\r\n]/g, " "))
}

/**
 * Transpiles files with `bun build --no-bundle` and derives their executable lines. Nothing in the
 * files is executed: imports are not followed and macros are off.
 */
export async function analyzeFiles(files: readonly string[]): Promise<AnalyzeResult> {
  const analyses = new Map<string, SourceAnalysis>()
  const failures = new Map<string, string>()
  const queue = batches(files)
  const worker = async (): Promise<void> => {
    for (let batch = queue.pop(); batch; batch = queue.pop()) {
      const result = await transpile(batch)
      if (typeof result !== "string") {
        for (const [file, output] of result) analyses.set(file, output)
        continue
      }
      const [only] = batch
      if (batch.length === 1 && only !== undefined) {
        const retry = result.includes("Macros are disabled")
          ? await transpileMacroUser(only)
          : result
        if (typeof retry === "string") failures.set(only, firstError(retry))
        else analyses.set(only, retry)
      } else {
        // One bad file fails the whole batch: split it until the bad file is on its own.
        const middle = batch.length >> 1
        queue.push(batch.slice(0, middle), batch.slice(middle))
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return { analyses, failures }
}

const temporaryDirectory = async (): Promise<string> =>
  realpath(await mkdtemp(path.join(tmpdir(), "bun-coverage-plus-")))

const driveOf = (file: string): string => path.parse(path.resolve(file)).root.toLowerCase()

/** Splits files into batches on one drive in which no two files have the same output name. */
function batches(files: readonly string[]): string[][] {
  const out: { files: string[]; names: Set<string>; drive: string }[] = []
  for (const file of files) {
    const name = file.replace(/\.[^./\\]+$/, "").toLowerCase()
    const drive = driveOf(file)
    let batch = out.findLast(
      (b) => b.drive === drive && b.files.length < BATCH && !b.names.has(name),
    )
    if (!batch) {
      batch = { files: [], names: new Set(), drive }
      out.push(batch)
    }
    batch.files.push(file)
    batch.names.add(name)
  }
  return out.map((batch) => batch.files)
}

function firstError(output: string): string {
  return /^error: (.*)$/m.exec(output)?.[1] ?? (output.trim().split("\n")[0] || "unknown error")
}

async function transpile(files: string[]): Promise<Map<string, SourceAnalysis> | string> {
  const outdir = await temporaryDirectory()
  // On Windows, `bun build` 1.5.0 does not find files on another drive than the working directory,
  // and still exits with 0.
  const [first] = files
  const sameDrive = first === undefined || driveOf(first) === driveOf(process.cwd())
  const cwd = sameDrive ? process.cwd() : path.dirname(first)
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        "build",
        "--no-bundle",
        "--no-macros",
        "--target=bun",
        "--sourcemap=external",
        // Without this, `bun build` replaces NODE_ENV with a constant and drops dead branches.
        "--define=process.env.NODE_ENV=process.env.NODE_ENV",
        `--outdir=${outdir}`,
        ...files,
      ],
      {
        cwd,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        env: { ...process.env, NO_COLOR: "1" },
      },
    )
    const [stderr, code] = await Promise.all([child.stderr.text(), child.exited])
    if (code !== 0) return stderr || `bun build exited with code ${code}`

    const wanted = new Set(files)
    const analyses = new Map<string, SourceAnalysis>()
    for (const name of await readdir(outdir, { recursive: true })) {
      if (!name.endsWith(".map")) continue
      const mapFile = path.join(outdir, name)
      const map = JSON.parse(await readFile(mapFile, "utf8")) as {
        sources: string[]
        mappings: string
      }
      const code = await readFile(mapFile.slice(0, -4), "utf8")
      const [source] = map.sources
      // Bun has written paths relative to the output, to the working directory, and absolute.
      const file = source && resolveSource(source, [path.dirname(mapFile), cwd], wanted)
      if (file) analyses.set(file, analyzeOutput(code, decodeMappings(map.mappings)))
      else if (files.length === 1 && files[0] !== undefined) {
        analyses.set(files[0], analyzeOutput(code, decodeMappings(map.mappings)))
      }
    }
    const missing = files.filter((file) => !analyses.has(file))
    if (missing.length === 0) return analyses
    return `bun build wrote no source map for ${missing[0]}`
  } finally {
    await rm(outdir, { recursive: true, force: true })
  }
}

function resolveSource(source: string, bases: string[], wanted: Set<string>): string | undefined {
  return bases.map((base) => path.resolve(base, source)).find((file) => wanted.has(file))
}

async function transpileMacroUser(file: string): Promise<SourceAnalysis | string> {
  const dir = await temporaryDirectory()
  try {
    const copy = path.join(dir, `source${path.extname(file)}`)
    await writeFile(copy, withoutMacros(await readFile(file, "utf8")))
    const result = await transpile([copy])
    return typeof result === "string" ? result : (result.get(copy) ?? "no output")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const isBefore = (a: Segment, line: number, column: number): boolean =>
  a.line < line || (a.line === line && a.column < column)

/** Derives executable lines, functions and node extents from transpiled code and its source map. */
export function analyzeOutput(code: string, mappings: Segment[]): SourceAnalysis {
  const lineStarts = [0]
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1)) lineStarts.push(i + 1)
  const tokens = tokenize(code)
  const tokenAt = new Map(tokens.map((token, index) => [token.start, index]))

  const segments: (Segment & { offset: number })[] = []
  let previous: Segment | undefined
  for (const segment of mappings) {
    // The printer repeats the last position at the start of a line that has no mapping there.
    const repeated =
      segment.generatedColumn === 0 &&
      previous?.line === segment.line &&
      previous.column === segment.column
    previous = segment
    if (repeated) continue
    const offset = (lineStarts[segment.generatedLine - 1] ?? 0) + segment.generatedColumn
    // Bun does not report the braces of blocks, functions and classes. It does report the braces of
    // object literals, and words such as `else` and `catch` between two blocks.
    const token = tokens[tokenAt.get(offset) ?? -1]
    if ((token?.text === "{" || token?.text === "}") && token.kind && UNREPORTED.has(token.kind)) {
      continue
    }
    segments.push({ ...segment, offset })
  }

  const lines = [...new Set(segments.map((s) => s.line))].sort((a, b) => a - b)

  const lineOf = (offset: number): number | undefined => {
    // Segments are in generated order.
    let low = 0
    let high = segments.length
    while (low < high) {
      const middle = (low + high) >> 1
      if ((segments[middle]?.offset ?? 0) <= offset) low = middle + 1
      else high = middle
    }
    return (segments[low - 1] ?? segments[0])?.line
  }
  const functions: number[] = []
  for (const [index, token] of tokens.entries()) {
    const before = tokens[index - 1]
    const arrow = token.type === "punct" && token.text === "=>"
    const body = token.text === "{" && token.kind === "function" && before?.text === ")"
    if (!arrow && !body) continue
    const start = before?.match === undefined ? before : tokens[before.match]
    const line = lineOf(start?.start ?? token.start)
    if (line !== undefined) functions.push(line)
  }

  return {
    lines,
    functions: functions.sort((a, b) => a - b),
    nodeAt(line, column) {
      let first: (typeof segments)[number] | undefined
      for (const s of segments) {
        if (isBefore(s, line, column)) continue
        if (!first || isBefore(s, first.line, first.column)) first = s
      }
      if (!first) return undefined
      const startToken = tokens.findIndex((t) => t.end > first.offset)
      if (startToken === -1) return undefined
      const end = tokens[nodeEnd(tokens, startToken, code)]?.end ?? code.length
      const from = first.offset
      const inside = segments.filter((s) => s.offset >= from && s.offset < end)
      const firstLine = first.line
      const lastLine = Math.max(...inside.map((s) => s.line))
      const shared = new Set(
        segments.filter((s) => s.offset < from || s.offset >= end).map((s) => s.line),
      )
      return {
        line: firstLine,
        column: first.column,
        lines: lines.filter(
          (l) =>
            l >= firstLine &&
            l <= lastLine &&
            !((l === firstLine || l === lastLine) && shared.has(l)),
        ),
      }
    },
  }
}

/** Index of the last token of the statement, member, argument or operand that starts at `start`. */
function nodeEnd(tokens: Token[], start: number, code: string): number {
  const parent = tokens[tokens[start]?.parent ?? -1]
  const newLineBefore = (index: number): boolean =>
    code.slice(tokens[index - 1]?.end ?? 0, tokens[index]?.start).includes("\n")
  const inBlock = parent === undefined || ["block", "function"].includes(parent.kind ?? "")
  let head = start
  while (head > 0 && ["export", "default", "async"].includes(tokens[head - 1]?.text ?? "")) head--
  const statement = inBlock && (head === 0 || newLineBefore(head))
  let ternaries = parent?.kind === "object" || statement ? Number.POSITIVE_INFINITY : 0

  let i = start
  let last = start
  while (i < tokens.length) {
    const token = tokens[i] as Token
    if (token.type === "punct") {
      if (token.text === ")" || token.text === "]" || token.text === "}") return last
      if (token.text === "," && !statement) return last
      if (token.text === "?") ternaries++
      if (token.text === ":" && --ternaries < 0) return last
    }
    const closes = token.match !== undefined && token.match > i
    i = closes ? (token.match as number) : i
    last = i
    const next = tokens[i + 1]
    if (!next) return last
    const ended =
      token.text === ";" ||
      (closes && tokens[i]?.text === "}" && token.kind !== "object" && newLineBefore(i + 1))
    if (ended) {
      const continues =
        statement &&
        (next.text === "else" ||
          next.text === "catch" ||
          next.text === "finally" ||
          (next.text === "while" && !newLineBefore(i + 1)))
      if (!continues) return last
    }
    i++
  }
  return last
}
