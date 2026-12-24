import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { toHtml } from "./html"
import { toJson } from "./json"
import { type CoverageReport, toLcov } from "./report"

export const REPORTERS = ["text", "html", "lcov", "json"] as const
export type Reporter = (typeof REPORTERS)[number]

/**
 * Writes the chosen reports: `html/`, `lcov.info` and `coverage-summary.json`. Returns the paths
 * written. The `text` reporter writes no file.
 */
export async function writeReports(
  report: CoverageReport,
  outDir: string,
  reporters: readonly Reporter[],
  title?: string,
): Promise<string[]> {
  const written: string[] = []
  const write = async (name: string, contents: string): Promise<void> => {
    await mkdir(outDir, { recursive: true })
    await writeFile(path.join(outDir, name), contents)
    written.push(path.join(outDir, name))
  }
  if (reporters.includes("lcov")) await write("lcov.info", toLcov(report))
  if (reporters.includes("json")) await write("coverage-summary.json", toJson(report))
  if (reporters.includes("html")) {
    const html = path.join(outDir, "html")
    const pages = toHtml(report, {
      title: title ?? (await projectName(report.root)),
    })
    await mkdir(path.join(html, "files"), { recursive: true })
    // Remove pages of files that no longer exist, and nothing that this tool did not write.
    for (const name of await readdir(path.join(html, "files"))) {
      if (/\.[0-9a-f]{10}\.html$/.test(name) && !pages.has(`files/${name}`)) {
        await rm(path.join(html, "files", name))
      }
    }
    for (const [name, contents] of pages) await writeFile(path.join(html, name), contents)
    written.push(path.join(html, "index.html"))
  }
  return written
}

async function projectName(root: string): Promise<string> {
  try {
    const { name } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as {
      name?: unknown
    }
    if (typeof name === "string" && name !== "") return name
  } catch {
    // No readable package.json.
  }
  return path.basename(root)
}
