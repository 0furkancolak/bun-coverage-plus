import { readFile, realpath } from "node:fs/promises"
import path from "node:path"
import { analyzeFiles, type SourceAnalysis } from "./analyze"
import { DEFAULT_EXCLUDE, discoverFiles, matcher } from "./discover"
import { findIgnored, loaderFor, mayHaveIgnoreHints } from "./ignore"
import { type FunctionCounts, formatLcov, parseLcov } from "./lcov"
import { normalizeSourcePath, resolveInside } from "./paths"

export interface FileCoverage {
  /** POSIX path relative to the root. Starts with `../` for files outside it. */
  path: string
  /** False for files that no test loaded, which Bun leaves out of its report. */
  loaded: boolean
  /** Executable line (1-based) to execution count, without ignored lines. */
  lines: Map<number, number>
  functions: FunctionCounts
  /** Executable lines that ignore hints removed, sorted. */
  ignoredLines: number[]
  /** Source text, when the file exists inside the root. */
  source?: string
}

export interface Metric {
  total: number
  covered: number
  /** 0 to 100. An empty total counts as 100. */
  pct: number
}

export interface Summary {
  lines: Metric
  functions: Metric
}

export interface CoverageReport {
  root: string
  files: FileCoverage[]
  /** Totals over all files, weighted by line and function. */
  total: Summary
  /** The same totals over the files as Bun reported them. */
  bun: Summary & { files: number }
  /** Files no test loaded that contain no executable code, only types. Not counted. */
  typeOnly: string[]
  /** Files excluded by an "ignore file" hint. Not counted. */
  ignoredFiles: string[]
  /** Files no test loaded that Bun could not transpile, with the error. Not counted. */
  failures: Map<string, string>
  warnings: string[]
}

export interface ReportOptions {
  /** Contents of one or more lcov files. Entries for the same file are merged. */
  lcov: string | readonly string[]
  /** Directory that lcov paths are relative to. Default: the working directory. */
  root?: string
  /** Only report files that match one of these globs. Default: everything. */
  include?: readonly string[]
  /** Leave out files that match one of these globs, in addition to the defaults. */
  exclude?: readonly string[]
  /** Apply `DEFAULT_EXCLUDE` when looking for files no test loaded. Default: true. */
  defaultExclude?: boolean
  /** Add files that no test loaded. Default: true. */
  all?: boolean
  /** Do not add files that git ignores. Default: true. */
  gitignore?: boolean
  /** Honour v8, c8 and istanbul ignore hints. Default: true. */
  ignoreHints?: boolean
}

function metric(covered: number, total: number): Metric {
  return { total, covered, pct: total === 0 ? 100 : (covered / total) * 100 }
}

export function summarize(files: Iterable<Pick<FileCoverage, "lines" | "functions">>): Summary {
  let lines = 0
  let covered = 0
  let functions = 0
  let hit = 0
  for (const file of files) {
    lines += file.lines.size
    for (const hits of file.lines.values()) if (hits > 0) covered++
    functions += file.functions.found
    hit += file.functions.hit
  }
  return { lines: metric(covered, lines), functions: metric(hit, functions) }
}

