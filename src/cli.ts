#!/usr/bin/env bun
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { type ParseArgsOptionsConfig, parseArgs } from "node:util"
import { version } from "../package.json"
import { checkThresholds, createReport } from "./report"
import { ignorePatterns, runTests, UsageError } from "./run"
import { toText } from "./text"
import { type Reporter, REPORTERS, writeReports } from "./write"

const HELP = `bun-coverage-plus ${version}
Complete coverage reports for bun test.

Usage:
  bun-coverage-plus [options]                              Run bun test, then report
  bun-coverage-plus [options] test <bun test arguments>    The same, with arguments
  bun-coverage-plus [options] report <lcov.info...>        Report on existing lcov files

Options:
  --include <glob>       Only report matching files (repeatable)
  --exclude <glob>       Leave out matching files (repeatable)
  --no-default-exclude   Also add tests, dist, coverage and *.config.* files no test loaded
  --no-all               Do not add files that no test loaded
  --no-gitignore         Also add files that git ignores
  --no-ignore-hints      Disregard v8, c8 and istanbul ignore comments
  --reporter <list>      text, html, lcov, json (default: text,html,lcov)
  --out-dir <dir>        Where reports are written (default: coverage)
  --title <text>         Heading of the HTML report (default: the package name)
  --show-full            Also list fully covered files in the text report
  --lines <percent>      Fail below this line coverage, 0 to 100
  --functions <percent>  Fail below this function coverage, 0 to 100
  --per-file             Apply the thresholds to every file
  -h, --help             Show this help
  -v, --version          Show the version

Exit codes:
  the exit code of bun test if it is not 0, else 1 if a threshold is not met, else 0
  2 if this tool is used wrongly or cannot do its work
`

function percent(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const n = value.trim() === "" ? Number.NaN : Number(value)
  if (!(n >= 0 && n <= 100)) throw new UsageError(`--${name} must be a number from 0 to 100`)
  return n
}

function reporterList(values: string[]): Reporter[] {
  return values
    .flatMap((value) => value.split(","))
    .map((value) => {
      const reporter = REPORTERS.find((name) => name === value.trim())
      if (!reporter) throw new UsageError(`unknown reporter "${value}"`)
      return reporter
    })
}

const OPTIONS = {
  include: { type: "string", multiple: true },
  exclude: { type: "string", multiple: true },
  "no-default-exclude": { type: "boolean" },
  "no-all": { type: "boolean" },
  "no-gitignore": { type: "boolean" },
  "no-ignore-hints": { type: "boolean" },
  reporter: { type: "string", multiple: true, default: ["text,html,lcov"] },
  "out-dir": { type: "string", default: "coverage" },
  title: { type: "string" },
  "show-full": { type: "boolean" },
  lines: { type: "string" },
  functions: { type: "string" },
  "per-file": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} satisfies ParseArgsOptionsConfig

/**
 * Index of the word `test`, after which everything belongs to bun test. There is no `--` for this,
 * because Bun itself removes a `--` that directly follows the script name.
 */
function testCommand(argv: string[]): number {
  return argv.findIndex((arg, index) => {
    if (arg !== "test") return false
    const option = /^--([\w-]+)$/.exec(argv[index - 1] ?? "")?.[1]
    const takesValue = option && OPTIONS[option as keyof typeof OPTIONS]?.type === "string"
    return !takesValue && !argv.slice(0, index).includes("report")
  })
}

function readArguments(argv: string[]) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  } catch (error) {
    const reason = (error as Error).message.split(". To specify")[0]
    throw new UsageError(`${reason}. Arguments for bun test go after the word "test"`)
  }
}

async function main(argv: string[]): Promise<number> {
  const split = testCommand(argv)
  const testArgs = split === -1 ? [] : argv.slice(split + 1)
  const { values, positionals } = readArguments(split === -1 ? argv : argv.slice(0, split))
  if (values.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (values.version) {
    process.stdout.write(`${version}\n`)
    return 0
  }
  // Older versions have no source map for `bun build --no-bundle`, so every file would fail.
  const bun = typeof Bun === "undefined" ? undefined : Bun.version.split("-")[0]
  if (bun === undefined || Bun.semver.order(bun, "1.5.0") < 0) {
    throw new UsageError(`needs Bun 1.5.0 or newer, but runs on ${bun ? `Bun ${bun}` : "Node.js"}`)
  }
  const reporters = reporterList(values.reporter)
  const lines = percent("lines", values.lines)
  const functions = percent("functions", values.functions)
  if (values["per-file"] && lines === undefined && functions === undefined) {
    throw new UsageError("--per-file needs --lines or --functions")
  }

  const [command, ...inputs] = positionals
  let exitCode = 0
  let lcov: string[]
  if (command === "report") {
    if (inputs.length === 0) throw new UsageError("report needs the path of an lcov file")
    lcov = await Promise.all(inputs.map(readInput))
  } else if (command !== undefined) {
    throw new UsageError(`unexpected "${command}". Arguments for bun test go after the word "test"`)
  } else {
    const run = await runTests(testArgs)
    exitCode = run.exitCode
    if (run.lcov === undefined && exitCode !== 0) {
      console.error(
        "bun-coverage-plus: bun test failed and wrote no coverage, so nothing to report",
      )
      return exitCode
    }
    if (run.lcov === undefined) warn("bun test wrote no coverage: the tests loaded no source files")
    lcov = [run.lcov ?? ""]
  }

  const report = await createReport({
    lcov,
    include: values.include ?? [],
    exclude: [...(values.exclude ?? []), ...(await ignorePatterns(testArgs))],
    defaultExclude: !values["no-default-exclude"],
    all: !values["no-all"],
    gitignore: !values["no-gitignore"],
    ignoreHints: !values["no-ignore-hints"],
  })
  for (const warning of report.warnings) warn(warning)
  const written = await writeReports(
    report,
    path.resolve(values["out-dir"]),
    reporters,
    values.title,
  )
  if (reporters.includes("text")) {
    const color = Boolean(process.stdout.isTTY) && !process.env["NO_COLOR"]
    process.stdout.write(`\n${toText(report, { color, showFull: values["show-full"] ?? false })}`)
  }
  for (const file of written) console.log(`Wrote ${path.relative(process.cwd(), file)}`)

  const problems = checkThresholds(report, {
    ...(lines === undefined ? {} : { lines }),
    ...(functions === undefined ? {} : { functions }),
    perFile: values["per-file"] ?? false,
  })
  for (const problem of problems) console.error(`Coverage threshold not met: ${problem}`)
  return exitCode !== 0 ? exitCode : problems.length > 0 ? 1 : 0
}

async function readInput(file: string): Promise<string> {
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) throw new UsageError(`cannot read ${file}`)
  return readFile(file, "utf8")
}

function warn(message: string): void {
  console.error(`warning: ${message.replace(/\p{Cc}/gu, "?")}`)
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  const usage = error instanceof UsageError
  console.error(`bun-coverage-plus: ${usage ? error.message : ((error as Error).stack ?? error)}`)
  if (usage) console.error("Run bun-coverage-plus --help for usage.")
  process.exitCode = 2
}
