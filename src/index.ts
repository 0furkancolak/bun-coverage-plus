export { type AnalyzeResult, analyzeFiles, type SourceAnalysis } from "./analyze"
export { DEFAULT_EXCLUDE, type DiscoverOptions, discoverFiles } from "./discover"
export { type HtmlOptions, toHtml } from "./html"
export { toJson } from "./json"
export {
  formatLcov,
  type FunctionCounts,
  type LcovRecord,
  type ParsedLcov,
  parseLcov,
} from "./lcov"
export {
  checkThresholds,
  type CoverageReport,
  createReport,
  type FileCoverage,
  type Metric,
  type ReportOptions,
  type Summary,
  summarize,
  type Thresholds,
  toLcov,
} from "./report"
export { runTests, type TestRun } from "./run"
export { type TextOptions, toText } from "./text"
export { type Reporter, writeReports } from "./write"