/** Combines Bun's lcov with the files it left out and with ignore hints. */
export async function createReport(options: ReportOptions): Promise<CoverageReport> {
  const root = await realpath(path.resolve(options.root ?? "."))
  const warnings: string[] = []
  const included = options.include?.length ? matcher(options.include) : () => true
  const excluded = matcher(options.exclude ?? [])

  const files = new Map<string, FileCoverage>()
  const inputs = typeof options.lcov === "string" ? [options.lcov] : options.lcov
  for (const text of inputs) {
    const parsed = parseLcov(text)
    warnings.push(...parsed.warnings)
    for (const record of parsed.records) {
      const file = normalizeSourcePath(record.path, root)
      if (!included(file) || excluded(file)) continue
      const known = files.get(file)
      if (!known) {
        files.set(file, {
          path: file,
          loaded: true,
          lines: record.lines,
          functions: record.functions,
          ignoredLines: [],
        })
        continue
      }
      for (const [line, hits] of record.lines) {
        known.lines.set(line, (known.lines.get(line) ?? 0) + hits)
      }
      // Without function positions the union is unknown. The maximum is a lower bound.
      known.functions = {
        found: Math.max(known.functions.found, record.functions.found),
        hit: Math.max(known.functions.hit, record.functions.hit),
      }
    }
  }
  const bun = { ...summarize(files.values()), files: files.size }

  const onDisk = new Map<string, string>()
  const missing: string[] = []
  const stale: string[] = []
  for (const file of files.values()) {
    const real = resolveInside(file.path, root)
    const source = real && (await readFile(real, "utf8").catch(() => undefined))
    if (real === undefined || source === undefined) {
      missing.push(file.path)
      continue
    }
    file.source = source
    onDisk.set(file.path, real)
    const count = source.split("\n").length
    if ([...file.lines.keys()].some((line) => line > count)) stale.push(file.path)
  }
  if (missing.length > 0) {
    warnings.push(`no source available (deleted, or outside the root): ${shortList(missing)}`)
  }
  if (stale.length > 0) {
    warnings.push(`the lcov has lines past the end of the file, is it stale? ${shortList(stale)}`)
  }

  if (options.all !== false) {
    const defaults = options.defaultExclude === false ? [] : DEFAULT_EXCLUDE
    const found = await discoverFiles({
      root,
      ...(options.include ? { include: options.include } : {}),
      exclude: [...defaults, ...(options.exclude ?? [])],
      ...(options.gitignore === undefined ? {} : { gitignore: options.gitignore }),
    })
    for (const file of found) {
      if (files.has(file)) continue
      const real = path.join(root, file)
      const source = await readFile(real, "utf8").catch(() => undefined)
      if (source === undefined) continue
      onDisk.set(file, real)
      files.set(file, {
        path: file,
        loaded: false,
        lines: new Map(),
        functions: { found: 0, hit: 0 },
        ignoredLines: [],
        source,
      })
    }
  }

  const hints = options.ignoreHints !== false
  const toAnalyze = [...files.values()].filter(
    (file) => !file.loaded || (hints && file.source && mayHaveIgnoreHints(file.source)),
  )
  const paths = toAnalyze.flatMap((file) => onDisk.get(file.path) ?? [])
  const { analyses, failures: failed } = await analyzeFiles(paths)

  const typeOnly: string[] = []
  const ignoredFiles: string[] = []
  const failures = new Map<string, string>()
  for (const file of toAnalyze) {
    const real = onDisk.get(file.path) ?? ""
    const analysis: SourceAnalysis | undefined = analyses.get(real)
    if (!file.loaded) {
      if (!analysis) {
        failures.set(file.path, failed.get(real) ?? "unknown error")
        files.delete(file.path)
        continue
      }
      if (analysis.lines.length === 0) {
        typeOnly.push(file.path)
        files.delete(file.path)
        continue
      }
      file.lines = new Map(analysis.lines.map((line) => [line, 0]))
      file.functions = { found: analysis.functions.length, hit: 0 }
    }
    if (!hints || !file.source) continue
    const ignored = findIgnored(file.source, loaderFor(file.path), analysis)
    warnings.push(...ignored.warnings.map((warning) => `${file.path}: ${warning}`))
    if (ignored.file) {
      ignoredFiles.push(file.path)
      files.delete(file.path)
      continue
    }
    file.ignoredLines = [...file.lines.keys()]
      .filter((line) => ignored.lines.has(line))
      .sort((a, b) => a - b)
    for (const line of file.ignoredLines) file.lines.delete(line)
    if (!file.loaded && analysis) {
      const functions = analysis.functions.filter((line) => !ignored.lines.has(line))
      file.functions = { found: functions.length, hit: 0 }
    }
  }
  if (failures.size > 0) {
    warnings.push(
      `not counted, because Bun cannot transpile them: ${shortList(
        [...failures].map(([file, error]) => `${file} (${error})`),
      )}`,
    )
  }

  const sorted = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1))
  return {
    root,
    files: sorted,
    total: summarize(sorted),
    bun,
    typeOnly,
    ignoredFiles,
    failures,
    warnings,
  }
}

function shortList(items: string[]): string {
  const shown = items.slice(0, 5).join(", ")
  return items.length > 5 ? `${shown} and ${items.length - 5} more` : shown
}

/** The report as lcov: Bun's entries plus the added files, without ignored lines. */
export function toLcov(report: CoverageReport): string {
  return formatLcov(report.files)
}

export interface Thresholds {
  /** Minimum line coverage, 0 to 100. */
  lines?: number
  /** Minimum function coverage, 0 to 100. */
  functions?: number
  /** Check every file on its own instead of the total. */
  perFile?: boolean
}

/** Returns one message for each threshold that is not met. */
export function checkThresholds(report: CoverageReport, thresholds: Thresholds): string[] {
  const problems: string[] = []
  const check = (name: string, summary: Summary): void => {
    for (const key of ["lines", "functions"] as const) {
      const minimum = thresholds[key]
      if (minimum !== undefined && summary[key].pct < minimum) {
        problems.push(`${name}: ${key} ${formatPct(summary[key].pct)}% is below ${minimum}%`)
      }
    }
  }
  if (thresholds.perFile) for (const file of report.files) check(file.path, summarize([file]))
  else check("total", report.total)
  return problems
}

/** `1 file`, `2 files`. */
export function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

/** Rounds down, so that 99.996 is never shown as 100. */
export function formatPct(pct: number): string {
  return (Math.floor(pct * 100 + 1e-9) / 100).toFixed(2)
}

/** Collapses line numbers to ranges. A range may span lines that are not executable. */
export function lineRanges(file: FileCoverage): [number, number][] {
  const ranges: [number, number][] = []
  let open = false
  for (const [line, hits] of [...file.lines].sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1)
    if (hits > 0) open = false
    else if (open && last) last[1] = line
    else {
      ranges.push([line, line])
      open = true
    }
  }
  return ranges
}
