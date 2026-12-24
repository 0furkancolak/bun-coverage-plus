import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { constants, tmpdir } from "node:os"
import path from "node:path"

export interface TestRun {
  /** Exit code of `bun test`, or 128 plus the signal number. */
  exitCode: number
  /** The lcov Bun wrote. Undefined when it wrote none, as after `--bail`. */
  lcov?: string
}

export class UsageError extends Error {}

/** Flags this tool sets itself, and modes in which `bun test` never finishes. */
const REFUSED = /^--(?:coverage-reporter|coverage-dir|watch|hot)(?:=|$)/

/** Runs `bun test --coverage` with the given arguments and returns its exit code and lcov. */
export async function runTests(args: readonly string[], cwd = process.cwd()): Promise<TestRun> {
  const refused = args.find((arg) => REFUSED.test(arg))
  if (refused) throw new UsageError(`${refused} cannot be passed to bun test here`)

  const { config, rest } = takeConfig(args)
  const dir = await mkdtemp(path.join(tmpdir(), "bun-coverage-plus-"))
  try {
    const override = await overrideConfig(path.resolve(cwd, config ?? "bunfig.toml"))
    let configArgs = config === undefined ? [] : [`--config=${config}`]
    if (override !== undefined) {
      const file = path.join(dir, "bunfig.toml")
      await writeFile(file, override, { mode: 0o600 })
      configArgs = [`--config=${file}`]
    }
    const child = Bun.spawn(
      [
        process.execPath,
        ...configArgs,
        "test",
        "--coverage",
        "--coverage-reporter=lcov",
        `--coverage-dir=${dir}`,
        ...rest,
      ],
      { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    )
    await child.exited
    const signal = constants.signals[child.signalCode as NodeJS.Signals]
    const exitCode = child.exitCode ?? 128 + (signal ?? 0)
    const lcov = await readFile(path.join(dir, "lcov.info"), "utf8").catch(() => undefined)
    return lcov === undefined ? { exitCode } : { exitCode, lcov }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function takeConfig(args: readonly string[]): { config?: string; rest: string[] } {
  const rest: string[] = []
  let config: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string
    const inline = /^(?:-c|--config)=(.*)$/s.exec(arg)
    if (inline) config = inline[1]
    else if (arg === "-c" || arg === "--config") config = args[++i]
    else rest.push(arg)
  }
  return config === undefined ? { rest } : { config, rest }
}

/** `[test]` settings that win over the command line in Bun 1.5.0 and would hide the lcov. */
const OVERRIDDEN = ["coverage", "coverageReporter", "coverageDir"]

type Toml = Record<string, unknown>

/** Returns a bunfig without the settings that get in the way, or undefined if there are none. */
async function overrideConfig(file: string): Promise<string | undefined> {
  const config = await readConfig(file)
  const test = config?.["test"] as Toml | undefined
  if (!config || !test || !OVERRIDDEN.some((key) => key in test)) return undefined
  const kept = Object.fromEntries(Object.entries(test).filter(([key]) => !OVERRIDDEN.includes(key)))
  return toToml({ ...config, test: kept })
}

async function readConfig(file: string): Promise<Toml | undefined> {
  const text = await readFile(file, "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  try {
    return Bun.TOML.parse(text) as Toml
  } catch (error) {
    throw new UsageError(`cannot parse ${file}: ${(error as Error).message}`)
  }
}

/** Serialises a table with one key per line and everything below it inline. */
export function toToml(table: Toml): string {
  const value = (v: unknown): string => {
    if (v instanceof Date) return v.toISOString()
    if (Array.isArray(v)) return `[${v.map(value).join(", ")}]`
    if (typeof v === "object" && v !== null) {
      const entries = Object.entries(v).map(
        ([key, item]) => `${JSON.stringify(key)} = ${value(item)}`,
      )
      return `{ ${entries.join(", ")} }`
    }
    return typeof v === "string" ? JSON.stringify(v) : String(v)
  }
  return Object.entries(table)
    .map(([key, item]) => `${JSON.stringify(key)} = ${value(item)}\n`)
    .join("")
}

/** `coveragePathIgnorePatterns` from bunfig.toml: files Bun was told to leave out. */
export async function ignorePatterns(
  args: readonly string[] = [],
  cwd = process.cwd(),
): Promise<string[]> {
  const config = await readConfig(path.resolve(cwd, takeConfig(args).config ?? "bunfig.toml"))
  const patterns = (config?.["test"] as Toml | undefined)?.["coveragePathIgnorePatterns"]
  return [patterns].flat().filter((pattern) => typeof pattern === "string")
}
