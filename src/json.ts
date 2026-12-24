import { type CoverageReport, formatPct, type Metric, type Summary, summarize } from "./report"

const metric = ({ total, covered, pct }: Metric): Metric => ({
  total,
  covered,
  pct: Number(formatPct(pct)),
})
const summary = (value: Summary): Summary => ({
  lines: metric(value.lines),
  functions: metric(value.functions),
})

/**
 * A JSON summary. There are no statement or branch figures, because Bun does not measure them.
 */
export function toJson(report: CoverageReport): string {
  const data = {
    total: summary(report.total),
    bun: { files: report.bun.files, ...summary(report.bun) },
    files: Object.fromEntries(
      report.files.map((file) => [
        file.path,
        { loaded: file.loaded, ...summary(summarize([file])), ignoredLines: file.ignoredLines },
      ]),
    ),
    typeOnly: report.typeOnly,
    ignoredFiles: report.ignoredFiles,
    failures: Object.fromEntries(report.failures),
  }
  return `${JSON.stringify(data, null, 2)}\n`
}
