import {
  counted,
  type CoverageReport,
  type FileCoverage,
  formatPct,
  lineRanges,
  type Metric,
  type Summary,
  summarize,
} from "./report"

export interface TextOptions {
  color?: boolean
  /** Also list files with full coverage. Default: false. */
  showFull?: boolean
}

/** Replaces control characters, so that a file name cannot send terminal escapes. */
const printable = (text: string): string => text.replace(/\p{Cc}/gu, "?")

function uncovered(file: FileCoverage): string {
  if (!file.loaded) return "never loaded"
  const ranges = lineRanges(file).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`))
  return ranges.length > 8
    ? `${ranges.slice(0, 8).join(",")} +${ranges.length - 8} more`
    : ranges.join(",")
}

/** A table for the terminal, in the layout of Bun's own text reporter. */
export function toText(report: CoverageReport, options: TextOptions = {}): string {
  const paint = (code: number, text: string): string =>
    options.color ? `\x1b[${code}m${text}\x1b[0m` : text
  const cell = ({ pct, total }: Metric): string => {
    const text = ` ${(total === 0 ? "-" : formatPct(pct)).padStart(7)} `
    return paint(pct >= 90 ? 32 : pct >= 50 ? 33 : 31, text)
  }

  const rows = report.files.map((file) => ({ file, summary: summarize([file]) }))
  const full = ({ summary }: { summary: Summary }): boolean =>
    summary.lines.pct === 100 && summary.functions.pct === 100
  const shown = options.showFull ? rows : rows.filter((row) => !full(row))

  const width = Math.max(9, ...shown.map((row) => printable(row.file.path).length + 1))
  const rule = `${"-".repeat(width + 1)}|---------|---------|-------------------`
  const cells = (name: string, summary: Summary, rest: string): string =>
    [
      name.padEnd(width + 1),
      cell(summary.functions),
      cell(summary.lines),
      rest === "" ? "" : ` ${rest}`,
    ].join("|")

  const out = [rule, `${"File".padEnd(width + 1)}| % Funcs | % Lines | Uncovered Line #s`, rule]
  out.push(cells("All files", report.total, ""))
  for (const { file, summary } of shown) {
    out.push(cells(` ${printable(file.path)}`, summary, uncovered(file)))
  }
  out.push(rule)
  if (shown.length < rows.length) {
    out.push(`${counted(rows.length - shown.length, "file")} with full coverage not listed`)
  }

  const added = report.files.filter((file) => !file.loaded).length
  const { lines, functions } = report.total
  const ignored = report.files.reduce((sum, file) => sum + file.ignoredLines.length, 0)
  out.push(
    "",
    `Lines      ${formatPct(lines.pct)}% (${lines.covered}/${lines.total})`,
    `Functions  ${formatPct(functions.pct)}% (${functions.covered}/${functions.total})`,
    `Files      ${report.files.length}, of which ${added} never loaded by a test`,
  )
  if (added > 0 || ignored > 0 || report.ignoredFiles.length > 0) {
    const { bun } = report
    out.push(
      `Bun alone  ${formatPct(bun.lines.pct)}% of lines, ${formatPct(bun.functions.pct)}% of functions, ${counted(bun.files, "file")}`,
    )
  }
  if (ignored > 0 || report.ignoredFiles.length > 0) {
    out.push(
      `Ignored    ${counted(ignored, "line")} and ${counted(report.ignoredFiles.length, "file")}, by comments`,
    )
  }
  return `${out.join("\n")}\n`
}
