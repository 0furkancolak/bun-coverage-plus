import { readdir } from "node:fs/promises"
import path from "node:path"

export const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const DECLARATION = /\.d\.(?:[cm]?ts|[^./]+\.ts)$/i

/** Left out when looking for files that no test loaded. */
export const DEFAULT_EXCLUDE: readonly string[] = [
  "**/node_modules/**",
  "**/dist/**",
  "**/coverage/**",
  "**/*.{test,spec}.*",
  "**/*_{test,spec}.*",
  "**/{test,tests,__tests__,__mocks__,__fixtures__}/**",
  "**/*.config.{js,mjs,cjs,ts,mts,cts}",
]

/** Compiles globs. A pattern without wildcards matches that file or everything in that directory. */
export function matcher(patterns: readonly string[]): (file: string) => boolean {
  const globs = patterns.flatMap((raw) => {
    const pattern = raw.replace(/^\.\//, "").replace(/\/+$/, "")
    const plain = !/[*?[\]{}!]/.test(pattern)
    return (plain ? [pattern, `${pattern}/**`] : [pattern]).map((p) => new Bun.Glob(p))
  })
  return (file) => globs.some((glob) => glob.match(file))
}

export interface DiscoverOptions {
  root: string
  include?: readonly string[]
  exclude?: readonly string[]
  /** Skip files that git ignores. Default: true. */
  gitignore?: boolean
}

/**
 * Lists source files as sorted POSIX paths relative to `root`. Declaration files, hidden
 * directories and node_modules are always skipped, and symlinks are not followed.
 */
export async function discoverFiles(options: DiscoverOptions): Promise<string[]> {
  const included = options.include?.length ? matcher(options.include) : () => true
  const excluded = matcher(options.exclude ?? DEFAULT_EXCLUDE)
  const files: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(path.join(options.root, dir), { withFileTypes: true }).catch(
      () => [],
    )
    for (const entry of entries) {
      const file = dir === "" ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) await walk(file)
      } else if (
        entry.isFile() &&
        SOURCE_FILE.test(entry.name) &&
        !DECLARATION.test(entry.name) &&
        included(file) &&
        !excluded(file)
      ) {
        files.push(file)
      }
    }
  }
  await walk("")
  files.sort()
  if (options.gitignore === false || files.length === 0) return files
  const ignored = await gitIgnored(options.root, files)
  // If git ignores everything, the project itself is inside an ignored directory.
  return ignored.size === files.length ? files : files.filter((file) => !ignored.has(file))
}

async function gitIgnored(root: string, files: string[]): Promise<Set<string>> {
  try {
    const child = Bun.spawn(["git", "check-ignore", "-z", "--stdin"], {
      cwd: root,
      stdin: new Blob([files.join("\0")]),
      stdout: "pipe",
      stderr: "ignore",
    })
    const [output, code] = await Promise.all([child.stdout.text(), child.exited])
    return new Set(code === 0 ? output.split("\0").filter(Boolean) : [])
  } catch {
    // git is not installed.
    return new Set()
  }
}
